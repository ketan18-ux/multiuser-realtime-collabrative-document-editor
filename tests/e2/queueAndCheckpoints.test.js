import { describe, it, expect } from 'vitest';
import { E2Engine, QUEUE_STATES, SYNC_STATUS } from '../../client/src/engines/e2/index.js';
import { RgaEngine } from '../../server/src/engines/e3/index.js';

describe('E2 Queue Management & Local/Cloud Checkpoints (Tests 8–16)', () => {
  it('8 & 9. retrieves pending operations in causal order and transitions pending -> sending -> acknowledged', async () => {
    const e2 = new E2Engine({ userId: 'user-1' });
    const e3 = new RgaEngine({ docId: 'doc-q', siteId: 'siteA' });
    const ops = e3.localInsert(0, 'ABC');

    await e2.persistOperations('doc-q', ops);

    expect(await e2.getPendingCount('doc-q', 'local')).toBe(3);
    const pending = await e2.getPendingOperations('doc-q', 'local');
    expect(pending).toEqual(ops);

    // Transition to SENDING
    const sendingBatch = await e2.markOperationsSending('doc-q', [ops[0], ops[1]], 'local');
    expect(sendingBatch.operations).toEqual([ops[0], ops[1]]);

    const syncStateWhileSending = await e2.getSyncState('doc-q', 'local');
    expect(syncStateWhileSending.syncStatus).toBe(SYNC_STATUS.SENDING);

    // Non-sending pending query now returns only op[2]
    const remainingUnsent = await e2.getPendingOperations('doc-q', 'local', {
      includeSending: false,
    });
    expect(remainingUnsent).toEqual([ops[2]]);

    // Acknowledge all 3 on local server
    const ackRes = await e2.handleAcknowledgement('doc-q', 'local', ops, { siteA: 3 });
    expect(ackRes.acknowledgedCount).toBe(3);
    expect(ackRes.pendingCount).toBe(0);
    expect(ackRes.checkpoint.syncStatus).toBe(SYNC_STATUS.SYNCED);
    expect(ackRes.checkpoint.serverVersionVector).toEqual({ siteA: 3 });
  });

  it('10. retrieves pending operations in batches respecting maxBatchSize', async () => {
    const e2 = new E2Engine({ userId: 'user-1' });
    const e3 = new RgaEngine({ docId: 'doc-batch', siteId: 'siteA' });
    const ops = e3.localInsert(0, '1234567890'); // 10 ops

    await e2.persistOperations('doc-batch', ops);

    const firstBatch = await e2.getPendingOperations('doc-batch', 'local', { maxBatchSize: 4 });
    expect(firstBatch).toHaveLength(4);
    expect(firstBatch.map((o) => o.id.seq)).toEqual([1, 2, 3, 4]);
  });

  it('11 & 16. handles partial acknowledgments and duplicate acknowledgments safely', async () => {
    const e2 = new E2Engine({ userId: 'user-1' });
    const e3 = new RgaEngine({ docId: 'doc-partial', siteId: 'siteA' });
    const ops = e3.localInsert(0, 'ABCD'); // seq 1..4

    await e2.persistOperations('doc-partial', ops);

    // Server acknowledges only seq 1..2
    const partial = await e2.handleAcknowledgement(
      'doc-partial',
      'local',
      [ops[0], ops[1]],
      { siteA: 2 },
    );
    expect(partial.acknowledgedCount).toBe(2);
    expect(partial.pendingCount).toBe(2);
    expect(partial.checkpoint.syncStatus).toBe(SYNC_STATUS.PENDING);

    // Duplicate acknowledgment of seq 1..2 does not corrupt counts
    const dupAck = await e2.handleAcknowledgement(
      'doc-partial',
      'local',
      [ops[0], ops[1]],
      { siteA: 2 },
    );
    expect(dupAck.acknowledgedCount).toBe(0);
    expect(dupAck.pendingCount).toBe(2);

    // Remaining pending ops for local are seq 3..4
    const remaining = await e2.getPendingOperations('doc-partial', 'local');
    expect(remaining.map((o) => o.id.seq)).toEqual([3, 4]);
  });

  it('12, 13, 14 & 15. maintains separate local and cloud checkpoints and retains operations until both servers acknowledge', async () => {
    const e2 = new E2Engine({ userId: 'user-1' });
    const e3 = new RgaEngine({ docId: 'doc-dual', siteId: 'siteA' });
    const ops = e3.localInsert(0, 'Hello'); // seq 1..5

    await e2.persistOperations('doc-dual', ops);

    // Local server acknowledges all 5 operations (siteA: 5)
    await e2.handleAcknowledgement('doc-dual', 'local', ops, { siteA: 5 });

    // Cloud server acknowledges only the first 2 operations (siteA: 2)
    await e2.handleAcknowledgement('doc-dual', 'cloud', ops.slice(0, 2), { siteA: 2 });

    const localCheckpoint = await e2.getSyncState('doc-dual', 'local');
    const cloudCheckpoint = await e2.getSyncState('doc-dual', 'cloud');

    expect(localCheckpoint.serverVersionVector).toEqual({ siteA: 5 });
    expect(localCheckpoint.pendingCount).toBe(0);
    expect(localCheckpoint.syncStatus).toBe(SYNC_STATUS.SYNCED);

    expect(cloudCheckpoint.serverVersionVector).toEqual({ siteA: 2 });
    expect(cloudCheckpoint.pendingCount).toBe(3);
    expect(cloudCheckpoint.syncStatus).toBe(SYNC_STATUS.PENDING);

    // Local has 0 pending operations, while Cloud still has seq 3, 4, 5 pending!
    expect(await e2.getPendingOperations('doc-dual', 'local')).toEqual([]);
    const cloudPending = await e2.getPendingOperations('doc-dual', 'cloud');
    expect(cloudPending.map((o) => o.id.seq)).toEqual([3, 4, 5]);

    // Now Cloud acknowledges the rest
    await e2.handleAcknowledgement('doc-dual', 'cloud', ops.slice(2), { siteA: 5 });
    expect(await e2.getPendingCount('doc-dual', 'cloud')).toBe(0);

    const records = await e2.storage.getOperationsForDocument('doc-dual');
    expect(records.every((r) => r.lifecycleState === QUEUE_STATES.ACKNOWLEDGED)).toBe(true);
  });
});
