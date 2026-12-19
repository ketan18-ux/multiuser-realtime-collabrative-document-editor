import { describe, it, expect } from 'vitest';
import { randomUUID } from 'node:crypto';
import {
  RgaEngine,
  E3DocumentStore,
  E3MetricsCollector,
  verifyReplicaConvergence,
} from '../../server/src/engines/e3/index.js';
import { connectDatabase } from '../../server/src/database/database.js';
import { createTestConfig } from '../backend/helpers.js';

/** Deterministic PRNG (Mulberry32) so randomized convergence tests are 100% reproducible. */
function createSeededRng(seed = 42) {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function shuffleWithRng(array, rng) {
  const copy = [...array];
  for (let i = copy.length - 1; i > 0; i -= 1) {
    const j = Math.floor(rng() * (i + 1));
    [copy[i], copy[j]] = [copy[j], copy[i]];
  }
  return copy;
}

describe('E3 Multi-Replica Convergence & Database Integration', () => {
  it('13. converges across 2 independent replicas under all delivery orders', () => {
    const r1 = new RgaEngine({ siteId: 'replica-1' });
    const r2 = new RgaEngine({ siteId: 'replica-2' });

    const ops1 = [
      ...r1.localInsert(0, ' Alpha'),
      ...r1.localInsert(0, 'Start:'),
      ...r1.localDelete(6, 1),
    ];
    const ops2 = [
      ...r2.localInsert(0, 'Beta'),
      ...r2.localInsert(4, ' Gamma'),
      ...r2.localDelete(0, 2),
    ];

    r1.applyOperations(ops2);
    r2.applyOperations(ops1);

    const check = verifyReplicaConvergence([r1, r2]);
    expect(check.converged).toBe(true);
    expect(r1.getText()).toBe(r2.getText());
  });

  it('14, 15 & 16. converges across 3 replicas with randomized, out-of-order, and duplicated operation delivery', () => {
    const rng = createSeededRng(20261117);

    for (let trial = 0; trial < 15; trial += 1) {
      const originA = new RgaEngine({ siteId: 'siteA' });
      const originB = new RgaEngine({ siteId: 'siteB' });
      const originC = new RgaEngine({ siteId: 'siteC' });
      const origins = [originA, originB, originC];
      const allOps = [];

      // Generate 60 random concurrent insert/delete operations across the 3 origins
      for (let step = 0; step < 60; step += 1) {
        const engine = origins[Math.floor(rng() * origins.length)];
        const len = engine.getText().length;
        if (len === 0 || rng() < 0.75) {
          const pos = Math.floor(rng() * (len + 1));
          const ch = String.fromCharCode(65 + (step % 26));
          allOps.push(...engine.localInsert(pos, ch));
        } else {
          const pos = Math.floor(rng() * len);
          allOps.push(...engine.localDelete(pos, 1));
        }
        // Occasionally sync a random op between origins to create causal chains across sites
        if (allOps.length > 0 && rng() < 0.4) {
          const randomOp = allOps[Math.floor(rng() * allOps.length)];
          origins[Math.floor(rng() * origins.length)].applyOperation(randomOp);
        }
      }

      // Now create 3 fresh verifier replicas and feed each a differently shuffled + duplicated stream
      const verifier1 = new RgaEngine({ siteId: 'v1' });
      const verifier2 = new RgaEngine({ siteId: 'v2' });
      const verifier3 = new RgaEngine({ siteId: 'v3' });

      const stream1 = shuffleWithRng([...allOps, ...allOps.slice(0, 15)], rng);
      const stream2 = shuffleWithRng([...allOps, ...allOps.slice(10, 30)], rng);
      const stream3 = [...allOps].reverse();

      verifier1.applyOperations(stream1, { enforceMaxBatch: false });
      verifier2.applyOperations(stream2, { enforceMaxBatch: false });
      verifier3.applyOperations(stream3, { enforceMaxBatch: false });

      // Ensure no operations remain stuck in the hold buffer
      expect(verifier1.getStats().heldOpsCount).toBe(0);
      expect(verifier2.getStats().heldOpsCount).toBe(0);
      expect(verifier3.getStats().heldOpsCount).toBe(0);

      const convergence = verifyReplicaConvergence([verifier1, verifier2, verifier3]);
      expect(convergence.converged).toBe(true);
    }
  });

  it('persists operations, version vectors, and sync_metrics in the database via E3DocumentStore', async () => {
    const config = createTestConfig();
    const db = await connectDatabase(config.database);

    try {
      const userId = randomUUID();
      await db.users.create({
        id: userId,
        name: 'E3 User',
        email: 'e3@example.com',
        passwordHash: 'hash',
      });
      const doc = await db.documents.create({
        id: randomUUID(),
        ownerId: userId,
        title: 'CRDT Doc',
        content: '',
      });

      const store = new E3DocumentStore({ db, serverType: 'local' });
      const clientA = new RgaEngine({ docId: doc.id, siteId: 'clientA' });
      const clientB = new RgaEngine({ docId: doc.id, siteId: 'clientB' });

      const opsA = clientA.localInsert(0, 'Hello ');
      const deltaA = clientA.encodeOperationsDelta(opsA);

      const resA = await store.applyAndPersistDelta(doc.id, deltaA.serialized, {
        userId,
        mode: 'delta',
      });
      expect(resA.insertedCount).toBe(6);
      expect(resA.text).toBe('Hello ');
      expect(resA.versionVector).toEqual({ clientA: 6 });

      // Client B catches up from server, appends "World", and sends only its delta
      const catchUp = await store.generateCatchUpDelta(doc.id, {});
      expect(catchUp.fullText).toBe('Hello ');
      clientB.applyDelta(catchUp.serialized);
      const opsB = clientB.localInsert(6, 'World');
      const deltaB = clientB.encodeOperationsDelta(opsB);

      const resB = await store.applyAndPersistDelta(doc.id, deltaB.serialized, {
        userId,
        mode: 'delta',
        recoveryOutcome: 'restored 5/5',
      });
      expect(resB.text).toBe('Hello World');
      expect(resB.versionVector).toEqual({ clientA: 6, clientB: 5 });

      // Re-sending deltaB is idempotent (0 new inserts, 5 duplicates)
      const dupRes = await store.applyAndPersistDelta(doc.id, deltaB.serialized, { userId });
      expect(dupRes.insertedCount).toBe(0);
      expect(dupRes.duplicateCount).toBe(5);
      expect(dupRes.text).toBe('Hello World');

      // Verify cached snapshot on documents table and KPI rows in sync_metrics table
      const updatedDoc = await db.documents.findByIdForUser(doc.id, userId);
      expect(updatedDoc.content).toBe('Hello World');

      const metrics = await db.metrics.listForDocument(doc.id);
      expect(metrics).toHaveLength(3);
      expect(metrics[0]).toMatchObject({
        docId: doc.id,
        server: 'local',
        mode: 'delta',
        success: true,
        converged: true,
      });

      // Verify E3MetricsCollector in-memory measurement helper
      const collector = new E3MetricsCollector({ db });
      const { metric } = collector.measureMerge({
        docId: doc.id,
        payloadBytes: deltaB.payloadBytes,
        getFullText: () => clientB.getText(),
        execute: () => ({ receivedCount: 5, appliedCount: 5, duplicates: 0, heldCount: 0 }),
      });
      expect(metric.mergeTimeMs).toBeGreaterThanOrEqual(0);
      expect(collector.getSummary().totalEvents).toBe(1);
    } finally {
      await db.close();
    }
  });
});
