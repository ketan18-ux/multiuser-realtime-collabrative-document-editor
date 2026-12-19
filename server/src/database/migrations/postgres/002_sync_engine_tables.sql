-- 002_sync_engine_tables (PostgreSQL dialect)
-- Prepares the server schema for E1-E4 (architecture spec, Database Design).
-- Logical schema shared with migrations/sqlite/002_sync_engine_tables.sql.
-- Non-destructive: existing users, documents, sessions and members are preserved.

-- ---------------------------------------------------------------------------
-- 1. document_members: permission -> permission_level ('view' | 'edit')
--    UNIQUE (document_id, user_id) already exists from 001 and is kept.
-- ---------------------------------------------------------------------------
ALTER TABLE document_members DROP CONSTRAINT IF EXISTS document_members_permission_check;
ALTER TABLE document_members RENAME COLUMN permission TO permission_level;
UPDATE document_members
   SET permission_level = CASE permission_level
                            WHEN 'editor' THEN 'edit'
                            WHEN 'viewer' THEN 'view'
                            ELSE permission_level
                          END;
ALTER TABLE document_members
  ADD CONSTRAINT document_members_permission_level_check
  CHECK (permission_level IN ('view', 'edit'));

-- ---------------------------------------------------------------------------
-- 2. ops: append-only RGA operation log (source of truth once E3 is active).
--    ref_site/ref_seq: ins -> left origin (NULL = document head)
--                      del -> id of the character being deleted (required)
-- ---------------------------------------------------------------------------
CREATE TABLE ops (
  doc_id      UUID        NOT NULL REFERENCES documents (id) ON DELETE CASCADE,
  site_id     TEXT        NOT NULL CHECK (char_length(site_id) BETWEEN 1 AND 64),
  seq         INTEGER     NOT NULL CHECK (seq >= 1),
  ts          BIGINT      NOT NULL CHECK (ts >= 1),         -- Lamport timestamp
  kind        TEXT        NOT NULL CHECK (kind IN ('ins', 'del')),
  ref_site    TEXT                 CHECK (ref_site IS NULL OR char_length(ref_site) BETWEEN 1 AND 64),
  ref_seq     INTEGER              CHECK (ref_seq IS NULL OR ref_seq >= 1),
  ch          TEXT,
  received_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (doc_id, site_id, seq),
  CONSTRAINT ops_ref_pair_check CHECK ((ref_site IS NULL) = (ref_seq IS NULL)),
  CONSTRAINT ops_kind_payload_check CHECK (
    (kind = 'ins' AND ch IS NOT NULL AND char_length(ch) = 1)
    OR (kind = 'del' AND ch IS NULL AND ref_site IS NOT NULL)
  )
);

CREATE INDEX ops_doc_received ON ops (doc_id, received_at);

-- ---------------------------------------------------------------------------
-- 3. doc_version_vector: per (document, site) highest CONTIGUOUS seq stored.
-- ---------------------------------------------------------------------------
CREATE TABLE doc_version_vector (
  doc_id  UUID    NOT NULL REFERENCES documents (id) ON DELETE CASCADE,
  site_id TEXT    NOT NULL CHECK (char_length(site_id) BETWEEN 1 AND 64),
  max_seq INTEGER NOT NULL CHECK (max_seq >= 0),
  PRIMARY KEY (doc_id, site_id)
);

-- ---------------------------------------------------------------------------
-- 4. sync_metrics: KPI records (success rate, payload vs full size, recovery,
--    convergence). References are nulled on delete to keep KPI history.
-- ---------------------------------------------------------------------------
CREATE TABLE sync_metrics (
  id               UUID        PRIMARY KEY,
  doc_id           UUID        REFERENCES documents (id) ON DELETE SET NULL,
  user_id          UUID        REFERENCES users (id) ON DELETE SET NULL,
  server           TEXT        NOT NULL CHECK (server IN ('local', 'cloud')),
  mode             TEXT        NOT NULL CHECK (mode IN ('full', 'delta', 'queue')),
  payload_bytes    INTEGER     NOT NULL CHECK (payload_bytes >= 0),
  full_bytes       INTEGER     NOT NULL CHECK (full_bytes >= 0),
  success          BOOLEAN     NOT NULL,
  converged        BOOLEAN,
  recovery_outcome TEXT,
  created_at       TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX idx_sync_metrics_doc_created ON sync_metrics (doc_id, created_at);
CREATE INDEX idx_sync_metrics_created ON sync_metrics (created_at);

COMMENT ON TABLE ops IS 'Append-only RGA operation log; source of truth for document text once E3 is active.';
COMMENT ON TABLE doc_version_vector IS 'Highest contiguous seq stored per (document, site); used for dedup, gap detection and SYNC_REQ.';
COMMENT ON TABLE sync_metrics IS 'Synchronisation KPIs: success, payload vs full bytes, recovery outcome, convergence.';
COMMENT ON COLUMN documents.content IS 'Cached/materialised snapshot of the visible text. Not a replacement for the ops log.';
