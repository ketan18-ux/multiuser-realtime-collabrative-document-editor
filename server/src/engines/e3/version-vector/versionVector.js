export class VersionVector {
  constructor(initial = {}) {
    this.vector = new Map();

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

  get(site) {
    return this.vector.get(site) ?? 0;
  }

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

  hasSeen(site, seq, { contiguousOnly = true } = {}) {
    if (seq <= this.get(site)) return true;
    if (contiguousOnly) return false;
    return this.outOfOrder.get(site)?.has(seq) ?? false;
  }

  merge(other) {
    const otherVV = other instanceof VersionVector ? other : new VersionVector(other);
    for (const [site, seq] of otherVV.vector.entries()) {
      if (seq > this.get(site)) {
        this.setWatermark(site, seq);
      }
    }
    return this;
  }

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

  getMissingRangesFromPeer(remoteVV) {
    const remote = remoteVV instanceof VersionVector ? remoteVV : new VersionVector(remoteVV);
    return remote.getMissingRangesForPeer(this);
  }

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
