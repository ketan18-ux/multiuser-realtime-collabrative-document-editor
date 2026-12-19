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

    if (!localUsable && !cloudUsable) {
      this.localRecoveryStreak = 0;
      selected = ENDPOINTS.NONE;
      reason = 'Both local and cloud servers are offline.';
    } else if (localUsable && !cloudUsable) {
      if (this.currentEndpoint === ENDPOINTS.CLOUD) {
        this.localRecoveryStreak = 0;
        selected = ENDPOINTS.LOCAL;
        reason = 'Cloud server is offline; failed over to local server.';
      } else {
        this.localRecoveryStreak = 0;
        selected = ENDPOINTS.LOCAL;
        reason = 'Local server is available; cloud server is offline.';
      }
    } else if (!localUsable && cloudUsable) {
      this.localRecoveryStreak = 0;
      selected = ENDPOINTS.CLOUD;
      reason = 'Local server is unavailable; fell back to cloud server.';
    } else {
      const localRtt =
        typeof local.rttMs === 'number' && Number.isFinite(local.rttMs) ? local.rttMs : null;
      const cloudRtt =
        typeof cloud.rttMs === 'number' && Number.isFinite(cloud.rttMs) ? cloud.rttMs : null;

      const localRankNotWorse = localRank >= cloudRank;
      const localRttMuchWorse =
        localRank === cloudRank &&
        localRtt !== null &&
        cloudRtt !== null &&
        localRtt > cloudRtt * 2 &&
        localRtt - cloudRtt > 50;

      const localPreferredNow = localRankNotWorse && !localRttMuchWorse;

      if (this.currentEndpoint === ENDPOINTS.CLOUD) {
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
