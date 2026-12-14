import {
  NETWORK_QUALITY,
  NETWORK_THRESHOLDS,
  QUALITY_RANKS,
  mapQualityToSyncMode,
} from '../classifier/networkClassifier.js';

export const ENDPOINTS = Object.freeze({
  LOCAL: 'local',
  CLOUD: 'cloud',
  NONE: 'none',
});

/**
 * Hybrid Server Endpoint Selector (`local` vs `cloud` vs `none`).
 *
 * Rules (Sprint 1 Specification Section 3.3 & Section 10):
 *  1. A server is usable if its classification !== 'offline' (rank > 0).
 *  2. Prefer `local` when usable and its quality rank is not worse than `cloud`
 *     (`rank(local) >= rank(cloud)`).
 *  3. When both servers share the same usable rank (`rank(local) === rank(cloud)`):
 *     - Prefer `local` unless `local`'s measured RTT is significantly worse than `cloud`
 *       while currently already connected to `cloud`.
 *  4. Failover & Hysteresis:
 *     - Switch `local -> cloud` immediately as soon as `local` becomes `offline` while `cloud` is usable.
 *     - Switch `cloud -> local` only after `local` is usable and not worse than `cloud`
 *       for `requiredRecoverySamples` (default 2) consecutive evaluations, preventing rapid flapping.
 *  5. If neither `local` nor `cloud` is usable, select `none` (`mode = 'queue'`).
 */
export class EndpointSelector {
  constructor({
    initialEndpoint = ENDPOINTS.LOCAL,
    requiredRecoverySamples = NETWORK_THRESHOLDS.STABILITY_GUARD_SAMPLES,
  } = {}) {
    this.currentEndpoint = initialEndpoint;
    this.requiredRecoverySamples = requiredRecoverySamples;
    this.localRecoveryStreak = 0;
    this.lastReason = 'initial_default';
  }

  /**
   * Evaluates current `local` and `cloud` states and selects the active endpoint.
   *
   * @param {object} params
   * @param {{ classification: string, rttMs?: number | null }} params.local
   * @param {{ classification: string, rttMs?: number | null }} params.cloud
   */
  select({ local = {}, cloud = {} } = {}) {
    const previousEndpoint = this.currentEndpoint;
    const localClass = local.classification || NETWORK_QUALITY.OFFLINE;
    const cloudClass = cloud.classification || NETWORK_QUALITY.OFFLINE;

    const localRank = QUALITY_RANKS[localClass] ?? 0;
    const cloudRank = QUALITY_RANKS[cloudClass] ?? 0;

    const localUsable = localRank > 0;
    const cloudUsable = cloudRank > 0;

    let selected = this.currentEndpoint;
    let reason = '';

    // Case 1: Both endpoints are offline
    if (!localUsable && !cloudUsable) {
      this.localRecoveryStreak = 0;
      selected = ENDPOINTS.NONE;
      reason = 'Both local and cloud servers are offline.';
    }
    // Case 2: Only local is usable
    else if (localUsable && !cloudUsable) {
      if (this.currentEndpoint === ENDPOINTS.CLOUD) {
        // Cloud went down while local is usable -> immediate failover to local
        this.localRecoveryStreak = 0;
        selected = ENDPOINTS.LOCAL;
        reason = 'Cloud server is offline; failed over to local server.';
      } else {
        this.localRecoveryStreak = 0;
        selected = ENDPOINTS.LOCAL;
        reason = 'Local server is available; cloud server is offline.';
      }
    }
    // Case 3: Only cloud is usable (local is offline) -> immediate fallback to cloud
    else if (!localUsable && cloudUsable) {
      this.localRecoveryStreak = 0;
      selected = ENDPOINTS.CLOUD;
      reason = 'Local server is unavailable; fell back to cloud server.';
    }
    // Case 4: Both local and cloud are usable
    else {
      const localRtt = typeof local.rttMs === 'number' && Number.isFinite(local.rttMs) ? local.rttMs : null;
      const cloudRtt = typeof cloud.rttMs === 'number' && Number.isFinite(cloud.rttMs) ? cloud.rttMs : null;

      // Is local not worse than cloud?
      // Local must have rank >= cloudRank; if ranks are equal and both RTTs are measured,
      // check whether cloud has a strictly much better RTT when local is degraded.
      const localRankNotWorse = localRank >= cloudRank;
      const localRttMuchWorse =
        localRank === cloudRank &&
        localRtt !== null &&
        cloudRtt !== null &&
        localRtt > cloudRtt * 2 &&
        localRtt - cloudRtt > 50;

      const localPreferredNow = localRankNotWorse && !localRttMuchWorse;

      if (this.currentEndpoint === ENDPOINTS.CLOUD) {
        // Currently on cloud: require 2 consecutive evaluations where local is not worse than cloud
        if (localPreferredNow) {
          this.localRecoveryStreak += 1;
          if (this.localRecoveryStreak >= this.requiredRecoverySamples) {
            selected = ENDPOINTS.LOCAL;
            this.localRecoveryStreak = 0;
            reason = `Local server quality (${localClass}) met preference threshold for ${this.requiredRecoverySamples} consecutive checks.`;
          } else {
            selected = ENDPOINTS.CLOUD;
            reason = `Staying on cloud until local server confirms stability (${this.localRecoveryStreak}/${this.requiredRecoverySamples}).`;
          }
        } else {
          this.localRecoveryStreak = 0;
          selected = ENDPOINTS.CLOUD;
          reason =
            cloudRank > localRank
              ? `Cloud server has higher network quality (${cloudClass} vs ${localClass}).`
              : `Cloud server has significantly lower RTT (${cloudRtt}ms vs ${localRtt}ms).`;
        }
      } else {
        // Currently on local (or none): keep local if it is not worse than cloud
        this.localRecoveryStreak = 0;
        if (localPreferredNow) {
          selected = ENDPOINTS.LOCAL;
          reason = `Local server preferred (${localClass} >= ${cloudClass}).`;
        } else {
          selected = ENDPOINTS.CLOUD;
          reason =
            cloudRank > localRank
              ? `Switched to cloud server due to superior quality (${cloudClass} vs ${localClass}).`
              : `Switched to cloud server due to significantly lower RTT (${cloudRtt}ms vs ${localRtt}ms).`;
        }
      }
    }

    this.currentEndpoint = selected;
    this.lastReason = reason;

    const activeClassification =
      selected === ENDPOINTS.LOCAL
        ? localClass
        : selected === ENDPOINTS.CLOUD
          ? cloudClass
          : NETWORK_QUALITY.OFFLINE;

    return {
      changed: previousEndpoint !== selected,
      previousEndpoint,
      endpoint: selected,
      reason,
      activeClassification,
      activeMode: mapQualityToSyncMode(activeClassification),
      localRecoveryStreak: this.localRecoveryStreak,
    };
  }
}
