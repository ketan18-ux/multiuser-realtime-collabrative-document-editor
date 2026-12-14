# API Documentation

Base URL: `/api`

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

## Health

- `GET /api/health` — Returns `{ "status": "ok", "database": "sqlite" | "postgres", "time": "..." }`.

## Authentication

- `POST /api/auth/register` — Body: `{ name, email, password }`. Creates user, sets session cookie, returns `201 { user, session }`.
- `POST /api/auth/login` — Body: `{ email, password, remember? }`. Verifies credentials, sets session cookie, returns `200 { user, session }`.
- `POST /api/auth/logout` — Revokes server-side session and clears cookie, returns `204`.
- `GET /api/auth/me` *(auth required)* — Returns `200 { user, session }`.

## User Profile

- `GET /api/users/me` *(auth required)* — Returns `200 { user }` (never includes `passwordHash`).
- `PUT /api/users/me` *(auth required)* — Body: `{ name }`. Updates display name and returns `200 { user }`.

## Documents

All document endpoints require authentication and enforce ownership or `document_members` permissions (`owner`, `editor`, `viewer`).

- `GET /api/documents?search=&limit=` — Lists documents accessible to the caller (most recently updated first) with a 240-char `preview` and `contentLength`.
- `POST /api/documents` — Body: `{ title?, content? }`. Creates a document (defaults title to `"Untitled document"`), returns `201 { document }`.
- `GET /api/documents/:id` — Returns `200 { document }` with full `content`.
- `PUT /api/documents/:id` — Body: `{ title, content }`. Replaces title and content, returns `200 { document }`.
- `PATCH /api/documents/:id` — Body: `{ title?, content? }`. Partially updates title and/or content, returns `200 { document }`.
- `DELETE /api/documents/:id` — Owner only. Deletes the document and returns `204`.
