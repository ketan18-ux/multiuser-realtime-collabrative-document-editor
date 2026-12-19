import { isValidSiteId, isSupportedChar, OperationValidationError } from './operationValidator.js';
import { isHeadRef } from '../rga/rgaNode.js';

export function generateSiteId() {
  const bytes = new Uint8Array(8);
  globalThis.crypto.getRandomValues(bytes);
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

export class OperationFactory {
  constructor({ siteId = generateSiteId(), initialSeq = 0, initialClock = 0 } = {}) {
    if (!isValidSiteId(siteId)) {
      throw new OperationValidationError(`Invalid siteId "${siteId}".`);
    }
    if (!Number.isInteger(initialSeq) || initialSeq < 0) {
      throw new OperationValidationError('initialSeq must be a non-negative integer.');
    }
    if (!Number.isInteger(initialClock) || initialClock < 0) {
      throw new OperationValidationError('initialClock must be a non-negative integer.');
    }

    this.siteId = siteId;
    this.seq = initialSeq;
    this.clock = initialClock;
  }

  observeTimestamp(remoteTs) {
    if (Number.isInteger(remoteTs) && remoteTs > this.clock) {
      this.clock = remoteTs;
    }
    return this.clock;
  }

  #nextIdentity() {
    this.seq += 1;
    this.clock += 1;
    return {
      id: { site: this.siteId, seq: this.seq },
      ts: this.clock,
    };
  }

  createInsert(ch, ref = null) {
    if (!isSupportedChar(ch)) {
      throw new OperationValidationError(
        'Insert operation requires a single supported Unicode character.',
      );
    }
    const { id, ts } = this.#nextIdentity();
    const normalizedRef = isHeadRef(ref) ? null : { site: ref.site, seq: ref.seq };
    return {
      id,
      ts,
      kind: 'ins',
      ref: normalizedRef,
      ch,
    };
  }

  createDelete(targetId) {
    if (!targetId || isHeadRef(targetId) || !isValidSiteId(targetId.site) || targetId.seq < 1) {
      throw new OperationValidationError(
        'Delete operation requires a valid target node identifier { site, seq }.',
      );
    }
    const { id, ts } = this.#nextIdentity();
    return {
      id,
      ts,
      kind: 'del',
      ref: { site: targetId.site, seq: targetId.seq },
    };
  }
}
