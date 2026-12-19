# Database Schema

Both SQLite (`server/src/database/migrations/sqlite/`) and PostgreSQL (`server/src/database/migrations/postgres/`) implement the exact same logical schema across migrations `001_initial_schema.sql` and `002_sync_engine_tables.sql`.

## Entity-Relationship Diagram

```mermaid
erDiagram
    users ||--o{ sessions : "has"
    users ||--o{ documents : "owns"
    users ||--o{ document_members : "collaborates via"
    documents ||--o{ document_members : "grants access via"
    documents ||--o{ ops : "reconstructed from"
    documents ||--o{ doc_version_vector : "tracks watermarks in"
    documents o|--o{ sync_metrics : "measured by"
    users o|--o{ sync_metrics : "recorded by"

    users {
        uuid id PK
        text name
        text email UK
        text password_hash
        timestamp created_at
        timestamp updated_at
    }

    sessions {
        uuid id PK
        uuid user_id FK
        timestamp created_at
        timestamp expires_at
        timestamp revoked_at
    }

    documents {
        uuid id PK
        uuid owner_id FK
        text title
        text content "Cached materialized snapshot"
        timestamp created_at
        timestamp updated_at
    }

    document_members {
        uuid id PK
        uuid document_id FK
        uuid user_id FK
        text permission_level "view | edit"
        timestamp created_at
    }

    ops {
        uuid doc_id PK,FK
        text site_id PK
        int seq PK
        bigint ts
        text kind "ins | del"
        text ref_site
        int ref_seq
        text ch
        timestamp received_at
    }

    doc_version_vector {
        uuid doc_id PK,FK
        text site_id PK
        int max_seq
    }

    sync_metrics {
        uuid id PK
        uuid doc_id FK
        uuid user_id FK
        text server "local | cloud"
        text mode "full | delta | queue"
        int payload_bytes
        int full_bytes
        boolean success
        boolean converged
        text recovery_outcome
        timestamp created_at
    }
```

## Tables, Keys & Constraints

### `users`

- **PK**: `id` (`TEXT` in SQLite, `UUID` in PostgreSQL)
- **Unique**: `users_email_key` on `email` (case-insensitive: `COLLATE NOCASE` in SQLite, `lower(email)` index in PostgreSQL)
- **Columns**: `id`, `name`, `email`, `password_hash`, `created_at`, `updated_at`

### `sessions`

- **PK**: `id` (matches JWT `jti`)
- **FK**: `user_id -> users(id) ON DELETE CASCADE`
- **Indexes**: `idx_sessions_user (user_id)`, `idx_sessions_expires (expires_at)`

### `documents`

- **PK**: `id`
- **FK**: `owner_id -> users(id) ON DELETE CASCADE`
- **Indexes**: `idx_documents_owner_updated (owner_id, updated_at DESC)`
- **Note on `content`**: Retained strictly as a cached/materialized snapshot of visible text for Phase 1 fast loads. Once E3 is integrated, `ops` is the canonical source of truth.

### `document_members`

- **PK**: `id`
- **FKs**: `document_id -> documents(id) ON DELETE CASCADE`, `user_id -> users(id) ON DELETE CASCADE`
- **Unique**: `document_members_document_user_key` on `(document_id, user_id)`
- **Check**: `permission_level IN ('view', 'edit')`
- **Index**: `idx_document_members_user (user_id)`

### `ops`

- **Composite PK**: `(doc_id, site_id, seq)` — prevents duplicate RGA operations and supports `INSERT ... ON CONFLICT DO NOTHING`
- **FK**: `doc_id -> documents(id) ON DELETE CASCADE`
- **Checks**:
  - `seq >= 1`, `ts >= 1`
  - `kind IN ('ins', 'del')`
  - `ops_ref_pair_check`: `(ref_site IS NULL) = (ref_seq IS NULL)`
  - `ops_kind_payload_check`: `ins` requires a single-character `ch`; `del` requires `ch IS NULL` and a non-null `ref_site`/`ref_seq` target
- **Index**: `ops_doc_received (doc_id, received_at)`

### `doc_version_vector`

- **Composite PK**: `(doc_id, site_id)`
- **FK**: `doc_id -> documents(id) ON DELETE CASCADE`
- **Check**: `max_seq >= 0` (tracks the highest contiguous `seq` stored per document & site)

### `sync_metrics`

- **PK**: `id`
- **FKs**: `doc_id -> documents(id) ON DELETE SET NULL`, `user_id -> users(id) ON DELETE SET NULL` (preserves KPI history if a document or user is deleted)
- **Checks**: `server IN ('local', 'cloud')`, `mode IN ('full', 'delta', 'queue')`, `payload_bytes >= 0`, `full_bytes >= 0`
- **Indexes**: `idx_sync_metrics_doc_created (doc_id, created_at)`, `idx_sync_metrics_created (created_at)`

### `schema_migrations`

- **PK**: `version`
- Tracks applied SQL migration filenames (`001_initial_schema`, `002_sync_engine_tables`).

## Browser IndexedDB Schema (`collab-docs-store` v2)

Managed client-side via `idb` in `client/src/storage/indexedDB.js` and `client/src/engines/e2/storage/e2Storage.js`:

- `documents` (`keyPath: 'id'`, indexes: `ownerId`, `updatedAt`) — Cached document metadata & text snapshots for offline opening.
- `preferences` (`keyPath: 'key'`) — User editor/theme settings.
- `opLog` (`keyPath: 'opKey'`, index: `byDocId`) — Durable write-ahead log of E3 RGA operations with independent `status.local` and `status.cloud` states (`pending`, `sending`, `acknowledged`).
- `syncState` (`keyPath: 'stateKey'`, index: `byDocId`) — Separate `local` and `cloud` server version vectors, `offlineSince` timestamp, and offline flag state (`none` / `extended` $\ge 12\text{ h}$ / `longterm` $\ge 24\text{ h}$).
- `snapshots` (`keyPath: 'docId'`) — Materialized RGA snapshots and version vectors for fast offline recovery.
- `metrics` (`autoIncrement`, index: `byDocId`) — Client-side KPI records before/alongside server `sync_metrics`.
