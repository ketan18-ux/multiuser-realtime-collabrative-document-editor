/**
 * Version Vector implementation for E3 (Delta & Conflict Resolution Engine).
 *
 * Tracks the highest CONTIGUOUS sequence number (`max_seq`) applied per site/replica,
 * while also buffering any out-of-order sequence numbers above the contiguous watermark
 * so that as soon as a gap is filled, the contiguous watermark advances automatically.
 *
 * Example JSON representation:
 *   { "replicaA": 10, "replicaB": 7, "replicaC": 4 }
 */
export class VersionVector {
  constructor(initial = {}) {
    /** @type {Map<string, number>} siteId -> highest contiguous seq */
    this.vector = new Map();
    /** @type {Map<string, Set<number>>} siteId -> out-of-order seqs > contiguous watermark */
    this.outOfOrder = new Map();

    if (initial instanceof VersionVector) {
      for (const [site, seq] of initial.vector.entries()) {
        this.vector.set(site, seq);
      }
      for (const [site, set] of initial.outOfOrder.entries()) {
        this.outOfOrder.set(site, new Set(set));
      }
    } else if (initial && typeof initial === 'object') {
      for (const [site, seq] of Object.entries(initial)) {
        if (typeof site === 'string' && site.length > 0 && Number.isInteger(seq) && seq >= 0) {
          this.vector.set(site, seq);
        }
      }
    }
  }

  static fromObject(obj = {}) {
    return new VersionVector(obj);
  }

  /**
   * Returns the highest contiguous sequence number for `site` (0 if unknown).
   */
  get(site) {
    return this.vector.get(site) ?? 0;
  }

  /**
   * Explicitly sets the contiguous watermark for `site` (used when loading from DB).
   */
  setWatermark(site, maxSeq) {
    if (typeof site !== 'string' || site.trim().length === 0) {
      throw new Error('site must be a non-empty string.');
    }
    if (!Number.isInteger(maxSeq) || maxSeq < 0) {
      throw new Error('maxSeq must be a non-negative integer.');
    }
    const current = this.get(site);
    if (maxSeq > current) {
      this.vector.set(site, maxSeq);
    } else if (!this.vector.has(site)) {
      this.vector.set(site, maxSeq);
    }
    const buffered = this.outOfOrder.get(site);
    if (buffered) {
      for (const seq of buffered) {
        if (seq <= this.get(site)) buffered.delete(seq);
      }
      this.#advanceWatermark(site);
    }
    return this.get(site);
  }

  /**
   * Records that operation `(site, seq)` has been applied.
   * - If `seq === current + 1`, advances the contiguous watermark and drains any
   *   subsequent contiguous sequence numbers that arrived earlier.
   * - If `seq > current + 1`, remembers `seq` in `outOfOrder` until the gap is filled.
   * Returns the updated contiguous watermark for `site`.
   */
  record(site, seq) {
    if (typeof site !== 'string' || site.trim().length === 0) {
      throw new Error('site must be a non-empty string.');
    }
    if (!Number.isInteger(seq) || seq < 1) {
      throw new Error('seq must be a positive integer (>= 1).');
    }

    const current = this.get(site);
    if (seq <= current) {
      return current;
    }

    if (seq === current + 1) {
      this.vector.set(site, seq);
      this.#advanceWatermark(site);
      return this.get(site);
    }

    let buffered = this.outOfOrder.get(site);
    if (!buffered) {
      buffered = new Set();
      this.outOfOrder.set(site, buffered);
    }
    buffered.add(seq);
    if (!this.vector.has(site)) {
      this.vector.set(site, 0);
    }
    return current;
  }

  #advanceWatermark(site) {
    const buffered = this.outOfOrder.get(site);
    if (!buffered || buffered.size === 0) return;

    let current = this.get(site);
    while (buffered.has(current + 1)) {
      current += 1;
      buffered.delete(current);
    }
    this.vector.set(site, current);
    if (buffered.size === 0) {
      this.outOfOrder.delete(site);
    }
  }

  /**
   * Returns true if `(site, seq)` is covered by the contiguous watermark or buffered.
   */
  hasSeen(site, seq, { contiguousOnly = true } = {}) {
    if (seq <= this.get(site)) return true;
    if (contiguousOnly) return false;
    return this.outOfOrder.get(site)?.has(seq) ?? false;
  }

  /**
   * Merges another version vector (or plain object) into this one by taking the
   * component-wise maximum of contiguous sequence numbers.
   */
  merge(other) {
    const otherVV = other instanceof VersionVector ? other : new VersionVector(other);
    for (const [site, seq] of otherVV.vector.entries()) {
      if (seq > this.get(site)) {
        this.setWatermark(site, seq);
      }
    }
    return this;
  }

  /**
   * Compares this version vector with `other`:
   *  - `'equal'`        : identical watermarks for all sites
   *  - `'dominates'`    : this >= other for all sites, and > for at least one site
   *  - `'dominated_by'` : this <= other for all sites, and < for at least one site
   *  - `'concurrent'`   : this has newer ops for some site(s) and other has newer ops for other site(s)
   */
  compare(other) {
    const otherVV = other instanceof VersionVector ? other : new VersionVector(other);
    const sites = new Set([...this.vector.keys(), ...otherVV.vector.keys()]);

    let hasGreater = false;
    let hasLess = false;

    for (const site of sites) {
      const a = this.get(site);
      const b = otherVV.get(site);
      if (a > b) hasGreater = true;
      if (a < b) hasLess = true;
    }

    if (!hasGreater && !hasLess) return 'equal';
    if (hasGreater && !hasLess) return 'dominates';
    if (!hasGreater && hasLess) return 'dominated_by';
    return 'concurrent';
  }

  /**
   * Given a peer's version vector `peerVV`, identifies which operations this replica
   * has that the peer is missing (` { site, fromSeq, toSeq } `).
   */
  getMissingRangesForPeer(peerVV) {
    const peer = peerVV instanceof VersionVector ? peerVV : new VersionVector(peerVV);
    const ranges = [];
    for (const [site, localMax] of this.vector.entries()) {
      const peerMax = peer.get(site);
      if (localMax > peerMax) {
        ranges.push({
          site,
          fromSeq: peerMax + 1,
          toSeq: localMax,
        });
      }
    }
    return ranges;
  }

  /**
   * Given a remote version vector `remoteVV`, identifies which sequence ranges this
   * replica is missing from the remote peer.
   */
  getMissingRangesFromPeer(remoteVV) {
    const remote = remoteVV instanceof VersionVector ? remoteVV : new VersionVector(remoteVV);
    return remote.getMissingRangesForPeer(this);
  }

  /**
   * Filters an iterable of operations, returning only those operations not yet
   * covered by `peerVV`'s contiguous watermark (`op.id.seq > peerVV.get(op.id.site)`).
   */
  static filterOpsForPeer(operations, peerVV) {
    const peer = peerVV instanceof VersionVector ? peerVV : new VersionVector(peerVV);
    const missing = [];
    for (const op of operations) {
      if (op.id.seq > peer.get(op.id.site)) {
        missing.push(op);
      }
    }
    return missing;
  }

  clone() {
    return new VersionVector(this);
  }

  toObject() {
    const obj = {};
    const sortedSites = Array.from(this.vector.keys()).sort();
    for (const site of sortedSites) {
      const seq = this.vector.get(site);
      if (seq > 0) {
        obj[site] = seq;
      }
    }
    return obj;
  }

  toJSON() {
    return this.toObject();
  }
}
