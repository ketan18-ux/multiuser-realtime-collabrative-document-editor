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

/**
 * E1 — Network-Aware Adaptive Sync Engine.
 *
 * Responsibilities:
 *  - Measures RTT and downlink throughput per server (`local` and `cloud`).
 *  - Maintains a 3-sample sliding window per server.
 *  - Classifies connectivity (`good` | `low` | `offline`) with a 2-sample stability guard.
 *  - Selects the optimal server endpoint (`local` | `cloud` | `none`) with failover hysteresis.
 *  - Determines the adaptive synchronization mode (`full` | `delta` | `queue`).
 *  - Integrates with E2 (updating server connectivity, offline state, and pending queue availability)
 *    and E3 (using E3 delta generation interfaces in Delta / Full modes).
 */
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

    /** Bounded ring buffer (max 500 entries) of classification decisions. */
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

  /**
   * Attaches or replaces the E2 engine instance for automatic connectivity notifications.
   */
  connectE2(e2Engine) {
    this.e2Engine = e2Engine;
  }

  /**
   * Records a measurement sample for `serverId` (`'local'` or `'cloud'`), updates the
   * 3-sample sliding window, applies the 2-sample stability guard, runs endpoint selection,
   * and synchronizes connectivity state with E2.
   */
  async recordSample(serverId, rawSample = {}) {
    const server = this.servers[serverId];
    if (!server) {
      throw new Error(`Invalid serverId "${serverId}". Expected "local" or "cloud".`);
    }

    const previousServerClass = server.guard.currentClassification;
    const previousOverallClass = this.activeClassification;
    const previousMode = this.activeMode;
    const previousEndpoint = this.activeEndpoint;

    // 1. Add sample to the server's 3-sample sliding window
    const windowEntry = server.window.addSample({
      reuseLastDownlink: true,
      measuredAt: this.now(),
      ...rawSample,
    });
    server.lastProbeStatus = windowEntry.ok
      ? 'ok'
      : windowEntry.timedOut
        ? 'timeout'
        : 'error';

    // 2. Determine whether 3 consecutive timeouts occurred (immediate offline rule)
    const threeTimeouts = server.window.hasReachedOfflineTimeoutThreshold();

    // If a single probe failed (< 3 consecutive timeouts), do not feed a spurious offline sample
    // into the 2-sample stability guard unless rawSample explicitly requests sample evaluation.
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

    // 3. Re-evaluate hybrid endpoint selection across local and cloud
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

    // 4. Detect recovery / degradation transitions
    const recoveredFromOffline =
      previousOverallClass === NETWORK_QUALITY.OFFLINE &&
      this.activeClassification !== NETWORK_QUALITY.OFFLINE;
    const degradedToOffline =
      previousOverallClass !== NETWORK_QUALITY.OFFLINE &&
      this.activeClassification === NETWORK_QUALITY.OFFLINE;

    this.isRecovering = recoveredFromOffline;

    // 5. Append to bounded classification ring buffer (max 500)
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

    // 6. Notify E2 of server reachability and offline/recovery transitions
    if (this.e2Engine) {
      const serverReachable = guardState.currentClassification !== NETWORK_QUALITY.OFFLINE;
      await this.e2Engine.updateServerConnectivity(serverId, serverReachable);
      if (degradedToOffline) {
        await this.e2Engine.setOfflineState(true, this.now());
      } else if (recoveredFromOffline) {
        await this.e2Engine.setOfflineState(false);
      }
    }

    // 7. Emit events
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
      const activeSummary =
        this.activeEndpoint === ENDPOINTS.CLOUD ? cloudSummary : localSummary;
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

  /**
   * Probes `serverId` (`'local'` or `'cloud'`) using `NetworkProber` and feeds the
   * measured RTT and downlink throughput into `recordSample`.
   */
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

  /**
   * Handles browser `offline` / `online` events.
   * - Browser `offline` transitions active state to Offline immediately and notifies E2.
   * - Browser `online` does NOT blindly assume Good connectivity; it triggers a probe
   *   when prober is active.
   */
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

  /**
   * Handles browser `online` event: triggers two sequential verification probes so the
   * 2-sample stability guard confirms actual server reachability within < 1 second.
   */
  async handleBrowserOnlineEvent() {
    await this.runProbeCycle({ measureDownlink: true, force: true });
    await this.runProbeCycle({ measureDownlink: false, force: true });
    return this.getStatus();
  }

  /**
   * Runs one complete probe cycle across enabled server endpoints.
   */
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

      // If we were offline and the probe just succeeded (became a candidate for online),
      // immediately run a fast confirmation ping so the 2-sample stability guard
      // transitions to Online within < 2 seconds instead of waiting for the next interval!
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

  /**
   * E1 <-> E3 Adaptive Payload Preparation Interface.
   *
   * Uses E1's active synchronization mode and E3's existing delta interfaces without
   * duplicating any CRDT or delta-encoding logic:
   *  - `'queue'` (Offline): suppresses network transmission (`shouldTransmit: false`);
   *    operations remain safely stored in E2's IndexedDB queue.
   *  - `'delta'` (Low connectivity): calls E3's `rgaEngine.generateDeltaForVersionVector(targetVV)`
   *    to transmit only minimal RGA operations.
   *  - `'full'` (Good connectivity): uses E3's operation delta for incremental edits and
   *    allows immediate real-time transmission.
   */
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

  /**
   * Returns the complete network status snapshot for UI components and other engines.
   */
  getStatus() {
    const activeServerKey =
      this.activeEndpoint === ENDPOINTS.CLOUD ? 'cloud' : 'local';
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

  /**
   * Starts periodic background probing and attaches browser online/offline listeners.
   * Prevents duplicate intervals if already monitoring.
   */
  startMonitoring({ intervalMs = this.pingIntervalMs, immediate = true } = {}) {
    if (this.#monitorTimer) return;

    if (!this.#listenersAttached && typeof window !== 'undefined' && window.addEventListener) {
      window.addEventListener('offline', this.#boundOnOffline);
      window.addEventListener('online', this.#boundOnOnline);
      this.#listenersAttached = true;
    }

    if (immediate) {
      // Run an immediate startup probe (plus a second confirmation probe) so the UI
      // and 2-sample stability guard have real measurements immediately.
      (async () => {
        await this.runProbeCycle({ measureDownlink: true, force: true }).catch(() => {});
        if (this.#monitorTimer) {
          await this.runProbeCycle({ measureDownlink: false, force: true }).catch(() => {});
        }
      })();
    }

    // Use a fast 1000ms probe interval so offline -> online recovery always occurs within 2s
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
