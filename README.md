# CollabDocs — Collaborative Multi-User Document Editor

A full-stack collaborative document workspace with real-time CRDT sync, offline-first persistence, and adaptive network handling, built with React, Vite, Tailwind CSS, CodeMirror 6, IndexedDB (`idb`), Node.js, Express, WebSockets, JWT + HTTP-only cookies, SQLite (`better-sqlite3`), and PostgreSQL (`pg`).

## Prerequisites

- **Node.js 22+** (tested on Node 24)
- **npm** (workspaces monorepo; do not use pnpm)

## Quick Start

1. **Install dependencies** (already installed if cloned with `node_modules`, otherwise):
   ```bash
   npm install
   ```
2. **Create `.env` with a generated `JWT_SECRET`**:
   ```bash
   npm run setup
   ```
3. **Run database migrations**:
   ```bash
   npm run db:migrate
   ```
4. **Start development servers** (Express API on `:4000`, Vite client on `:5173`):
   ```bash
   npm run dev
   ```

## Available Scripts

- `npm run setup` — Generates `.env` from `.env.example` with a random `JWT_SECRET`.
- `npm run db:migrate` — Applies pending SQL migrations for the configured `DB_CLIENT`.
- `npm run dev` — Starts both backend (`:4000`) and frontend (`:5173`) in watch mode.
- `npm run dev:server` / `npm run dev:client` — Starts backend or frontend individually.
- `npm run build` — Builds the Vite production bundle and PWA service worker into `client/dist/`.
- `npm start` — Starts the production Express server.
- `npm test` — Runs all frontend, backend, and PostgreSQL integration tests via Vitest.
- `npm run test:frontend` / `npm run test:backend` / `npm run test:integration` — Runs individual test projects.

## Database Switching

Set `DB_CLIENT=sqlite` (default, uses `SQLITE_PATH`) or `DB_CLIENT=postgres` (uses `DATABASE_URL`) in `.env`. Both adapters implement the exact same interface in `server/src/database/database.js`.
