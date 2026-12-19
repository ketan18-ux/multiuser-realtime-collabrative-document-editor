import { describe, it, expect } from 'vitest';
import { RgaEngine } from '../../server/src/engines/e3/index.js';

describe('E3 CRDT Conflict Resolution (Scenarios A–F)', () => {
  it('Scenario A (8): Two users insert text at different positions concurrently', () => {
    const userA = new RgaEngine({ siteId: 'siteA' });
    const userB = new RgaEngine({ siteId: 'siteB' });

    // Shared initial text: "Hello World"
    const baseOps = userA.localInsert(0, 'Hello World');
    userB.applyOperations(baseOps);

    // User A inserts "Dear " after "Hello " (index 6)
    const opsA = userA.localInsert(6, 'Dear ');
    // User B concurrently inserts "!" at the end (index 11)
    const opsB = userB.localInsert(11, '!');

    // Exchange deltas
    userA.applyOperations(opsB);
    userB.applyOperations(opsA);

    expect(userA.getText()).toBe('Hello Dear World!');
    expect(userB.getText()).toBe('Hello Dear World!');
  });

  it('Scenario B (8): Two users insert text at the exact same position simultaneously', () => {
    const userA = new RgaEngine({ siteId: 'siteA' });
    const userB = new RgaEngine({ siteId: 'siteB' });

    const baseOps = userA.localInsert(0, 'AC');
    userB.applyOperations(baseOps);

    // Both users concurrently insert at index 1 (right after 'A') with equal Lamport clock
    const opsA = userA.localInsert(1, '12');
    const opsB = userB.localInsert(1, '34');

    userA.applyOperations(opsB);
    userB.applyOperations(opsA);

    expect(userA.getText()).toBe(userB.getText());
    // siteB > siteA, and opsB[1] is a causal child of opsB[0], so "34" stays together before "12"
    expect(userA.getText()).toBe('A3412C');
  });

  it('Scenario C (9): One user inserts while another concurrently deletes the anchor/surrounding text', () => {
    const userA = new RgaEngine({ siteId: 'siteA' });
    const userB = new RgaEngine({ siteId: 'siteB' });

    const baseOps = userA.localInsert(0, 'Hello World');
    userB.applyOperations(baseOps);

    // User A inserts "Brave " right after space (index 6)
    const opsA = userA.localInsert(6, 'Brave ');
    // User B concurrently deletes " World" (index 5, count 6 — including the space anchor!)
    const opsB = userB.localDelete(5, 6);

    userA.applyOperations(opsB);
    userB.applyOperations(opsA);

    // Because tombstones preserve the anchor in RGA, "Brave " is preserved deterministically
    expect(userA.getText()).toBe('HelloBrave ');
    expect(userB.getText()).toBe('HelloBrave ');
  });

  it('Scenario D: Two users edit extensively offline and reconnect later', () => {
    const userA = new RgaEngine({ siteId: 'siteA' });
    const userB = new RgaEngine({ siteId: 'siteB' });

    const seed = userA.localInsert(0, ' Title\nBody');
    userB.applyOperations(seed);

    // User A offline: prepends '#' at 0, edits body
    userA.localInsert(0, '#');
    userA.localInsert(userA.getText().length, ' - section A');

    // User B offline: capitalizes and appends section B
    userB.localInsert(userB.getText().length, ' - section B');
    userB.localDelete(7, 4); // deletes "Body"
    userB.localInsert(7, 'Content');

    // Reconnect: exchange deltas using VersionVectors
    const deltaAtoB = userA.generateDeltaForVersionVector(userB.getVersionVectorObject());
    const deltaBtoA = userB.generateDeltaForVersionVector(userA.getVersionVectorObject());

    userA.applyDelta(deltaBtoA.serialized);
    userB.applyDelta(deltaAtoB.serialized);

    expect(userA.getText()).toBe(userB.getText());
    expect(userA.getText()).toContain('# Title\nContent');
  });

  it('Scenario E (5 & 16): Duplicate operation arrival is detected and ignored idempotently', () => {
    const replica = new RgaEngine({ siteId: 'siteA' });
    const ops = replica.localInsert(0, 'Test');

    // Re-deliver the same operations 3 times
    const first = replica.applyOperations(ops);
    const second = replica.applyOperations(ops);
    const third = replica.applyOperation(ops[0]);

    expect(first.appliedCount).toBe(0);
    expect(first.duplicates).toBe(4);
    expect(second.duplicates).toBe(4);
    expect(third.status).toBe('duplicate');
    expect(replica.getText()).toBe('Test');
    expect(replica.getStats().duplicatesCount).toBe(9);
  });

  it('Scenario F (6 & 7): Out-of-order operations with missing dependencies are held and drained in order', () => {
    const sender = new RgaEngine({ siteId: 'sender' });
    const receiver = new RgaEngine({ siteId: 'receiver' });

    // Sender types "ABCD" (op1 -> op2 -> op3 -> op4) and deletes 'C' (op5 targets op3)
    const [op1, op2, op3, op4] = sender.localInsert(0, 'ABCD');
    const [op5DelC] = sender.localDelete(2, 1);

    // Deliver completely reversed: op5 (del C), op4 (D), op3 (C), op2 (B) — all depend on op1 (A)!
    expect(receiver.applyOperation(op5DelC).status).toBe('held');
    expect(receiver.applyOperation(op4).status).toBe('held');
    expect(receiver.applyOperation(op3).status).toBe('held');
    expect(receiver.applyOperation(op2).status).toBe('held');

    expect(receiver.getStats().heldOpsCount).toBe(4);
    expect(receiver.getText()).toBe('');

    // Now deliver op1 ('A', ref: null) -> unlocks op2 -> unlocks op3 -> unlocks op4 & op5DelC!
    const finalStep = receiver.applyOperation(op1);
    expect(finalStep.status).toBe('applied');
    expect(finalStep.appliedOps).toHaveLength(5);
    expect(receiver.getStats().heldOpsCount).toBe(0);
    expect(receiver.getText()).toBe('ABD');
    expect(receiver.getText()).toBe(sender.getText());
  });
});
