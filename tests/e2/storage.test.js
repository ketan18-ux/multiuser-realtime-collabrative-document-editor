import { describe, it, expect } from 'vitest';
import { getDb } from '../../client/src/storage/indexedDB.js';
import { E2Engine, E2_EVENTS } from '../../client/src/engines/e2/index.js';
import { RgaEngine } from '../../server/src/engines/e3/index.js';

describe('E2 IndexedDB Storage (Tests 1–7)', () => {
  it('1. initializes IndexedDB v2 with all required object stores and indexes', async () => {
    const db = await getDb();
    expect(db.version).toBe(2);

    const stores = Array.from(db.objectStoreNames);
    expect(stores).toEqual(
      expect.arrayContaining([
        'documents',
        'preferences',
        'opLog',
        'syncState',
        'snapshots',
        'metrics',
      ]),
    );
  });

  it('2 & 3. persists E3 operations with unchanged identity and prevents duplicate records', async () => {
    const e2 = new E2Engine({ userId: 'user-1' });
    const e3 = new RgaEngine({ docId: 'doc-1', siteId: 'siteA' });

    const persistedEvents = [];
    e2.on(E2_EVENTS.OPERATION_PERSISTED, (evt) => persistedEvents.push(evt));

    const [op1, op2] = e3.localInsert(0, 'Hi');

    const res1 = await e2.persistOperation('doc-1', op1);
    expect(res1.persisted).toBe(true);
    expect(res1.duplicate).toBe(false);
    expect(res1.record.op).toEqual(op1);
    expect(res1.record.site).toBe('siteA');
    expect(res1.record.seq).toBe(1);
    expect(res1.record.ts).toBe(1);

    // Persisting the exact same operation again is detected as a duplicate
    const dupRes = await e2.persistOperation('doc-1', op1);
    expect(dupRes.persisted).toBe(true);
    expect(dupRes.duplicate).toBe(true);
    expect(persistedEvents).toHaveLength(1);

    // Batch persist with one existing op and one new op
    const batchRes = await e2.persistOperations('doc-1', [op1, op2]);
    expect(batchRes.persistedCount).toBe(1);
    expect(batchRes.duplicateCount).toBe(1);

    const storedOps = await e2.storage.getOperationsForDocument('doc-1');
    expect(storedOps).toHaveLength(2);
    expect(storedOps.map((r) => r.op)).toEqual([op1, op2]);
  });

  it('4. stores and retrieves local document records scoped to user', async () => {
    const e2 = new E2Engine({ userId: 'user-1' });
    await e2.saveDocument({
      id: 'doc-10',
      ownerId: 'user-1',
      title: 'Offline Spec',
      content: 'Initial text',
    });

    const loaded = await e2.getDocument('doc-10');
    expect(loaded).toMatchObject({
      id: 'doc-10',
      documentId: 'doc-10',
      ownerId: 'user-1',
      title: 'Offline Spec',
    });
    expect(loaded.lastAccessedAt).toBeDefined();
  });

  it('5. stores and retrieves independent syncState records', async () => {
    const e2 = new E2Engine({ userId: 'user-1' });
    const localState = await e2.checkpointManager.updateCheckpoint('doc-1', 'local', {
      serverVersionVector: { siteA: 5 },
      pendingCount: 2,
    });
    const cloudState = await e2.checkpointManager.updateCheckpoint('doc-1', 'cloud', {
      serverVersionVector: { siteA: 3 },
      pendingCount: 4,
    });

    expect(localState.serverVersionVector).toEqual({ siteA: 5 });
    expect(cloudState.serverVersionVector).toEqual({ siteA: 3 });

    const both = await e2.checkpointManager.getBothCheckpoints('doc-1');
    expect(both.local.pendingCount).toBe(2);
    expect(both.cloud.pendingCount).toBe(4);
  });

  it('6. stores and retrieves document snapshots without replacing the operation log', async () => {
    const e2 = new E2Engine({ userId: 'user-1' });
    const e3 = new RgaEngine({ docId: 'doc-snap', siteId: 'siteA' });
    const ops = e3.localInsert(0, 'Snapshot text');

    await e2.persistOperations('doc-snap', ops);
    await e2.saveSnapshot({
      docId: 'doc-snap',
      content: e3.getText(),
      versionVector: e3.getVersionVectorObject(),
    });

    const snap = await e2.getSnapshot('doc-snap');
    expect(snap).toMatchObject({
      docId: 'doc-snap',
      content: 'Snapshot text',
      versionVector: { siteA: 13 },
    });

    // Operation log remains intact alongside the snapshot
    const storedOps = await e2.storage.getOperationsForDocument('doc-snap');
    expect(storedOps).toHaveLength(13);
  });

  it('7. stores and retrieves local synchronization metrics when offline', async () => {
    const e2 = new E2Engine({ userId: 'user-1' });
    const saved = await e2.recordLocalMetric({
      docId: 'doc-1',
      server: 'local',
      mode: 'queue',
      payloadBytes: 320,
      fullBytes: 4096,
      success: true,
      recoveryOutcome: 'restored 5/5',
    });

    expect(saved.id).toBeDefined();
    const list = await e2.getLocalMetrics('doc-1');
    expect(list).toHaveLength(1);
    expect(list[0]).toMatchObject({
      docId: 'doc-1',
      server: 'local',
      mode: 'queue',
      payloadBytes: 320,
      fullBytes: 4096,
      recoveryOutcome: 'restored 5/5',
    });
  });
});
