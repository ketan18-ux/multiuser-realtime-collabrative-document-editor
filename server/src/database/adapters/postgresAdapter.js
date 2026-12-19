import pg from 'pg';
import { loadMigrations } from '../migrations/index.js';
import { DatabaseConflictError, escapeLikePattern, PREVIEW_LENGTH } from '../databaseUtils.js';

const { Pool } = pg;

const MIGRATION_LOCK_ID = 727_401;

export function createPostgresAdapter({ connectionString, ssl = false, max = 10 }) {
  if (!connectionString) {
    throw new Error('DATABASE_URL must be set when DB_CLIENT=postgres.');
  }

  const pool = new Pool({
    connectionString,
    max,
    ssl: ssl ? { rejectUnauthorized: false } : undefined,
  });

  pool.on('error', (error) => {
    console.error('[postgres] idle client error:', error.message);
  });

  const now = () => new Date();
  const toIso = (value) => (value instanceof Date ? value.toISOString() : (value ?? null));

  async function query(text, params = []) {
    try {
      return await pool.query(text, params);
    } catch (error) {
      if (error?.code === '23505') {
        throw new DatabaseConflictError(error.message, { cause: error });
      }
      throw error;
    }
  }

  const mapUser = (row, { includePasswordHash = false } = {}) => {
    if (!row) return null;
    const user = {
      id: row.id,
      name: row.name,
      email: row.email,
      createdAt: toIso(row.created_at),
      updatedAt: toIso(row.updated_at),
    };
    if (includePasswordHash) user.passwordHash = row.password_hash;
    return user;
  };

  const mapDocument = (row) => {
    if (!row) return null;
    const document = {
      id: row.id,
      ownerId: row.owner_id,
      ownerName: row.owner_name,
      title: row.title,
      permission: row.permission,
      createdAt: toIso(row.created_at),
      updatedAt: toIso(row.updated_at),
    };
    if (row.content !== undefined) document.content = row.content;
    if (row.preview !== undefined) document.preview = row.preview;
    if (row.content_length !== undefined) document.contentLength = Number(row.content_length);
    return document;
  };

  const mapSession = (row) =>
    row
      ? {
          id: row.id,
          userId: row.user_id,
          createdAt: toIso(row.created_at),
          expiresAt: toIso(row.expires_at),
          revokedAt: toIso(row.revoked_at),
        }
      : null;

  const mapOp = (row) => {
    const op = {
      id: { site: row.site_id, seq: Number(row.seq) },
      ts: Number(row.ts),
      kind: row.kind,
      ref: row.ref_site !== null ? { site: row.ref_site, seq: Number(row.ref_seq) } : null,
      receivedAt: toIso(row.received_at),
    };
    if (row.kind === 'ins') op.ch = row.ch;
    return op;
  };

  const mapMetric = (row) =>
    row
      ? {
          id: row.id,
          docId: row.doc_id,
          userId: row.user_id,
          server: row.server,
          mode: row.mode,
          payloadBytes: Number(row.payload_bytes),
          fullBytes: Number(row.full_bytes),
          success: Boolean(row.success),
          converged: row.converged === null ? null : Boolean(row.converged),
          recoveryOutcome: row.recovery_outcome,
          createdAt: toIso(row.created_at),
        }
      : null;

  const DOCUMENT_FOR_USER_SQL = `
    SELECT d.*, u.name AS owner_name,
           CASE WHEN d.owner_id = $2 THEN 'owner' ELSE m.permission_level END AS permission
      FROM documents d
      JOIN users u ON u.id = d.owner_id
      LEFT JOIN document_members m ON m.document_id = d.id AND m.user_id = $2
     WHERE d.id = $1`;

  return {
    dialect: 'postgres',

    async migrate() {
      const client = await pool.connect();
      const appliedNow = [];
      try {
        await client.query('SELECT pg_advisory_lock($1)', [MIGRATION_LOCK_ID]);
        await client.query(`CREATE TABLE IF NOT EXISTS schema_migrations (
                              version TEXT PRIMARY KEY,
                              applied_at TIMESTAMPTZ NOT NULL
                            )`);
        const { rows } = await client.query('SELECT version FROM schema_migrations');
        const applied = new Set(rows.map((row) => row.version));
        for (const migration of loadMigrations('postgres')) {
          if (applied.has(migration.version)) continue;
          await client.query('BEGIN');
          try {
            await client.query(migration.sql);
            await client.query(
              'INSERT INTO schema_migrations (version, applied_at) VALUES ($1, $2)',
              [migration.version, now()],
            );
            await client.query('COMMIT');
            appliedNow.push(migration.version);
          } catch (error) {
            await client.query('ROLLBACK');
            throw error;
          }
        }
      } finally {
        await client.query('SELECT pg_advisory_unlock($1)', [MIGRATION_LOCK_ID]).catch(() => {});
        client.release();
      }
      return appliedNow;
    },

    async healthCheck() {
      await query('SELECT 1');
      return true;
    },

    async close() {
      await pool.end();
    },

    users: {
      async create({ id, name, email, passwordHash }) {
        const { rows } = await query(
          `INSERT INTO users (id, name, email, password_hash, created_at, updated_at)
           VALUES ($1, $2, $3, $4, $5, $5) RETURNING *`,
          [id, name, email, passwordHash, now()],
        );
        return mapUser(rows[0]);
      },
      async findByEmail(email, { includePasswordHash = false } = {}) {
        const { rows } = await query('SELECT * FROM users WHERE lower(email) = lower($1)', [email]);
        return mapUser(rows[0], { includePasswordHash });
      },
      async findById(id) {
        const { rows } = await query('SELECT * FROM users WHERE id = $1', [id]);
        return mapUser(rows[0]);
      },
      async updateName(id, name) {
        const { rows } = await query(
          'UPDATE users SET name = $2, updated_at = $3 WHERE id = $1 RETURNING *',
          [id, name, now()],
        );
        return mapUser(rows[0]);
      },
    },

    sessions: {
      async create({ id, userId, expiresAt }) {
        const { rows } = await query(
          `INSERT INTO sessions (id, user_id, created_at, expires_at)
           VALUES ($1, $2, $3, $4) RETURNING *`,
          [id, userId, now(), expiresAt],
        );
        return mapSession(rows[0]);
      },
      async findById(id) {
        const { rows } = await query('SELECT * FROM sessions WHERE id = $1', [id]);
        return mapSession(rows[0]);
      },
      async revoke(id) {
        const { rowCount } = await query(
          'UPDATE sessions SET revoked_at = $2 WHERE id = $1 AND revoked_at IS NULL',
          [id, now()],
        );
        return rowCount > 0;
      },
      async deleteExpired() {
        const { rowCount } = await query('DELETE FROM sessions WHERE expires_at < $1', [now()]);
        return rowCount;
      },
    },

    documents: {
      async create({ id, ownerId, title, content = '' }) {
        await query(
          `INSERT INTO documents (id, owner_id, title, content, created_at, updated_at)
           VALUES ($1, $2, $3, $4, $5, $5)`,
          [id, ownerId, title, content, now()],
        );
        const { rows } = await query(DOCUMENT_FOR_USER_SQL, [id, ownerId]);
        return mapDocument(rows[0]);
      },
      async listForUser(userId, { search = null, limit = 200 } = {}) {
        const pattern = search ? `%${escapeLikePattern(search)}%` : null;
        const { rows } = await query(
          `SELECT d.id, d.owner_id, d.title, left(d.content, ${PREVIEW_LENGTH}) AS preview,
                  char_length(d.content) AS content_length, d.created_at, d.updated_at,
                  CASE WHEN d.owner_id = $1 THEN 'owner' ELSE m.permission_level END AS permission,
                  u.name AS owner_name
             FROM documents d
             JOIN users u ON u.id = d.owner_id
             LEFT JOIN document_members m ON m.document_id = d.id AND m.user_id = $1
            WHERE (d.owner_id = $1 OR m.user_id IS NOT NULL)
              AND ($2::text IS NULL
                   OR d.title ILIKE $2 ESCAPE '\\'
                   OR d.content ILIKE $2 ESCAPE '\\')
            ORDER BY d.updated_at DESC, d.id
            LIMIT $3`,
          [userId, pattern, limit],
        );
        return rows.map(mapDocument);
      },
      async findByIdForUser(id, userId) {
        const { rows } = await query(DOCUMENT_FOR_USER_SQL, [id, userId]);
        return mapDocument(rows[0]);
      },
      async update(id, { title, content }, { userId }) {
        const assignments = [];
        const params = [id];
        if (title !== undefined) {
          params.push(title);
          assignments.push(`title = $${params.length}`);
        }
        if (content !== undefined) {
          params.push(content);
          assignments.push(`content = $${params.length}`);
        }
        params.push(now());
        assignments.push(`updated_at = $${params.length}`);
        await query(`UPDATE documents SET ${assignments.join(', ')} WHERE id = $1`, params);
        const { rows } = await query(DOCUMENT_FOR_USER_SQL, [id, userId]);
        return mapDocument(rows[0]);
      },
      async delete(id) {
        const { rowCount } = await query('DELETE FROM documents WHERE id = $1', [id]);
        return rowCount > 0;
      },
    },

    members: {
      async add({ id, documentId, userId, permissionLevel }) {
        await query(
          `INSERT INTO document_members (id, document_id, user_id, permission_level, created_at)
           VALUES ($1, $2, $3, $4, $5)`,
          [id, documentId, userId, permissionLevel, now()],
        );
        return { id, documentId, userId, permissionLevel };
      },
      async listForDocument(documentId) {
        const { rows } = await query(
          `SELECT m.id, m.document_id, m.user_id, m.permission_level, m.created_at, u.name, u.email
             FROM document_members m JOIN users u ON u.id = m.user_id
            WHERE m.document_id = $1 ORDER BY m.created_at`,
          [documentId],
        );
        return rows.map((row) => ({
          id: row.id,
          documentId: row.document_id,
          userId: row.user_id,
          permissionLevel: row.permission_level,
          createdAt: toIso(row.created_at),
          name: row.name,
          email: row.email,
        }));
      },
      async updatePermission({ documentId, userId, permissionLevel }) {
        const { rowCount } = await query(
          `UPDATE document_members SET permission_level = $1 WHERE document_id = $2 AND user_id = $3`,
          [permissionLevel, documentId, userId],
        );
        return rowCount > 0;
      },
      async remove({ documentId, userId }) {
        const { rowCount } = await query(
          `DELETE FROM document_members WHERE document_id = $1 AND user_id = $2`,
          [documentId, userId],
        );
        return rowCount > 0;
      },
    },

    ops: {
      async appendBatch(docId, ops = []) {
        if (!Array.isArray(ops) || ops.length === 0) {
          const vv = await this.versionVectors.getForDocument(docId);
          return { insertedCount: 0, duplicateCount: 0, versionVector: vv };
        }
        const client = await pool.connect();
        try {
          await client.query('BEGIN');
          let insertedCount = 0;
          let duplicateCount = 0;
          const touchedSites = new Set();
          const receivedAt = now();

          const CHUNK_SIZE = 200;
          for (let start = 0; start < ops.length; start += CHUNK_SIZE) {
            const chunk = ops.slice(start, start + CHUNK_SIZE);
            const valuesSql = [];
            const params = [];
            for (const op of chunk) {
              const kind = op.kind === 'insert' ? 'ins' : op.kind === 'delete' ? 'del' : op.kind;
              const refSite = op.ref && op.ref.seq > 0 ? op.ref.site : null;
              const refSeq = op.ref && op.ref.seq > 0 ? op.ref.seq : null;
              const ch = kind === 'ins' ? op.ch : null;
              const base = params.length;
              valuesSql.push(
                `($${base + 1}, $${base + 2}, $${base + 3}, $${base + 4}, $${base + 5}, $${base + 6}, $${base + 7}, $${base + 8}, $${base + 9})`,
              );
              params.push(
                docId,
                op.id.site,
                op.id.seq,
                op.ts,
                kind,
                refSite,
                refSeq,
                ch,
                receivedAt,
              );
            }

            const res = await client.query(
              `INSERT INTO ops (doc_id, site_id, seq, ts, kind, ref_site, ref_seq, ch, received_at)
               VALUES ${valuesSql.join(', ')}
               ON CONFLICT (doc_id, site_id, seq) DO NOTHING
               RETURNING site_id`,
              params,
            );
            insertedCount += res.rowCount;
            duplicateCount += chunk.length - res.rowCount;
            for (const row of res.rows) {
              touchedSites.add(row.site_id);
            }
          }

          for (const siteId of touchedSites) {
            const [currentRes, seqsRes] = await Promise.all([
              client.query(
                `SELECT max_seq FROM doc_version_vector WHERE doc_id = $1 AND site_id = $2`,
                [docId, siteId],
              ),
              client.query(
                `SELECT seq FROM ops WHERE doc_id = $1 AND site_id = $2 ORDER BY seq ASC`,
                [docId, siteId],
              ),
            ]);
            let maxSeq = currentRes.rows[0] ? Number(currentRes.rows[0].max_seq) : 0;
            const seqSet = new Set(seqsRes.rows.map((r) => Number(r.seq)));
            while (seqSet.has(maxSeq + 1)) {
              maxSeq += 1;
            }
            if (maxSeq > 0 || currentRes.rows[0]) {
              await client.query(
                `INSERT INTO doc_version_vector (doc_id, site_id, max_seq)
                 VALUES ($1, $2, $3)
                 ON CONFLICT (doc_id, site_id) DO UPDATE SET max_seq = EXCLUDED.max_seq`,
                [docId, siteId, maxSeq],
              );
            }
          }

          const vvRes = await client.query(
            `SELECT site_id, max_seq FROM doc_version_vector WHERE doc_id = $1 ORDER BY site_id`,
            [docId],
          );
          await client.query('COMMIT');

          const versionVector = {};
          for (const row of vvRes.rows) {
            versionVector[row.site_id] = Number(row.max_seq);
          }
          return { insertedCount, duplicateCount, versionVector };
        } catch (err) {
          await client.query('ROLLBACK').catch(() => {});
          throw err;
        } finally {
          client.release();
        }
      },

      async listForDocument(docId) {
        const { rows } = await query(
          `SELECT * FROM ops WHERE doc_id = $1 ORDER BY received_at ASC, ts ASC, site_id ASC, seq ASC`,
          [docId],
        );
        return rows.map(mapOp);
      },

      async listMissingForVersionVector(docId, clientVV = {}) {
        const all = await this.listForDocument(docId);
        return all.filter((op) => op.id.seq > (clientVV[op.id.site] ?? 0));
      },
    },

    versionVectors: {
      async getForDocument(docId) {
        const { rows } = await query(
          `SELECT site_id, max_seq FROM doc_version_vector WHERE doc_id = $1 ORDER BY site_id`,
          [docId],
        );
        const vv = {};
        for (const row of rows) {
          vv[row.site_id] = Number(row.max_seq);
        }
        return vv;
      },

      async upsert(docId, siteId, maxSeq) {
        await query(
          `INSERT INTO doc_version_vector (doc_id, site_id, max_seq)
           VALUES ($1, $2, $3)
           ON CONFLICT (doc_id, site_id) DO UPDATE SET max_seq = EXCLUDED.max_seq`,
          [docId, siteId, maxSeq],
        );
        return { docId, siteId, maxSeq };
      },
    },

    metrics: {
      async record({
        id,
        docId = null,
        userId = null,
        server = 'local',
        mode = 'delta',
        payloadBytes = 0,
        fullBytes = 0,
        success = true,
        converged = null,
        recoveryOutcome = null,
      }) {
        const { rows } = await query(
          `INSERT INTO sync_metrics (
             id, doc_id, user_id, server, mode, payload_bytes, full_bytes,
             success, converged, recovery_outcome, created_at
           ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)
           RETURNING *`,
          [
            id,
            docId,
            userId,
            server,
            mode,
            payloadBytes,
            fullBytes,
            Boolean(success),
            converged === null || converged === undefined ? null : Boolean(converged),
            recoveryOutcome,
            now(),
          ],
        );
        return mapMetric(rows[0]);
      },

      async listForDocument(docId = null, { limit = 100 } = {}) {
        const { rows } = await query(
          `SELECT * FROM sync_metrics WHERE ($1::uuid IS NULL OR doc_id = $1)
           ORDER BY created_at DESC LIMIT $2`,
          [docId, limit],
        );
        return rows.map(mapMetric);
      },
    },

    snapshots: {
      async create({ id, documentId, createdBy = null, title, content, label = null }) {
        const createdAt = now();
        await query(
          `INSERT INTO document_snapshots (id, document_id, created_by, title, content, label, created_at)
           VALUES ($1, $2, $3, $4, $5, $6, $7)`,
          [id, documentId, createdBy, title, content, label, createdAt],
        );
        return this.findById(id);
      },
      async listForDocument(documentId, { limit = 50 } = {}) {
        const { rows } = await query(
          `SELECT s.id, s.document_id, s.created_by, s.title, s.content, s.label, s.created_at,
                  u.name AS created_by_name
             FROM document_snapshots s
             LEFT JOIN users u ON u.id = s.created_by
            WHERE s.document_id = $1
            ORDER BY s.created_at DESC, s.id DESC
            LIMIT $2`,
          [documentId, limit],
        );
        return rows.map((row) => ({
          id: row.id,
          documentId: row.document_id,
          createdBy: row.created_by,
          createdByName: row.created_by_name || null,
          title: row.title,
          content: row.content,
          label: row.label,
          createdAt: toIso(row.created_at),
        }));
      },
      async findById(snapshotId) {
        const { rows } = await query(
          `SELECT s.id, s.document_id, s.created_by, s.title, s.content, s.label, s.created_at,
                  u.name AS created_by_name
             FROM document_snapshots s
             LEFT JOIN users u ON u.id = s.created_by
            WHERE s.id = $1`,
          [snapshotId],
        );
        const row = rows[0];
        return row
          ? {
              id: row.id,
              documentId: row.document_id,
              createdBy: row.created_by,
              createdByName: row.created_by_name || null,
              title: row.title,
              content: row.content,
              label: row.label,
              createdAt: toIso(row.created_at),
            }
          : null;
      },
      async delete(snapshotId) {
        const { rowCount } = await query(`DELETE FROM document_snapshots WHERE id = $1`, [
          snapshotId,
        ]);
        return rowCount > 0;
      },
    },
  };
}
