import { getDb } from '../../../storage/indexedDB.js';
import { validateAndNormalizeOperation } from '../../../../../server/src/engines/e3/operations/operationValidator.js';
import { E2_EVENTS } from '../events/e2EventEmitter.js';

export const QUEUE_STATES = Object.freeze({
  CREATED: 'created',
  PERSISTED: 'persisted',
  PENDING: 'pending',
  SENDING: 'sending',
  ACKNOWLEDGED: 'acknowledged',
});

export const SERVER_TARGETS = Object.freeze(['local', 'cloud']);

export class E2StorageError extends Error {
  constructor(message, { kind = 'transaction_failed', cause = null, recoverable = true } = {}) {
    super(message);
    this.name = 'E2StorageError';
    this.kind = kind;
    this.cause = cause;
    this.recoverable = recoverable;
  }
}

/**
 * Classifies native IndexedDB / DOMException errors into structured E2StorageError instances.
 */
export function classifyStorageError(err) {
  if (err instanceof E2StorageError) return err;
  const name = err?.name || '';
  const message = err?.message || String(err);

  if (
    name === 'QuotaExceededError' ||
    /quota/i.test(name) ||
    /quota/i.test(message)
  ) {
    return new E2StorageError('Browser storage quota exceeded. Pending edits are held in memory.', {
      kind: 'quota_exceeded',
      cause: err,
      recoverable: true,
    });
  }

  if (name === 'VersionError' || /migration|upgrade/i.test(message)) {
    return new E2StorageError('IndexedDB schema migration failed.', {
      kind: 'migration_failed',
      cause: err,
      recoverable: false,
    });
  }

  if (
    name === 'InvalidStateError' ||
    name === 'SecurityError' ||
    /unavailable|closed|disabled/i.test(message)
  ) {
    return new E2StorageError('IndexedDB storage is temporarily unavailable.', {
      kind: 'unavailable',
      cause: err,
      recoverable: true,
    });
  }

  return new E2StorageError(`IndexedDB transaction failed: ${message}`, {
    kind: 'transaction_failed',
    cause: err,
    recoverable: true,
  });
}

export function buildOpRecordKey(docId, site, seq) {
  return `${docId}:${site}:${seq}`;
}

export function buildSyncStateKey(docId, serverId) {
  return `${docId}:${serverId}`;
}

/**
 * E2 Durable Storage Manager wrapping IndexedDB (`documents`, `opLog`, `syncState`,
 * `snapshots`, `metrics`) with safe error handling and an in-memory safety fallback buffer.
 */
export class E2Storage {
  constructor({
    dbProvider = getDb,
    emitter = null,
    maxMemoryFallbackOps = 5000,
    now = () => Date.now(),
  } = {}) {
    this.dbProvider = dbProvider;
    this.emitter = emitter;
    this.maxMemoryFallbackOps = maxMemoryFallbackOps;
    this.now = now;

    /**
     * Temporary in-memory safety buffer used ONLY when IndexedDB fails (e.g. quota exceeded
     * or storage unavailable) so user edits are never silently discarded.
     * @type {Map<string, object>} opKey -> record
     */
    this.memoryFallbackOps = new Map();
    this.#memoryLimitNotified = false;
  }

  #memoryLimitNotified;

  isMemoryBufferFull() {
    return this.memoryFallbackOps.size >= this.maxMemoryFallbackOps;
  }

  getMemoryBufferStatus() {
    return {
      size: this.memoryFallbackOps.size,
      max: this.maxMemoryFallbackOps,
      full: this.isMemoryBufferFull(),
    };
  }

  #updateMemoryBufferEvents(docId = null) {
    const full = this.isMemoryBufferFull();
    if (full && !this.#memoryLimitNotified) {
      this.#memoryLimitNotified = true;
      this.emitter?.emit(E2_EVENTS.MEMORY_LIMIT_REACHED, {
        docId,
        ...this.getMemoryBufferStatus(),
      });
    } else if (!full && this.#memoryLimitNotified) {
      this.#memoryLimitNotified = false;
      this.emitter?.emit(E2_EVENTS.MEMORY_LIMIT_CLEARED, {
        docId,
        ...this.getMemoryBufferStatus(),
      });
    }
  }

  async #db() {
    try {
      const db = await this.dbProvider();
      if (!db) {
        throw new E2StorageError('IndexedDB database connection is unavailable.', {
          kind: 'unavailable',
        });
      }
      return db;
    } catch (err) {
      const classified = classifyStorageError(err);
      this.emitter?.emit(E2_EVENTS.STORAGE_ERROR, {
        error: classified,
        kind: classified.kind,
        message: classified.message,
      });
      throw classified;
    }
  }

  #isoNow() {
    return new Date(this.now()).toISOString();
  }

  // ---------------------------------------------------------------------------
  // A. documents store
  // ---------------------------------------------------------------------------

  async saveDocumentRecord(doc) {
    if (!doc?.id && !doc?.documentId) {
      throw new E2StorageError('Document record requires an id or documentId.', {
        kind: 'corrupted_data',
        recoverable: false,
      });
    }
    try {
      const db = await this.#db();
      const id = doc.id || doc.documentId;
      const existing = await db.get('documents', id);
      const timestamp = this.#isoNow();
      const record = {
        ...existing,
        ...doc,
        id,
        documentId: id,
        updatedAt: doc.updatedAt || existing?.updatedAt || timestamp,
        lastAccessedAt: timestamp,
      };
      await db.put('documents', record);
      return record;
    } catch (err) {
      const classified = classifyStorageError(err);
      this.emitter?.emit(E2_EVENTS.STORAGE_ERROR, {
        error: classified,
        kind: classified.kind,
        message: classified.message,
      });
      throw classified;
    }
  }

  async getDocumentRecord(docId) {
    const db = await this.#db();
    return (await db.get('documents', docId)) ?? null;
  }

  async listDocumentRecordsForUser(userId) {
    const db = await this.#db();
    const docs = userId
      ? await db.getAllFromIndex('documents', 'ownerId', userId)
      : await db.getAll('documents');
    return docs.sort((a, b) => new Date(b.updatedAt || 0) - new Date(a.updatedAt || 0));
  }

  // ---------------------------------------------------------------------------
  // B. opLog store
  // ---------------------------------------------------------------------------

  /**
   * Validates an E3 operation (without changing its identity, seq, or Lamport ts)
   * and persists it durably to IndexedDB `opLog`.
   *
   * If IndexedDB throws (e.g. QuotaExceededError or transaction error), holds the
   * operation in `memoryFallbackOps`, emits `storageError`, and rethrows `E2StorageError`
   * so callers never falsely mark an unpersisted operation as saved.
   */
  async persistOperation(docId, rawOp, { userId = null } = {}) {
    if (!docId || typeof docId !== 'string') {
      throw new E2StorageError('persistOperation requires a valid documentId.', {
        kind: 'corrupted_data',
        recoverable: false,
      });
    }

    // Validate operation compatibility with E3 without mutating identity/seq/ts
    const validatedOp = validateAndNormalizeOperation(rawOp);
    // Preserve exact operation payload while keeping normalized fields
    const opKey = buildOpRecordKey(docId, validatedOp.id.site, validatedOp.id.seq);
    const createdAt = this.#isoNow();

    const record = {
      opKey,
      docId,
      userId,
      site: validatedOp.id.site,
      seq: validatedOp.id.seq,
      ts: validatedOp.ts,
      kind: validatedOp.kind,
      op: validatedOp,
      createdAt,
      lifecycleState: QUEUE_STATES.PENDING,
      status: {
        local: QUEUE_STATES.PENDING,
        cloud: QUEUE_STATES.PENDING,
      },
      acknowledgedAt: {
        local: null,
        cloud: null,
      },
      retryCount: {
        local: 0,
        cloud: 0,
      },
    };

    try {
      const db = await this.#db();
      const tx = db.transaction('opLog', 'readwrite');
      const existing = await tx.store.get(opKey);
      if (existing) {
        await tx.done;
        return { persisted: true, duplicate: true, record: existing };
      }
      await tx.store.put(record);
      await tx.done;

      // Remove from temporary memory fallback if it was there from an earlier error
      this.memoryFallbackOps.delete(opKey);
      this.#updateMemoryBufferEvents(docId);

      this.emitter?.emit(E2_EVENTS.OPERATION_PERSISTED, {
        docId,
        op: validatedOp,
        opKey,
        record,
      });

      return { persisted: true, duplicate: false, record };
    } catch (err) {
      const classified = classifyStorageError(err);
      if (this.memoryFallbackOps.size < this.maxMemoryFallbackOps) {
        this.memoryFallbackOps.set(opKey, {
          ...record,
          lifecycleState: QUEUE_STATES.CREATED,
          inMemoryFallback: true,
        });
        this.#updateMemoryBufferEvents(docId);
      } else {
        this.#updateMemoryBufferEvents(docId);
        const limitErr = new E2StorageError(
          `In-memory fallback buffer limit reached (${this.maxMemoryFallbackOps} operations). Editing paused until storage recovers.`,
          {
            kind: 'memory_limit_exceeded',
            cause: err,
            recoverable: true,
          },
        );
        this.emitter?.emit(E2_EVENTS.STORAGE_ERROR, {
          docId,
          opKey,
          error: limitErr,
          kind: limitErr.kind,
          message: limitErr.message,
          bufferedInMemory: false,
        });
        throw limitErr;
      }
      this.emitter?.emit(E2_EVENTS.STORAGE_ERROR, {
        docId,
        opKey,
        error: classified,
        kind: classified.kind,
        message: classified.message,
        bufferedInMemory: this.memoryFallbackOps.has(opKey),
      });
      throw classified;
    }
  }

  /**
   * Persists a batch of E3 operations inside a single IndexedDB transaction.
   */
  async persistOperationsBatch(docId, rawOps = [], { userId = null } = {}) {
    if (!docId || typeof docId !== 'string') {
      throw new E2StorageError('persistOperationsBatch requires a valid documentId.', {
        kind: 'corrupted_data',
        recoverable: false,
      });
    }
    if (!Array.isArray(rawOps)) {
      throw new E2StorageError('persistOperationsBatch expects an array of operations.', {
        kind: 'corrupted_data',
        recoverable: false,
      });
    }
    if (rawOps.length === 0) {
      return { persistedCount: 0, duplicateCount: 0, records: [] };
    }

    // Validate all operations up-front before opening the transaction
    const validatedOps = rawOps.map((op) => validateAndNormalizeOperation(op));
    const createdAt = this.#isoNow();
    const preparedRecords = validatedOps.map((op) => ({
      opKey: buildOpRecordKey(docId, op.id.site, op.id.seq),
      docId,
      userId,
      site: op.id.site,
      seq: op.id.seq,
      ts: op.ts,
      kind: op.kind,
      op,
      createdAt,
      lifecycleState: QUEUE_STATES.PENDING,
      status: {
        local: QUEUE_STATES.PENDING,
        cloud: QUEUE_STATES.PENDING,
      },
      acknowledgedAt: {
        local: null,
        cloud: null,
      },
      retryCount: {
        local: 0,
        cloud: 0,
      },
    }));

    try {
      const db = await this.#db();
      const tx = db.transaction('opLog', 'readwrite');
      let persistedCount = 0;
      let duplicateCount = 0;
      const finalRecords = [];

      for (const rec of preparedRecords) {
        const existing = await tx.store.get(rec.opKey);
        if (existing) {
          duplicateCount += 1;
          finalRecords.push(existing);
        } else {
          await tx.store.put(rec);
          persistedCount += 1;
          finalRecords.push(rec);
        }
      }
      await tx.done;

      for (const rec of preparedRecords) {
        this.memoryFallbackOps.delete(rec.opKey);
        this.emitter?.emit(E2_EVENTS.OPERATION_PERSISTED, {
          docId,
          op: rec.op,
          opKey: rec.opKey,
          record: rec,
        });
      }
      this.#updateMemoryBufferEvents(docId);

      return { persistedCount, duplicateCount, records: finalRecords };
    } catch (err) {
      const classified = classifyStorageError(err);
      let droppedByLimit = false;
      for (const rec of preparedRecords) {
        if (this.memoryFallbackOps.size < this.maxMemoryFallbackOps) {
          this.memoryFallbackOps.set(rec.opKey, {
            ...rec,
            lifecycleState: QUEUE_STATES.CREATED,
            inMemoryFallback: true,
          });
        } else {
          droppedByLimit = true;
        }
      }
      this.#updateMemoryBufferEvents(docId);
      if (droppedByLimit) {
        const limitErr = new E2StorageError(
          `In-memory fallback buffer limit reached (${this.maxMemoryFallbackOps} operations). Editing paused until storage recovers.`,
          {
            kind: 'memory_limit_exceeded',
            cause: err,
            recoverable: true,
          },
        );
        this.emitter?.emit(E2_EVENTS.STORAGE_ERROR, {
          docId,
          error: limitErr,
          kind: limitErr.kind,
          message: limitErr.message,
          bufferedInMemory: false,
        });
        throw limitErr;
      }
      this.emitter?.emit(E2_EVENTS.STORAGE_ERROR, {
        docId,
        error: classified,
        kind: classified.kind,
        message: classified.message,
        bufferedInMemory: true,
      });
      throw classified;
    }
  }

  /**
   * Attempts to flush any operations held in the temporary in-memory safety buffer
   * into IndexedDB when storage becomes available again.
   */
  async flushMemoryFallback() {
    if (this.memoryFallbackOps.size === 0) {
      return { flushedCount: 0, remainingCount: 0 };
    }
    const entries = Array.from(this.memoryFallbackOps.values());
    let flushedCount = 0;
    for (const item of entries) {
      await this.persistOperation(item.docId, item.op, { userId: item.userId });
      flushedCount += 1;
    }
    return {
      flushedCount,
      remainingCount: this.memoryFallbackOps.size,
    };
  }

  /**
   * Retrieves all operation log records for `docId`, ordered deterministically by
   * Lamport timestamp `ts`, `site`, and `seq`.
   */
  async getOperationsForDocument(docId) {
    const db = await this.#db();
    const records = await db.getAllFromIndex('opLog', 'byDocId', docId);
    return records.sort((a, b) => {
      if (a.ts !== b.ts) return a.ts - b.ts;
      if (a.site !== b.site) return a.site < b.site ? -1 : 1;
      return a.seq - b.seq;
    });
  }

  /**
   * Updates operation records inside a single readwrite transaction.
   */
  async updateOperationRecords(opKeys, updaterFn) {
    const db = await this.#db();
    const tx = db.transaction('opLog', 'readwrite');
    const updated = [];
    for (const key of opKeys) {
      const existing = await tx.store.get(key);
      if (!existing) continue;
      const next = updaterFn(existing);
      if (next) {
        await tx.store.put(next);
        updated.push(next);
      }
    }
    await tx.done;
    return updated;
  }

  // ---------------------------------------------------------------------------
  // C. syncState store
  // ---------------------------------------------------------------------------

  async getSyncStateRecord(stateKey) {
    const db = await this.#db();
    return (await db.get('syncState', stateKey)) ?? null;
  }

  async putSyncStateRecord(record) {
    if (!record?.stateKey) {
      throw new E2StorageError('syncState record requires a stateKey.', {
        kind: 'corrupted_data',
        recoverable: false,
      });
    }
    try {
      const db = await this.#db();
      const next = {
        ...record,
        updatedAt: this.#isoNow(),
      };
      await db.put('syncState', next);
      return next;
    } catch (err) {
      const classified = classifyStorageError(err);
      this.emitter?.emit(E2_EVENTS.STORAGE_ERROR, {
        error: classified,
        kind: classified.kind,
        message: classified.message,
      });
      throw classified;
    }
  }

  async getSyncStatesForDocument(docId) {
    const db = await this.#db();
    return db.getAllFromIndex('syncState', 'byDocId', docId);
  }

  // ---------------------------------------------------------------------------
  // D. snapshots store
  // ---------------------------------------------------------------------------

  async saveSnapshot({ docId, userId = null, content = '', versionVector = {}, rgaNodes = null }) {
    if (!docId) {
      throw new E2StorageError('saveSnapshot requires a docId.', {
        kind: 'corrupted_data',
        recoverable: false,
      });
    }
    try {
      const db = await this.#db();
      const record = {
        docId,
        userId,
        content,
        versionVector: { ...versionVector },
        ...(rgaNodes ? { rgaNodes } : {}),
        createdAt: this.#isoNow(),
      };
      await db.put('snapshots', record);
      return record;
    } catch (err) {
      const classified = classifyStorageError(err);
      this.emitter?.emit(E2_EVENTS.STORAGE_ERROR, {
        error: classified,
        kind: classified.kind,
        message: classified.message,
      });
      throw classified;
    }
  }

  async getSnapshot(docId) {
    const db = await this.#db();
    return (await db.get('snapshots', docId)) ?? null;
  }

  // ---------------------------------------------------------------------------
  // E. metrics store
  // ---------------------------------------------------------------------------

  async saveMetric({
    docId = null,
    server = 'local',
    mode = 'queue',
    payloadBytes = 0,
    fullBytes = 0,
    duplicates = 0,
    held = 0,
    success = true,
    converged = null,
    recoveryOutcome = null,
  }) {
    try {
      const db = await this.#db();
      const record = {
        docId,
        server,
        mode,
        payloadBytes,
        fullBytes,
        duplicates,
        held,
        success: Boolean(success),
        converged: converged === null || converged === undefined ? null : Boolean(converged),
        recoveryOutcome,
        createdAt: this.#isoNow(),
      };
      const id = await db.add('metrics', record);
      return { ...record, id };
    } catch (err) {
      const classified = classifyStorageError(err);
      this.emitter?.emit(E2_EVENTS.STORAGE_ERROR, {
        error: classified,
        kind: classified.kind,
        message: classified.message,
      });
      throw classified;
    }
  }

  async getMetricsForDocument(docId = null) {
    const db = await this.#db();
    if (docId) {
      return db.getAllFromIndex('metrics', 'byDocId', docId);
    }
    return db.getAll('metrics');
  }

  async deleteMetricsByIds(ids = []) {
    if (!Array.isArray(ids) || ids.length === 0) return;
    const db = await this.#db();
    const tx = db.transaction('metrics', 'readwrite');
    for (const id of ids) {
      await tx.store.delete(id);
    }
    await tx.done;
  }
}
