export const NETWORK_THRESHOLDS = Object.freeze({
  GOOD_MAX_RTT_MS: 200,
  LOW_MAX_RTT_MS: 2000,
  GOOD_MIN_DOWNLINK_MBPS: 1.0,
  LOW_MIN_DOWNLINK_MBPS: 0.1,
  PROBE_TIMEOUT_MS: 5000,
  CONSECUTIVE_TIMEOUTS_FOR_OFFLINE: 3,
  SLIDING_WINDOW_SIZE: 3,
  STABILITY_GUARD_SAMPLES: 2,
});

export const NETWORK_QUALITY = Object.freeze({
  GOOD: 'good',
  LOW: 'low',
  OFFLINE: 'offline',
});

export const QUALITY_LABELS = Object.freeze({
  [NETWORK_QUALITY.GOOD]: 'Good',
  [NETWORK_QUALITY.LOW]: 'Low',
  [NETWORK_QUALITY.OFFLINE]: 'Offline',
});

export const QUALITY_RANKS = Object.freeze({
  [NETWORK_QUALITY.GOOD]: 2,
  [NETWORK_QUALITY.LOW]: 1,
  [NETWORK_QUALITY.OFFLINE]: 0,
});

export const SYNC_MODES = Object.freeze({
  FULL: 'full',
  DELTA: 'delta',
  QUEUE: 'queue',
});

export const SYNC_MODE_LABELS = Object.freeze({
  [SYNC_MODES.FULL]: 'Full Real-Time',
  [SYNC_MODES.DELTA]: 'Delta',
  [SYNC_MODES.QUEUE]: 'Local Queue Only',
});

export function mapQualityToSyncMode(quality) {
  switch (quality) {
    case NETWORK_QUALITY.GOOD:
      return SYNC_MODES.FULL;
    case NETWORK_QUALITY.LOW:
      return SYNC_MODES.DELTA;
    case NETWORK_QUALITY.OFFLINE:
    default:
      return SYNC_MODES.QUEUE;
  }
}

export function classifySample(rttMs, downlinkMbps, { timedOut = false, failed = false } = {}) {
  if (timedOut || failed) {
    return NETWORK_QUALITY.OFFLINE;
  }

  if (typeof rttMs !== 'number' || !Number.isFinite(rttMs) || rttMs < 0) {
    return NETWORK_QUALITY.LOW;
  }

  if (rttMs > NETWORK_THRESHOLDS.LOW_MAX_RTT_MS) {
    return NETWORK_QUALITY.OFFLINE;
  }

  const hasValidDownlink =
    typeof downlinkMbps === 'number' && Number.isFinite(downlinkMbps) && downlinkMbps >= 0;

  if (!hasValidDownlink) {
    return NETWORK_QUALITY.LOW;
  }

  if (downlinkMbps < NETWORK_THRESHOLDS.LOW_MIN_DOWNLINK_MBPS) {
    return NETWORK_QUALITY.OFFLINE;
  }

  if (
    rttMs > NETWORK_THRESHOLDS.GOOD_MAX_RTT_MS ||
    downlinkMbps < NETWORK_THRESHOLDS.GOOD_MIN_DOWNLINK_MBPS
  ) {
    return NETWORK_QUALITY.LOW;
  }

  return NETWORK_QUALITY.GOOD;
}
