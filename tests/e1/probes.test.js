import { describe, it, expect } from 'vitest';
import { NetworkProber } from '../../client/src/engines/e1/index.js';

describe('E1 RTT & Downlink Throughput Measurement (Tests 17–25)', () => {
  it('17. measures RTT accurately on a successful health probe', async () => {
    let clock = 1000;
    const prober = new NetworkProber({
      perfNow: () => clock,
      fetchImpl: async () => {
        clock += 85; // 85ms elapsed
        return new Response(JSON.stringify({ status: 'ok' }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      },
    });

    const res = await prober.measureRtt('http://localhost:4000');
    expect(res.ok).toBe(true);
    expect(res.rttMs).toBe(85);
    expect(res.timedOut).toBe(false);
  });

  it('18. handles RTT probe timeout cleanly', async () => {
    const prober = new NetworkProber({
      timeoutMs: 25,
      fetchImpl: async (_url, options) =>
        new Promise((_resolve, reject) => {
          options.signal.addEventListener('abort', () => {
            const err = new Error('The operation was aborted');
            err.name = 'AbortError';
            reject(err);
          });
        }),
    });

    const res = await prober.measureRtt('http://localhost:4000');
    expect(res.ok).toBe(false);
    expect(res.timedOut).toBe(true);
    expect(res.rttMs).toBeNull();
  });

  it('19 & 20. distinguishes HTTP 500 server failures and invalid JSON responses', async () => {
    const serverErrorProber = new NetworkProber({
      fetchImpl: async () => new Response('Internal Error', { status: 503 }),
    });
    const serverFail = await serverErrorProber.measureRtt('http://localhost:4000');
    expect(serverFail.ok).toBe(false);
    expect(serverFail.serverError).toBe(true);
    expect(serverFail.rttMs).toBeNull();

    const invalidJsonProber = new NetworkProber({
      fetchImpl: async () => new Response('<html>not json</html>', { status: 200 }),
    });
    const invalidRes = await invalidJsonProber.measureRtt('http://localhost:4000');
    expect(invalidRes.ok).toBe(false);
    expect(invalidRes.invalidResponse).toBe(true);
    expect(invalidRes.rttMs).toBeNull();
  });

  it('21. measures valid downlink throughput in Mbps from actual transferred bytes and elapsed time', async () => {
    let clock = 5000;
    // 20,480 bytes transferred in 80 ms (0.08 s) => (20480 * 8) / 0.08 / 1e6 = 2.048 Mbps
    const payload = new Uint8Array(20480);
    const prober = new NetworkProber({
      perfNow: () => clock,
      fetchImpl: async () => {
        clock += 80;
        return new Response(payload, { status: 200 });
      },
    });

    const res = await prober.measureThroughput('http://localhost:4000', { sizeBytes: 20480 });
    expect(res.ok).toBe(true);
    expect(res.bytesTransferred).toBe(20480);
    expect(res.elapsedMs).toBe(80);
    expect(res.downlinkMbps).toBeCloseTo(2.048, 3);
    expect(res.throughputSource).toBe('measured');
  });

  it('22, 23, 24 & 25. rejects small payloads, timeouts, missing measurements, and zero-duration measurements without fabricating throughput', async () => {
    // 22. Small payload (< 256 bytes)
    let clock = 1000;
    const tinyProber = new NetworkProber({
      perfNow: () => {
        clock += 10;
        return clock;
      },
      fetchImpl: async () => new Response(new Uint8Array(32), { status: 200 }),
    });
    const tinyRes = await tinyProber.measureThroughput('http://localhost:4000');
    expect(tinyRes.ok).toBe(false);
    expect(tinyRes.downlinkMbps).toBeNull();
    expect(tinyRes.throughputSource).toBe('unavailable');

    // 23. Throughput timeout
    const timeoutProber = new NetworkProber({
      timeoutMs: 20,
      fetchImpl: async (_url, options) =>
        new Promise((_resolve, reject) => {
          options.signal.addEventListener('abort', () => {
            const err = new Error('Aborted');
            err.name = 'AbortError';
            reject(err);
          });
        }),
    });
    const timeoutRes = await timeoutProber.measureThroughput('http://localhost:4000');
    expect(timeoutRes.ok).toBe(false);
    expect(timeoutRes.timedOut).toBe(true);
    expect(timeoutRes.downlinkMbps).toBeNull();

    // 24 & 25. Zero elapsed duration (invalid measurement)
    const zeroElapsedProber = new NetworkProber({
      perfNow: () => 1000, // never advances
      fetchImpl: async () => new Response(new Uint8Array(20480), { status: 200 }),
    });
    const zeroRes = await zeroElapsedProber.measureThroughput('http://localhost:4000');
    expect(zeroRes.ok).toBe(false);
    expect(zeroRes.downlinkMbps).toBeNull();
    expect(zeroRes.throughputSource).toBe('unavailable');
  });
});
