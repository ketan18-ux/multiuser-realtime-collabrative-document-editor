import { describe, it, expect } from 'vitest';
import { RgaEngine } from '../../server/src/engines/e3/index.js';

describe('E3 RGA Data Structure & Local Edits', () => {
  it('1. supports single-character insertion at start, middle, and end', () => {
    const engine = new RgaEngine({ siteId: 'replicaA' });

    const [op1] = engine.localInsert(0, 'A');
    expect(op1).toEqual({
      id: { site: 'replicaA', seq: 1 },
      ts: 1,
      kind: 'ins',
      ref: null,
      ch: 'A',
    });
    expect(engine.getText()).toBe('A');

    const [op2] = engine.localInsert(1, 'C');
    expect(op2.ref).toEqual({ site: 'replicaA', seq: 1 });
    expect(engine.getText()).toBe('AC');

    const [op3] = engine.localInsert(1, 'B');
    expect(op3.ref).toEqual({ site: 'replicaA', seq: 1 });
    expect(engine.getText()).toBe('ABC');
  });

  it('2. supports multiple-character insertion decomposed into chained single-char ops', () => {
    const engine = new RgaEngine({ siteId: 'replicaA' });
    const ops = engine.localInsert(0, 'Hello World');

    expect(ops).toHaveLength(11);
    expect(ops[0].ref).toBeNull();
    for (let i = 1; i < ops.length; i += 1) {
      expect(ops[i].ref).toEqual(ops[i - 1].id);
      expect(ops[i].id.seq).toBe(i + 1);
      expect(ops[i].ts).toBe(i + 1);
    }
    expect(engine.getText()).toBe('Hello World');

    const middleOps = engine.localInsert(6, 'Beautiful ');
    expect(middleOps).toHaveLength(10);
    expect(engine.getText()).toBe('Hello Beautiful World');
  });

  it('3 & 4. deletes characters using tombstones and excludes tombstones from rendered text', () => {
    const engine = new RgaEngine({ siteId: 'replicaA' });
    engine.localInsert(0, 'Hello Beautiful World');

    // Delete "Beautiful " (10 characters starting at index 6)
    const delOps = engine.localDelete(6, 10);
    expect(delOps).toHaveLength(10);
    expect(delOps.every((op) => op.kind === 'del')).toBe(true);
    expect(engine.getText()).toBe('Hello World');

    // Verify tombstones remain in the underlying RGA list so anchors remain addressable
    const stats = engine.getStats();
    expect(stats.visibleChars).toBe(11);
    expect(stats.tombstones).toBe(10);
    expect(stats.totalNodes).toBe(21);

    // Deleting an already tombstoned node again is idempotent
    const repeatResult = engine.applyOperation({
      id: { site: 'replicaB', seq: 1 },
      ts: 50,
      kind: 'del',
      ref: delOps[0].ref,
    });
    expect(repeatResult.status).toBe('applied');
    expect(engine.getText()).toBe('Hello World');
  });

  it('supports range replacement via applyLocalChangeSet (CodeMirror 6 interface)', () => {
    const engine = new RgaEngine({ siteId: 'replicaA' });
    engine.applyLocalChangeSet({ from: 0, to: 0, insert: 'Draft v1' });
    expect(engine.getText()).toBe('Draft v1');

    // Replace "v1" with "v2.0"
    const ops = engine.applyLocalChangeSet({ from: 6, to: 8, insert: 'v2.0' });
    expect(ops.filter((o) => o.kind === 'del')).toHaveLength(2);
    expect(ops.filter((o) => o.kind === 'ins')).toHaveLength(4);
    expect(engine.getText()).toBe('Draft v2.0');
  });

  it('17. handles large document operation streams accurately and efficiently', () => {
    const engine = new RgaEngine({ siteId: 'benchSite' });
    const paragraph = 'Collaborative editing over low-bandwidth networks requires compact deltas.\n';
    const targetText = paragraph.repeat(40); // 3,000 characters

    const start = performance.now();
    const insertOps = engine.localInsert(0, targetText);
    const insertMs = performance.now() - start;

    expect(insertOps).toHaveLength(3000);
    expect(engine.getText()).toBe(targetText);
    expect(insertMs).toBeLessThan(2000);

    // Delete 500 characters in the middle and insert a replacement
    engine.localDelete(1000, 500);
    engine.localInsert(1000, 'UPDATED_SECTION');
    expect(engine.getText().length).toBe(3000 - 500 + 'UPDATED_SECTION'.length);
  });
});
