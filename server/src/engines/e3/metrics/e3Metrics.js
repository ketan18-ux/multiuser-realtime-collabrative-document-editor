import { getUtf8ByteLength } from '../delta/deltaEncoder.js';

const utf8Encoder = new TextEncoder();

// Standard FIPS 180-4 SHA-256 round constants
const SHA256_K = new Uint32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
]);

function rotr(n, x) {
  return (x >>> n) | (x << (32 - n));
}

/**
 * Pure-JS FIPS 180-4 SHA-256 hex digest (isomorphic across Node.js and all browsers
 * without requiring node:crypto in client bundles).
 */
export function computeDocumentDigest(text = '') {
  const bytes = utf8Encoder.encode(String(text));
  const bitLen = bytes.length * 8;
  const totalLen = (((bytes.length + 8) >> 6) + 1) << 6;
  const padded = new Uint8Array(totalLen);
  padded.set(bytes);
  padded[bytes.length] = 0x80;

  const view = new DataView(padded.buffer);
  view.setUint32(totalLen - 8, Math.floor(bitLen / 0x100000000), false);
  view.setUint32(totalLen - 4, bitLen >>> 0, false);

  let h0 = 0x6a09e667;
  let h1 = 0xbb67ae85;
  let h2 = 0x3c6ef372;
  let h3 = 0xa54ff53a;
  let h4 = 0x510e527f;
  let h5 = 0x9b05688c;
  let h6 = 0x1f83d9ab;
  let h7 = 0x5be0cd19;

  const w = new Uint32Array(64);

  for (let offset = 0; offset < totalLen; offset += 64) {
    for (let i = 0; i < 16; i += 1) {
      w[i] = view.getUint32(offset + i * 4, false);
    }
    for (let i = 16; i < 64; i += 1) {
      const s0 = rotr(7, w[i - 15]) ^ rotr(18, w[i - 15]) ^ (w[i - 15] >>> 3);
      const s1 = rotr(17, w[i - 2]) ^ rotr(19, w[i - 2]) ^ (w[i - 2] >>> 10);
      w[i] = (w[i - 16] + s0 + w[i - 7] + s1) >>> 0;
    }

    let a = h0;
    let b = h1;
    let c = h2;
    let d = h3;
    let e = h4;
    let f = h5;
    let g = h6;
    let h = h7;

    for (let i = 0; i < 64; i += 1) {
      const S1 = rotr(6, e) ^ rotr(11, e) ^ rotr(25, e);
      const ch = (e & f) ^ (~e & g);
      const temp1 = (h + S1 + ch + SHA256_K[i] + w[i]) >>> 0;
      const S0 = rotr(2, a) ^ rotr(13, a) ^ rotr(22, a);
      const maj = (a & b) ^ (a & c) ^ (b & c);
      const temp2 = (S0 + maj) >>> 0;

      h = g;
      g = f;
      f = e;
      e = (d + temp1) >>> 0;
      d = c;
      c = b;
      b = a;
      a = (temp1 + temp2) >>> 0;
    }

    h0 = (h0 + a) >>> 0;
    h1 = (h1 + b) >>> 0;
    h2 = (h2 + c) >>> 0;
    h3 = (h3 + d) >>> 0;
    h4 = (h4 + e) >>> 0;
    h5 = (h5 + f) >>> 0;
    h6 = (h6 + g) >>> 0;
    h7 = (h7 + h) >>> 0;
  }

  return [h0, h1, h2, h3, h4, h5, h6, h7]
    .map((v) => v.toString(16).padStart(8, '0'))
    .join('');
}

function newUuid() {
  return globalThis.crypto.randomUUID();
}

/**
 * Checks whether an array of RGA engines / replicas have converged to the exact same visible text.
 */
export function verifyReplicaConvergence(replicas = []) {
  if (replicas.length === 0) {
    return { converged: true, digest: computeDocumentDigest(''), texts: [] };
  }
  const texts = replicas.map((replica) =>
    typeof replica === 'string' ? replica : replica.getText(),
  );
  const digests = texts.map((t) => computeDocumentDigest(t));
  const firstDigest = digests[0];
  const converged = digests.every((d) => d === firstDigest);

  return {
    converged,
    digest: firstDigest,
    digests,
    length: texts[0].length,
    fullBytes: getUtf8ByteLength(texts[0]),
  };
}

/**
 * Collects E3 performance and synchronization KPIs and persists them to `sync_metrics`
 * when a database adapter is provided.
 */
export class E3MetricsCollector {
  constructor({ db = null } = {}) {
    this.db = db;
    this.events = [];
  }

  /**
   * Measures the execution of a merge/apply function and records the resulting metrics.
   */
  measureMerge({
    docId = null,
    userId = null,
    server = 'local',
    mode = 'delta',
    payloadBytes = 0,
    getFullText,
    execute,
    expectedDigest = null,
    recoveryOutcome = null,
  }) {
    const start = performance.now();
    const result = execute();
    const mergeTimeMs = Number((performance.now() - start).toFixed(4));

    const fullText = typeof getFullText === 'function' ? getFullText() : '';
    const fullBytes = getUtf8ByteLength(fullText);
    const digest = computeDocumentDigest(fullText);
    const converged = expectedDigest !== null ? digest === expectedDigest : true;

    const metric = {
      id: newUuid(),
      docId,
      userId,
      server,
      mode,
      payloadBytes,
      fullBytes,
      opCount: result?.receivedCount ?? result?.opCount ?? 0,
      appliedCount: result?.appliedCount ?? 0,
      duplicates: result?.duplicates ?? 0,
      held: result?.heldCount ?? result?.held ?? 0,
      mergeTimeMs,
      success: true,
      converged,
      recoveryOutcome,
      digest,
      createdAt: new Date().toISOString(),
    };

    this.events.push(metric);
    return { result, metric };
  }

  /**
   * Persists a metric record into the `sync_metrics` table via the database adapter.
   */
  async persistMetric(metric, dbOverride = null) {
    const targetDb = dbOverride || this.db;
    if (!targetDb?.metrics?.record) {
      throw new Error('Database adapter with metrics.record() is required to persist sync_metrics.');
    }
    const record = {
      id: metric.id || newUuid(),
      docId: metric.docId ?? null,
      userId: metric.userId ?? null,
      server: metric.server || 'local',
      mode: metric.mode || 'delta',
      payloadBytes: metric.payloadBytes ?? 0,
      fullBytes: metric.fullBytes ?? 0,
      success: metric.success !== undefined ? Boolean(metric.success) : true,
      converged:
        metric.converged === null || metric.converged === undefined
          ? null
          : Boolean(metric.converged),
      recoveryOutcome: metric.recoveryOutcome ?? null,
    };
    return targetDb.metrics.record(record);
  }

  getSummary() {
    const total = this.events.length;
    if (total === 0) {
      return {
        totalEvents: 0,
        successRate: 1,
        convergenceRate: 1,
        meanPayloadRatio: 0,
        totalDuplicates: 0,
        totalHeld: 0,
        meanMergeTimeMs: 0,
      };
    }

    const successes = this.events.filter((e) => e.success).length;
    const convergedEvents = this.events.filter((e) => e.converged !== false).length;
    const ratios = this.events
      .filter((e) => e.fullBytes > 0)
      .map((e) => e.payloadBytes / e.fullBytes);
    const meanPayloadRatio =
      ratios.length > 0 ? ratios.reduce((a, b) => a + b, 0) / ratios.length : 0;
    const totalDuplicates = this.events.reduce((sum, e) => sum + (e.duplicates || 0), 0);
    const totalHeld = this.events.reduce((sum, e) => sum + (e.held || 0), 0);
    const meanMergeTimeMs =
      this.events.reduce((sum, e) => sum + (e.mergeTimeMs || 0), 0) / total;

    return {
      totalEvents: total,
      successRate: successes / total,
      convergenceRate: convergedEvents / total,
      meanPayloadRatio,
      totalDuplicates,
      totalHeld,
      meanMergeTimeMs: Number(meanMergeTimeMs.toFixed(4)),
    };
  }
}
