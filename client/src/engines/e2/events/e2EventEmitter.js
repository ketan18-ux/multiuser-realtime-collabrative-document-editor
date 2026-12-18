/**
 * Event names emitted by E2 (Offline Persistence & Queue Engine).
 */
export const E2_EVENTS = Object.freeze({
  OPERATION_PERSISTED: 'operationPersisted',
  PENDING_QUEUE_UPDATED: 'pendingQueueUpdated',
  OFFLINE_STATE_CHANGED: 'offlineStateChanged',
  RECOVERY_COMPLETED: 'recoveryCompleted',
  SYNC_STATUS_CHANGED: 'syncStatusChanged',
  RETRY_SCHEDULED: 'retryScheduled',
  STORAGE_ERROR: 'storageError',
  OFFLINE_FLAG_CHANGED: 'offlineFlagChanged',
  MEMORY_LIMIT_REACHED: 'memoryLimitReached',
  MEMORY_LIMIT_CLEARED: 'memoryLimitCleared',
});

export class E2EventEmitter {
  constructor() {
    /** @type {Map<string, Set<Function>>} */
    this.listeners = new Map();
  }

  on(event, listener) {
    if (typeof listener !== 'function') return () => {};
    let bucket = this.listeners.get(event);
    if (!bucket) {
      bucket = new Set();
      this.listeners.set(event, bucket);
    }
    bucket.add(listener);
    return () => this.off(event, listener);
  }

  off(event, listener) {
    const bucket = this.listeners.get(event);
    if (bucket) {
      bucket.delete(listener);
      if (bucket.size === 0) {
        this.listeners.delete(event);
      }
    }
  }

  emit(event, payload) {
    const bucket = this.listeners.get(event);
    if (!bucket) return;
    for (const listener of Array.from(bucket)) {
      try {
        listener(payload);
      } catch {
        // Listener errors must not break engine execution
      }
    }
  }

  removeAllListeners() {
    this.listeners.clear();
  }
}
