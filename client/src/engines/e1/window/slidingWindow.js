import {
  NETWORK_THRESHOLDS,
  NETWORK_QUALITY,
  classifySample,
} from '../classifier/networkClassifier.js';

export class SlidingWindow {
  constructor({ maxSize = NETWORK_THRESHOLDS.SLIDING_WINDOW_SIZE } = {}) {
    if (!Number.isInteger(maxSize) || maxSize < 1) {
      throw new Error('SlidingWindow maxSize must be a positive integer.');
    }
    this.maxSize = maxSize;

    this.samples = [];
    this.consecutiveFailures = 0;
    this.lastKnownDownlinkMbps = null;
    this.lastSuccessfulAt = null;
  }

  addSample(rawSample = {}) {
    const timedOut = Boolean(rawSample.timedOut);
    const hasValidRtt =
      typeof rawSample.rttMs === 'number' &&
      Number.isFinite(rawSample.rttMs) &&
      rawSample.rttMs >= 0;
    const ok =
      rawSample.ok !== undefined
        ? Boolean(rawSample.ok) && !timedOut && hasValidRtt
        : !timedOut && hasValidRtt;

    const hasExplicitDownlink =
      typeof rawSample.downlinkMbps === 'number' &&
      Number.isFinite(rawSample.downlinkMbps) &&
      rawSample.downlinkMbps >= 0;

    if (ok && hasExplicitDownlink) {
      this.lastKnownDownlinkMbps = rawSample.downlinkMbps;
    }

    const effectiveDownlinkMbps = hasExplicitDownlink
      ? rawSample.downlinkMbps
      : ok && rawSample.reuseLastDownlink && this.lastKnownDownlinkMbps !== null
        ? this.lastKnownDownlinkMbps
        : null;

    if (ok) {
      this.consecutiveFailures = 0;
      this.lastSuccessfulAt = rawSample.measuredAt ?? Date.now();
    } else {
      this.consecutiveFailures += 1;
    }

    const sampleClassification = classifySample(rawSample.rttMs, effectiveDownlinkMbps, {
      timedOut,
      failed: !ok,
    });

    const entry = {
      ok,
      timedOut,
      rttMs: hasValidRtt ? rawSample.rttMs : null,
      downlinkMbps: hasExplicitDownlink ? rawSample.downlinkMbps : null,
      effectiveDownlinkMbps,
      throughputSource: hasExplicitDownlink
        ? 'measured'
        : effectiveDownlinkMbps !== null
          ? 'cached_measured'
          : 'unavailable',
      classification: sampleClassification,
      measuredAt: rawSample.measuredAt ?? Date.now(),
      error: rawSample.error ?? null,
    };

    this.samples.push(entry);
    while (this.samples.length > this.maxSize) {
      this.samples.shift();
    }

    return entry;
  }

  hasReachedOfflineTimeoutThreshold() {
    return this.consecutiveFailures >= NETWORK_THRESHOLDS.CONSECUTIVE_TIMEOUTS_FOR_OFFLINE;
  }

  getSamples() {
    return [...this.samples];
  }

  get size() {
    return this.samples.length;
  }

  getWindowSummary() {
    const validRtts = this.samples
      .filter((s) => s.ok && typeof s.rttMs === 'number')
      .map((s) => s.rttMs);
    const validDownlinks = this.samples
      .filter((s) => s.ok && typeof s.effectiveDownlinkMbps === 'number')
      .map((s) => s.effectiveDownlinkMbps);

    const averageRttMs =
      validRtts.length > 0
        ? Number((validRtts.reduce((a, b) => a + b, 0) / validRtts.length).toFixed(2))
        : null;

    const sortedRtts = [...validRtts].sort((a, b) => a - b);
    const medianRttMs =
      sortedRtts.length > 0 ? sortedRtts[Math.floor(sortedRtts.length / 2)] : null;

    const averageDownlinkMbps =
      validDownlinks.length > 0
        ? Number((validDownlinks.reduce((a, b) => a + b, 0) / validDownlinks.length).toFixed(4))
        : null;

    const latest = this.samples[this.samples.length - 1] ?? null;

    let windowClassification = NETWORK_QUALITY.OFFLINE;
    if (this.hasReachedOfflineTimeoutThreshold()) {
      windowClassification = NETWORK_QUALITY.OFFLINE;
    } else if (latest) {
      windowClassification = latest.classification;
    }

    return {
      sampleCount: this.samples.length,
      consecutiveFailures: this.consecutiveFailures,
      latestRttMs: latest?.rttMs ?? null,
      latestDownlinkMbps: latest?.effectiveDownlinkMbps ?? null,
      averageRttMs,
      medianRttMs,
      averageDownlinkMbps,
      windowClassification,
      lastSuccessfulAt: this.lastSuccessfulAt,
    };
  }

  clear() {
    this.samples = [];
    this.consecutiveFailures = 0;
    this.lastKnownDownlinkMbps = null;
    this.lastSuccessfulAt = null;
  }
}
