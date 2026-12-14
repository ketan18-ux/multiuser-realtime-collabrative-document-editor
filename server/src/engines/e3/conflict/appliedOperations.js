import { opKey } from '../rga/rgaNode.js';

/**
 * Tracks all operation IDs (`"site:seq"`) that have already been applied to a replica.
 * Guarantees idempotency when the same operation or delta batch is delivered multiple times.
 */
export class AppliedOperations {
  constructor(initialKeys = []) {
    this.appliedSet = new Set(initialKeys);
    this.duplicateCount = 0;
  }

  has(id) {
    return this.appliedSet.has(opKey(id));
  }

  hasKey(key) {
    return this.appliedSet.has(key);
  }

  markApplied(id) {
    const key = opKey(id);
    if (this.appliedSet.has(key)) {
      this.duplicateCount += 1;
      return false;
    }
    this.appliedSet.add(key);
    return true;
  }

  recordDuplicate() {
    this.duplicateCount += 1;
  }

  get size() {
    return this.appliedSet.size;
  }

  toArray() {
    return Array.from(this.appliedSet);
  }

  clear() {
    this.appliedSet.clear();
    this.duplicateCount = 0;
  }
}
