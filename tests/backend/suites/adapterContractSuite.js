import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { randomUUID } from 'node:crypto';
import { DatabaseConflictError } from '../../../server/src/database/databaseUtils.js';
import { assertDatabaseInterface } from '../../../server/src/database/database.js';

export function describeAdapterContract(label, createDb) {
  describe(`Database adapter contract (${label})`, () => {
    let db;
    beforeAll(async () => {
      db = await createDb();
    });
    afterAll(async () => {
      await db?.close();
    });

    const makeUser = async (overrides = {}) =>
      db.users.create({
        id: randomUUID(),
        name: 'Contract User',
        email: `contract.${randomUUID()}@example.com`,
        passwordHash: '$2a$04$abcdefghijklmnopqrstuuv0123456789abcdefghijklmnopqrstu',
        ...overrides,
      });

    it('implements the full interface and reports its dialect', () => {
      expect(() => assertDatabaseInterface(db)).not.toThrow();
      expect(['sqlite', 'postgres']).toContain(db.dialect);
    });

    it('migrations are idempotent', async () => {
      expect(await db.migrate()).toEqual([]);
      expect(await db.healthCheck()).toBe(true);
    });

    it('creates and finds users with ISO timestamps and hidden hashes', async () => {
      const user = await makeUser({ name: 'Finder' });
      expect(user).not.toHaveProperty('passwordHash');
      expect(new Date(user.createdAt).toISOString()).toBe(user.createdAt);
      expect(await db.users.findById(user.id)).toEqual(user);

      const byEmail = await db.users.findByEmail(user.email.toUpperCase(), {
        includePasswordHash: true,
      });
      expect(byEmail.id).toBe(user.id);
      expect(byEmail.passwordHash).toMatch(/^\$2a\$/);
      expect(await db.users.findByEmail('missing@example.com')).toBeNull();
      expect(await db.users.findById(randomUUID())).toBeNull();
    });

    it('enforces unique emails with a driver-neutral conflict error', async () => {
      const user = await makeUser();
      await expect(makeUser({ email: user.email.toUpperCase() })).rejects.toBeInstanceOf(
        DatabaseConflictError,
      );
    });

    it('updates user names', async () => {
      const user = await makeUser();
      const updated = await db.users.updateName(user.id, 'Renamed');
      expect(updated.name).toBe('Renamed');
      expect(updated.updatedAt >= user.updatedAt).toBe(true);
      expect(await db.users.updateName(randomUUID(), 'Nobody')).toBeNull();
    });

    it('creates, revokes and expires sessions', async () => {
      const user = await makeUser();
      const future = new Date(Date.now() + 60_000).toISOString();
      const past = new Date(Date.now() - 60_000).toISOString();
      const active = await db.sessions.create({
        id: randomUUID(),
        userId: user.id,
        expiresAt: future,
      });
      const expired = await db.sessions.create({
        id: randomUUID(),
        userId: user.id,
        expiresAt: past,
      });

      expect(active).toMatchObject({ userId: user.id, expiresAt: future, revokedAt: null });
      expect(await db.sessions.revoke(active.id)).toBe(true);
      expect(await db.sessions.revoke(active.id)).toBe(false);
      expect((await db.sessions.findById(active.id)).revokedAt).not.toBeNull();

      expect(await db.sessions.deleteExpired()).toBeGreaterThanOrEqual(1);
      expect(await db.sessions.findById(expired.id)).toBeNull();
    });

    it('performs document CRUD with ownership metadata', async () => {
      const owner = await makeUser({ name: 'Doc Owner' });
      const doc = await db.documents.create({
        id: randomUUID(),
        ownerId: owner.id,
        title: 'Hello',
        content: 'World',
      });
      expect(doc).toMatchObject({
        ownerId: owner.id,
        ownerName: 'Doc Owner',
        permission: 'owner',
        content: 'World',
      });

      const updated = await db.documents.update(doc.id, { title: 'Hello 2' }, { userId: owner.id });
      expect(updated).toMatchObject({ title: 'Hello 2', content: 'World' });

      const list = await db.documents.listForUser(owner.id);
      expect(list).toHaveLength(1);
      expect(list[0]).toMatchObject({ id: doc.id, preview: 'World', contentLength: 5 });

      expect(await db.documents.delete(doc.id)).toBe(true);
      expect(await db.documents.findByIdForUser(doc.id, owner.id)).toBeNull();
      expect(await db.documents.delete(doc.id)).toBe(false);
    });

    it('returns a null permission for users without access', async () => {
      const owner = await makeUser();
      const stranger = await makeUser();
      const doc = await db.documents.create({
        id: randomUUID(),
        ownerId: owner.id,
        title: 'Private',
      });
      const seen = await db.documents.findByIdForUser(doc.id, stranger.id);
      expect(seen.permission ?? null).toBeNull();
      expect(await db.documents.listForUser(stranger.id)).toEqual([]);
    });

    it('searches with escaped LIKE patterns', async () => {
      const owner = await makeUser();
      for (const title of ['50% off', '50 items', 'under_score', 'underXscore']) {
        await db.documents.create({ id: randomUUID(), ownerId: owner.id, title });
      }
      expect(
        (await db.documents.listForUser(owner.id, { search: '50%' })).map((d) => d.title),
      ).toEqual(['50% off']);
      expect(
        (await db.documents.listForUser(owner.id, { search: 'under_' })).map((d) => d.title),
      ).toEqual(['under_score']);
      expect(await db.documents.listForUser(owner.id, { limit: 2 })).toHaveLength(2);
    });

    it('manages document members with a unique (document, user) pair', async () => {
      const owner = await makeUser();
      const member = await makeUser({ name: 'Member' });
      const doc = await db.documents.create({
        id: randomUUID(),
        ownerId: owner.id,
        title: 'Team doc',
      });
      await db.members.add({
        id: randomUUID(),
        documentId: doc.id,
        userId: member.id,
        permissionLevel: 'view',
      });

      await expect(
        db.members.add({
          id: randomUUID(),
          documentId: doc.id,
          userId: member.id,
          permissionLevel: 'edit',
        }),
      ).rejects.toBeInstanceOf(DatabaseConflictError);

      const members = await db.members.listForDocument(doc.id);
      expect(members).toEqual([
        expect.objectContaining({ userId: member.id, permissionLevel: 'view', name: 'Member' }),
      ]);
      expect((await db.documents.findByIdForUser(doc.id, member.id)).permission).toBe('view');

      await db.documents.delete(doc.id);
      expect(await db.members.listForDocument(doc.id)).toEqual([]);
    });

    it('stores RGA ops, advances version vectors contiguously, and records sync metrics', async () => {
      const owner = await makeUser();
      const doc = await db.documents.create({
        id: randomUUID(),
        ownerId: owner.id,
        title: 'RGA doc',
      });

      const ops = [
        { id: { site: 'siteA', seq: 1 }, ts: 1, kind: 'ins', ref: null, ch: 'A' },
        {
          id: { site: 'siteA', seq: 2 },
          ts: 2,
          kind: 'ins',
          ref: { site: 'siteA', seq: 1 },
          ch: 'B',
        },
        { id: { site: 'siteA', seq: 3 }, ts: 3, kind: 'del', ref: { site: 'siteA', seq: 1 } },
      ];

      const batch1 = await db.ops.appendBatch(doc.id, ops);
      expect(batch1).toEqual({
        insertedCount: 3,
        duplicateCount: 0,
        versionVector: { siteA: 3 },
      });

      const batch2 = await db.ops.appendBatch(doc.id, [ops[0]]);
      expect(batch2).toEqual({
        insertedCount: 0,
        duplicateCount: 1,
        versionVector: { siteA: 3 },
      });

      expect(await db.versionVectors.getForDocument(doc.id)).toEqual({ siteA: 3 });
      const missing = await db.ops.listMissingForVersionVector(doc.id, { siteA: 1 });
      expect(missing.map((o) => o.id.seq)).toEqual([2, 3]);

      const metric = await db.metrics.record({
        id: randomUUID(),
        docId: doc.id,
        userId: owner.id,
        server: 'local',
        mode: 'delta',
        payloadBytes: 150,
        fullBytes: 2048,
        success: true,
        converged: true,
        recoveryOutcome: 'restored 3/3',
      });
      expect(metric).toMatchObject({
        docId: doc.id,
        server: 'local',
        mode: 'delta',
        payloadBytes: 150,
        fullBytes: 2048,
        success: true,
        converged: true,
        recoveryOutcome: 'restored 3/3',
      });
      expect(await db.metrics.listForDocument(doc.id)).toHaveLength(1);
    });
  });
}
