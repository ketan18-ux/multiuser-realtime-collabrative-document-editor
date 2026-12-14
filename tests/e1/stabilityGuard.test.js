import { describe, it, expect } from 'vitest';
import {
  StabilityGuard,
  E1Engine,
  NETWORK_QUALITY,
  SYNC_MODES,
} from '../../client/src/engines/e1/index.js';

describe('E1 Two-Sample Stability Guard (Tests 10–16)', () => {
  it('10 & 11. ignores single-sample fluctuations and commits after 2 consecutive agreeing samples', () => {
    const guard = new StabilityGuard({ initialClassification: NETWORK_QUALITY.GOOD });

    // Single Low sample -> remains Good, candidate becomes Low (count = 1)
    const step1 = guard.evaluate(NETWORK_QUALITY.LOW);
    expect(step1.changed).toBe(false);
    expect(step1.currentClassification).toBe(NETWORK_QUALITY.GOOD);
    expect(step1.candidateClassification).toBe(NETWORK_QUALITY.LOW);
    expect(step1.consecutiveCandidateCount).toBe(1);

    // Next sample returns to Good -> candidate cleared
    const step2 = guard.evaluate(NETWORK_QUALITY.GOOD);
    expect(step2.changed).toBe(false);
    expect(step2.currentClassification).toBe(NETWORK_QUALITY.GOOD);
    expect(step2.candidateClassification).toBeNull();
    expect(step2.consecutiveCandidateCount).toBe(0);

    // Two consecutive Low samples -> switches to Low
    guard.evaluate(NETWORK_QUALITY.LOW);
    const step4 = guard.evaluate(NETWORK_QUALITY.LOW);
    expect(step4.changed).toBe(true);
    expect(step4.previousClassification).toBe(NETWORK_QUALITY.GOOD);
    expect(step4.currentClassification).toBe(NETWORK_QUALITY.LOW);
    expect(step4.currentMode).toBe(SYNC_MODES.DELTA);
    expect(step4.candidateClassification).toBeNull();
  });

  it('12 & 13. guards Good -> Low and Low -> Good transitions in E1Engine', async () => {
    const e1 = new E1Engine({ initialClassification: NETWORK_QUALITY.GOOD });

    // Good -> Low (requires 2 consecutive Low samples)
    await e1.recordSample('local', { rttMs: 350, downlinkMbps: 2.0 });
    expect(e1.getStatus().classification).toBe(NETWORK_QUALITY.GOOD);
    expect(e1.getStatus().candidateClassification).toBe(NETWORK_QUALITY.LOW);

    await e1.recordSample('local', { rttMs: 380, downlinkMbps: 2.0 });
    expect(e1.getStatus().classification).toBe(NETWORK_QUALITY.LOW);
    expect(e1.getStatus().mode).toBe(SYNC_MODES.DELTA);

    // Low -> Good (requires 2 consecutive Good samples)
    await e1.recordSample('local', { rttMs: 60, downlinkMbps: 5.0 });
    expect(e1.getStatus().classification).toBe(NETWORK_QUALITY.LOW);
    expect(e1.getStatus().candidateClassification).toBe(NETWORK_QUALITY.GOOD);

    await e1.recordSample('local', { rttMs: 55, downlinkMbps: 5.0 });
    expect(e1.getStatus().classification).toBe(NETWORK_QUALITY.GOOD);
    expect(e1.getStatus().mode).toBe(SYNC_MODES.FULL);
  });

  it('14 & 15. guards Good -> Offline (metric degradation) and Offline -> Good recovery', async () => {
    const e1 = new E1Engine({ initialClassification: NETWORK_QUALITY.GOOD });

    // 1st Offline sample (RTT = 2500ms) -> held by stability guard
    await e1.recordSample('local', { rttMs: 2500, downlinkMbps: 0.05 });
    expect(e1.getStatus().classification).toBe(NETWORK_QUALITY.GOOD);

    // 2nd consecutive Offline sample -> commits Offline
    await e1.recordSample('local', { rttMs: 2600, downlinkMbps: 0.04 });
    expect(e1.getStatus().classification).toBe(NETWORK_QUALITY.OFFLINE);
    expect(e1.getStatus().mode).toBe(SYNC_MODES.QUEUE);

    // Offline -> Good recovery requires 2 consecutive Good samples
    await e1.recordSample('local', { rttMs: 80, downlinkMbps: 4.0 });
    expect(e1.getStatus().classification).toBe(NETWORK_QUALITY.OFFLINE);
    expect(e1.getStatus().candidateClassification).toBe(NETWORK_QUALITY.GOOD);

    await e1.recordSample('local', { rttMs: 75, downlinkMbps: 4.5 });
    expect(e1.getStatus().classification).toBe(NETWORK_QUALITY.GOOD);
    expect(e1.getStatus().mode).toBe(SYNC_MODES.FULL);
    expect(e1.getStatus().isRecovering).toBe(true);
  });

  it('16. prevents mode oscillation when RTT fluctuates rapidly around the 200ms threshold', async () => {
    const e1 = new E1Engine({ initialClassification: NETWORK_QUALITY.GOOD });
    const oscillatingSamples = [195, 205, 198, 210, 190, 202, 199];

    for (const rttMs of oscillatingSamples) {
      await e1.recordSample('local', { rttMs, downlinkMbps: 2.0 });
      expect(e1.getStatus().classification).toBe(NETWORK_QUALITY.GOOD);
      expect(e1.getStatus().mode).toBe(SYNC_MODES.FULL);
    }
  });
});
