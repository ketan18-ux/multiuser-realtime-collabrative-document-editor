import { E2_EVENTS } from '../events/e2EventEmitter.js';

export const TWELVE_HOURS_MS = 12 * 60 * 60 * 1000;
export const TWENTY_FOUR_HOURS_MS = 24 * 60 * 60 * 1000;

export const OFFLINE_FLAGS = Object.freeze({
  NONE: 'none',
  EXTENDED: 'extended',
  LONGTERM: 'longterm',
});

/**
 * Pure helper deriving the offline flag (`'none' | 'extended' | 'longterm'`)
 * and human-readable category from an `offlineSince` timestamp (ms) and `currentTime` (ms).
 */
export function evaluateOfflineDuration(offlineSince, currentTime = Date.now()) {
  if (offlineSince === null || offlineSince === undefined) {
    return {
      isOffline: false,
      offlineSince: null,
      durationMs: 0,
      flag: OFFLINE_FLAGS.NONE,
      category: 'online',
    };
  }

  const durationMs = Math.max(0, currentTime - Number(offlineSince));
  let flag = OFFLINE_FLAGS.NONE;
  let category = 'normal_offline';

  if (durationMs >= TWENTY_FOUR_HOURS_MS) {
    flag = OFFLINE_FLAGS.LONGTERM;
    category = 'longterm_offline';
  } else if (durationMs >= TWELVE_HOURS_MS) {
    flag = OFFLINE_FLAGS.EXTENDED;
    category = 'extended_offline';
  }

  return {
    isOffline: true,
    offlineSince: Number(offlineSince),
    durationMs,
    flag,
    category,
  };
}

/**
 * Tracks offline duration persistently across page reloads and browser restarts,
 * derives the 12-hour (`extended`) and 24-hour (`longterm`) flags, listens to
 * browser `online`/`offline` hints, and exposes an interface for E1 server-specific
 * reachability updates.
 */
export class OfflineTracker {
  constructor({
    storage,
    emitter = null,
    userId = 'default',
    now = () => Date.now(),
    eventTarget = typeof window !== 'undefined' ? window : null,
  }) {
    this.storage = storage;
    this.emitter = emitter;
    this.userId = userId || 'default';
    this.now = now;
    this.eventTarget = eventTarget;

    this.offlineSince = null;
    this.currentFlag = OFFLINE_FLAGS.NONE;
    this.browserOnline =
      typeof navigator !== 'undefined' && typeof navigator.onLine === 'boolean'
        ? navigator.onLine
        : true;

    /**
     * Per-server reachability state reported by E1 (or null if E1 has not reported yet).
     */
    this.serverReachability = {
      local: null,
      cloud: null,
    };

    this.#boundOnOnline = () => {
      this.handleBrowserConnectivityChange(true);
    };
    this.#boundOnOffline = () => {
      this.handleBrowserConnectivityChange(false);
    };
  }

  #boundOnOnline;
  #boundOnOffline;

  get stateKey() {
    return `global:connectivity:${this.userId}`;
  }

  setUserId(userId) {
    this.userId = userId || 'default';
  }

  /**
   * Attaches browser `online` / `offline` event listeners.
   */
  attachBrowserListeners() {
    if (!this.eventTarget?.addEventListener) return;
    this.eventTarget.addEventListener('online', this.#boundOnOnline);
    this.eventTarget.addEventListener('offline', this.#boundOnOffline);
  }

  detachBrowserListeners() {
    if (!this.eventTarget?.removeEventListener) return;
    this.eventTarget.removeEventListener('online', this.#boundOnOnline);
    this.eventTarget.removeEventListener('offline', this.#boundOnOffline);
  }

  /**
   * Restores persisted `offlineSince` from IndexedDB without resetting an existing
   * active offline interval on reload.
   */
  async restore() {
    const record = await this.storage.getSyncStateRecord(this.stateKey);
    if (record && record.offlineSince !== null && record.offlineSince !== undefined) {
      this.offlineSince = Number(record.offlineSince);
    } else if (!this.browserOnline && this.offlineSince === null) {
      this.offlineSince = this.now();
      await this.#persist();
    }

    const status = this.getStatus();
    this.currentFlag = status.flag;
    return status;
  }

  /**
   * Marks the client as offline starting at `timestampMs` (defaults to `this.now()`).
   * If already offline, preserves the original `offlineSince` timestamp so duration
   * continues accumulating without resetting.
   */
  async markOffline(timestampMs = this.now()) {
    const wasOffline = this.offlineSince !== null;
    if (!wasOffline) {
      this.offlineSince = Number(timestampMs);
      await this.#persist();
    }

    const status = this.getStatus();
    if (!wasOffline) {
      this.emitter?.emit(E2_EVENTS.OFFLINE_STATE_CHANGED, status);
    }
    this.#checkAndEmitFlagChange(status);
    return status;
  }

  /**
   * Marks connectivity as restored, clearing `offlineSince` and resetting the 12h/24h flag.
   */
  async markOnline() {
    const previous = this.getStatus();
    this.offlineSince = null;
    await this.#persist();

    const status = this.getStatus();
    if (previous.isOffline) {
      this.emitter?.emit(E2_EVENTS.OFFLINE_STATE_CHANGED, {
        ...status,
        previousDurationMs: previous.durationMs,
        previousFlag: previous.flag,
      });
    }
    this.#checkAndEmitFlagChange(status);
    return status;
  }

  /**
   * Browser `online` / `offline` event handler.
   * Uses browser events as immediate connectivity hints while respecting E1 server reachability.
   */
  async handleBrowserConnectivityChange(isOnline) {
    this.browserOnline = Boolean(isOnline);
    if (!isOnline) {
      return this.markOffline();
    }
    // If E1 explicitly reported all servers unreachable, remain offline until a server is reachable
    const explicitlyAllDown =
      this.serverReachability.local === false && this.serverReachability.cloud === false;
    if (explicitlyAllDown) {
      return this.recalculate();
    }
    return this.markOnline();
  }

  /**
   * Interface prepared for E1 (Network-Aware Adaptive Sync Engine) to report
   * server-specific reachability (`serverId: 'local' | 'cloud'`, `reachable: boolean`).
   */
  async updateServerReachability(serverId, reachable) {
    if (serverId !== 'local' && serverId !== 'cloud') {
      throw new Error(`Invalid serverId "${serverId}". Expected "local" or "cloud".`);
    }
    this.serverReachability[serverId] = Boolean(reachable);

    const anyReachable =
      this.serverReachability.local === true || this.serverReachability.cloud === true;
    const bothKnownUnreachable =
      this.serverReachability.local === false &&
      (this.serverReachability.cloud === false || this.serverReachability.cloud === null);

    if (anyReachable && this.browserOnline) {
      return this.markOnline();
    }
    if (!anyReachable && bothKnownUnreachable) {
      return this.markOffline();
    }
    return this.recalculate();
  }

  /**
   * Recalculates offline duration and updates the persisted 12h/24h flag.
   */
  async recalculate() {
    const status = this.getStatus();
    if (this.offlineSince !== null) {
      await this.#persist(status);
    }
    this.#checkAndEmitFlagChange(status);
    return status;
  }

  /**
   * Returns current offline duration and flag state without mutating `offlineSince`.
   */
  getStatus() {
    return evaluateOfflineDuration(this.offlineSince, this.now());
  }

  #checkAndEmitFlagChange(status) {
    if (status.flag !== this.currentFlag) {
      const previousFlag = this.currentFlag;
      this.currentFlag = status.flag;
      this.emitter?.emit(E2_EVENTS.OFFLINE_FLAG_CHANGED, {
        ...status,
        previousFlag,
      });
    }
  }

  async #persist(status = this.getStatus()) {
    await this.storage.putSyncStateRecord({
      stateKey: this.stateKey,
      docId: '__global__',
      serverId: 'global',
      userId: this.userId,
      offlineSince: this.offlineSince,
      offlineFlag: status.flag,
      durationMs: status.durationMs,
    });
  }
}
