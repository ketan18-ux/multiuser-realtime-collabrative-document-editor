import { getDb } from '../../storage/indexedDB.js';
import { E2EventEmitter, E2_EVENTS } from './events/e2EventEmitter.js';
import { E2Storage } from './storage/e2Storage.js';
import { CheckpointManager } from './checkpoints/checkpointManager.js';
import { RetryManager } from './retry/retryManager.js';
import { OperationQueue } from './queue/operationQueue.js';
import { OfflineTracker } from './offline/offlineTracker.js';
import { RecoveryManager } from './recovery/recoveryManager.js';

/**
 * E2 — Offline Persistence & Queue Engine.
 *
 * Responsibilities:
 *  1. Durable IndexedDB persistence of E3 operations (`opLog`), documents, snapshots,
 *     syncState checkpoints, and local metrics.
 *  2. Per-document pending operation queues with separate `local` and `cloud` progress.
 *  3. Exponential backoff retries (1s, 2s, 4s, 8s, 16s, 30s cap).
 *  4. Full reload / browser-restart recovery into E3 (`RgaEngine`).
 *  5. Persisted `offlineSince` duration tracking and 12h (`extended`) / 24h (`longterm`) flags.
 *  6. Safe storage failure handling with in-memory fallback buffering.
 *  7. Clean integration interfaces for E1 (network classification) and E4 (transport).
 */
export class E2Engine {
  constructor({
    userId = 'default',
    dbProvider = getDb,
    now = () => Date.now(),
    setTimer,
    clearTimer,
    eventTarget,
  } = {}) {
    this.userId = userId || 'default';
    this.now = now;
    this.emitter = new E2EventEmitter();

    this.storage = new E2Storage({
      dbProvider,
      emitter: this.emitter,
      now,
    });

    this.checkpointManager = new CheckpointManager({
      storage: this.storage,
      emitter: this.emitter,
      now,
    });

    this.retryManager = new RetryManager({
      checkpointManager: this.checkpointManager,
      emitter: this.emitter,
      now,
      ...(setTimer ? { setTimer } : {}),
      ...(clearTimer ? { clearTimer } : {}),
    });

    this.operationQueue = new OperationQueue({
      storage: this.storage,
      checkpointManager: this.checkpointManager,
      retryManager: this.retryManager,
      emitter: this.emitter,
      now,
    });

    this.offlineTracker = new OfflineTracker({
      storage: this.storage,
      emitter: this.emitter,
      userId: this.userId,
      now,
      ...(eventTarget !== undefined ? { eventTarget } : {}),
    });

    this.recoveryManager = new RecoveryManager({
      storage: this.storage,
      operationQueue: this.operationQueue,
      checkpointManager: this.checkpointManager,
      offlineTracker: this.offlineTracker,
      emitter: this.emitter,
    });
  }

  /**
   * Initializes E2 on startup, attaches browser connectivity listeners, and runs
   * workspace recovery for the authenticated user.
   */
  async initialize({ userId = this.userId, attachListeners = true } = {}) {
    this.userId = userId || 'default';
    this.offlineTracker.setUserId(this.userId);
    if (attachListeners) {
      this.offlineTracker.attachBrowserListeners();
    }
    return this.recoveryManager.recoverWorkspace({ userId: this.userId });
  }

  /**
   * Subscribes to an E2 event (`E2_EVENTS.*`). Returns an unsubscribe function.
   */
  on(event, listener) {
    return this.emitter.on(event, listener);
  }

  off(event, listener) {
    this.emitter.off(event, listener);
  }

  // ---------------------------------------------------------------------------
  // E3 -> E2 Operation Persistence & Snapshot Interface
  // ---------------------------------------------------------------------------

  async persistOperation(documentId, op, { userId = this.userId } = {}) {
    return this.operationQueue.enqueueOperation(documentId, op, { userId });
  }

  async persistOperations(documentId, ops = [], { userId = this.userId } = {}) {
    return this.operationQueue.enqueueOperationsBatch(documentId, ops, { userId });
  }

  async saveDocument(doc) {
    return this.storage.saveDocumentRecord(doc);
  }

  async getDocument(documentId) {
    return this.storage.getDocumentRecord(documentId);
  }

  async saveSnapshot({ docId, content, versionVector, rgaNodes, userId = this.userId }) {
    return this.storage.saveSnapshot({
      docId,
      userId,
      content,
      versionVector,
      rgaNodes,
    });
  }

  async getSnapshot(documentId) {
    return this.storage.getSnapshot(documentId);
  }

  async recordLocalMetric(metric) {
    return this.storage.saveMetric(metric);
  }

  async getLocalMetrics(documentId = null) {
    return this.storage.getMetricsForDocument(documentId);
  }

  // ---------------------------------------------------------------------------
  // E4 <-> E2 Queue Draining & Transport Interface
  // ---------------------------------------------------------------------------

  async getPendingOperations(documentId, serverId = 'local', options = {}) {
    return this.operationQueue.getPendingOperations(documentId, serverId, options);
  }

  async getPendingCount(documentId, serverId = 'local') {
    return this.operationQueue.getPendingCount(documentId, serverId);
  }

  async markOperationsSending(documentId, operationIds = null, serverId = 'local', options = {}) {
    return this.operationQueue.markOperationsSending(documentId, operationIds, serverId, options);
  }

  async handleAcknowledgement(documentId, serverId, acknowledgedOps = [], serverVV = null) {
    return this.operationQueue.handleAcknowledgement(
      documentId,
      serverId,
      acknowledgedOps,
      serverVV,
    );
  }

  async handleSendFailure(documentId, operationIds = [], serverId = 'local', options = {}) {
    return this.operationQueue.handleSendFailure(documentId, operationIds, serverId, options);
  }

  async getSyncState(documentId, serverId = 'local') {
    return this.operationQueue.getSyncState(documentId, serverId);
  }

  async restorePendingOperations(documentId) {
    return this.operationQueue.restorePendingOperations(documentId);
  }

  async recoverDocument(documentId, options = {}) {
    return this.recoveryManager.recoverDocument(documentId, {
      userId: this.userId,
      ...options,
    });
  }

  // ---------------------------------------------------------------------------
  // E1 -> E2 Connectivity & Offline Duration Interface
  // ---------------------------------------------------------------------------

  async updateServerConnectivity(serverId, reachable) {
    return this.offlineTracker.updateServerReachability(serverId, reachable);
  }

  async setOfflineState(isOffline, timestampMs) {
    if (isOffline) {
      return this.offlineTracker.markOffline(timestampMs);
    }
    return this.offlineTracker.markOnline();
  }

  getOfflineStatus() {
    return this.offlineTracker.getStatus();
  }

  getMemoryBufferStatus() {
    return this.storage.getMemoryBufferStatus();
  }

  async flushMemoryFallback() {
    return this.storage.flushMemoryFallback();
  }

  async recalculateOfflineDuration() {
    return this.offlineTracker.recalculate();
  }

  /**
   * Cleans up active retry timers and browser listeners without touching persisted data.
   */
  shutdown() {
    this.retryManager.cancelAll();
    this.offlineTracker.detachBrowserListeners();
  }
}

export { E2_EVENTS };
