import { E2EventEmitter } from '../e2/events/e2EventEmitter.js';
import {
  NETWORK_QUALITY,
  QUALITY_LABELS,
  SYNC_MODES,
  SYNC_MODE_LABELS,
  mapQualityToSyncMode,
} from './classifier/networkClassifier.js';
import { NetworkProber } from './probes/networkProber.js';
import { SlidingWindow } from './window/slidingWindow.js';
import { StabilityGuard } from './stability/stabilityGuard.js';
import { EndpointSelector, ENDPOINTS } from './endpoint/endpointSelector.js';

export const E1_EVENTS = Object.freeze({
  SYNC_MODE_CHANGED: 'syncModeChanged',
  CLASSIFICATION_CHANGED: 'classificationChanged',
  ENDPOINT_CHANGED: 'endpointChanged',
  PROBE_COMPLETED: 'probeCompleted',
  NETWORK_RECOVERED: 'networkRecovered',
  NETWORK_DEGRADED: 'networkDegraded',
});

export const MAX_CLASSIFICATION_LOG_SIZE = 500;

export class E1Engine {
  constructor({
    e2Engine = null,
    localServerUrl = '',
    cloudServerUrl = null,
    prober = null,
    now = () => Date.now(),
    perfNow = () => performance.now(),
    fetchImpl,
    initialClassification = NETWORK_QUALITY.GOOD,
    initialCloudClassification = NETWORK_QUALITY.OFFLINE,
    initialEndpoint = ENDPOINTS.LOCAL,
    pingIntervalMs = 2000,
    blobIntervalMs = 10000,
  } = {}) {
    this.e2Engine = e2Engine;
    this.localServerUrl = localServerUrl;
    this.cloudServerUrl = cloudServerUrl;
    this.now = now;
    this.pingIntervalMs = pingIntervalMs;
    this.blobIntervalMs = blobIntervalMs;

    this.emitter = new E2EventEmitter();

    this.prober =
      prober ||
      new NetworkProber({
        ...(fetchImpl ? { fetchImpl } : {}),
        perfNow,
        now,
      });

    const effectiveInitialClass =
      typeof navigator !== 'undefined' && navigator.onLine === false
        ? NETWORK_QUALITY.OFFLINE
        : initialClassification;

    this.servers = {
      local: {
        id: 'local',
        url: localServerUrl,
        enabled: true,
        window: new SlidingWindow(),
        guard: new StabilityGuard({ initialClassification: effectiveInitialClass }),
        lastProbeStatus: 'idle',
      },
      cloud: {
        id: 'cloud',
        url: cloudServerUrl ?? '',
        enabled: cloudServerUrl !== null,
        window: new SlidingWindow(),
        guard: new StabilityGuard({ initialClassification: initialCloudClassification }),
        lastProbeStatus: 'idle',
      },
    };

    this.endpointSelector = new EndpointSelector({
      initialEndpoint,
    });

    this.activeEndpoint =
      effectiveInitialClass === NETWORK_QUALITY.OFFLINE ? ENDPOINTS.NONE : initialEndpoint;
    this.activeClassification =
      this.activeEndpoint === ENDPOINTS.LOCAL
        ? effectiveInitialClass
        : this.activeEndpoint === ENDPOINTS.CLOUD
          ? initialCloudClassification
          : NETWORK_QUALITY.OFFLINE;
    this.activeMode = mapQualityToSyncMode(this.activeClassification);
    this.isRecovering = false;

    this.classificationLog = [];
    this.#monitorTimer = null;
    this.#probeCount = 0;
    this.#probeInFlight = false;
    this.#listenersAttached = false;

    this.#boundOnOffline = () => {
      this.handleBrowserOfflineEvent().catch(() => {});
    };
    this.#boundOnOnline = () => {
      this.handleBrowserOnlineEvent().catch(() => {});
    };
  }

  #monitorTimer;
  #probeCount;
  #probeInFlight;
  #listenersAttached;
  #boundOnOffline;
  #boundOnOnline;

  on(event, listener) {
    return this.emitter.on(event, listener);
  }

  off(event, listener) {
    this.emitter.off(event, listener);
  }

  connectE2(e2Engine) {
    this.e2Engine = e2Engine;
  }

  async recordSample(serverId, rawSample = {}) {
    const server = this.servers[serverId];
    if (!server) {
      throw new Error(`Invalid serverId "${serverId}". Expected "local" or "cloud".`);
    }

    const previousServerClass = server.guard.currentClassification;
    const previousOverallClass = this.activeClassification;
    const previousMode = this.activeMode;
    const previousEndpoint = this.activeEndpoint;

    const windowEntry = server.window.addSample({
      reuseLastDownlink: true,
      measuredAt: this.now(),
      ...rawSample,
    });
    server.lastProbeStatus = windowEntry.ok ? 'ok' : windowEntry.timedOut ? 'timeout' : 'error';

    const threeTimeouts = server.window.hasReachedOfflineTimeoutThreshold();

    let guardState;
    if (
      !windowEntry.ok &&
      !threeTimeouts &&
      !rawSample.immediate &&
      rawSample.evaluateFailedSample !== true
    ) {
      guardState = server.guard.getState();
    } else {
      const targetClass = threeTimeouts ? NETWORK_QUALITY.OFFLINE : windowEntry.classification;
      guardState = server.guard.evaluate(targetClass, {
        immediate: threeTimeouts || Boolean(rawSample.immediate),
      });
    }

    const localSummary = this.servers.local.window.getWindowSummary();
    const cloudSummary = this.servers.cloud.window.getWindowSummary();

    const selection = this.endpointSelector.select({
      local: {
        classification: this.servers.local.guard.currentClassification,
        rttMs: localSummary.latestRttMs,
      },
      cloud: {
        classification: this.servers.cloud.enabled
          ? this.servers.cloud.guard.currentClassification
          : NETWORK_QUALITY.OFFLINE,
        rttMs: cloudSummary.latestRttMs,
      },
    });

    this.activeEndpoint = selection.endpoint;
    this.activeClassification = selection.activeClassification;
    this.activeMode = selection.activeMode;

    const recoveredFromOffline =
      previousOverallClass === NETWORK_QUALITY.OFFLINE &&
      this.activeClassification !== NETWORK_QUALITY.OFFLINE;
    const degradedToOffline =
      previousOverallClass !== NETWORK_QUALITY.OFFLINE &&
      this.activeClassification === NETWORK_QUALITY.OFFLINE;

    this.isRecovering = recoveredFromOffline;

    const logEntry = {
      serverId,
      sample: windowEntry,
      serverClassification: guardState.currentClassification,
      candidateClassification: guardState.candidateClassification,
      activeEndpoint: this.activeEndpoint,
      activeClassification: this.activeClassification,
      activeMode: this.activeMode,
      at: this.now(),
    };
    this.classificationLog.push(logEntry);
    if (this.classificationLog.length > MAX_CLASSIFICATION_LOG_SIZE) {
      this.classificationLog.shift();
    }

    if (this.e2Engine) {
      const serverReachable = guardState.currentClassification !== NETWORK_QUALITY.OFFLINE;
      await this.e2Engine.updateServerConnectivity(serverId, serverReachable);
      if (degradedToOffline) {
        await this.e2Engine.setOfflineState(true, this.now());
      } else if (recoveredFromOffline) {
        await this.e2Engine.setOfflineState(false);
      }
    }

    this.emitter.emit(E1_EVENTS.PROBE_COMPLETED, logEntry);

    if (previousServerClass !== guardState.currentClassification) {
      this.emitter.emit(E1_EVENTS.CLASSIFICATION_CHANGED, {
        serverId,
        previousClassification: previousServerClass,
        classification: guardState.currentClassification,
        mode: guardState.currentMode,
        at: this.now(),
      });
    }

    if (previousEndpoint !== this.activeEndpoint) {
      this.emitter.emit(E1_EVENTS.ENDPOINT_CHANGED, {
        previousEndpoint,
        endpoint: this.activeEndpoint,
        reason: selection.reason,
        at: this.now(),
      });
    }

    if (
      previousMode !== this.activeMode ||
      previousOverallClass !== this.activeClassification ||
      previousEndpoint !== this.activeEndpoint
    ) {
      const activeSummary = this.activeEndpoint === ENDPOINTS.CLOUD ? cloudSummary : localSummary;
      this.emitter.emit(E1_EVENTS.SYNC_MODE_CHANGED, {
        state: this.activeClassification,
        mode: this.activeMode,
        endpoint: this.activeEndpoint,
        rttMs: activeSummary.latestRttMs,
        downMbps: activeSummary.latestDownlinkMbps,
        at: this.now(),
      });
    }

    if (recoveredFromOffline) {
      this.emitter.emit(E1_EVENTS.NETWORK_RECOVERED, {
        endpoint: this.activeEndpoint,
        classification: this.activeClassification,
        mode: this.activeMode,
        at: this.now(),
      });
    } else if (degradedToOffline) {
      this.emitter.emit(E1_EVENTS.NETWORK_DEGRADED, {
        endpoint: this.activeEndpoint,
        classification: this.activeClassification,
        mode: this.activeMode,
        at: this.now(),
      });
    }

    return this.getStatus();
  }

  async probeServer(serverId = 'local', { measureDownlink = true } = {}) {
    const server = this.servers[serverId];
    if (!server) {
      throw new Error(`Invalid serverId "${serverId}". Expected "local" or "cloud".`);
    }

    const probeResult = await this.prober.probeServer(server.url, { measureDownlink });
    return this.recordSample(serverId, {
      ok: probeResult.ok,
      timedOut: probeResult.timedOut,
      rttMs: probeResult.rttMs,
      downlinkMbps: probeResult.downlinkMbps,
      measuredAt: probeResult.measuredAt,
      error: probeResult.error,
    });
  }

  async handleBrowserOfflineEvent() {
    for (const serverId of ['local', 'cloud']) {
      if (this.servers[serverId].enabled) {
        await this.recordSample(serverId, {
          ok: false,
          timedOut: true,
          rttMs: null,
          downlinkMbps: null,
          immediate: true,
        });
      }
    }
    return this.getStatus();
  }

  async handleBrowserOnlineEvent() {
    await this.runProbeCycle({ measureDownlink: true, force: true });
    await this.runProbeCycle({ measureDownlink: false, force: true });
    return this.getStatus();
  }

  async runProbeCycle({ measureDownlink = true, force = false } = {}) {
    if (this.#probeInFlight && !force) return this.getStatus();
    if (typeof navigator !== 'undefined' && navigator.onLine === false) {
      return this.handleBrowserOfflineEvent();
    }

    this.#probeInFlight = true;
    try {
      const wasOffline = this.activeClassification === NETWORK_QUALITY.OFFLINE;
      await this.probeServer('local', { measureDownlink }).catch(() => {});
      if (this.servers.cloud.enabled && this.servers.cloud.url) {
        await this.probeServer('cloud', { measureDownlink }).catch(() => {});
      }

      if (
        wasOffline &&
        this.activeClassification === NETWORK_QUALITY.OFFLINE &&
        this.servers.local.guard.candidateClassification !== null &&
        this.servers.local.guard.candidateClassification !== NETWORK_QUALITY.OFFLINE
      ) {
        await this.probeServer('local', { measureDownlink: false }).catch(() => {});
      }

      return this.getStatus();
    } finally {
      this.#probeInFlight = false;
    }
  }

  prepareAdaptiveSync({ rgaEngine, targetVersionVector = {} } = {}) {
    if (!rgaEngine || typeof rgaEngine.generateDeltaForVersionVector !== 'function') {
      throw new Error('prepareAdaptiveSync requires an E3 RgaEngine instance.');
    }

    if (this.activeMode === SYNC_MODES.QUEUE || this.activeEndpoint === ENDPOINTS.NONE) {
      return {
        shouldTransmit: false,
        mode: SYNC_MODES.QUEUE,
        modeLabel: SYNC_MODE_LABELS[SYNC_MODES.QUEUE],
        endpoint: ENDPOINTS.NONE,
        classification: NETWORK_QUALITY.OFFLINE,
        delta: null,
      };
    }

    const delta = rgaEngine.generateDeltaForVersionVector(targetVersionVector);
    return {
      shouldTransmit: delta.opCount > 0,
      mode: this.activeMode,
      modeLabel: SYNC_MODE_LABELS[this.activeMode],
      endpoint: this.activeEndpoint,
      classification: this.activeClassification,
      batchWindowMs: this.activeMode === SYNC_MODES.DELTA ? 1000 : 0,
      delta,
    };
  }

  getStatus() {
    const activeServerKey = this.activeEndpoint === ENDPOINTS.CLOUD ? 'cloud' : 'local';
    const activeServer = this.servers[activeServerKey];
    const windowSummary = activeServer.window.getWindowSummary();
    const guardState = activeServer.guard.getState();

    const hasMeasuredSample =
      windowSummary.lastSuccessfulAt !== null || activeServer.window.size > 0;

    return {
      status: QUALITY_LABELS[this.activeClassification] || 'Offline',
      displayStatus:
        this.activeClassification === NETWORK_QUALITY.OFFLINE
          ? 'Offline'
          : hasMeasuredSample
            ? QUALITY_LABELS[this.activeClassification] || 'Good'
            : 'Measuring…',
      hasMeasuredSample,
      classification: this.activeClassification,
      mode: this.activeMode,
      modeLabel: SYNC_MODE_LABELS[this.activeMode] || 'Local Queue Only',
      candidateClassification: guardState.candidateClassification,
      candidateMode: guardState.candidateMode,
      candidateModeLabel: guardState.candidateMode
        ? SYNC_MODE_LABELS[guardState.candidateMode]
        : null,
      endpoint: this.activeEndpoint,
      endpointReason: this.endpointSelector.lastReason,
      rttMs: windowSummary.latestRttMs,
      downlinkMbps: windowSummary.latestDownlinkMbps,
      averageRttMs: windowSummary.averageRttMs,
      medianRttMs: windowSummary.medianRttMs,
      probeStatus: activeServer.lastProbeStatus,
      lastMeasurementAt: windowSummary.lastSuccessfulAt,
      isRecovering: this.isRecovering,
      servers: {
        local: {
          classification: this.servers.local.guard.currentClassification,
          candidateClassification: this.servers.local.guard.candidateClassification,
          mode: mapQualityToSyncMode(this.servers.local.guard.currentClassification),
          probeStatus: this.servers.local.lastProbeStatus,
          window: this.servers.local.window.getWindowSummary(),
          samples: this.servers.local.window.getSamples(),
        },
        cloud: {
          enabled: this.servers.cloud.enabled,
          classification: this.servers.cloud.guard.currentClassification,
          candidateClassification: this.servers.cloud.guard.candidateClassification,
          mode: mapQualityToSyncMode(this.servers.cloud.guard.currentClassification),
          probeStatus: this.servers.cloud.lastProbeStatus,
          window: this.servers.cloud.window.getWindowSummary(),
          samples: this.servers.cloud.window.getSamples(),
        },
      },
    };
  }

  startMonitoring({ intervalMs = this.pingIntervalMs, immediate = true } = {}) {
    if (this.#monitorTimer) return;

    if (!this.#listenersAttached && typeof window !== 'undefined' && window.addEventListener) {
      window.addEventListener('offline', this.#boundOnOffline);
      window.addEventListener('online', this.#boundOnOnline);
      this.#listenersAttached = true;
    }

    if (immediate) {
      (async () => {
        await this.runProbeCycle({ measureDownlink: true, force: true }).catch(() => {});
        if (this.#monitorTimer) {
          await this.runProbeCycle({ measureDownlink: false, force: true }).catch(() => {});
        }
      })();
    }

    const effectiveInterval = Math.min(intervalMs, 1000);
    this.#monitorTimer = setInterval(async () => {
      this.#probeCount += 1;
      const measureDownlink = this.#probeCount === 1 || this.#probeCount % 5 === 0;
      await this.runProbeCycle({ measureDownlink }).catch(() => {});
    }, effectiveInterval);
  }

  stopMonitoring() {
    if (this.#monitorTimer) {
      clearInterval(this.#monitorTimer);
      this.#monitorTimer = null;
    }
    if (this.#listenersAttached && typeof window !== 'undefined' && window.removeEventListener) {
      window.removeEventListener('offline', this.#boundOnOffline);
      window.removeEventListener('online', this.#boundOnOnline);
      this.#listenersAttached = false;
    }
  }
}
