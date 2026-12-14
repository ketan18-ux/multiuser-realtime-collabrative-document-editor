-- 002_sync_engine_tables (SQLite dialect)
-- Prepares the server schema for E1-E4 (architecture spec, Database Design).
-- Logical schema shared with migrations/postgres/002_sync_engine_tables.sql.
-- Non-destructive: existing users, documents, sessions and members are preserved.

-- ---------------------------------------------------------------------------
-- 1. document_members: permission -> permission_level ('view' | 'edit')
--    SQLite cannot rename a column inside a CHECK constraint or alter the
--    constraint itself, so the table is rebuilt and the rows are copied with
--    the old values mapped (editor -> edit, viewer -> view).
-- ---------------------------------------------------------------------------
CREATE TABLE document_members_new (
  id               TEXT PRIMARY KEY,
  document_id      TEXT NOT NULL REFERENCES documents (id) ON DELETE CASCADE,
  user_id          TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  permission_level TEXT NOT NULL CHECK (permission_level IN ('view', 'edit')),
  created_at       TEXT NOT NULL,
  CONSTRAINT document_members_document_user_key UNIQUE (document_id, user_id)
);

INSERT INTO document_members_new (id, document_id, user_id, permission_level, created_at)
SELECT id,
       document_id,
       user_id,
       CASE permission WHEN 'editor' THEN 'edit' WHEN 'viewer' THEN 'view' ELSE permission END,
       created_at
  FROM document_members;

DROP TABLE document_members;
ALTER TABLE document_members_new RENAME TO document_members;
CREATE INDEX idx_document_members_user ON document_members (user_id);

-- ---------------------------------------------------------------------------
-- 2. ops: append-only RGA operation log (source of truth once E3 is active).
--    One row per single-character operation. (doc_id, site_id, seq) uniquely
--    identifies an operation, so replays/duplicates are rejected by the PK.
--    ref_site/ref_seq: ins -> left origin (NULL = document head)
--                      del -> id of the character being deleted (required)
-- ---------------------------------------------------------------------------
CREATE TABLE ops (
  doc_id      TEXT    NOT NULL REFERENCES documents (id) ON DELETE CASCADE,
  site_id     TEXT    NOT NULL CHECK (length(site_id) BETWEEN 1 AND 64),
  seq         INTEGER NOT NULL CHECK (seq >= 1),
  ts          INTEGER NOT NULL CHECK (ts >= 1),             -- Lamport timestamp
  kind        TEXT    NOT NULL CHECK (kind IN ('ins', 'del')),
  ref_site    TEXT             CHECK (ref_site IS NULL OR length(ref_site) BETWEEN 1 AND 64),
  ref_seq     INTEGER          CHECK (ref_seq IS NULL OR ref_seq >= 1),
  ch          TEXT,
  received_at TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  PRIMARY KEY (doc_id, site_id, seq),
  -- ref_site and ref_seq form one reference: both set or both NULL.
  CONSTRAINT ops_ref_pair_check CHECK ((ref_site IS NULL) = (ref_seq IS NULL)),
  -- ins carries exactly one code point; del carries none and must name its target.
  CONSTRAINT ops_kind_payload_check CHECK (
    (kind = 'ins' AND ch IS NOT NULL AND length(ch) = 1)
    OR (kind = 'del' AND ch IS NULL AND ref_site IS NOT NULL)
  )
);

-- SYNC_REQ returns a document's ops in arrival order.
CREATE INDEX ops_doc_received ON ops (doc_id, received_at);

-- ---------------------------------------------------------------------------
-- 3. doc_version_vector: per (document, site) highest CONTIGUOUS seq stored.
--    Ops with seq <= max_seq are duplicates; seq = max_seq + 1 is next in
--    order; anything larger is a gap and must be re-sent.
-- ---------------------------------------------------------------------------
CREATE TABLE doc_version_vector (
  doc_id  TEXT    NOT NULL REFERENCES documents (id) ON DELETE CASCADE,
  site_id TEXT    NOT NULL CHECK (length(site_id) BETWEEN 1 AND 64),
  max_seq INTEGER NOT NULL CHECK (max_seq >= 0),
  PRIMARY KEY (doc_id, site_id)
);

-- ---------------------------------------------------------------------------
-- 4. sync_metrics: KPI records (success rate, payload vs full size, recovery,
--    convergence). Metrics outlive the document/user they describe, so the
--    references are set to NULL instead of blocking deletes.
-- ---------------------------------------------------------------------------
CREATE TABLE sync_metrics (
  id               TEXT    PRIMARY KEY,
  doc_id           TEXT    REFERENCES documents (id) ON DELETE SET NULL,
  user_id          TEXT    REFERENCES users (id) ON DELETE SET NULL,
  server           TEXT    NOT NULL CHECK (server IN ('local', 'cloud')),
  mode             TEXT    NOT NULL CHECK (mode IN ('full', 'delta', 'queue')),
  payload_bytes    INTEGER NOT NULL CHECK (payload_bytes >= 0),
  full_bytes       INTEGER NOT NULL CHECK (full_bytes >= 0),
  success          INTEGER NOT NULL CHECK (success IN (0, 1)),            -- boolean
  converged        INTEGER          CHECK (converged IS NULL OR converged IN (0, 1)),
  recovery_outcome TEXT,                                                  -- e.g. 'restored 42/42'
  created_at       TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE INDEX idx_sync_metrics_doc_created ON sync_metrics (doc_id, created_at);
CREATE INDEX idx_sync_metrics_created ON sync_metrics (created_at);

-- documents.content is retained as a cached / materialised snapshot of the
-- visible text (used by the Phase 1 editor and for fast first loads). Once E3
-- is integrated, `ops` is the source of truth and content is regenerated from it.
