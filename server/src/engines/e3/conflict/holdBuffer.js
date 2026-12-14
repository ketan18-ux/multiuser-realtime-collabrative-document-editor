import { opKey, isHeadRef } from '../rga/rgaNode.js';

/**
 * Hold buffer for operations whose causal dependency (`op.ref`) has not yet arrived.
 *
 * When an operation arrives out of order (for example, an insertion whose anchor
 * character hasn't arrived yet, or a deletion targeting an unseen character),
 * it is placed in the HoldBuffer and automatically released as soon as its
 * dependency is integrated.
 */
export class HoldBuffer {
  constructor() {
    /** @type {Map<string, object>} opKey(op.id) -> operation */
    this.pendingByOpKey = new Map();
    /** @type {Map<string, Set<string>>} dependencyKey -> Set<opKey> */
    this.waitingOnDependency = new Map();
    this.totalHeldCount = 0;
  }

  /**
   * Returns true if this operation is currently held.
   */
  has(id) {
    return this.pendingByOpKey.has(opKey(id));
  }

  /**
   * Adds an operation to the hold buffer, indexed by its missing `op.ref`.
   * Returns `true` if newly added, or `false` if already present in the buffer.
   */
   enqueue(op) {
    const key = opKey(op.id);
    if (this.pendingByOpKey.has(key)) {
      return false;
    }
    if (isHeadRef(op.ref)) {
      throw new Error('Operations referencing document head do not have a missing dependency.');
    }

    const depKey = opKey(op.ref);
    this.pendingByOpKey.set(key, op);
    let bucket = this.waitingOnDependency.get(depKey);
    if (!bucket) {
      bucket = new Set();
      this.waitingOnDependency.set(depKey, bucket);
    }
    bucket.add(key);
    this.totalHeldCount += 1;
    return true;
  }

  /**
   * Removes and returns all operations that were waiting on `resolvedId` (`{ site, seq }`),
   * or all currently held operations that now satisfy `canApply(op)`.
   */
  takeReadyOperations(canApply) {
    const ready = [];
    for (const [key, op] of this.pendingByOpKey.entries()) {
      if (canApply(op)) {
        ready.push(op);
        this.#removeKey(key, op);
      }
    }
    return ready;
  }

  #removeKey(key, op) {
    this.pendingByOpKey.delete(key);
    if (op?.ref && !isHeadRef(op.ref)) {
      const depKey = opKey(op.ref);
      const bucket = this.waitingOnDependency.get(depKey);
      if (bucket) {
        bucket.delete(key);
        if (bucket.size === 0) {
          this.waitingOnDependency.delete(depKey);
        }
      }
    }
  }

  get size() {
    return this.pendingByOpKey.size;
  }

  toArray() {
    return Array.from(this.pendingByOpKey.values());
  }

  clear() {
    this.pendingByOpKey.clear();
    this.waitingOnDependency.clear();
  }
}
