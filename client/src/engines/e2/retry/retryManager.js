import { E2_EVENTS } from '../events/e2EventEmitter.js';
import { CheckpointManager } from '../checkpoints/checkpointManager.js';

/**
 * Exponential backoff retry schedule in milliseconds:
 * 1s -> 2s -> 4s -> 8s -> 16s -> 30s (capped at 30s).
 */
export const RETRY_BACKOFF_SCHEDULE_MS = Object.freeze([
  1000,
  2000,
  4000,
  8000,
  16000,
  30000,
]);

export const MAX_RETRY_DELAY_MS = 30000;

/**
 * Computes the exponential backoff delay in milliseconds for a 1-based retry `attempt`.
 *  attempt 1 ->  1,000 ms (1s)
 *  attempt 2 ->  2,000 ms (2s)
 *  attempt 3 ->  4,000 ms (4s)
 *  attempt 4 ->  8,000 ms (8s)
 *  attempt 5 -> 16,000 ms (16s)
 *  attempt 6+ -> 30,000 ms (30s maximum cap)
 */
export function computeRetryDelayMs(attempt) {
  const index = Math.max(1, Number(attempt) || 1) - 1;
  if (index >= RETRY_BACKOFF_SCHEDULE_MS.length) {
    return MAX_RETRY_DELAY_MS;
  }
  return Math.min(MAX_RETRY_DELAY_MS, RETRY_BACKOFF_SCHEDULE_MS[index]);
}

/**
 * Safe retry scheduler for failed synchronization attempts per `(docId, serverId)` queue.
 *
 * Guarantees:
 *  - Only one active timer per `(docId, serverId)` queue.
 *  - Exponential backoff: 1s, 2s, 4s, 8s, 16s, 30s maximum.
 *  - Automatic reset of retry state upon successful synchronization.
 *  - Clean cancellation on demand or application shutdown.
 */
export class RetryManager {
  constructor({
    checkpointManager,
    emitter = null,
    now = () => Date.now(),
    setTimer = (fn, ms) => setTimeout(fn, ms),
    clearTimer = (id) => clearTimeout(id),
  }) {
    this.checkpointManager = checkpointManager;
    this.emitter = emitter;
    this.now = now;
    this.setTimer = setTimer;
    this.clearTimer = clearTimer;

    /** @type {Map<string, { timerId: any, attempt: number, delayMs: number, nextRetryAt: number }>} */
    this.activeTimers = new Map();
    /** @type {Map<string, number>} queueKey -> current attempt count */
    this.attemptsByQueue = new Map();
  }

  static queueKey(docId, serverId) {
    CheckpointManager.validateServerId(serverId);
    return `${docId}:${serverId}`;
  }

  getAttemptCount(docId, serverId) {
    return this.attemptsByQueue.get(RetryManager.queueKey(docId, serverId)) ?? 0;
  }

  hasActiveTimer(docId, serverId) {
    return this.activeTimers.has(RetryManager.queueKey(docId, serverId));
  }

  /**
   * Schedules a retry for `(docId, serverId)`.
   * If a timer is already active for this queue, returns the existing timer state
   * unless `replaceExisting = true` is passed.
   */
  async scheduleRetry(
    docId,
    serverId,
    onRetryCallback,
    { lastError = null, replaceExisting = false } = {},
  ) {
    const key = RetryManager.queueKey(docId, serverId);

    if (this.activeTimers.has(key) && !replaceExisting) {
      return this.activeTimers.get(key);
    }

    if (this.activeTimers.has(key)) {
      this.cancelRetry(docId, serverId, { preserveAttemptCount: true });
    }

    const attempt = (this.attemptsByQueue.get(key) ?? 0) + 1;
    this.attemptsByQueue.set(key, attempt);

    const delayMs = computeRetryDelayMs(attempt);
    const nextRetryAt = this.now() + delayMs;

    if (this.checkpointManager) {
      await this.checkpointManager.updateCheckpoint(docId, serverId, {
        retryState: {
          attempt,
          nextRetryAt,
          lastError: lastError ? String(lastError) : null,
        },
      });
    }

    const timerId = this.setTimer(async () => {
      this.activeTimers.delete(key);
      if (typeof onRetryCallback === 'function') {
        await onRetryCallback({ docId, serverId, attempt, delayMs });
      }
    }, delayMs);

    const entry = { docId, serverId, timerId, attempt, delayMs, nextRetryAt };
    this.activeTimers.set(key, entry);

    this.emitter?.emit(E2_EVENTS.RETRY_SCHEDULED, {
      docId,
      serverId,
      attempt,
      delayMs,
      nextRetryAt,
      lastError: lastError ? String(lastError) : null,
    });

    return entry;
  }

  /**
   * Resets the retry counter and cancels any pending timer after a successful sync.
   */
  async resetRetry(docId, serverId) {
    const key = RetryManager.queueKey(docId, serverId);
    this.cancelRetry(docId, serverId, { preserveAttemptCount: false });
    this.attemptsByQueue.delete(key);

    if (this.checkpointManager) {
      await this.checkpointManager.updateCheckpoint(docId, serverId, {
        retryState: {
          attempt: 0,
          nextRetryAt: null,
          lastError: null,
        },
      });
    }
  }

  /**
   * Cancels an active retry timer for `(docId, serverId)`.
   */
  cancelRetry(docId, serverId, { preserveAttemptCount = false } = {}) {
    const key = RetryManager.queueKey(docId, serverId);
    const active = this.activeTimers.get(key);
    if (active) {
      this.clearTimer(active.timerId);
      this.activeTimers.delete(key);
    }
    if (!preserveAttemptCount) {
      this.attemptsByQueue.delete(key);
    }
    return Boolean(active);
  }

  /**
   * Cancels all active retry timers (called on shutdown / unmount).
   */
  cancelAll() {
    for (const active of this.activeTimers.values()) {
      this.clearTimer(active.timerId);
    }
    this.activeTimers.clear();
  }
}
