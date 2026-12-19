import fs from 'node:fs';
import path from 'node:path';
import Database from 'better-sqlite3';
import { loadMigrations } from '../migrations/index.js';
import { DatabaseConflictError, escapeLikePattern, PREVIEW_LENGTH } from '../databaseUtils.js';

export function createSqliteAdapter({ filename }) {
  if (filename !== ':memory:') {
    fs.mkdirSync(path.dirname(filename), { recursive: true });
  }

  const db = new Database(filename);
  db.pragma('foreign_keys = ON');
  if (filename !== ':memory:') {
    db.pragma('journal_mode = WAL');
  }
  db.pragma('busy_timeout = 5000');

  const now = () => new Date().toISOString();

  function translateErrors(fn) {
    try {
      return fn();
    } catch (error) {
      if (
        error?.code === 'SQLITE_CONSTRAINT_UNIQUE' ||
        error?.code === 'SQLITE_CONSTRAINT_PRIMARYKEY'
      ) {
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
      createdAt: row.created_at,
      updatedAt: row.updated_at,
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
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    };
    if (row.content !== undefined) document.content = row.content;
    if (row.preview !== undefined) document.preview = row.preview;
    if (row.content_length !== undefined) document.contentLength = row.content_length;
    return document;
  };

  const mapSession = (row) =>
    row
      ? {
          id: row.id,
          userId: row.user_id,
          createdAt: row.created_at,
          expiresAt: row.expires_at,
          revokedAt: row.revoked_at,
        }
      : null;

  const mapOp = (row) => {
    const op = {
      id: { site: row.site_id, seq: Number(row.seq) },
      ts: Number(row.ts),
      kind: row.kind,
      ref: row.ref_site !== null ? { site: row.ref_site, seq: Number(row.ref_seq) } : null,
      receivedAt: row.received_at,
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
          createdAt: row.created_at,
        }
      : null;

  let statements;
  function prepareStatements() {
    statements = {
      insertUser: db.prepare(
        `INSERT INTO users (id, name, email, password_hash, created_at, updated_at)
         VALUES (@id, @name, @email, @passwordHash, @now, @now)`,
      ),
      userByEmail: db.prepare('SELECT * FROM users WHERE email = ?'),
      userById: db.prepare('SELECT * FROM users WHERE id = ?'),
      updateUserName: db.prepare('UPDATE users SET name = @name, updated_at = @now WHERE id = @id'),

      insertSession: db.prepare(
        `INSERT INTO sessions (id, user_id, created_at, expires_at)
         VALUES (@id, @userId, @now, @expiresAt)`,
      ),
      sessionById: db.prepare('SELECT * FROM sessions WHERE id = ?'),
      revokeSession: db.prepare(
        'UPDATE sessions SET revoked_at = @now WHERE id = @id AND revoked_at IS NULL',
      ),
      deleteExpiredSessions: db.prepare('DELETE FROM sessions WHERE expires_at < ?'),

      insertDocument: db.prepare(
        `INSERT INTO documents (id, owner_id, title, content, created_at, updated_at)
         VALUES (@id, @ownerId, @title, @content, @now, @now)`,
      ),
      listDocuments: db.prepare(
        `SELECT d.id, d.owner_id, d.title, substr(d.content, 1, ${PREVIEW_LENGTH}) AS preview,
                length(d.content) AS content_length, d.created_at, d.updated_at,
                CASE WHEN d.owner_id = @userId THEN 'owner' ELSE m.permission_level END AS permission,
                u.name AS owner_name
           FROM documents d
           JOIN users u ON u.id = d.owner_id
           LEFT JOIN document_members m ON m.document_id = d.id AND m.user_id = @userId
          WHERE (d.owner_id = @userId OR m.user_id IS NOT NULL)
            AND (@search IS NULL
                 OR d.title LIKE @search ESCAPE '\\'
                 OR d.content LIKE @search ESCAPE '\\')
          ORDER BY d.updated_at DESC, d.id
          LIMIT @limit`,
      ),
      documentForUser: db.prepare(
        `SELECT d.*, u.name AS owner_name,
                CASE WHEN d.owner_id = @userId THEN 'owner' ELSE m.permission_level END AS permission
           FROM documents d
           JOIN users u ON u.id = d.owner_id
           LEFT JOIN document_members m ON m.document_id = d.id AND m.user_id = @userId
          WHERE d.id = @id`,
      ),
      deleteDocument: db.prepare('DELETE FROM documents WHERE id = ?'),

      insertMember: db.prepare(
        `INSERT INTO document_members (id, document_id, user_id, permission_level, created_at)
         VALUES (@id, @documentId, @userId, @permissionLevel, @now)`,
      ),
      updateMemberPermission: db.prepare(
        `UPDATE document_members
            SET permission_level = @permissionLevel
          WHERE document_id = @documentId AND user_id = @userId`,
      ),
      removeMember: db.prepare(
        `DELETE FROM document_members WHERE document_id = @documentId AND user_id = @userId`,
      ),
      membersForDocument: db.prepare(
        `SELECT m.id, m.document_id, m.user_id, m.permission_level, m.created_at, u.name, u.email
           FROM document_members m JOIN users u ON u.id = m.user_id
          WHERE m.document_id = ? ORDER BY m.created_at`,
      ),
      insertSnapshot: db.prepare(
        `INSERT INTO document_snapshots (id, document_id, created_by, title, content, label, created_at)
         VALUES (@id, @documentId, @createdBy, @title, @content, @label, @createdAt)`,
      ),
      snapshotsForDocument: db.prepare(
        `SELECT s.id, s.document_id, s.created_by, s.title, s.content, s.label, s.created_at,
                u.name AS created_by_name
           FROM document_snapshots s
           LEFT JOIN users u ON u.id = s.created_by
          WHERE s.document_id = @documentId
          ORDER BY s.created_at DESC, s.id DESC
          LIMIT @limit`,
      ),
      snapshotById: db.prepare(
        `SELECT s.id, s.document_id, s.created_by, s.title, s.content, s.label, s.created_at,
                u.name AS created_by_name
           FROM document_snapshots s
           LEFT JOIN users u ON u.id = s.created_by
          WHERE s.id = ?`,
      ),
      deleteSnapshot: db.prepare(`DELETE FROM document_snapshots WHERE id = ?`),

      insertOp: db.prepare(
        `INSERT INTO ops (doc_id, site_id, seq, ts, kind, ref_site, ref_seq, ch, received_at)
         VALUES (@docId, @siteId, @seq, @ts, @kind, @refSite, @refSeq, @ch, @receivedAt)
         ON CONFLICT (doc_id, site_id, seq) DO NOTHING`,
      ),
      opsForDocument: db.prepare(
        `SELECT * FROM ops WHERE doc_id = ? ORDER BY received_at ASC, ts ASC, site_id ASC, seq ASC`,
      ),
      opExists: db.prepare(
        `SELECT 1 FROM ops WHERE doc_id = @docId AND site_id = @siteId AND seq = @seq`,
      ),
      vvForDocument: db.prepare(
        `SELECT site_id, max_seq FROM doc_version_vector WHERE doc_id = ? ORDER BY site_id`,
      ),
      vvGetSite: db.prepare(
        `SELECT max_seq FROM doc_version_vector WHERE doc_id = @docId AND site_id = @siteId`,
      ),
      vvUpsert: db.prepare(
        `INSERT INTO doc_version_vector (doc_id, site_id, max_seq)
         VALUES (@docId, @siteId, @maxSeq)
         ON CONFLICT (doc_id, site_id) DO UPDATE SET max_seq = excluded.max_seq`,
      ),
      insertMetric: db.prepare(
        `INSERT INTO sync_metrics (
           id, doc_id, user_id, server, mode, payload_bytes, full_bytes,
           success, converged, recovery_outcome, created_at
         ) VALUES (
           @id, @docId, @userId, @server, @mode, @payloadBytes, @fullBytes,
           @success, @converged, @recoveryOutcome, @createdAt
         )`,
      ),
      metricById: db.prepare('SELECT * FROM sync_metrics WHERE id = ?'),
      metricsForDocument: db.prepare(
        `SELECT * FROM sync_metrics WHERE (@docId IS NULL OR doc_id = @docId)
         ORDER BY created_at DESC LIMIT @limit`,
      ),
    };
  }

  const adapter = {
    dialect: 'sqlite',

    async migrate() {
      db.exec(`CREATE TABLE IF NOT EXISTS schema_migrations (
                 version TEXT PRIMARY KEY,
                 applied_at TEXT NOT NULL
               )`);
      const applied = new Set(
        db
          .prepare('SELECT version FROM schema_migrations')
          .all()
          .map((row) => row.version),
      );
      const pending = loadMigrations('sqlite').filter((m) => !applied.has(m.version));
      const apply = db.transaction((migration) => {
        db.exec(migration.sql);
        db.prepare('INSERT INTO schema_migrations (version, applied_at) VALUES (?, ?)').run(
          migration.version,
          now(),
        );
      });
      for (const migration of pending) apply(migration);
      prepareStatements();
      return pending.map((m) => m.version);
    },

    async healthCheck() {
      db.prepare('SELECT 1').get();
      return true;
    },

    async close() {
      if (db.open) db.close();
    },

    users: {
      async create({ id, name, email, passwordHash }) {
        translateErrors(() =>
          statements.insertUser.run({ id, name, email, passwordHash, now: now() }),
        );
        return mapUser(statements.userById.get(id));
      },
      async findByEmail(email, { includePasswordHash = false } = {}) {
        return mapUser(statements.userByEmail.get(email), { includePasswordHash });
      },
      async findById(id) {
        return mapUser(statements.userById.get(id));
      },
      async updateName(id, name) {
        statements.updateUserName.run({ id, name, now: now() });
        return mapUser(statements.userById.get(id));
      },
    },

    sessions: {
      async create({ id, userId, expiresAt }) {
        statements.insertSession.run({ id, userId, expiresAt, now: now() });
        return mapSession(statements.sessionById.get(id));
      },
      async findById(id) {
        return mapSession(statements.sessionById.get(id));
      },
      async revoke(id) {
        return statements.revokeSession.run({ id, now: now() }).changes > 0;
      },
      async deleteExpired() {
        return statements.deleteExpiredSessions.run(now()).changes;
      },
    },

    documents: {
      async create({ id, ownerId, title, content = '' }) {
        statements.insertDocument.run({ id, ownerId, title, content, now: now() });
        return mapDocument(statements.documentForUser.get({ id, userId: ownerId }));
      },
      async listForUser(userId, { search = null, limit = 200 } = {}) {
        const pattern = search ? `%${escapeLikePattern(search)}%` : null;
        return statements.listDocuments.all({ userId, search: pattern, limit }).map(mapDocument);
      },

      async findByIdForUser(id, userId) {
        return mapDocument(statements.documentForUser.get({ id, userId }));
      },
      async update(id, { title, content }, { userId }) {
        const assignments = [];
        const params = { id, now: now() };
        if (title !== undefined) {
          assignments.push('title = @title');
          params.title = title;
        }
        if (content !== undefined) {
          assignments.push('content = @content');
          params.content = content;
        }
        assignments.push('updated_at = @now');
        db.prepare(`UPDATE documents SET ${assignments.join(', ')} WHERE id = @id`).run(params);
        return mapDocument(statements.documentForUser.get({ id, userId }));
      },
      async delete(id) {
        return statements.deleteDocument.run(id).changes > 0;
      },
    },

    members: {
      async add({ id, documentId, userId, permissionLevel }) {
        translateErrors(() =>
          statements.insertMember.run({ id, documentId, userId, permissionLevel, now: now() }),
        );
        return { id, documentId, userId, permissionLevel };
      },
      async listForDocument(documentId) {
        return statements.membersForDocument.all(documentId).map((row) => ({
          id: row.id,
          documentId: row.document_id,
          userId: row.user_id,
          permissionLevel: row.permission_level,
          createdAt: row.created_at,
          name: row.name,
          email: row.email,
        }));
      },
      async updatePermission({ documentId, userId, permissionLevel }) {
        const info = statements.updateMemberPermission.run({ documentId, userId, permissionLevel });
        return info.changes > 0;
      },
      async remove({ documentId, userId }) {
        const info = statements.removeMember.run({ documentId, userId });
        return info.changes > 0;
      },
    },

    ops: {
      async appendBatch(docId, ops = []) {
        const runBatch = db.transaction((items) => {
          let insertedCount = 0;
          let duplicateCount = 0;
          const touchedSites = new Set();
          const receivedAt = now();

          for (const op of items) {
            const info = statements.insertOp.run({
              docId,
              siteId: op.id.site,
              seq: op.id.seq,
              ts: op.ts,
              kind: op.kind === 'insert' ? 'ins' : op.kind === 'delete' ? 'del' : op.kind,
              refSite: op.ref && op.ref.seq > 0 ? op.ref.site : null,
              refSeq: op.ref && op.ref.seq > 0 ? op.ref.seq : null,
              ch: op.kind === 'ins' || op.kind === 'insert' ? op.ch : null,
              receivedAt,
            });
            if (info.changes > 0) {
              insertedCount += 1;
              touchedSites.add(op.id.site);
            } else {
              duplicateCount += 1;
            }
          }

          for (const siteId of touchedSites) {
            const currentRow = statements.vvGetSite.get({ docId, siteId });
            let maxSeq = currentRow ? Number(currentRow.max_seq) : 0;
            while (statements.opExists.get({ docId, siteId, seq: maxSeq + 1 })) {
              maxSeq += 1;
            }
            if (maxSeq > 0 || currentRow) {
              statements.vvUpsert.run({ docId, siteId, maxSeq });
            }
          }

          const vvRows = statements.vvForDocument.all(docId);
          const versionVector = {};
          for (const row of vvRows) {
            versionVector[row.site_id] = Number(row.max_seq);
          }

          return { insertedCount, duplicateCount, versionVector };
        });

        return runBatch(ops);
      },

      async listForDocument(docId) {
        return statements.opsForDocument.all(docId).map(mapOp);
      },

      async listMissingForVersionVector(docId, clientVV = {}) {
        const all = statements.opsForDocument.all(docId).map(mapOp);
        return all.filter((op) => op.id.seq > (clientVV[op.id.site] ?? 0));
      },
    },

    versionVectors: {
      async getForDocument(docId) {
        const rows = statements.vvForDocument.all(docId);
        const vv = {};
        for (const row of rows) {
          vv[row.site_id] = Number(row.max_seq);
        }
        return vv;
      },

      async upsert(docId, siteId, maxSeq) {
        statements.vvUpsert.run({ docId, siteId, maxSeq });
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
        statements.insertMetric.run({
          id,
          docId,
          userId,
          server,
          mode,
          payloadBytes,
          fullBytes,
          success: success ? 1 : 0,
          converged: converged === null || converged === undefined ? null : converged ? 1 : 0,
          recoveryOutcome,
          createdAt: now(),
        });
        return mapMetric(statements.metricById.get(id));
      },

      async listForDocument(docId = null, { limit = 100 } = {}) {
        return statements.metricsForDocument.all({ docId, limit }).map(mapMetric);
      },
    },

    snapshots: {
      async create({ id, documentId, createdBy = null, title, content, label = null }) {
        const createdAt = now();
        statements.insertSnapshot.run({
          id,
          documentId,
          createdBy,
          title,
          content,
          label,
          createdAt,
        });
        const row = statements.snapshotById.get(id);
        return row
          ? {
              id: row.id,
              documentId: row.document_id,
              createdBy: row.created_by,
              createdByName: row.created_by_name || null,
              title: row.title,
              content: row.content,
              label: row.label,
              createdAt: row.created_at,
            }
          : null;
      },
      async listForDocument(documentId, { limit = 50 } = {}) {
        return statements.snapshotsForDocument.all({ documentId, limit }).map((row) => ({
          id: row.id,
          documentId: row.document_id,
          createdBy: row.created_by,
          createdByName: row.created_by_name || null,
          title: row.title,
          content: row.content,
          label: row.label,
          createdAt: row.created_at,
        }));
      },
      async findById(snapshotId) {
        const row = statements.snapshotById.get(snapshotId);
        return row
          ? {
              id: row.id,
              documentId: row.document_id,
              createdBy: row.created_by,
              createdByName: row.created_by_name || null,
              title: row.title,
              content: row.content,
              label: row.label,
              createdAt: row.created_at,
            }
          : null;
      },
      async delete(snapshotId) {
        const info = statements.deleteSnapshot.run(snapshotId);
        return info.changes > 0;
      },
    },
  };

  return adapter;
}
