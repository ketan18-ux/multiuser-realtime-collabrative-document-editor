import { RgaEngine } from '../../../../../server/src/engines/e3/rga/rgaEngine.js';
import { E2_EVENTS } from '../events/e2EventEmitter.js';

export class RecoveryManager {
  constructor({ storage, operationQueue, checkpointManager, offlineTracker, emitter = null }) {
    this.storage = storage;
    this.operationQueue = operationQueue;
    this.checkpointManager = checkpointManager;
    this.offlineTracker = offlineTracker;
    this.emitter = emitter;
  }

  async recoverWorkspace({ userId = null } = {}) {
    if (userId) {
      this.offlineTracker.setUserId(userId);
    }

    await this.storage.flushMemoryFallback().catch(() => {});

    const offlineStatus = await this.offlineTracker.restore();

    const documents = await this.storage.listDocumentRecordsForUser(userId);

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

    const totalOps = queueRestored.allOperations.length;
    if (totalOps > 0) {
      engine.applyOperations(queueRestored.allOperations, { enforceMaxBatch: false });
    }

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
    const text = totalOps > 0 ? engine.getText() : (snapshot?.content ?? docRecord?.content ?? '');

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
