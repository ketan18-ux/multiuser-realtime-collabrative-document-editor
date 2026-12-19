export const HEAD_SITE = 'HEAD';
export const HEAD_SEQ = 0;
export const HEAD_KEY = `${HEAD_SITE}:${HEAD_SEQ}`;

export function opKey(id) {
  if (!id || typeof id.site !== 'string' || typeof id.seq !== 'number') {
    throw new Error('Invalid operation identifier: expected { site, seq }.');
  }
  return `${id.site}:${id.seq}`;
}

export function isHeadRef(ref) {
  if (ref === null || ref === undefined) return true;
  if (typeof ref === 'object' && ref.seq === 0) return true;
  return false;
}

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
