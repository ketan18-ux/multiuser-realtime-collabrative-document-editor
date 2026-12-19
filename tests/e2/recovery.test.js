import { describe, it, expect } from 'vitest';
import { resetDbForTesting } from '../../client/src/storage/indexedDB.js';
import { E2Engine, OFFLINE_FLAGS, TWELVE_HOURS_MS } from '../../client/src/engines/e2/index.js';
import { RgaEngine } from '../../server/src/engines/e3/index.js';

describe('E2 Reload & Browser Restart Recovery + E3 Integration (Tests 17–22, 40–41)', () => {
  it('17, 18, 19, 20, 21, 22, 40 & 41. recovers unsynchronized operations, checkpoints, offline duration, and reconstructs E3 after browser restart', async () => {
    const startClock = 1_700_000_000_000;
    let currentClock = startClock;

    // --- SESSION 1: User edits document, partially syncs local, goes offline, and mid-send crash occurs ---
    const e2Session1 = new E2Engine({
      userId: 'user-recover',
      now: () => currentClock,
    });

    await e2Session1.saveDocument({
      id: 'doc-recover',
      ownerId: 'user-recover',
      title: 'Resilient Doc',
      content: '',
    });

    const e3Session1 = new RgaEngine({ docId: 'doc-recover', siteId: 'siteRecover' });
    const ops1 = e3Session1.localInsert(0, 'Hello ');
    const ops2 = e3Session1.localInsert(6, 'Offline World');
    const [delOp] = e3Session1.localDelete(5, 1); // delete space -> "HelloOffline World"
    const allOps = [...ops1, ...ops2, delOp];

    // 40. E3 operations are persisted by E2
    await e2Session1.persistOperations('doc-recover', allOps);

    // Local server acknowledged ops1 ("Hello "), Cloud server acknowledged nothing yet
    await e2Session1.handleAcknowledgement('doc-recover', 'local', ops1, { siteRecover: 6 });

    // Mark next 3 ops as SENDING to simulate browser closing mid-transmission
    await e2Session1.markOperationsSending('doc-recover', ops2.slice(0, 3), 'local');

    // User goes offline at startClock
    await e2Session1.setOfflineState(true, startClock);

    // Simulate closing the browser and closing the IndexedDB connection (without deleting data)
    e2Session1.shutdown();
    await resetDbForTesting(false);

    // --- SESSION 2: 14 hours later, user reopens browser ---
    currentClock = startClock + TWELVE_HOURS_MS + 2 * 3600_000; // +14 hours
    const e2Session2 = new E2Engine({
      userId: 'user-recover',
      now: () => currentClock,
    });

    const workspaceRecovery = await e2Session2.initialize({
      userId: 'user-recover',
      attachListeners: false,
    });

    // 21. Offline timestamp and 12h extended flag are restored
    expect(workspaceRecovery.offlineStatus.isOffline).toBe(true);
    expect(workspaceRecovery.offlineStatus.offlineSince).toBe(startClock);
    expect(workspaceRecovery.offlineStatus.flag).toBe(OFFLINE_FLAGS.EXTENDED);

    const docRecovery = workspaceRecovery.documentRecoveries['doc-recover'];
    expect(docRecovery).toBeDefined();
    expect(docRecovery.recoveryOutcome).toBe(`restored ${allOps.length}/${allOps.length}`);

    // 41. E2 restores operations in a format accepted by E3 and reproduces exact document text
    expect(docRecovery.text).toBe('HelloOffline World');
    expect(docRecovery.engine.getText()).toBe(e3Session1.getText());

    // 20 & 22. Interrupted SENDING operations are reset to PENDING, and separate checkpoints are restored
    expect(docRecovery.checkpoints.local.serverVersionVector).toEqual({ siteRecover: 6 });
    expect(docRecovery.checkpoints.cloud.serverVersionVector).toEqual({});
    expect(docRecovery.pendingLocal).toHaveLength(ops2.length + 1); // 13 + 1 = 14 ops pending for local
    expect(docRecovery.pendingCloud).toHaveLength(allOps.length); // all 20 ops pending for cloud

    e2Session2.shutdown();
  });
});
