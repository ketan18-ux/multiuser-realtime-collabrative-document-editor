import { describe, it, expect } from 'vitest';
import { getDb } from '../../client/src/storage/indexedDB.js';
import {
  E2Engine,
  E2StorageError,
  E2_EVENTS,
  classifyStorageError,
} from '../../client/src/engines/e2/index.js';
import { RgaEngine, OperationValidationError } from '../../server/src/engines/e3/index.js';

describe('E2 Storage Failure Handling (Tests 35–39)', () => {
  it('35. handles IndexedDB transaction failure safely, emits storageError, and buffers op in memory', async () => {
    let shouldFail = true;
    const realDbProvider = getDb;

    const e2 = new E2Engine({
      userId: 'user-fail',
      dbProvider: async () => {
        if (shouldFail) {
          const err = new Error('Simulated transaction abort');
          err.name = 'AbortError';
          throw err;
        }
        return realDbProvider();
      },
    });

    const errors = [];
    e2.on(E2_EVENTS.STORAGE_ERROR, (evt) => errors.push(evt));

    const e3 = new RgaEngine({ docId: 'doc-fail', siteId: 'siteA' });
    const [op1] = e3.localInsert(0, 'A');

    // Does NOT falsely claim the operation is persisted when storage fails
    await expect(e2.persistOperation('doc-fail', op1)).rejects.toBeInstanceOf(E2StorageError);
    expect(errors.length).toBeGreaterThanOrEqual(1);
    expect(errors[0].kind).toBe('transaction_failed');

    // Preserved in temporary in-memory fallback buffer so edit is never lost
    expect(e2.storage.memoryFallbackOps.size).toBe(1);

    // When storage recovers, flushing persists the buffered operation to IndexedDB
    shouldFail = false;
    const flushRes = await e2.storage.flushMemoryFallback();
    expect(flushRes.flushedCount).toBe(1);
    expect(e2.storage.memoryFallbackOps.size).toBe(0);

    const stored = await e2.storage.getOperationsForDocument('doc-fail');
    expect(stored).toHaveLength(1);
    expect(stored[0].op).toEqual(op1);
  });

  it('36. detects QuotaExceededError, buffers in memory, and never deletes existing operations', async () => {
    const realDb = await getDb();
    let quotaExceeded = false;

    const e2 = new E2Engine({
      userId: 'user-quota',
      dbProvider: async () => {
        if (quotaExceeded) {
          const quotaErr = new Error('The quota has been exceeded.');
          quotaErr.name = 'QuotaExceededError';
          throw quotaErr;
        }
        return realDb;
      },
    });

    const e3 = new RgaEngine({ docId: 'doc-quota', siteId: 'siteA' });
    const [op1, op2] = e3.localInsert(0, 'AB');

    // First operation succeeds before quota is reached
    await e2.persistOperation('doc-quota', op1);

    // Second operation hits QuotaExceededError
    quotaExceeded = true;
    const errors = [];
    e2.on(E2_EVENTS.STORAGE_ERROR, (evt) => errors.push(evt));

    await expect(e2.persistOperation('doc-quota', op2)).rejects.toMatchObject({
      name: 'E2StorageError',
      kind: 'quota_exceeded',
    });
    expect(errors[0].kind).toBe('quota_exceeded');
    expect(e2.storage.memoryFallbackOps.size).toBe(1);

    // Existing persisted operations in IndexedDB are untouched (never cleared!)
    quotaExceeded = false;
    const stored = await e2.storage.getOperationsForDocument('doc-quota');
    expect(stored).toHaveLength(1);
    expect(stored[0].op).toEqual(op1);
  });

  it('37. rejects invalid operation inputs before touching IndexedDB', async () => {
    const e2 = new E2Engine({ userId: 'user-invalid' });
    await expect(
      e2.persistOperation('doc-1', { id: { site: 'a', seq: 0 }, ts: 1, kind: 'ins', ch: 'A' }),
    ).rejects.toBeInstanceOf(OperationValidationError);

    await expect(
      e2.persistOperations('doc-1', [{ id: { site: 'a', seq: 1 }, ts: 1, kind: 'bad' }]),
    ).rejects.toBeInstanceOf(OperationValidationError);
  });

  it('38 & 39. classifies migration failures (VersionError) and temporary storage unavailability', async () => {
    const versionErr = new Error('Database version downgrade is not allowed');
    versionErr.name = 'VersionError';
    const classifiedMigration = classifyStorageError(versionErr);
    expect(classifiedMigration.kind).toBe('migration_failed');
    expect(classifiedMigration.recoverable).toBe(false);

    const unavailableE2 = new E2Engine({
      userId: 'user-unavail',
      dbProvider: async () => null,
    });
    const e3 = new RgaEngine({ docId: 'doc-u', siteId: 'siteA' });
    const [op1] = e3.localInsert(0, 'Z');

    await expect(unavailableE2.persistOperation('doc-u', op1)).rejects.toMatchObject({
      name: 'E2StorageError',
      kind: 'unavailable',
      recoverable: true,
    });
    expect(unavailableE2.storage.memoryFallbackOps.size).toBe(1);
  });

  it('40. enforces maxMemoryFallbackOps cap, emits memoryLimitReached, and emits memoryLimitCleared after recovery flush', async () => {
    let storageBroken = true;
    const realDbProvider = getDb;
    const e2 = new E2Engine({
      userId: 'user-cap',
      dbProvider: async () => {
        if (storageBroken) {
          throw new Error('IndexedDB unavailable');
        }
        return realDbProvider();
      },
    });
    e2.storage.maxMemoryFallbackOps = 2;

    const events = [];
    e2.on(E2_EVENTS.MEMORY_LIMIT_REACHED, (evt) => events.push({ type: 'reached', evt }));
    e2.on(E2_EVENTS.MEMORY_LIMIT_CLEARED, (evt) => events.push({ type: 'cleared', evt }));

    const e3 = new RgaEngine({ docId: 'doc-cap', siteId: 'siteCap' });
    const [op1, op2, op3] = e3.localInsert(0, 'ABC');

    await expect(e2.persistOperation('doc-cap', op1)).rejects.toMatchObject({ kind: 'unavailable' });
    expect(e2.getMemoryBufferStatus()).toEqual({ size: 1, max: 2, full: false });

    await expect(e2.persistOperation('doc-cap', op2)).rejects.toMatchObject({ kind: 'unavailable' });
    expect(e2.getMemoryBufferStatus()).toEqual({ size: 2, max: 2, full: true });
    expect(events.some((e) => e.type === 'reached')).toBe(true);

    // Next write exceeds cap -> throws memory_limit_exceeded without growing buffer past max
    await expect(e2.persistOperation('doc-cap', op3)).rejects.toMatchObject({
      kind: 'memory_limit_exceeded',
    });
    expect(e2.storage.memoryFallbackOps.size).toBe(2);

    // Recover IndexedDB and flush -> clears fallback buffer and emits memoryLimitCleared
    storageBroken = false;
    const flushRes = await e2.flushMemoryFallback();
    expect(flushRes.flushedCount).toBe(2);
    expect(e2.getMemoryBufferStatus()).toEqual({ size: 0, max: 2, full: false });
    expect(events.some((e) => e.type === 'cleared')).toBe(true);
  });
});
