import { E2_EVENTS } from '../events/e2EventEmitter.js';
import { CheckpointManager } from '../checkpoints/checkpointManager.js';

export const RETRY_BACKOFF_SCHEDULE_MS = Object.freeze([1000, 2000, 4000, 8000, 16000, 30000]);

export const MAX_RETRY_DELAY_MS = 30000;

export function computeRetryDelayMs(attempt) {
  const index = Math.max(1, Number(attempt) || 1) - 1;
  if (index >= RETRY_BACKOFF_SCHEDULE_MS.length) {
    return MAX_RETRY_DELAY_MS;
  }
  return Math.min(MAX_RETRY_DELAY_MS, RETRY_BACKOFF_SCHEDULE_MS[index]);
}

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

    this.activeTimers = new Map();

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

  cancelAll() {
    for (const active of this.activeTimers.values()) {
      this.clearTimer(active.timerId);
    }
    this.activeTimers.clear();
  }
}
