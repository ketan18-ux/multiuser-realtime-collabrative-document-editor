import { describe, it, expect } from 'vitest';
import {
  RgaEngine,
  encodeDelta,
  decodeDelta,
  batchAndEncodeDeltas,
  measureDeltaEfficiency,
} from '../../server/src/engines/e3/index.js';

describe('E3 Delta Generation, Serialization & Payload Efficiency (NFR-4.1)', () => {
  it('11 & 12. generates delta containing only newly inserted operations and applies it to a peer', () => {
    const replicaA = new RgaEngine({ docId: 'doc-1', siteId: 'replicaA' });
    const replicaB = new RgaEngine({ docId: 'doc-1', siteId: 'replicaB' });

    // Initial shared state: "Hello World"
    const initialOps = replicaA.localInsert(0, 'Hello World');
    replicaB.applyOperations(initialOps);
    expect(replicaB.getText()).toBe('Hello World');

    // User A inserts "Beautiful " at index 6
    const editOps = replicaA.localInsert(6, 'Beautiful ');
    expect(editOps).toHaveLength(10);

    // Generate delta based on replicaB's version vector
    const delta = replicaA.generateDeltaForVersionVector(replicaB.getVersionVectorObject());
    expect(delta.opCount).toBe(10);
    expect(delta.envelope.ops.map((o) => o.ch).join('')).toBe('Beautiful ');

    // Apply serialized delta to replicaB
    const applyResult = replicaB.applyDelta(delta.serialized);
    expect(applyResult.appliedCount).toBe(10);
    expect(replicaB.getText()).toBe('Hello Beautiful World');
    expect(replicaB.getText()).toBe(replicaA.getText());
  });

  it('batches large operation lists into frames of at most 200 operations', () => {
    const engine = new RgaEngine({ siteId: 'batchSite' });
    const ops = engine.localInsert(0, 'x'.repeat(450));

    const frames = batchAndEncodeDeltas(ops, { docId: 'doc-batch', siteId: 'batchSite' });
    expect(frames).toHaveLength(3);
    expect(frames[0].opCount).toBe(200);
    expect(frames[1].opCount).toBe(200);
    expect(frames[2].opCount).toBe(50);

    const peer = new RgaEngine({ siteId: 'peerSite' });
    for (const frame of frames) {
      peer.applyDelta(frame.serialized);
    }
    expect(peer.getText()).toBe('x'.repeat(450));
  });

  it('satisfies NFR-4.1: single-character edit delta payload is <= 10% of full document size', () => {
    const engine = new RgaEngine({ docId: 'doc-nfr', siteId: 'siteA' });
    // Standard 2 KB test document (~2,048 bytes)
    const baseParagraph =
      'Bandwidth-aware adaptive synchronization transmits compact operation deltas instead of full document snapshots. ';
    const initialText = baseParagraph.repeat(20); // 2,240 bytes
    engine.localInsert(0, initialText, { enforceMaxBatch: false });

    // Single-character edit in the middle of the document
    const singleCharOps = engine.localInsert(100, '!');
    expect(singleCharOps).toHaveLength(1);

    const encoded = encodeDelta(singleCharOps, { docId: 'doc-nfr', siteId: 'siteA' });
    const efficiency = measureDeltaEfficiency(encoded.serialized, engine.getText());

    expect(efficiency.payloadBytes).toBeGreaterThan(0);
    expect(efficiency.fullBytes).toBeGreaterThanOrEqual(2000);
    expect(efficiency.ratio).toBeLessThanOrEqual(0.1);
    expect(efficiency.meetsTenPercentTarget).toBe(true);

    // Round-trip decode verification
    const decoded = decodeDelta(encoded.serialized);
    expect(decoded.ops).toHaveLength(1);
    expect(decoded.ops[0].ch).toBe('!');
  });
});
