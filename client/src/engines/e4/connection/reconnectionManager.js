/**
 * Transport Reconnection Backoff Manager for E4.
 *
 * Distinct from E2's persistent operation retry manager: this scheduler is
 * strictly responsible for restoring the WebSocket communication channel
 * after unexpected disconnects, server restarts, or network drops.
 */

export const WS_RECONNECT_SCHEDULE_MS = Object.freeze([
  500,
  1000,
  2000,
  4000,
  8000,
  15000,
]);

export const MAX_WS_RECONNECT_DELAY_MS = 15000;

export function computeReconnectDelayMs(attempt, maxDelayMs = MAX_WS_RECONNECT_DELAY_MS) {
  const index = Math.max(1, Number(attempt) || 1) - 1;
  if (index >= WS_RECONNECT_SCHEDULE_MS.length) {
    return maxDelayMs;
  }
  return Math.min(maxDelayMs, WS_RECONNECT_SCHEDULE_MS[index]);
}

export class ReconnectionManager {
  constructor({
    maxDelayMs = MAX_WS_RECONNECT_DELAY_MS,
    setTimer = (fn, ms) => setTimeout(fn, ms),
    clearTimer = (id) => clearTimeout(id),
  } = {}) {
    this.maxDelayMs = maxDelayMs;
    this.setTimer = setTimer;
    this.clearTimer = clearTimer;

    this.attempt = 0;
    this.activeTimerId = null;
    this.scheduledDelayMs = null;
  }

  hasActiveTimer() {
    return this.activeTimerId !== null;
  }

  /**
   * Schedules a reconnection attempt using exponential backoff.
   * Prevents duplicate reconnection timers if one is already scheduled.
   */
  schedule(onReconnect) {
    if (this.activeTimerId !== null) {
      return {
        attempt: this.attempt,
        delayMs: this.scheduledDelayMs,
        alreadyScheduled: true,
      };
    }

    this.attempt += 1;
    const delayMs = computeReconnectDelayMs(this.attempt, this.maxDelayMs);
    this.scheduledDelayMs = delayMs;

    this.activeTimerId = this.setTimer(async () => {
      this.activeTimerId = null;
      this.scheduledDelayMs = null;
      if (typeof onReconnect === 'function') {
        await onReconnect({ attempt: this.attempt, delayMs });
      }
    }, delayMs);

    return {
      attempt: this.attempt,
      delayMs,
      alreadyScheduled: false,
    };
  }

  /**
   * Resets retry delay and cancels any pending timer after a successful reconnection.
   */
  reset() {
    this.cancel();
    this.attempt = 0;
  }

  /**
   * Cancels any pending reconnection timer without resetting the attempt counter.
   */
  cancel() {
    if (this.activeTimerId !== null) {
      this.clearTimer(this.activeTimerId);
      this.activeTimerId = null;
      this.scheduledDelayMs = null;
      return true;
    }
    return false;
  }
}
