import {
  NETWORK_THRESHOLDS,
  NETWORK_QUALITY,
  mapQualityToSyncMode,
} from '../classifier/networkClassifier.js';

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

  evaluate(sampleClassification, { immediate = false } = {}) {
    const previousClassification = this.currentClassification;

    if (immediate) {
      this.currentClassification = sampleClassification;
      this.candidateClassification = null;
      this.consecutiveCandidateCount = 0;
      return this.#buildState(
        previousClassification !== this.currentClassification,
        previousClassification,
      );
    }

    if (sampleClassification === this.currentClassification) {
      this.candidateClassification = null;
      this.consecutiveCandidateCount = 0;
      return this.#buildState(false, previousClassification);
    }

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
