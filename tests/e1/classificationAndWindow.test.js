import { describe, it, expect } from 'vitest';
import {
  classifySample,
  mapQualityToSyncMode,
  NETWORK_QUALITY,
  SYNC_MODES,
  SlidingWindow,
  E1Engine,
} from '../../client/src/engines/e1/index.js';

describe('E1 Network Classification & Three-Sample Sliding Window (Tests 1–9)', () => {
  it('1, 2 & 3. classifies Good, Low, and Offline connectivity and maps to adaptive sync modes', () => {
    expect(classifySample(80, 5.0)).toBe(NETWORK_QUALITY.GOOD);
    expect(mapQualityToSyncMode(NETWORK_QUALITY.GOOD)).toBe(SYNC_MODES.FULL);

    expect(classifySample(450, 5.0)).toBe(NETWORK_QUALITY.LOW);
    expect(classifySample(80, 0.4)).toBe(NETWORK_QUALITY.LOW);
    expect(mapQualityToSyncMode(NETWORK_QUALITY.LOW)).toBe(SYNC_MODES.DELTA);

    expect(classifySample(2500, 5.0)).toBe(NETWORK_QUALITY.OFFLINE);
    expect(classifySample(80, 0.05)).toBe(NETWORK_QUALITY.OFFLINE);
    expect(mapQualityToSyncMode(NETWORK_QUALITY.OFFLINE)).toBe(SYNC_MODES.QUEUE);
  });

  it('4. verifies exact RTT boundary values (200 -> good, 201 -> low, 2000 -> low, 2001 -> offline)', () => {
    expect(classifySample(200, 2.0)).toBe(NETWORK_QUALITY.GOOD);
    expect(classifySample(201, 2.0)).toBe(NETWORK_QUALITY.LOW);
    expect(classifySample(2000, 2.0)).toBe(NETWORK_QUALITY.LOW);
    expect(classifySample(2001, 2.0)).toBe(NETWORK_QUALITY.OFFLINE);
  });

  it('5. verifies exact throughput boundary values (1.0 -> good, 0.999 -> low, 0.1 -> low, 0.0999 -> offline)', () => {
    expect(classifySample(100, 1.0)).toBe(NETWORK_QUALITY.GOOD);
    expect(classifySample(100, 0.999)).toBe(NETWORK_QUALITY.LOW);
    expect(classifySample(100, 0.1)).toBe(NETWORK_QUALITY.LOW);
    expect(classifySample(100, 0.0999)).toBe(NETWORK_QUALITY.OFFLINE);
  });

  it('6. transitions immediately to Offline after 3 consecutive failed/timed-out probes', async () => {
    const e1 = new E1Engine({ initialClassification: NETWORK_QUALITY.GOOD });

    await e1.recordSample('local', { ok: false, timedOut: true });
    expect(e1.getStatus().classification).toBe(NETWORK_QUALITY.GOOD);

    await e1.recordSample('local', { ok: false, timedOut: true });
    expect(e1.getStatus().classification).toBe(NETWORK_QUALITY.GOOD);

    // 3rd consecutive timeout triggers immediate Offline classification
    await e1.recordSample('local', { ok: false, timedOut: true });
    expect(e1.getStatus().classification).toBe(NETWORK_QUALITY.OFFLINE);
    expect(e1.getStatus().mode).toBe(SYNC_MODES.QUEUE);
  });

  it('7. handles missing throughput measurements safely as Low/Delta without fabricating values', () => {
    expect(classifySample(50, null)).toBe(NETWORK_QUALITY.LOW);
    expect(classifySample(50, undefined)).toBe(NETWORK_QUALITY.LOW);
    expect(classifySample(50, Number.NaN)).toBe(NETWORK_QUALITY.LOW);
    expect(classifySample(2500, null)).toBe(NETWORK_QUALITY.OFFLINE);
  });

  it('8. resolves conflicting RTT and throughput conditions using worst-metric precedence', () => {
    // Fast RTT (Good) but weak throughput (Low) -> Low
    expect(classifySample(40, 0.3)).toBe(NETWORK_QUALITY.LOW);
    // Fast RTT (Good) but unusable throughput (< 0.1 Mbps) -> Offline
    expect(classifySample(40, 0.05)).toBe(NETWORK_QUALITY.OFFLINE);
    // High throughput (Good) but slow RTT (Low) -> Low
    expect(classifySample(800, 25.0)).toBe(NETWORK_QUALITY.LOW);
    // High throughput (Good) but extreme RTT (> 2000 ms) -> Offline
    expect(classifySample(2100, 25.0)).toBe(NETWORK_QUALITY.OFFLINE);
  });

  it('9. maintains a bounded 3-sample sliding window and evicts older samples', () => {
    const window = new SlidingWindow();

    window.addSample({ rttMs: 50, downlinkMbps: 10.0, measuredAt: 1000 });
    window.addSample({ rttMs: 100, downlinkMbps: 8.0, measuredAt: 2000 });
    window.addSample({ rttMs: 150, downlinkMbps: 6.0, measuredAt: 3000 });
    expect(window.size).toBe(3);

    // Adding a 4th sample evicts the first sample (rttMs: 50)
    window.addSample({ rttMs: 300, downlinkMbps: 4.0, measuredAt: 4000 });
    expect(window.size).toBe(3);

    const samples = window.getSamples();
    expect(samples.map((s) => s.rttMs)).toEqual([100, 150, 300]);

    const summary = window.getWindowSummary();
    expect(summary.sampleCount).toBe(3);
    expect(summary.medianRttMs).toBe(150);
    expect(summary.latestRttMs).toBe(300);
    expect(summary.windowClassification).toBe(NETWORK_QUALITY.LOW);
  });
});
