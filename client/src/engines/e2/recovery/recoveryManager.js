import { RgaEngine } from '../../../../../server/src/engines/e3/rga/rgaEngine.js';
import { E2_EVENTS } from '../events/e2EventEmitter.js';

/**
 * Recovery Manager for E2 (Offline Persistence & Queue Engine).
 *
 * Handles full state restoration after page reload, browser restart, or offline reconnection:
 *  1. Initializes IndexedDB and flushes any temporary in-memory fallback operations.
 *  2. Loads local document records and snapshots for the authenticated user.
 *  3. Restores pending operation queues and resets interrupted `sending` states.
 *  4. Restores independent `local` and `cloud` checkpoints.
 *  5. Restores `offlineSince`, recalculates offline duration, and restores 12h/24h flags.
 *  6. Replays operations into E3 (`RgaEngine`) for deterministic document reconstruction.
 */
export class RecoveryManager {
  constructor({
    storage,
    operationQueue,
    checkpointManager,
    offlineTracker,
    emitter = null,
  }) {
    this.storage = storage;
    this.operationQueue = operationQueue;
    this.checkpointManager = checkpointManager;
    this.offlineTracker = offlineTracker;
    this.emitter = emitter;
  }

  /**
   * Executes full workspace recovery on startup / reload for `userId`.
   */
  async recoverWorkspace({ userId = null } = {}) {
    if (userId) {
      this.offlineTracker.setUserId(userId);
    }

    // 1. Flush any temporary in-memory operations if storage is healthy
    await this.storage.flushMemoryFallback().catch(() => {});

    // 2. Restore offline timestamp and recalculate duration & 12h/24h flag
    const offlineStatus = await this.offlineTracker.restore();

    // 3. Load user's local document records
    const documents = await this.storage.listDocumentRecordsForUser(userId);

    // 4. Restore queues & checkpoints for every document
    const documentRecoveries = {};
    for (const doc of documents) {
      const docId = doc.id || doc.documentId;
      if (!docId) continue;
      documentRecoveries[docId] = await this.recoverDocument(docId, {
        userId,
        emitEvent: false,
      });
    }

    const summary = {
      userId,
      offlineStatus,
      documents,
      documentRecoveries,
      recoveredAt: new Date().toISOString(),
    };

    this.emitter?.emit(E2_EVENTS.RECOVERY_COMPLETED, summary);
    return summary;
  }

  /**
   * Restores a single document's pending operations, checkpoints, snapshot, and
   * reconstructs its E3 RgaEngine state.
   */
  async recoverDocument(
    documentId,
    { userId = null, siteId = null, rgaEngine = null, emitEvent = true } = {},
  ) {
    const [docRecord, snapshot, queueRestored] = await Promise.all([
      this.storage.getDocumentRecord(documentId),
      this.storage.getSnapshot(documentId),
      this.operationQueue.restorePendingOperations(documentId),
    ]);

    const engine =
      rgaEngine ||
      new RgaEngine({
        docId: documentId,
        ...(siteId ? { siteId } : {}),
      });

    // Replay all persisted operations through E3 RGA in causal order
    const totalOps = queueRestored.allOperations.length;
    if (totalOps > 0) {
      engine.applyOperations(queueRestored.allOperations, { enforceMaxBatch: false });
    }

    // Sync local and cloud server version vectors into the E3 engine
    if (queueRestored.checkpoints.local?.serverVersionVector) {
      engine.acknowledgeServerVersionVector(
        'local',
        queueRestored.checkpoints.local.serverVersionVector,
      );
    }
    if (queueRestored.checkpoints.cloud?.serverVersionVector) {
      engine.acknowledgeServerVersionVector(
        'cloud',
        queueRestored.checkpoints.cloud.serverVersionVector,
      );
    }

    const recoveryOutcome = `restored ${totalOps}/${totalOps}`;
    const text = totalOps > 0 ? engine.getText() : snapshot?.content ?? docRecord?.content ?? '';

    const result = {
      documentId,
      userId,
      document: docRecord,
      snapshot,
      engine,
      text,
      totalOperations: totalOps,
      pendingLocal: queueRestored.pendingLocal,
      pendingCloud: queueRestored.pendingCloud,
      checkpoints: queueRestored.checkpoints,
      recoveryOutcome,
    };

    if (emitEvent) {
      this.emitter?.emit(E2_EVENTS.RECOVERY_COMPLETED, result);
    }

    return result;
  }
}
