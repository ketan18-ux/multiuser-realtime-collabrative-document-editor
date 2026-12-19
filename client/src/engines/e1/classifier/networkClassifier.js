/**
 * E1 Network Classification & Synchronization Mode constants and pure functions.
 *
 * Implements the exact thresholds from the Sprint 1 specification:
 *  - GOOD:    RTT <= 200 ms AND Downlink >= 1.0 Mbps -> FULL REAL-TIME SYNC ('full')
 *  - LOW:     (200 ms < RTT <= 2000 ms) OR (0.1 Mbps <= Downlink < 1.0 Mbps) -> DELTA SYNC ('delta')
 *  - OFFLINE: RTT > 2000 ms OR Downlink < 0.1 Mbps OR 3 consecutive 5s probe timeouts -> LOCAL QUEUE ONLY ('queue')
 */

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

/**
 * Maps a network classification ('good' | 'low' | 'offline') to its adaptive synchronization mode.
 */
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

/**
 * Pure classification function for a single (rttMs, downlinkMbps) pair.
 *
 * Precedence rules:
 *  1. If `timedOut` or `failed` is true -> 'offline' (for sample-level failure).
 *  2. If `rttMs` is missing, NaN, or <= 0 -> safe fallback 'low' (or 'offline' if failed).
 *  3. If `rttMs > 2000` -> 'offline'.
 *  4. If `downlinkMbps` is missing / null / undefined / NaN:
 *     - Do NOT fabricate throughput or assume Good connectivity.
 *     - If `rttMs <= 2000`, classify as 'low' (safe mode: Delta Sync).
 *  5. If `downlinkMbps < 0.1` -> 'offline'.
 *  6. If `rttMs > 200` OR `downlinkMbps < 1.0` -> 'low'.
 *  7. Otherwise (`rttMs <= 200` AND `downlinkMbps >= 1.0`) -> 'good'.
 */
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
    // Missing or invalid throughput measurement: never assume Good connectivity; use safe Low/Delta mode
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
