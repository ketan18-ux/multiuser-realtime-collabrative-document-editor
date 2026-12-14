import { isValidSiteId, isSupportedChar, OperationValidationError } from './operationValidator.js';
import { isHeadRef } from '../rga/rgaNode.js';

/**
 * Generates a unique 64-bit hex site ID (`16` hex chars) for a replica when none is supplied.
 * Uses Web Crypto (`globalThis.crypto.getRandomValues`), available in both Node.js 22+ and browsers.
 */
export function generateSiteId() {
  const bytes = new Uint8Array(8);
  globalThis.crypto.getRandomValues(bytes);
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

/**
 * Factory responsible for creating local RGA operations for a replica:
 *  - Maintains the replica's `siteId`
 *  - Monotonically increments `seq` (starting at 1)
 *  - Maintains the replica's Lamport clock `ts` (`tick()` on local op, `observe(remoteTs)` on remote op)
 */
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

  /**
   * Updates the Lamport clock upon receiving a remote operation with timestamp `remoteTs`.
   */
  observeTimestamp(remoteTs) {
    if (Number.isInteger(remoteTs) && remoteTs > this.clock) {
      this.clock = remoteTs;
    }
    return this.clock;
  }

  /**
   * Advances both sequence number and Lamport clock for a new local operation.
   */
  #nextIdentity() {
    this.seq += 1;
    this.clock += 1;
    return {
      id: { site: this.siteId, seq: this.seq },
      ts: this.clock,
    };
  }

  /**
   * Creates a single-character RGA insert operation.
   * `ref` may be `null`, `{ site, seq: 0 }` (document head), or `{ site, seq }` of the left anchor.
   */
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

  /**
   * Creates an RGA delete operation targeting the character node with `targetId` (`{ site, seq }`).
   */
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
