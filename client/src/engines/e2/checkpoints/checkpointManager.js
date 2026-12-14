import { VersionVector } from '../../../../../server/src/engines/e3/version-vector/versionVector.js';
import { buildSyncStateKey, SERVER_TARGETS } from '../storage/e2Storage.js';
import { E2_EVENTS } from '../events/e2EventEmitter.js';

export const SYNC_STATUS = Object.freeze({
  IDLE: 'idle',
  PENDING: 'pending',
  SENDING: 'sending',
  SYNCED: 'synced',
  OFFLINE: 'offline',
  ERROR: 'error',
});

/**
 * Manages independent synchronization checkpoints (`syncState` records) for
 * the `local` server and the `cloud` server per document.
 *
 * Ensures that acknowledging operations on `local` never falsely marks them
 * acknowledged on `cloud` (and vice versa).
 */
export class CheckpointManager {
  constructor({ storage, emitter = null, now = () => Date.now() }) {
    this.storage = storage;
    this.emitter = emitter;
    this.now = now;
  }

  static validateServerId(serverId) {
    if (!SERVER_TARGETS.includes(serverId)) {
      throw new Error(`Invalid serverId "${serverId}". Expected "local" or "cloud".`);
    }
  }

  #isoNow() {
    return new Date(this.now()).toISOString();
  }

  createDefaultCheckpoint(docId, serverId, { userId = null } = {}) {
    CheckpointManager.validateServerId(serverId);
    return {
      stateKey: buildSyncStateKey(docId, serverId),
      docId,
      serverId,
      userId,
      serverVersionVector: {},
      lastSuccessfulSync: null,
      lastAttemptedSync: null,
      pendingCount: 0,
      syncStatus: SYNC_STATUS.IDLE,
      offlineSince: null,
      retryState: {
        attempt: 0,
        nextRetryAt: null,
        lastError: null,
      },
      updatedAt: this.#isoNow(),
    };
  }

  /**
   * Loads the checkpoint for `(docId, serverId)`, creating a default record if none exists yet.
   */
  async getCheckpoint(docId, serverId, { userId = null } = {}) {
    CheckpointManager.validateServerId(serverId);
    const stateKey = buildSyncStateKey(docId, serverId);
    const existing = await this.storage.getSyncStateRecord(stateKey);
    if (existing) {
      return existing;
    }
    const created = this.createDefaultCheckpoint(docId, serverId, { userId });
    await this.storage.putSyncStateRecord(created);
    return created;
  }

  /**
   * Returns both `local` and `cloud` checkpoints for `docId`.
   */
  async getBothCheckpoints(docId, { userId = null } = {}) {
    const [local, cloud] = await Promise.all([
      this.getCheckpoint(docId, 'local', { userId }),
      this.getCheckpoint(docId, 'cloud', { userId }),
    ]);
    return { local, cloud };
  }

  /**
   * Updates a checkpoint for `(docId, serverId)` and emits `syncStatusChanged` if status changed.
   */
  async updateCheckpoint(docId, serverId, patch = {}) {
    CheckpointManager.validateServerId(serverId);
    const current = await this.getCheckpoint(docId, serverId);
    const next = {
      ...current,
      ...patch,
      stateKey: current.stateKey,
      docId,
      serverId,
      retryState: patch.retryState
        ? { ...current.retryState, ...patch.retryState }
        : current.retryState,
    };

    const saved = await this.storage.putSyncStateRecord(next);
    if (current.syncStatus !== saved.syncStatus) {
      this.emitter?.emit(E2_EVENTS.SYNC_STATUS_CHANGED, {
        docId,
        serverId,
        previousStatus: current.syncStatus,
        syncStatus: saved.syncStatus,
        checkpoint: saved,
      });
    }
    return saved;
  }

  /**
   * Advances the server-specific VersionVector checkpoint for `(docId, serverId)`
   * using either an explicit `serverVersionVector` from the server or the list of
   * acknowledged operations.
   */
  async recordServerAcknowledgement(
    docId,
    serverId,
    { acknowledgedOps = [], serverVersionVector = null, pendingCount = 0 } = {},
  ) {
    CheckpointManager.validateServerId(serverId);
    const current = await this.getCheckpoint(docId, serverId);
    const vv = VersionVector.fromObject(current.serverVersionVector || {});

    for (const op of acknowledgedOps) {
      if (op?.id?.site && Number.isInteger(op?.id?.seq)) {
        vv.record(op.id.site, op.id.seq);
      }
    }

    if (serverVersionVector && typeof serverVersionVector === 'object') {
      vv.merge(serverVersionVector);
    }

    const nowIso = this.#isoNow();
    return this.updateCheckpoint(docId, serverId, {
      serverVersionVector: vv.toObject(),
      lastSuccessfulSync: nowIso,
      lastAttemptedSync: nowIso,
      pendingCount,
      syncStatus: pendingCount === 0 ? SYNC_STATUS.SYNCED : SYNC_STATUS.PENDING,
      retryState: {
        attempt: 0,
        nextRetryAt: null,
        lastError: null,
      },
    });
  }
}
