import { getDb } from '../../storage/indexedDB.js';
import { E2EventEmitter, E2_EVENTS } from './events/e2EventEmitter.js';
import { E2Storage } from './storage/e2Storage.js';
import { CheckpointManager } from './checkpoints/checkpointManager.js';
import { RetryManager } from './retry/retryManager.js';
import { OperationQueue } from './queue/operationQueue.js';
import { OfflineTracker } from './offline/offlineTracker.js';
import { RecoveryManager } from './recovery/recoveryManager.js';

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

  async initialize({ userId = this.userId, attachListeners = true } = {}) {
    this.userId = userId || 'default';
    this.offlineTracker.setUserId(this.userId);
    if (attachListeners) {
      this.offlineTracker.attachBrowserListeners();
    }
    return this.recoveryManager.recoverWorkspace({ userId: this.userId });
  }

  on(event, listener) {
    return this.emitter.on(event, listener);
  }

  off(event, listener) {
    this.emitter.off(event, listener);
  }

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

  shutdown() {
    this.retryManager.cancelAll();
    this.offlineTracker.detachBrowserListeners();
  }
}

export { E2_EVENTS };
