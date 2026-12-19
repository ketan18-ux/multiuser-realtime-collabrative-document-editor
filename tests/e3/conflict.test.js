import { describe, it, expect } from 'vitest';
import { RgaEngine } from '../../server/src/engines/e3/index.js';

describe('E3 CRDT Conflict Resolution (Scenarios A–F)', () => {
  it('Scenario A (8): Two users insert text at different positions concurrently', () => {
    const userA = new RgaEngine({ siteId: 'siteA' });
    const userB = new RgaEngine({ siteId: 'siteB' });

    const baseOps = userA.localInsert(0, 'Hello World');
    userB.applyOperations(baseOps);

    const opsA = userA.localInsert(6, 'Dear ');

    const opsB = userB.localInsert(11, '!');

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

    const opsA = userA.localInsert(1, '12');
    const opsB = userB.localInsert(1, '34');

    userA.applyOperations(opsB);
    userB.applyOperations(opsA);

    expect(userA.getText()).toBe(userB.getText());

    expect(userA.getText()).toBe('A3412C');
  });

  it('Scenario C (9): One user inserts while another concurrently deletes the anchor/surrounding text', () => {
    const userA = new RgaEngine({ siteId: 'siteA' });
    const userB = new RgaEngine({ siteId: 'siteB' });

    const baseOps = userA.localInsert(0, 'Hello World');
    userB.applyOperations(baseOps);

    const opsA = userA.localInsert(6, 'Brave ');

    const opsB = userB.localDelete(5, 6);

    userA.applyOperations(opsB);
    userB.applyOperations(opsA);

    expect(userA.getText()).toBe('HelloBrave ');
    expect(userB.getText()).toBe('HelloBrave ');
  });

  it('Scenario D: Two users edit extensively offline and reconnect later', () => {
    const userA = new RgaEngine({ siteId: 'siteA' });
    const userB = new RgaEngine({ siteId: 'siteB' });

    const seed = userA.localInsert(0, ' Title\nBody');
    userB.applyOperations(seed);

    userA.localInsert(0, '#');
    userA.localInsert(userA.getText().length, ' - section A');

    userB.localInsert(userB.getText().length, ' - section B');
    userB.localDelete(7, 4);
    userB.localInsert(7, 'Content');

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

    const [op1, op2, op3, op4] = sender.localInsert(0, 'ABCD');
    const [op5DelC] = sender.localDelete(2, 1);

    expect(receiver.applyOperation(op5DelC).status).toBe('held');
    expect(receiver.applyOperation(op4).status).toBe('held');
    expect(receiver.applyOperation(op3).status).toBe('held');
    expect(receiver.applyOperation(op2).status).toBe('held');

    expect(receiver.getStats().heldOpsCount).toBe(4);
    expect(receiver.getText()).toBe('');

    const finalStep = receiver.applyOperation(op1);
    expect(finalStep.status).toBe('applied');
    expect(finalStep.appliedOps).toHaveLength(5);
    expect(receiver.getStats().heldOpsCount).toBe(0);
    expect(receiver.getText()).toBe('ABD');
    expect(receiver.getText()).toBe(sender.getText());
  });
});
