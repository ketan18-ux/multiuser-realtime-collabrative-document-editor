# API & WebSocket Protocol Documentation

Base HTTP URL: `/api`  
WebSocket Endpoint: `/ws`

All authenticated endpoints use an HTTP-only session cookie (`ce_session` by default). Errors follow a consistent envelope:

```json
{
  "error": {
    "code": "VALIDATION_ERROR",
    "message": "Human-readable message",
    "fields": { "email": "Enter a valid email address." }
  }
}
```

## Health & Network Probes (E1)

- `GET /api/health` — Returns `{ "status": "ok", "database": "sqlite" | "postgres", "time": "..." }` (cached DB health check for 15 s).
- `GET /api/ping` — Lightweight E1 RTT ping probe returning `{ "status": "ok", "time": <ms> }`.
- `GET /api/blob?size=20480` — Lightweight E1 downlink throughput binary probe (`application/octet-stream`, 1 KB–64 KB).

## Authentication

- `POST /api/auth/register` — Body: `{ name, email, password }`. Enforces `ALLOWED_EMAILS` when configured, creates user, sets session cookie, returns `201 { user, session }`.
- `POST /api/auth/login` — Body: `{ email, password, remember? }`. Verifies credentials & allowlist, sets session cookie, returns `200 { user, session }`.
- `POST /api/auth/logout` — Revokes server-side session and clears cookie, returns `204`.
- `GET /api/auth/me` *(auth required)* — Returns `200 { user, session }`.

## User Profile

- `GET /api/users/me` *(auth required)* — Returns `200 { user }` (never includes `passwordHash`).
- `PUT /api/users/me` *(auth required)* — Body: `{ name }`. Updates display name and returns `200 { user }`.

## Documents & Collaboration

All document endpoints require authentication and enforce ownership or `document_members` permissions (`owner`, `edit`, `view`).

- `GET /api/documents?search=&limit=` — Lists documents accessible to the caller (most recently updated first) with a 240-char `preview` and `contentLength`.
- `POST /api/documents` — Body: `{ title?, content? }`. Creates a document (defaults title to `"Untitled document"`), returns `201 { document }`.
- `GET /api/documents/:id` — Returns `200 { document }` including `members`, canonical E3 `ops`, and `versionVector`.
- `GET /api/documents/:id/members` — Lists owner + shared collaborators for `:id`.
- `POST /api/documents/:id/members` — Body: `{ email, permissionLevel: "edit" | "view" }`. Adds a collaborator by registered email.
- `GET /api/documents/:id/metrics` — Returns `200 { metrics, summary }` with `sync_metrics` rows and KPI summary (`totalEvents`, `successRate`, `convergenceRate`, `meanPayloadRatio`).
- `PUT /api/documents/:id` — Body: `{ title, content, ops? }`. Updates title/content and merges any submitted E3 RGA `ops` additively, returning `200 { document }`.
- `PATCH /api/documents/:id` — Body: `{ title?, content?, ops? }`. Partially updates title/content and/or merges `ops`, returning `200 { document }`.
- `DELETE /api/documents/:id` — Owner only. Deletes the document and returns `204`.

## Real-Time WebSocket Protocol (E4, `/ws`)

Every WebSocket frame uses versioned JSON envelopes `{ v: 1, type, docId, msgId, payload }` (max frame size `128 KB`, max `200` ops per `DELTA` batch):

- `JOIN_DOCUMENT` / `LEAVE_DOCUMENT` — Authenticate & verify `document_members` permission before joining or leaving a document room.
- `CONNECTION_STATUS` — Server confirmation (`connected`, `joined`, `left`) with `permission`, `serverId`, `serverVV`, and active `collaborators`.
- `SYNC_REQ` / `SYNC_RESP` — Version-vector catch-up returning only missing operations (`ops` + `serverVV`) without overwriting local unsynchronized edits.
- `DELTA` — Transmits E3 RGA operations from client to server and relays accepted operations to other authorized collaborators in the room.
- `ACK` — Sent strictly after transactional DB persistence (`acceptedOps`, `vvAfter`, `accepted`, `duplicates`).
- `DIGEST` — Sends client SHA-256 `digest` to verify convergence against the server's reconstructed document (triggers catch-up `SYNC_RESP` automatically on mismatch).
- `PRESENCE` — Scoped online/disconnected collaborator status for the room.
- `PING` / `PONG` — 15 s connection heartbeat frames.
- `ERROR` — Structured protocol error `{ code, message, forMsgId? }` (`4401` close on unauthenticated/expired sessions).
