-- 001_initial_schema (PostgreSQL dialect)
-- Logical schema shared with migrations/sqlite/001_initial_schema.sql.

CREATE TABLE users (
  id            UUID PRIMARY KEY,
  name          TEXT NOT NULL,
  email         TEXT NOT NULL,
  password_hash TEXT NOT NULL,
  created_at    TIMESTAMPTZ NOT NULL,
  updated_at    TIMESTAMPTZ NOT NULL
);

-- Emails are stored normalised to lower case; the functional index also
-- guarantees case-insensitive uniqueness.
CREATE UNIQUE INDEX users_email_key ON users (lower(email));

CREATE TABLE documents (
  id         UUID PRIMARY KEY,
  owner_id   UUID NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  title      TEXT NOT NULL,
  content    TEXT NOT NULL DEFAULT '',
  created_at TIMESTAMPTZ NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL
);

CREATE INDEX idx_documents_owner_updated ON documents (owner_id, updated_at DESC);

-- Prepared for the collaboration phase: grants non-owners access to a document.
CREATE TABLE document_members (
  id          UUID PRIMARY KEY,
  document_id UUID NOT NULL REFERENCES documents (id) ON DELETE CASCADE,
  user_id     UUID NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  permission  TEXT NOT NULL CHECK (permission IN ('editor', 'viewer')),
  created_at  TIMESTAMPTZ NOT NULL,
  CONSTRAINT document_members_document_user_key UNIQUE (document_id, user_id)
);

CREATE INDEX idx_document_members_user ON document_members (user_id);

-- Server-side session registry. Every issued JWT carries its session id (jti),
-- which lets logout revoke a token before it expires.
CREATE TABLE sessions (
  id         UUID PRIMARY KEY,
  user_id    UUID NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  created_at TIMESTAMPTZ NOT NULL,
  expires_at TIMESTAMPTZ NOT NULL,
  revoked_at TIMESTAMPTZ
);

CREATE INDEX idx_sessions_user ON sessions (user_id);
CREATE INDEX idx_sessions_expires ON sessions (expires_at);
