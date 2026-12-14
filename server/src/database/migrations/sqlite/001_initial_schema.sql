-- 001_initial_schema (SQLite dialect)
-- Logical schema shared with migrations/postgres/001_initial_schema.sql.
-- Identifiers are UUID strings; timestamps are ISO-8601 UTC strings.

CREATE TABLE users (
  id            TEXT PRIMARY KEY,
  name          TEXT NOT NULL,
  email         TEXT NOT NULL COLLATE NOCASE,
  password_hash TEXT NOT NULL,
  created_at    TEXT NOT NULL,
  updated_at    TEXT NOT NULL,
  CONSTRAINT users_email_key UNIQUE (email)
);

CREATE TABLE documents (
  id         TEXT PRIMARY KEY,
  owner_id   TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  title      TEXT NOT NULL,
  content    TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE INDEX idx_documents_owner_updated ON documents (owner_id, updated_at DESC);

-- Prepared for the collaboration phase: grants non-owners access to a document.
CREATE TABLE document_members (
  id          TEXT PRIMARY KEY,
  document_id TEXT NOT NULL REFERENCES documents (id) ON DELETE CASCADE,
  user_id     TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  permission  TEXT NOT NULL CHECK (permission IN ('editor', 'viewer')),
  created_at  TEXT NOT NULL,
  CONSTRAINT document_members_document_user_key UNIQUE (document_id, user_id)
);

CREATE INDEX idx_document_members_user ON document_members (user_id);

-- Server-side session registry. Every issued JWT carries its session id (jti),
-- which lets logout revoke a token before it expires.
CREATE TABLE sessions (
  id         TEXT PRIMARY KEY,
  user_id    TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  revoked_at TEXT
);

CREATE INDEX idx_sessions_user ON sessions (user_id);
CREATE INDEX idx_sessions_expires ON sessions (expires_at);
