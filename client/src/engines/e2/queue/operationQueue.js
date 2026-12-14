import { MAX_BATCH_OPERATIONS } from '../../../../../server/src/engines/e3/operations/operationValidator.js';
import {
  QUEUE_STATES,
  buildOpRecordKey,
} from '../storage/e2Storage.js';
import { CheckpointManager, SYNC_STATUS } from '../checkpoints/checkpointManager.js';
import { E2_EVENTS } from '../events/e2EventEmitter.js';

/**
 * Normalizes an operation identifier (`{ site, seq }`, full operation `{ id: { site, seq } }`,
 * or `"site:seq"` string) into `{ site, seq }`.
 */
export function normalizeOpIdentifier(item) {
  if (!item) return null;
  if (typeof item === 'string') {
    const idx = item.lastIndexOf(':');
    if (idx <= 0) return null;
    const site = item.slice(0, idx);
    const seq = Number(item.slice(idx + 1));
    return Number.isInteger(seq) && seq >= 1 ? { site, seq } : null;
  }
  if (item.id && typeof item.id.site === 'string' && Number.isInteger(item.id.seq)) {
    return { site: item.id.site, seq: item.id.seq };
  }
  if (typeof item.site === 'string' && Number.isInteger(item.seq)) {
    return { site: item.site, seq: item.seq };
  }
  return null;
}

/**
 * Per-document Operation Queue manager.
 *
 * Manages the full lifecycle of operations for both `local` and `cloud` servers:
 *   CREATED -> PERSISTED -> PENDING -> SENDING -> ACKNOWLEDGED
 *   and on failure: SENDING -> PENDING -> RETRY
 *
 * Never deletes or drops an operation acknowledged by only one server when the
 * other server still requires it.
 */
export class OperationQueue {
  constructor({
    storage,
    checkpointManager,
    retryManager = null,
    emitter = null,
    now = () => Date.now(),
  }) {
    this.storage = storage;
    this.checkpointManager = checkpointManager;
    this.retryManager = retryManager;
    this.emitter = emitter;
    this.now = now;
  }

  #isoNow() {
    return new Date(this.now()).toISOString();
  }

  /**
   * Returns true if `record` is still unacknowledged by `serverId` given `serverVV`.
   */
  #isUnacknowledgedForServer(record, serverId, serverVV = {}) {
    const status = record.status?.[serverId] ?? QUEUE_STATES.PENDING;
    if (status === QUEUE_STATES.ACKNOWLEDGED) return false;
    const watermark = serverVV[record.site] ?? 0;
    if (record.seq <= watermark) return false;
    return true;
  }

  /**
   * Persists a single E3 operation and enqueues it as PENDING for both `local` and `cloud`.
   */
  async enqueueOperation(documentId, op, { userId = null } = {}) {
    const result = await this.storage.persistOperation(documentId, op, { userId });
    await this.#refreshCheckpointCounts(documentId, { userId });
    return result;
  }

  /**
   * Persists a batch of E3 operations transactionally and enqueues them as PENDING.
   */
  async enqueueOperationsBatch(documentId, ops = [], { userId = null } = {}) {
    const result = await this.storage.persistOperationsBatch(documentId, ops, { userId });
    await this.#refreshCheckpointCounts(documentId, { userId });
    return result;
  }

  /**
   * Retrieves pending operations for `(documentId, serverId)` in causal/sequence order,
   * respecting `maxBatchSize` (defaults to 200).
   */
  async getPendingOperations(
    documentId,
    serverId = 'local',
    { maxBatchSize = MAX_BATCH_OPERATIONS, includeSending = false } = {},
  ) {
    CheckpointManager.validateServerId(serverId);
    const [records, checkpoint] = await Promise.all([
      this.storage.getOperationsForDocument(documentId),
      this.checkpointManager.getCheckpoint(documentId, serverId),
    ]);
    const serverVV = checkpoint.serverVersionVector || {};

    const pending = [];
    for (const rec of records) {
      if (!this.#isUnacknowledgedForServer(rec, serverId, serverVV)) {
        continue;
      }
      const serverStatus = rec.status?.[serverId] ?? QUEUE_STATES.PENDING;
      if (!includeSending && serverStatus === QUEUE_STATES.SENDING) {
        continue;
      }
      pending.push(rec.op);
      if (maxBatchSize > 0 && pending.length >= maxBatchSize) {
        break;
      }
    }
    return pending;
  }

  /**
   * Returns the total count of unacknowledged operations (`pending` + `sending`)
   * for `(documentId, serverId)`.
   */
  async getPendingCount(documentId, serverId = 'local') {
    CheckpointManager.validateServerId(serverId);
    const [records, checkpoint] = await Promise.all([
      this.storage.getOperationsForDocument(documentId),
      this.checkpointManager.getCheckpoint(documentId, serverId),
    ]);
    const serverVV = checkpoint.serverVersionVector || {};
    let count = 0;
    for (const rec of records) {
      if (this.#isUnacknowledgedForServer(rec, serverId, serverVV)) {
        count += 1;
      }
    }
    return count;
  }

  /**
   * Marks the specified operations (or the next batch of up to `maxBatchSize` pending
   * operations if `operationIds` is omitted) as `SENDING` for `serverId`.
   *
   * Returns `{ operations, opKeys }` for E4 transport.
   */
  async markOperationsSending(
    documentId,
    operationIds = null,
    serverId = 'local',
    { maxBatchSize = MAX_BATCH_OPERATIONS } = {},
  ) {
    CheckpointManager.validateServerId(serverId);

    let targetOps = operationIds;
    if (!targetOps) {
      targetOps = await this.getPendingOperations(documentId, serverId, {
        maxBatchSize,
        includeSending: false,
      });
    }

    const opKeys = targetOps
      .map(normalizeOpIdentifier)
      .filter(Boolean)
      .map(({ site, seq }) => buildOpRecordKey(documentId, site, seq));

    const updatedRecords = await this.storage.updateOperationRecords(opKeys, (rec) => {
      if (rec.status?.[serverId] === QUEUE_STATES.ACKNOWLEDGED) {
        return null;
      }
      return {
        ...rec,
        lifecycleState: QUEUE_STATES.SENDING,
        status: {
          ...rec.status,
          [serverId]: QUEUE_STATES.SENDING,
        },
      };
    });

    if (updatedRecords.length > 0) {
      await this.checkpointManager.updateCheckpoint(documentId, serverId, {
        syncStatus: SYNC_STATUS.SENDING,
        lastAttemptedSync: this.#isoNow(),
      });
    }

    return {
      operations: updatedRecords.map((r) => r.op),
      opKeys: updatedRecords.map((r) => r.opKey),
    };
  }

  /**
   * Processes a server acknowledgment for `(documentId, serverId)`.
   *
   * - Marks acknowledged operations as `ACKNOWLEDGED` for `serverId` ONLY.
   * - Preserves operations as `PENDING` for the other server if the other server
   *   has not acknowledged them yet.
   * - Advances `serverId`'s VersionVector checkpoint.
   * - Resets retry state for `(documentId, serverId)`.
   */
  async handleAcknowledgement(
    documentId,
    serverId,
    acknowledgedOps = [],
    serverVV = null,
  ) {
    CheckpointManager.validateServerId(serverId);

    const ackIds = (acknowledgedOps || [])
      .map(normalizeOpIdentifier)
      .filter(Boolean);
    const explicitKeySet = new Set(
      ackIds.map(({ site, seq }) => buildOpRecordKey(documentId, site, seq)),
    );

    const allRecords = await this.storage.getOperationsForDocument(documentId);
    const nowIso = this.#isoNow();

    const keysToAck = [];
    const ackedOpObjects = [];

    for (const rec of allRecords) {
      const coveredByExplicit = explicitKeySet.has(rec.opKey);
      const coveredByVV =
        serverVV && typeof serverVV === 'object' && Number(serverVV[rec.site] ?? 0) >= rec.seq;

      if (coveredByExplicit || coveredByVV) {
        ackedOpObjects.push(rec.op);
        if (rec.status?.[serverId] !== QUEUE_STATES.ACKNOWLEDGED) {
          keysToAck.push(rec.opKey);
        }
      }
    }

    if (keysToAck.length > 0) {
      await this.storage.updateOperationRecords(keysToAck, (rec) => {
        const nextStatus = {
          ...rec.status,
          [serverId]: QUEUE_STATES.ACKNOWLEDGED,
        };
        const bothAcked =
          nextStatus.local === QUEUE_STATES.ACKNOWLEDGED &&
          nextStatus.cloud === QUEUE_STATES.ACKNOWLEDGED;

        return {
          ...rec,
          lifecycleState: bothAcked ? QUEUE_STATES.ACKNOWLEDGED : QUEUE_STATES.PENDING,
          status: nextStatus,
          acknowledgedAt: {
            ...rec.acknowledgedAt,
            [serverId]: nowIso,
          },
        };
      });
    }

    // Recompute remaining pending count for this server
    const updatedRecords = await this.storage.getOperationsForDocument(documentId);
    const currentCheckpoint = await this.checkpointManager.getCheckpoint(documentId, serverId);
    const mergedVV = { ...(currentCheckpoint.serverVersionVector || {}), ...(serverVV || {}) };
    for (const op of ackedOpObjects) {
      const prev = mergedVV[op.id.site] ?? 0;
      if (op.id.seq === prev + 1) {
        mergedVV[op.id.site] = op.id.seq;
      }
    }

    let remainingForServer = 0;
    for (const rec of updatedRecords) {
      if (this.#isUnacknowledgedForServer(rec, serverId, mergedVV)) {
        remainingForServer += 1;
      }
    }

    const updatedCheckpoint = await this.checkpointManager.recordServerAcknowledgement(
      documentId,
      serverId,
      {
        acknowledgedOps: ackedOpObjects,
        serverVersionVector: serverVV,
        pendingCount: remainingForServer,
      },
    );

    if (this.retryManager) {
      await this.retryManager.resetRetry(documentId, serverId);
    }

    this.emitter?.emit(E2_EVENTS.PENDING_QUEUE_UPDATED, {
      docId: documentId,
      serverId,
      pendingCount: remainingForServer,
      acknowledgedCount: keysToAck.length,
      checkpoint: updatedCheckpoint,
    });

    return {
      acknowledgedCount: keysToAck.length,
      pendingCount: remainingForServer,
      checkpoint: updatedCheckpoint,
    };
  }

  /**
   * Handles a failed send attempt (`SENDING -> NETWORK_FAILURE -> PENDING -> RETRY`).
   * Preserves operation identities unchanged, transitions operations back to `PENDING`,
   * and schedules an exponential-backoff retry.
   */
  async handleSendFailure(
    documentId,
    operationIds = [],
    serverId = 'local',
    { error = null, onRetry = null, scheduleRetry = true } = {},
  ) {
    CheckpointManager.validateServerId(serverId);

    let keysToReset = (operationIds || [])
      .map(normalizeOpIdentifier)
      .filter(Boolean)
      .map(({ site, seq }) => buildOpRecordKey(documentId, site, seq));

    if (keysToReset.length === 0) {
      const records = await this.storage.getOperationsForDocument(documentId);
      keysToReset = records
        .filter((r) => r.status?.[serverId] === QUEUE_STATES.SENDING)
        .map((r) => r.opKey);
    }

    await this.storage.updateOperationRecords(keysToReset, (rec) => {
      if (rec.status?.[serverId] === QUEUE_STATES.ACKNOWLEDGED) {
        return null;
      }
      return {
        ...rec,
        lifecycleState: QUEUE_STATES.PENDING,
        status: {
          ...rec.status,
          [serverId]: QUEUE_STATES.PENDING,
        },
        retryCount: {
          ...rec.retryCount,
          [serverId]: (rec.retryCount?.[serverId] ?? 0) + 1,
        },
      };
    });

    const pendingCount = await this.getPendingCount(documentId, serverId);
    await this.checkpointManager.updateCheckpoint(documentId, serverId, {
      pendingCount,
      syncStatus: pendingCount > 0 ? SYNC_STATUS.PENDING : SYNC_STATUS.IDLE,
      lastAttemptedSync: this.#isoNow(),
    });

    let retryEntry = null;
    if (scheduleRetry && this.retryManager && pendingCount > 0) {
      retryEntry = await this.retryManager.scheduleRetry(documentId, serverId, onRetry, {
        lastError: error?.message || error,
      });
    }

    this.emitter?.emit(E2_EVENTS.PENDING_QUEUE_UPDATED, {
      docId: documentId,
      serverId,
      pendingCount,
      failedCount: keysToReset.length,
    });

    return {
      requeuedCount: keysToReset.length,
      pendingCount,
      retry: retryEntry,
    };
  }

  /**
   * Returns the current synchronization checkpoint state for `(documentId, serverId)`.
   */
  async getSyncState(documentId, serverId = 'local') {
    CheckpointManager.validateServerId(serverId);
    const checkpoint = await this.checkpointManager.getCheckpoint(documentId, serverId);
    const pendingCount = await this.getPendingCount(documentId, serverId);
    if (checkpoint.pendingCount !== pendingCount) {
      return this.checkpointManager.updateCheckpoint(documentId, serverId, {
        pendingCount,
      });
    }
    return checkpoint;
  }

  /**
   * Restores pending operations for `documentId` after a page reload or browser restart:
   * resets any interrupted `SENDING` operations back to `PENDING` for both `local` and `cloud`,
   * refreshes checkpoint counts, and returns the restored operations.
   */
  async restorePendingOperations(documentId) {
    const records = await this.storage.getOperationsForDocument(documentId);
    const stuckKeys = records
      .filter(
        (r) =>
          r.status?.local === QUEUE_STATES.SENDING || r.status?.cloud === QUEUE_STATES.SENDING,
      )
      .map((r) => r.opKey);

    if (stuckKeys.length > 0) {
      await this.storage.updateOperationRecords(stuckKeys, (rec) => ({
        ...rec,
        lifecycleState: QUEUE_STATES.PENDING,
        status: {
          local:
            rec.status?.local === QUEUE_STATES.SENDING
              ? QUEUE_STATES.PENDING
              : rec.status?.local ?? QUEUE_STATES.PENDING,
          cloud:
            rec.status?.cloud === QUEUE_STATES.SENDING
              ? QUEUE_STATES.PENDING
              : rec.status?.cloud ?? QUEUE_STATES.PENDING,
        },
      }));
    }

    await this.#refreshCheckpointCounts(documentId);

    const [allRecords, pendingLocal, pendingCloud, checkpoints] = await Promise.all([
      this.storage.getOperationsForDocument(documentId),
      this.getPendingOperations(documentId, 'local', { maxBatchSize: 0 }),
      this.getPendingOperations(documentId, 'cloud', { maxBatchSize: 0 }),
      this.checkpointManager.getBothCheckpoints(documentId),
    ]);

    return {
      documentId,
      allOperations: allRecords.map((r) => r.op),
      pendingLocal,
      pendingCloud,
      checkpoints,
    };
  }

  async #refreshCheckpointCounts(documentId, { userId = null } = {}) {
    for (const serverId of ['local', 'cloud']) {
      const checkpoint = await this.checkpointManager.getCheckpoint(documentId, serverId, {
        userId,
      });
      const pendingCount = await this.getPendingCount(documentId, serverId);
      const nextStatus =
        pendingCount > 0
          ? checkpoint.syncStatus === SYNC_STATUS.SENDING
            ? SYNC_STATUS.SENDING
            : SYNC_STATUS.PENDING
          : checkpoint.lastSuccessfulSync
            ? SYNC_STATUS.SYNCED
            : SYNC_STATUS.IDLE;

      await this.checkpointManager.updateCheckpoint(documentId, serverId, {
        pendingCount,
        syncStatus: nextStatus,
      });

      this.emitter?.emit(E2_EVENTS.PENDING_QUEUE_UPDATED, {
        docId: documentId,
        serverId,
        pendingCount,
      });
    }
  }
}
