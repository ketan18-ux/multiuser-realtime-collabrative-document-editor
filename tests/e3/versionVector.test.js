import { describe, it, expect } from 'vitest';
import { VersionVector, RgaEngine } from '../../server/src/engines/e3/index.js';

describe('E3 Version Vector Tracking & Server Reconciliation', () => {
  it('10. creates, updates, and advances contiguous watermarks when out-of-order gaps fill', () => {
    const vv = new VersionVector({ replicaA: 2 });
    expect(vv.get('replicaA')).toBe(2);
    expect(vv.get('replicaB')).toBe(0);

    expect(vv.record('replicaB', 2)).toBe(0);
    expect(vv.record('replicaB', 3)).toBe(0);
    expect(vv.hasSeen('replicaB', 2, { contiguousOnly: true })).toBe(false);
    expect(vv.hasSeen('replicaB', 2, { contiguousOnly: false })).toBe(true);

    expect(vv.record('replicaB', 1)).toBe(3);
    expect(vv.toObject()).toEqual({ replicaA: 2, replicaB: 3 });
  });

  it('compares version vectors (equal, dominates, dominated_by, concurrent) and merges', () => {
    const vv1 = VersionVector.fromObject({ replicaA: 10, replicaB: 7, replicaC: 4 });
    const vv2 = VersionVector.fromObject({ replicaA: 10, replicaB: 7, replicaC: 4 });
    const vv3 = VersionVector.fromObject({ replicaA: 12, replicaB: 7, replicaC: 4 });
    const vv4 = VersionVector.fromObject({ replicaA: 8, replicaB: 9, replicaC: 4 });

    expect(vv1.compare(vv2)).toBe('equal');
    expect(vv3.compare(vv1)).toBe('dominates');
    expect(vv1.compare(vv3)).toBe('dominated_by');
    expect(vv1.compare(vv4)).toBe('concurrent');

    const merged = vv1.clone().merge(vv4).merge(vv3);
    expect(merged.toObject()).toEqual({ replicaA: 12, replicaB: 9, replicaC: 4 });
  });

  it('identifies missing operation ranges and supports independent local and cloud server histories', () => {
    const client = new RgaEngine({ docId: 'doc-vv', siteId: 'clientA' });
    const peerB = new RgaEngine({ docId: 'doc-vv', siteId: 'clientB' });

    const opsA = client.localInsert(0, 'Hello');
    const opsB = peerB.localInsert(0, '!');
    client.applyOperations(opsB);

    client.acknowledgeServerVersionVector('local', { clientA: 3 });
    client.acknowledgeServerVersionVector('cloud', { clientA: 1, clientB: 1 });

    const deltaForLocal = client.generateDeltaForServer('local');
    const deltaForCloud = client.generateDeltaForServer('cloud');

    expect(deltaForLocal.opCount).toBe(3);
    expect(deltaForLocal.envelope.ops.map((o) => `${o.id.site}:${o.id.seq}`)).toEqual([
      'clientA:4',
      'clientA:5',
      'clientB:1',
    ]);

    expect(deltaForCloud.opCount).toBe(4);
    expect(deltaForCloud.envelope.ops.map((o) => `${o.id.site}:${o.id.seq}`)).toEqual([
      'clientA:2',
      'clientA:3',
      'clientA:4',
      'clientA:5',
    ]);
    expect(opsA).toHaveLength(5);
  });
});
