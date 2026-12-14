import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { randomUUID } from 'node:crypto';
import { loadMigrations } from '../../../server/src/database/migrations/index.js';

/**
 * Schema-level tests for the sync-engine tables (ops, doc_version_vector,
 * sync_metrics) and the document_members permission_level change.
 *
 * `driver` abstracts the dialect:
 *   dialect            'sqlite' | 'postgres'
 *   freshRaw()         -> raw connection to an EMPTY database
 *   migrate()          runs the application adapter's migrate() on that database
 *   reopenRaw()        -> raw connection to the same database (after migrate)
 * Raw connections expose { query(sql, params) -> { rows, rowCount }, exec(sql), close() }.
 * SQL uses `?` placeholders; the PostgreSQL driver rewrites them to $1..$n.
 */
export function describeSyncSchema(label, driver) {
  describe(`Sync engine schema (${label})`, () => {
    const iso = () => new Date().toISOString();
    const seedUser = async (raw, id = randomUUID()) => {
      await raw.query(
        'INSERT INTO users (id, name, email, password_hash, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)',
        [id, 'Schema User', `schema.${id}@example.com`, '$2a$04$hash', iso(), iso()],
      );
      return id;
    };
    const seedDoc = async (raw, ownerId, id = randomUUID()) => {
      await raw.query(
        'INSERT INTO documents (id, owner_id, title, content, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)',
        [id, ownerId, 'Schema doc', 'snapshot text', iso(), iso()],
      );
      return id;
    };

    describe('migration 001 -> 002 on an existing database', () => {
      it('preserves users, documents, sessions and maps member permissions to view/edit', async () => {
        const [m001] = loadMigrations(driver.dialect);
        expect(m001.version).toBe('001_initial_schema');

        // Build a database exactly as Phase 1 left it (only 001 applied), with data.
        let raw = await driver.freshRaw();
        await raw.exec(driver.migrationsTableSql);
        await raw.exec(m001.sql);
        await raw.query('INSERT INTO schema_migrations (version, applied_at) VALUES (?, ?)', [m001.version, iso()]);
        const owner = await seedUser(raw);
        const editor = await seedUser(raw);
        const viewer = await seedUser(raw);
        const doc = await seedDoc(raw, owner);
        const sessionId = randomUUID();
        await raw.query('INSERT INTO sessions (id, user_id, created_at, expires_at) VALUES (?, ?, ?, ?)', [
          sessionId,
          owner,
          iso(),
          new Date(Date.now() + 3_600_000).toISOString(),
        ]);
        await raw.query(
          'INSERT INTO document_members (id, document_id, user_id, permission, created_at) VALUES (?, ?, ?, ?, ?)',
          [randomUUID(), doc, editor, 'editor', iso()],
        );
        await raw.query(
          'INSERT INTO document_members (id, document_id, user_id, permission, created_at) VALUES (?, ?, ?, ?, ?)',
          [randomUUID(), doc, viewer, 'viewer', iso()],
        );
        await raw.close();

        // Upgrade with the application's own migration runner.
        expect(await driver.migrate()).toEqual(['002_sync_engine_tables']);

        raw = await driver.reopenRaw();
        try {
          const members = await raw.query(
            'SELECT user_id, permission_level FROM document_members WHERE document_id = ? ORDER BY permission_level',
            [doc],
          );
          expect(members.rows.map((r) => [String(r.user_id), r.permission_level])).toEqual([
            [editor, 'edit'],
            [viewer, 'view'],
          ]);
          expect((await raw.query('SELECT count(*) AS n FROM users')).rows[0].n).toEqual(driver.count(3));
          const document = (await raw.query('SELECT title, content FROM documents WHERE id = ?', [doc])).rows[0];
          expect(document).toEqual({ title: 'Schema doc', content: 'snapshot text' });
          expect((await raw.query('SELECT id FROM sessions WHERE id = ?', [sessionId])).rows).toHaveLength(1);
          // Old column is gone.
          await expect(raw.query('SELECT permission FROM document_members')).rejects.toThrow();
          const versions = await raw.query('SELECT version FROM schema_migrations ORDER BY version');
          expect(versions.rows.map((r) => r.version)).toEqual(['001_initial_schema', '002_sync_engine_tables']);
        } finally {
          await raw.close();
        }
      });
    });

    describe('constraints on a fully migrated database', () => {
      let raw;
      let ownerId;
      let docId;

      beforeAll(async () => {
        const fresh = await driver.freshRaw();
        await fresh.close();
        await driver.migrate();
        raw = await driver.reopenRaw();
        ownerId = await seedUser(raw);
        docId = await seedDoc(raw, ownerId);
      });
      afterAll(async () => {
        await raw?.close();
      });

      const insertOp = (op) =>
        raw.query(
          'INSERT INTO ops (doc_id, site_id, seq, ts, kind, ref_site, ref_seq, ch) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
          [
            op.docId ?? docId,
            op.site ?? 'a1b2c3d4e5f60708',
            op.seq,
            op.ts ?? op.seq,
            op.kind ?? 'ins',
            op.refSite ?? null,
            op.refSeq ?? null,
            op.ch === undefined ? 'x' : op.ch,
          ],
        );

      it('stores RGA operations with a default received_at', async () => {
        await insertOp({ seq: 1, ch: 'H' }); // insert at document head
        await insertOp({ seq: 2, ch: 'i', refSite: 'a1b2c3d4e5f60708', refSeq: 1 });
        await insertOp({ seq: 3, kind: 'del', ch: null, refSite: 'a1b2c3d4e5f60708', refSeq: 2 });
        await insertOp({ seq: 4, ch: '😀', refSite: 'a1b2c3d4e5f60708', refSeq: 1 }); // one astral code point

        const { rows } = await raw.query(
          'SELECT site_id, seq, ts, kind, ref_site, ref_seq, ch, received_at FROM ops WHERE doc_id = ? ORDER BY seq',
          [docId],
        );
        expect(rows.map((r) => [Number(r.seq), Number(r.ts), r.kind, r.ref_site, r.ref_seq, r.ch])).toEqual([
          [1, 1, 'ins', null, null, 'H'],
          [2, 2, 'ins', 'a1b2c3d4e5f60708', 2 - 1, 'i'],
          [3, 3, 'del', 'a1b2c3d4e5f60708', 2, null],
          [4, 4, 'ins', 'a1b2c3d4e5f60708', 1, '😀'],
        ]);
        expect(rows[0].received_at).toBeTruthy();
      });

      it('rejects duplicate (doc_id, site_id, seq) and supports idempotent ON CONFLICT DO NOTHING', async () => {
        await expect(insertOp({ seq: 1, ch: 'Z' })).rejects.toThrow();
        const result = await raw.query(
          `INSERT INTO ops (doc_id, site_id, seq, ts, kind, ch) VALUES (?, ?, ?, ?, ?, ?)
           ON CONFLICT (doc_id, site_id, seq) DO NOTHING`,
          [docId, 'a1b2c3d4e5f60708', 1, 1, 'ins', 'Z'],
        );
        expect(result.rowCount).toBe(0);
        // Same seq from a different site is a different operation.
        await insertOp({ site: 'ffffffffffffffff', seq: 1, ch: 'Q' });
      });

      it('validates operation shape', async () => {
        const invalid = [
          { seq: 10, kind: 'upd' }, // unknown kind
          { seq: 0 }, // seq starts at 1
          { seq: 11, ts: 0 }, // ts >= 1
          { seq: 12, ch: null }, // ins without a character
          { seq: 13, ch: 'ab' }, // ins with more than one code point
          { seq: 14, kind: 'del', ch: null }, // del without target
          { seq: 15, kind: 'del', ch: 'x', refSite: 'a1b2c3d4e5f60708', refSeq: 1 }, // del with a character
          { seq: 16, refSite: 'a1b2c3d4e5f60708' }, // half reference
          { seq: 17, site: '' }, // empty site id
          { seq: 18, site: 's'.repeat(65) }, // site id too long
          { seq: 19, docId: randomUUID() }, // unknown document (FK)
        ];
        for (const op of invalid) {
          await expect(insertOp(op), JSON.stringify(op)).rejects.toThrow();
        }
      });

      it('tracks the highest contiguous seq per (document, site)', async () => {
        const upsert = (site, maxSeq) =>
          raw.query(
            `INSERT INTO doc_version_vector (doc_id, site_id, max_seq) VALUES (?, ?, ?)
             ON CONFLICT (doc_id, site_id) DO UPDATE SET max_seq = excluded.max_seq`,
            [docId, site, maxSeq],
          );
        await upsert('a1b2c3d4e5f60708', 1);
        await upsert('a1b2c3d4e5f60708', 4);
        await upsert('ffffffffffffffff', 1);
        const { rows } = await raw.query(
          'SELECT site_id, max_seq FROM doc_version_vector WHERE doc_id = ? ORDER BY site_id',
          [docId],
        );
        expect(rows.map((r) => [r.site_id, Number(r.max_seq)])).toEqual([
          ['a1b2c3d4e5f60708', 4],
          ['ffffffffffffffff', 1],
        ]);
        await expect(
          raw.query('INSERT INTO doc_version_vector (doc_id, site_id, max_seq) VALUES (?, ?, ?)', [
            docId,
            'ffffffffffffffff',
            2,
          ]),
        ).rejects.toThrow(); // PK (doc_id, site_id)
        await expect(
          raw.query('INSERT INTO doc_version_vector (doc_id, site_id, max_seq) VALUES (?, ?, ?)', [docId, 'neg', -1]),
        ).rejects.toThrow();
      });

      it('records sync metrics and validates server, mode and byte counts', async () => {
        const insertMetric = (overrides = {}) => {
          const m = {
            id: randomUUID(),
            docId,
            userId: ownerId,
            server: 'local',
            mode: 'delta',
            payloadBytes: 180,
            fullBytes: 4096,
            success: true,
            converged: null,
            recoveryOutcome: 'restored 4/4',
            ...overrides,
          };
          return raw.query(
            `INSERT INTO sync_metrics (id, doc_id, user_id, server, mode, payload_bytes, full_bytes, success, converged, recovery_outcome)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
            [m.id, m.docId, m.userId, m.server, m.mode, m.payloadBytes, m.fullBytes, m.success, m.converged, m.recoveryOutcome],
          );
        };
        await insertMetric();
        await insertMetric({ server: 'cloud', mode: 'full', success: false, converged: true, recoveryOutcome: null });

        const { rows } = await raw.query(
          'SELECT server, mode, payload_bytes, full_bytes, success, converged, recovery_outcome, created_at FROM sync_metrics WHERE doc_id = ? ORDER BY server',
          [docId],
        );
        expect(
          rows.map((r) => [
            r.server,
            r.mode,
            Number(r.payload_bytes),
            Number(r.full_bytes),
            Boolean(r.success),
            r.converged === null ? null : Boolean(r.converged),
            r.recovery_outcome,
          ]),
        ).toEqual([
          ['cloud', 'full', 180, 4096, false, true, null],
          ['local', 'delta', 180, 4096, true, null, 'restored 4/4'],
        ]);
        expect(rows[0].created_at).toBeTruthy();

        for (const bad of [{ server: 'edge' }, { mode: 'stream' }, { payloadBytes: -1 }, { fullBytes: -5 }]) {
          await expect(insertMetric(bad), JSON.stringify(bad)).rejects.toThrow();
        }
      });

      it('enforces permission_level view/edit and UNIQUE(document_id, user_id)', async () => {
        const member = await seedUser(raw);
        const addMember = (permissionLevel, userId = member) =>
          raw.query(
            'INSERT INTO document_members (id, document_id, user_id, permission_level, created_at) VALUES (?, ?, ?, ?, ?)',
            [randomUUID(), docId, userId, permissionLevel, iso()],
          );
        await expect(addMember('editor')).rejects.toThrow();
        await expect(addMember('owner')).rejects.toThrow();
        await addMember('edit');
        await expect(addMember('view')).rejects.toThrow(); // same (document, user)
        await addMember('view', await seedUser(raw));
      });

      it('cascades ops and version vectors on document delete, but keeps metrics', async () => {
        const doc = await seedDoc(raw, ownerId);
        await insertOp({ docId: doc, seq: 1, ch: 'a' });
        await raw.query('INSERT INTO doc_version_vector (doc_id, site_id, max_seq) VALUES (?, ?, ?)', [doc, 's1', 1]);
        const metricId = randomUUID();
        await raw.query(
          `INSERT INTO sync_metrics (id, doc_id, user_id, server, mode, payload_bytes, full_bytes, success)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
          [metricId, doc, ownerId, 'local', 'queue', 0, 1, true],
        );

        await raw.query('DELETE FROM documents WHERE id = ?', [doc]);

        expect((await raw.query('SELECT seq FROM ops WHERE doc_id = ?', [doc])).rows).toEqual([]);
        expect((await raw.query('SELECT site_id FROM doc_version_vector WHERE doc_id = ?', [doc])).rows).toEqual([]);
        const metric = (await raw.query('SELECT doc_id FROM sync_metrics WHERE id = ?', [metricId])).rows[0];
        expect(metric.doc_id).toBeNull();
      });
    });
  });
}
