/**
 * RGA Node representation for the Doubly Linked List.
 * Each visible or tombstoned character in the document is represented by one RgaNode.
 */

export const HEAD_SITE = 'HEAD';
export const HEAD_SEQ = 0;
export const HEAD_KEY = `${HEAD_SITE}:${HEAD_SEQ}`;

/**
 * Formats an operation/node ID `{ site, seq }` into its canonical string key `"site:seq"`.
 */
export function opKey(id) {
  if (!id || typeof id.site !== 'string' || typeof id.seq !== 'number') {
    throw new Error('Invalid operation identifier: expected { site, seq }.');
  }
  return `${id.site}:${id.seq}`;
}

/**
 * Returns true if `ref` represents the document head (start of document).
 * Supports both `null`/`undefined` and `{ site, seq: 0 }`.
 */
export function isHeadRef(ref) {
  if (ref === null || ref === undefined) return true;
  if (typeof ref === 'object' && ref.seq === 0) return true;
  return false;
}

/**
 * Deterministic ordering comparator for concurrent RGA insertions sharing the same anchor.
 *
 * Returns:
 *  > 0 if `a` has higher priority than `b` (so `a` should appear to the LEFT of `b`)
 *  < 0 if `a` has lower priority than `b` (so `a` should appear to the RIGHT of `b`)
 *  0   if identical
 *
 * Ordering rules:
 *  1. Higher Lamport timestamp (`ts`) wins (newer insertions stay closer to their anchor).
 *  2. Tie-breaker: lexicographically larger `site` ID wins.
 *  3. Final tie-breaker: larger `seq` wins.
 */
export function compareRgaOrder(a, b) {
  if (a.ts !== b.ts) {
    return a.ts - b.ts;
  }
  const siteA = a.id.site;
  const siteB = b.id.site;
  if (siteA !== siteB) {
    return siteA > siteB ? 1 : -1;
  }
  return a.id.seq - b.id.seq;
}

export class RgaNode {
  constructor({ id, ts, ch, deleted = false, isHead = false }) {
    this.id = id ? { site: id.site, seq: id.seq } : { site: HEAD_SITE, seq: HEAD_SEQ };
    this.key = isHead ? HEAD_KEY : opKey(this.id);
    this.ts = ts ?? 0;
    this.ch = ch ?? '';
    this.deleted = Boolean(deleted);
    this.isHead = Boolean(isHead);
    this.prev = null;
    this.next = null;
  }

  static createHead() {
    return new RgaNode({
      id: { site: HEAD_SITE, seq: HEAD_SEQ },
      ts: 0,
      ch: '',
      deleted: true,
      isHead: true,
    });
  }
}
