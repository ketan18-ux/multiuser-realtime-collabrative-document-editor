import { describe, it, expect } from 'vitest';
import {
  E2Engine,
  E2_EVENTS,
  OFFLINE_FLAGS,
  TWELVE_HOURS_MS,
  TWENTY_FOUR_HOURS_MS,
  computeRetryDelayMs,
} from '../../client/src/engines/e2/index.js';
import { RgaEngine } from '../../server/src/engines/e3/index.js';

/**
 * Deterministic fake timer harness for RetryManager so retry backoff tests
 * execute instantaneously without blocking fake-indexeddb's internal event loop.
 */
function createFakeTimerHarness(initialTime = 1_700_000_000_000) {
  let nowMs = initialTime;
  let nextId = 1;
  const timers = new Map();

  return {
    now: () => nowMs,
    setNow: (t) => {
      nowMs = t;
    },
    setTimer: (fn, delayMs) => {
      const id = nextId++;
      timers.set(id, { id, fn, dueAt: nowMs + delayMs, delayMs });
      return id;
    },
    clearTimer: (id) => {
      timers.delete(id);
    },
    async advanceBy(ms) {
      nowMs += ms;
      for (const [id, entry] of Array.from(timers.entries())) {
        if (entry.dueAt <= nowMs) {
          timers.delete(id);
          await entry.fn();
        }
      }
    },
    get activeCount() {
      return timers.size;
    },
  };
}

describe('E2 Exponential Backoff Retry & Offline Duration Flags (Tests 23–34)', () => {
  it('23 & 24. follows exponential backoff schedule 1s, 2s, 4s, 8s, 16s, 30s (capped at 30s)', async () => {
    expect([1, 2, 3, 4, 5, 6, 7, 10].map(computeRetryDelayMs)).toEqual([
      1000,
      2000,
      4000,
      8000,
      16000,
      30000,
      30000,
      30000,
    ]);

    const harness = createFakeTimerHarness();
    const e2 = new E2Engine({
      userId: 'user-retry',
      now: harness.now,
      setTimer: harness.setTimer,
      clearTimer: harness.clearTimer,
    });
    const e3 = new RgaEngine({ docId: 'doc-retry', siteId: 'siteA' });
    const [op1] = e3.localInsert(0, 'A');
    await e2.persistOperation('doc-retry', op1);

    const scheduledDelays = [];
    e2.on(E2_EVENTS.RETRY_SCHEDULED, (evt) => scheduledDelays.push(evt.delayMs));

    let callbackFires = 0;
    for (const expectedDelay of [1000, 2000, 4000, 8000, 16000, 30000, 30000]) {
      const failure = await e2.handleSendFailure('doc-retry', [op1], 'local', {
        error: new Error('Network timeout'),
        onRetry: () => {
          callbackFires += 1;
        },
      });
      expect(failure.retry.delayMs).toBe(expectedDelay);
      await harness.advanceBy(expectedDelay);
    }

    expect(callbackFires).toBe(7);
    expect(scheduledDelays).toEqual([1000, 2000, 4000, 8000, 16000, 30000, 30000]);

    // Operation identity remains completely unchanged after 7 retries
    const [pendingOp] = await e2.getPendingOperations('doc-retry', 'local');
    expect(pendingOp).toEqual(op1);
  });

  it('25, 26 & 27. prevents multiple retry timers, supports cancellation, and resets retry state on success', async () => {
    const harness = createFakeTimerHarness();
    const e2 = new E2Engine({
      userId: 'user-retry-2',
      now: harness.now,
      setTimer: harness.setTimer,
      clearTimer: harness.clearTimer,
    });
    const e3 = new RgaEngine({ docId: 'doc-r2', siteId: 'siteA' });
    const [op1] = e3.localInsert(0, 'X');
    await e2.persistOperation('doc-r2', op1);

    let fired = 0;
    const first = await e2.handleSendFailure('doc-r2', [op1], 'local', {
      onRetry: () => {
        fired += 1;
      },
    });
    // Attempting to schedule a second retry while one is already active returns the existing timer
    const second = await e2.handleSendFailure('doc-r2', [op1], 'local', {
      onRetry: () => {
        fired += 1;
      },
    });
    expect(second.retry.timerId).toBe(first.retry.timerId);
    expect(second.retry.attempt).toBe(1);
    expect(harness.activeCount).toBe(1);

    // 25. Cancel the retry timer before it fires
    expect(e2.retryManager.cancelRetry('doc-r2', 'local', { preserveAttemptCount: true })).toBe(true);
    await harness.advanceBy(5000);
    expect(fired).toBe(0);

    // Schedule attempt 2 (2000ms), then succeed via handleAcknowledgement -> resets attempt count to 0
    const attempt2 = await e2.handleSendFailure('doc-r2', [op1], 'local');
    expect(attempt2.retry.delayMs).toBe(2000);

    await e2.handleAcknowledgement('doc-r2', 'local', [op1], { siteA: 1 });
    expect(e2.retryManager.getAttemptCount('doc-r2', 'local')).toBe(0);
    expect(e2.retryManager.hasActiveTimer('doc-r2', 'local')).toBe(false);
    expect(harness.activeCount).toBe(0);
  });

  it('28, 29, 30, 31, 32, 33 & 34. tracks offline duration accurately across 12h and 24h thresholds, preserves across reload, and resets on reconnect', async () => {
    const t0 = 1_700_000_000_000;
    let clock = t0;

    const e2 = new E2Engine({
      userId: 'user-offline',
      now: () => clock,
    });

    const flagChanges = [];
    e2.on(E2_EVENTS.OFFLINE_FLAG_CHANGED, (evt) => flagChanges.push(evt.flag));

    // Go offline at t0
    await e2.setOfflineState(true, t0);

    // 28. Below 12 hours (11h 59m 59s) -> 'none' (normal offline)
    clock = t0 + TWELVE_HOURS_MS - 1000;
    let status = await e2.recalculateOfflineDuration();
    expect(status.isOffline).toBe(true);
    expect(status.flag).toBe(OFFLINE_FLAGS.NONE);

    // 29. Exactly 12 hours -> 'extended'
    clock = t0 + TWELVE_HOURS_MS;
    status = await e2.recalculateOfflineDuration();
    expect(status.flag).toBe(OFFLINE_FLAGS.EXTENDED);
    expect(status.durationMs).toBe(TWELVE_HOURS_MS);

    // 30. Between 12 and 24 hours (18 hours) -> 'extended'
    clock = t0 + 18 * 3600_000;
    status = await e2.recalculateOfflineDuration();
    expect(status.flag).toBe(OFFLINE_FLAGS.EXTENDED);

    // 33. Reload at 18 hours preserves offlineSince (t0) and duration (18h)
    const reloadedE2 = new E2Engine({
      userId: 'user-offline',
      now: () => clock,
    });
    const restored = await reloadedE2.offlineTracker.restore();
    expect(restored.offlineSince).toBe(t0);
    expect(restored.durationMs).toBe(18 * 3600_000);
    expect(restored.flag).toBe(OFFLINE_FLAGS.EXTENDED);

    // 31. Exactly 24 hours -> 'longterm'
    clock = t0 + TWENTY_FOUR_HOURS_MS;
    status = await e2.recalculateOfflineDuration();
    expect(status.flag).toBe(OFFLINE_FLAGS.LONGTERM);

    // 32. Beyond 24 hours (36 hours) -> 'longterm'
    clock = t0 + 36 * 3600_000;
    status = await e2.recalculateOfflineDuration();
    expect(status.flag).toBe(OFFLINE_FLAGS.LONGTERM);

    // 34. Connectivity restoration resets the active offline interval and flag to 'none'
    const onlineStatus = await e2.updateServerConnectivity('local', true);
    expect(onlineStatus.isOffline).toBe(false);
    expect(onlineStatus.offlineSince).toBeNull();
    expect(onlineStatus.durationMs).toBe(0);
    expect(onlineStatus.flag).toBe(OFFLINE_FLAGS.NONE);

    expect(flagChanges).toEqual([
      OFFLINE_FLAGS.EXTENDED,
      OFFLINE_FLAGS.LONGTERM,
      OFFLINE_FLAGS.NONE,
    ]);
  });
});
