import { describe, it, expect } from 'vitest';
import {
  E1Engine,
  EndpointSelector,
  ENDPOINTS,
  NETWORK_QUALITY,
  SYNC_MODES,
} from '../../client/src/engines/e1/index.js';
import { E2Engine } from '../../client/src/engines/e2/index.js';
import { RgaEngine } from '../../server/src/engines/e3/index.js';

describe('E1 Endpoint Selection & E2/E3 Integration (Tests 26–38)', () => {
  it('26 & 28. prefers local server when quality is not worse than cloud, and switches to cloud when cloud quality is superior', () => {
    const selector = new EndpointSelector({ initialEndpoint: ENDPOINTS.LOCAL });

    // Both Good -> local preferred
    let res = selector.select({
      local: { classification: NETWORK_QUALITY.GOOD, rttMs: 25 },
      cloud: { classification: NETWORK_QUALITY.GOOD, rttMs: 40 },
    });
    expect(res.endpoint).toBe(ENDPOINTS.LOCAL);

    // Local degrades to Low while Cloud is Good -> selects Cloud
    res = selector.select({
      local: { classification: NETWORK_QUALITY.LOW, rttMs: 450 },
      cloud: { classification: NETWORK_QUALITY.GOOD, rttMs: 60 },
    });
    expect(res.endpoint).toBe(ENDPOINTS.CLOUD);
    expect(res.activeMode).toBe(SYNC_MODES.FULL);
  });

  it('27, 29 & 30. falls back immediately to cloud when local is offline, selects none when both are offline, and requires 2 consecutive samples before switching cloud -> local', () => {
    const selector = new EndpointSelector({ initialEndpoint: ENDPOINTS.LOCAL });

    // 27. Local becomes Offline while Cloud is Low -> immediate fallback to Cloud
    let res = selector.select({
      local: { classification: NETWORK_QUALITY.OFFLINE, rttMs: null },
      cloud: { classification: NETWORK_QUALITY.LOW, rttMs: 350 },
    });
    expect(res.endpoint).toBe(ENDPOINTS.CLOUD);
    expect(res.activeMode).toBe(SYNC_MODES.DELTA);

    // 30. Local recovers to Low (equal to Cloud): 1st check stays on Cloud (hysteresis)
    res = selector.select({
      local: { classification: NETWORK_QUALITY.LOW, rttMs: 250 },
      cloud: { classification: NETWORK_QUALITY.LOW, rttMs: 350 },
    });
    expect(res.endpoint).toBe(ENDPOINTS.CLOUD);
    expect(res.localRecoveryStreak).toBe(1);

    // 2nd consecutive check where Local is not worse than Cloud -> switches back to Local!
    res = selector.select({
      local: { classification: NETWORK_QUALITY.LOW, rttMs: 240 },
      cloud: { classification: NETWORK_QUALITY.LOW, rttMs: 350 },
    });
    expect(res.endpoint).toBe(ENDPOINTS.LOCAL);

    // 29. Both endpoints unavailable -> endpoint = 'none', mode = 'queue'
    res = selector.select({
      local: { classification: NETWORK_QUALITY.OFFLINE },
      cloud: { classification: NETWORK_QUALITY.OFFLINE },
    });
    expect(res.endpoint).toBe(ENDPOINTS.NONE);
    expect(res.activeClassification).toBe(NETWORK_QUALITY.OFFLINE);
    expect(res.activeMode).toBe(SYNC_MODES.QUEUE);
  });

  it('31, 32 & 33. communicates connectivity changes to E2, preserves queued operations while offline, and makes queue available upon recovery', async () => {
    const e2 = new E2Engine({ userId: 'user-e1-e2' });
    const e1 = new E1Engine({
      e2Engine: e2,
      initialClassification: NETWORK_QUALITY.GOOD,
      cloudServerUrl: null,
    });
    const e3 = new RgaEngine({ docId: 'doc-sync', siteId: 'siteA' });

    // User creates local edits while online/offline
    const ops = e3.localInsert(0, 'Offline Resilient');
    await e2.persistOperations('doc-sync', ops);
    expect(await e2.getPendingCount('doc-sync', 'local')).toBe(17);

    // E1 detects 3 consecutive timeouts -> transitions to Offline and informs E2
    await e1.recordSample('local', { ok: false, timedOut: true });
    await e1.recordSample('local', { ok: false, timedOut: true });
    await e1.recordSample('local', { ok: false, timedOut: true });

    expect(e1.getStatus().classification).toBe(NETWORK_QUALITY.OFFLINE);
    expect(e1.getStatus().mode).toBe(SYNC_MODES.QUEUE);
    expect(e2.getOfflineStatus().isOffline).toBe(true);

    // 32. Offline classification never deletes or drops queued operations in E2
    expect(await e2.getPendingCount('doc-sync', 'local')).toBe(17);

    // 33. Network recovers (2 consecutive Low or Good samples) -> E1 notifies E2
    await e1.recordSample('local', { rttMs: 300, downlinkMbps: 0.8 });
    await e1.recordSample('local', { rttMs: 280, downlinkMbps: 0.9 });

    expect(e1.getStatus().classification).toBe(NETWORK_QUALITY.LOW);
    expect(e1.getStatus().mode).toBe(SYNC_MODES.DELTA);
    expect(e1.getStatus().endpoint).toBe(ENDPOINTS.LOCAL);
    expect(e2.getOfflineStatus().isOffline).toBe(false);

    // Queued operations remain intact and ready for E4 draining
    const readyForDrain = await e2.getPendingOperations('doc-sync', 'local');
    expect(readyForDrain).toHaveLength(17);
  });

  it('34. uses E3 delta interfaces in Delta and Full modes and suppresses transmission in Queue mode', async () => {
    const e1 = new E1Engine({ initialClassification: NETWORK_QUALITY.GOOD });
    const e3 = new RgaEngine({ docId: 'doc-e1-e3', siteId: 'siteA' });

    e3.localInsert(0, 'Hello World');

    // In Full mode (Good connectivity)
    const fullPlan = e1.prepareAdaptiveSync({
      rgaEngine: e3,
      targetVersionVector: { siteA: 6 },
    });
    expect(fullPlan.shouldTransmit).toBe(true);
    expect(fullPlan.mode).toBe(SYNC_MODES.FULL);
    expect(fullPlan.delta.opCount).toBe(5); // only "World" (seq 7..11)

    // Degrade to Low connectivity (Delta Sync mode)
    await e1.recordSample('local', { rttMs: 400, downlinkMbps: 0.5 });
    await e1.recordSample('local', { rttMs: 420, downlinkMbps: 0.5 });

    const deltaPlan = e1.prepareAdaptiveSync({
      rgaEngine: e3,
      targetVersionVector: { siteA: 6 },
    });
    expect(deltaPlan.shouldTransmit).toBe(true);
    expect(deltaPlan.mode).toBe(SYNC_MODES.DELTA);
    expect(deltaPlan.batchWindowMs).toBe(1000);
    expect(deltaPlan.delta.opCount).toBe(5);

    // Degrade to Offline (Local Queue Only mode)
    await e1.handleBrowserOfflineEvent();
    const queuePlan = e1.prepareAdaptiveSync({
      rgaEngine: e3,
      targetVersionVector: { siteA: 6 },
    });
    expect(queuePlan.shouldTransmit).toBe(false);
    expect(queuePlan.mode).toBe(SYNC_MODES.QUEUE);
    expect(queuePlan.delta).toBeNull();
  });
});
