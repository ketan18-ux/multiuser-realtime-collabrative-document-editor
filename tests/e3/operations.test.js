import { describe, it, expect } from 'vitest';
import {
  OperationFactory,
  OperationValidationError,
  validateAndNormalizeOperation,
  toCanonicalPromptOperation,
  sanitizeDocumentText,
  RgaEngine,
} from '../../server/src/engines/e3/index.js';

describe('E3 Operation Creation & Validation', () => {
  it('generates monotonically increasing sequence numbers and Lamport timestamps', () => {
    const factory = new OperationFactory({ siteId: 'site-1', initialSeq: 0, initialClock: 0 });

    const op1 = factory.createInsert('A', null);
    expect(op1).toEqual({
      id: { site: 'site-1', seq: 1 },
      ts: 1,
      kind: 'ins',
      ref: null,
      ch: 'A',
    });

    // Observe a remote operation with higher Lamport timestamp (10)
    factory.observeTimestamp(10);
    const op2 = factory.createInsert('B', op1.id);
    expect(op2.id).toEqual({ site: 'site-1', seq: 2 });
    expect(op2.ts).toBe(11);

    const op3 = factory.createDelete(op1.id);
    expect(op3).toEqual({
      id: { site: 'site-1', seq: 3 },
      ts: 12,
      kind: 'del',
      ref: { site: 'site-1', seq: 1 },
    });
  });

  it('accepts both prompt format ("insert"/"delete", ref seq 0) and DB format ("ins"/"del", ref null)', () => {
    const promptInsert = {
      id: { site: 'replica-id', seq: 1 },
      ts: 1,
      kind: 'insert',
      ref: { site: 'replica-id', seq: 0 },
      ch: 'A',
    };
    const normalized = validateAndNormalizeOperation(promptInsert);
    expect(normalized).toEqual({
      id: { site: 'replica-id', seq: 1 },
      ts: 1,
      kind: 'ins',
      ref: null,
      ch: 'A',
    });

    const canonical = toCanonicalPromptOperation(normalized);
    expect(canonical).toEqual(promptInsert);

    const promptDelete = {
      id: { site: 'replica-id', seq: 2 },
      ts: 2,
      kind: 'delete',
      ref: { site: 'replica-id', seq: 1 },
    };
    expect(validateAndNormalizeOperation(promptDelete)).toEqual({
      id: { site: 'replica-id', seq: 2 },
      ts: 2,
      kind: 'del',
      ref: { site: 'replica-id', seq: 1 },
    });
  });

  it('18. rejects invalid operations with OperationValidationError', () => {
    const invalidCases = [
      null,
      'not-an-object',
      [],
      // Invalid kind
      { id: { site: 'a', seq: 1 }, ts: 1, kind: 'replace', ref: null, ch: 'x' },
      // Invalid site ID
      { id: { site: '', seq: 1 }, ts: 1, kind: 'ins', ref: null, ch: 'x' },
      { id: { site: 'has spaces', seq: 1 }, ts: 1, kind: 'ins', ref: null, ch: 'x' },
      { id: { site: 'x'.repeat(65), seq: 1 }, ts: 1, kind: 'ins', ref: null, ch: 'x' },
      // Invalid sequence number
      { id: { site: 'a', seq: 0 }, ts: 1, kind: 'ins', ref: null, ch: 'x' },
      { id: { site: 'a', seq: -5 }, ts: 1, kind: 'ins', ref: null, ch: 'x' },
      // Invalid Lamport timestamp
      { id: { site: 'a', seq: 1 }, ts: 0, kind: 'ins', ref: null, ch: 'x' },
      { id: { site: 'a', seq: 1 }, ts: 1.5, kind: 'ins', ref: null, ch: 'x' },
      // Insert with empty or multi-character string
      { id: { site: 'a', seq: 1 }, ts: 1, kind: 'ins', ref: null, ch: '' },
      { id: { site: 'a', seq: 1 }, ts: 1, kind: 'ins', ref: null, ch: 'AB' },
      // Insert with NUL control character
      { id: { site: 'a', seq: 1 }, ts: 1, kind: 'ins', ref: null, ch: '\x00' },
      // Delete without target ref or targeting head
      { id: { site: 'a', seq: 1 }, ts: 1, kind: 'del', ref: null },
      { id: { site: 'a', seq: 1 }, ts: 1, kind: 'del', ref: { site: 'a', seq: 0 } },
      // Delete carrying a character
      { id: { site: 'a', seq: 1 }, ts: 1, kind: 'del', ref: { site: 'a', seq: 1 }, ch: 'x' },
      // Oversized payload (> 512 bytes)
      {
        id: { site: 'a', seq: 1 },
        ts: 1,
        kind: 'ins',
        ref: null,
        ch: 'x',
        extraPadding: 'p'.repeat(600),
      },
    ];

    const engine = new RgaEngine({ siteId: 'validatorSite' });
    for (const badOp of invalidCases) {
      expect(() => validateAndNormalizeOperation(badOp)).toThrow(OperationValidationError);
      expect(() => engine.applyOperation(badOp)).toThrow(OperationValidationError);
    }
    expect(engine.getText()).toBe('');
  });

  it('sanitizes document text by stripping NUL and control characters while keeping newlines/tabs', () => {
    const raw = 'Line 1\x00\x07\n\tLine 2\r\n';
    expect(sanitizeDocumentText(raw)).toBe('Line 1\n\tLine 2\r\n');
  });
});
