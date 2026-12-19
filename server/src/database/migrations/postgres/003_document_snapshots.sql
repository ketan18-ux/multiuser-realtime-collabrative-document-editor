-- 003_document_snapshots (PostgreSQL dialect)
-- Stores explicit or checkpointed document snapshots for version history and restore.

CREATE TABLE document_snapshots (
  id          UUID        PRIMARY KEY,
  document_id UUID        NOT NULL REFERENCES documents (id) ON DELETE CASCADE,
  created_by  UUID        REFERENCES users (id) ON DELETE SET NULL,
  title       TEXT        NOT NULL,
  content     TEXT        NOT NULL,
  label       TEXT,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX idx_document_snapshots_doc_created
  ON document_snapshots (document_id, created_at DESC);
