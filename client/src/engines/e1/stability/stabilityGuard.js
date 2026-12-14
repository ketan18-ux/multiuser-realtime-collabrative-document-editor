import {
  NETWORK_THRESHOLDS,
  NETWORK_QUALITY,
  mapQualityToSyncMode,
} from '../classifier/networkClassifier.js';

/**
 * Two-Sample Stability Guard (Hysteresis Filter).
 *
 * Prevents rapid mode oscillation when network measurements fluctuate near
 * classification thresholds (e.g. RTT oscillating around 200ms).
 *
 * Rules:
 *  - Requires `requiredConsecutive` (default 2) consecutive agreeing samples of a new
 *    classification before transitioning `currentClassification` to that new classification.
 *  - Exception (Immediate Offline Rule): 3 consecutive probe timeouts or an explicit
 *    browser `offline` event (`{ immediate: true }`) transitions to `'offline'` immediately.
 *  - Exposes both `currentClassification` (committed) and `candidateClassification` (pending).
 */
export class StabilityGuard {
  constructor({
    initialClassification = NETWORK_QUALITY.GOOD,
    requiredConsecutive = NETWORK_THRESHOLDS.STABILITY_GUARD_SAMPLES,
  } = {}) {
    this.currentClassification = initialClassification;
    this.requiredConsecutive = requiredConsecutive;
    this.candidateClassification = null;
    this.consecutiveCandidateCount = 0;
  }

  /**
   * Processes a new sample classification and returns the stability guard state.
   *
   * @param {string} sampleClassification - 'good' | 'low' | 'offline'
   * @param {object} [options]
   * @param {boolean} [options.immediate=false] - True when 3 consecutive timeouts or browser offline event occurred
   */
  evaluate(sampleClassification, { immediate = false } = {}) {
    const previousClassification = this.currentClassification;

    if (immediate) {
      this.currentClassification = sampleClassification;
      this.candidateClassification = null;
      this.consecutiveCandidateCount = 0;
      return this.#buildState(previousClassification !== this.currentClassification, previousClassification);
    }

    // Sample agrees with current committed classification -> reset any pending candidate
    if (sampleClassification === this.currentClassification) {
      this.candidateClassification = null;
      this.consecutiveCandidateCount = 0;
      return this.#buildState(false, previousClassification);
    }

    // Sample differs from current committed classification -> update candidate streak.
    // Note: when currently OFFLINE, any two consecutive non-offline samples (even if one
    // is 'good' and the next is 'low') confirm that connectivity is restored and transition
    // out of OFFLINE to the latest online classification.
    const bothConfirmOnlineFromOffline =
      this.currentClassification === NETWORK_QUALITY.OFFLINE &&
      sampleClassification !== NETWORK_QUALITY.OFFLINE &&
      this.candidateClassification !== null &&
      this.candidateClassification !== NETWORK_QUALITY.OFFLINE;

    if (sampleClassification === this.candidateClassification || bothConfirmOnlineFromOffline) {
      this.candidateClassification = sampleClassification;
      this.consecutiveCandidateCount += 1;
    } else {
      this.candidateClassification = sampleClassification;
      this.consecutiveCandidateCount = 1;
    }

    if (this.consecutiveCandidateCount >= this.requiredConsecutive) {
      this.currentClassification = sampleClassification;
      this.candidateClassification = null;
      this.consecutiveCandidateCount = 0;
      return this.#buildState(true, previousClassification);
    }

    return this.#buildState(false, previousClassification);
  }

  getState() {
    return this.#buildState(false, this.currentClassification);
  }

  reset(classification = NETWORK_QUALITY.GOOD) {
    this.currentClassification = classification;
    this.candidateClassification = null;
    this.consecutiveCandidateCount = 0;
  }

  #buildState(changed, previousClassification) {
    return {
      changed,
      previousClassification,
      currentClassification: this.currentClassification,
      currentMode: mapQualityToSyncMode(this.currentClassification),
      candidateClassification: this.candidateClassification,
      candidateMode: this.candidateClassification
        ? mapQualityToSyncMode(this.candidateClassification)
        : null,
      consecutiveCandidateCount: this.consecutiveCandidateCount,
    };
  }
}
