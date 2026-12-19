import { E2_EVENTS } from '../events/e2EventEmitter.js';

export const TWELVE_HOURS_MS = 12 * 60 * 60 * 1000;
export const TWENTY_FOUR_HOURS_MS = 24 * 60 * 60 * 1000;

export const OFFLINE_FLAGS = Object.freeze({
  NONE: 'none',
  EXTENDED: 'extended',
  LONGTERM: 'longterm',
});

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

  async handleBrowserConnectivityChange(isOnline) {
    this.browserOnline = Boolean(isOnline);
    if (!isOnline) {
      return this.markOffline();
    }

    const explicitlyAllDown =
      this.serverReachability.local === false && this.serverReachability.cloud === false;
    if (explicitlyAllDown) {
      return this.recalculate();
    }
    return this.markOnline();
  }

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

  async recalculate() {
    const status = this.getStatus();
    if (this.offlineSince !== null) {
      await this.#persist(status);
    }
    this.#checkAndEmitFlagChange(status);
    return status;
  }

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
