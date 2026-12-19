import { opKey, isHeadRef } from '../rga/rgaNode.js';

export class HoldBuffer {
  constructor() {
    this.pendingByOpKey = new Map();

    this.waitingOnDependency = new Map();
    this.totalHeldCount = 0;
  }

  has(id) {
    return this.pendingByOpKey.has(opKey(id));
  }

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
