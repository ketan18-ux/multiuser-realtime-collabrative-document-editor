# Architecture Overview (Complete Phase 1 + Engines E1–E4)

## High-Level System Architecture

```mermaid
flowchart TD
    subgraph Browser["Browser Client (React + CodeMirror 6 + IndexedDB)"]
        CM["CodeMirror 6 Editor"]
        E4C["E4 Client Engine (WebSocket Transport + Presence)"]
        E3C["E3 Engine (RGA CRDT + VersionVector + Delta)"]
        E2C["E2 Engine (IndexedDB Persistence + Dual-Server Queue + Retry)"]
        E1C["E1 Engine (RTT/Throughput Prober + 3-Sample Window + 2-Sample Guard)"]
        IDB[("IndexedDB v2\n(collab-docs-store)")]

        CM <-->|"LocalEdit / RemotePatches"| E4C
        E4C <-->|"Generate / Integrate Ops"| E3C
        E4C <-->|"Persist First / Drain / ACK"| E2C
        E2C <--> IDB
        E1C -->|"Mode (full/delta/queue) & Endpoint"| E4C
        E1C -->|"Reachability & Offline State"| E2C
    end

    subgraph LocalServer["Local LAN Server (Node.js + Express + ws)"]
        LWS["E4 WebSocket Server (/ws) + RoomManager"]
        LE3["E3DocumentStore"]
        LDB[("SQLite\n(better-sqlite3)")]
        LWS <--> LE3 <--> LDB
    end

    subgraph CloudServer["Cloud Server (Node.js + Express + ws)"]
        CWS["E4 WebSocket Server (/ws) + RoomManager"]
        CE3["E3DocumentStore"]
        CDB[("PostgreSQL\n(pg)")]
        CWS <--> CE3 <--> CDB
    end

    E4C <-->|"JSON Protocol v1\n(JOIN, SYNC_REQ/RESP, DELTA, ACK, PRESENCE)"| LWS
    E4C <-->|"Automatic Endpoint Failover & Relay"| CWS
    E1C -.->|"GET /api/health & /api/blob"| LocalServer
    E1C -.->|"GET /api/health & /api/blob"| CloudServer
```

## Monorepo Packages

1. **`shared/` (`@collab-editor/shared`)**: Constants, permission helpers (`owner`, `edit`, `view`), error codes, and validation rules shared identically between the React frontend and Express backend.
2. **`server/` (`@collab-editor/server`)**: Express.js 5 REST API, JWT HTTP-only cookie authentication, rate limiting, Helmet security headers, E1 probe endpoints (`/api/health`, `/api/ping`, `/api/blob`), driver-agnostic database adapters (`sqlite` / `postgres`), **E3 Delta & Conflict Resolution Engine** (`server/src/engines/e3/`), and **E4 Real-Time Collaboration WebSocket Server** (`server/src/engines/e4/`).
3. **`client/` (`@collab-editor/client`)**: React 19 + Vite 8 + Tailwind CSS 4 + CodeMirror 6 single-page application with PWA support (`vite-plugin-pwa`), IndexedDB v2 storage (`idb`), **E1 Network-Aware Adaptive Sync Engine** (`client/src/engines/e1/`), **E2 Offline Persistence & Queue Engine** (`client/src/engines/e2/`), and **E4 Client Collaboration Engine** (`client/src/engines/e4/`).

## Implemented Engines (E1–E4)

### E1 — Network-Aware Adaptive Sync Engine (`client/src/engines/e1/`)

- **RTT & Throughput Prober (`probes/networkProber.js`)**: Measures RTT via `/api/health` (5,000 ms timeout) and downlink throughput via `/api/blob?size=20480` (`(bytes * 8) / elapsedSeconds / 1e6`).
- **Three-Sample Sliding Window (`window/slidingWindow.js`)**: Maintains the 3 most recent samples per server and triggers immediate `offline` after 3 consecutive 5s timeouts.
- **Classifier & Two-Sample Stability Guard (`classifier/networkClassifier.js`, `stability/stabilityGuard.js`)**:
  - `good` (`RTT <= 200 ms && Downlink >= 1.0 Mbps`) → **`full`** (`Full Real-Time`)
  - `low` (`200 < RTT <= 2000 ms` OR `0.1 <= Downlink < 1.0 Mbps`) → **`delta`** (`Delta`)
  - `offline` (`RTT > 2000 ms` OR `Downlink < 0.1 Mbps` OR 3 timeouts) → **`queue`** (`Local Queue Only`)
  - Requires 2 consecutive agreeing samples before switching modes.
- **Hybrid Endpoint Selector (`endpoint/endpointSelector.js`)**: Prefers `local` when usable and not worse than `cloud` (`rank(local) >= rank(cloud)`), fails over immediately to `cloud` when `local` is offline, and requires 2 consecutive checks before switching back `cloud -> local`.

### E2 — Offline Persistence & Queue Engine (`client/src/engines/e2/`)

- **Durable Storage (`storage/e2Storage.js`)**: Persists E3 operations in IndexedDB `opLog` before transmission, classifies storage errors (`E2StorageError`), and buffers unpersisted operations in memory on storage failure.
- **Dual-Server Operation Queue & Checkpoints (`queue/operationQueue.js`, `checkpoints/checkpointManager.js`)**: Tracks separate `local` and `cloud` checkpoints (`VersionVector`) and retains operations until both servers acknowledge them.
- **Exponential Backoff Retry (`retry/retryManager.js`)**: `1s -> 2s -> 4s -> 8s -> 16s -> 30s` cap.
- **Offline Duration & 12h/24h Flags (`offline/offlineTracker.js`)**: Persists `offlineSince` across reloads and derives `'none'` (`<12h`), `'extended'` (`>=12h`), and `'longterm'` (`>=24h`) flags.
- **Reload Recovery (`recovery/recoveryManager.js`)**: Restores queues, checkpoints, and `offlineSince`, and reconstructs E3 `RgaEngine` state.

### E3 — Delta & Conflict Resolution Engine (`server/src/engines/e3/`)

- **RGA (`rga/rgaNode.js`, `rga/rgaList.js`, `rga/rgaEngine.js`)**: Doubly Linked List with `HEAD:0` sentinel, $O(1)$ `Map<"site:seq", RgaNode>`, tombstones, and deterministic `(ts, site, seq)` ordering.
- **Conflict Resolution (`conflict/appliedOperations.js`, `holdBuffer.js`, `conflictResolver.js`)**: $O(1)$ deduplication and causal dependency hold buffer with deterministic fixpoint draining.
- **Version Vectors & Deltas (`version-vector/versionVector.js`, `delta/deltaEncoder.js`, `delta/deltaDecoder.js`)**: Contiguous watermarks, minimal operation delta generation (`<= 200` ops/frame), and database persistence via `E3DocumentStore`.

### E4 — Real-Time Collaboration Communication Engine (`server/src/engines/e4/` & `client/src/engines/e4/`)

- **Versioned JSON Protocol (`protocol/messageProtocol.js`)**: Envelopes (`{ v: 1, type, docId, msgId, payload }`) for `JOIN_DOCUMENT`, `LEAVE_DOCUMENT`, `DELTA`, `SYNC_REQ`, `SYNC_RESP`, `ACK`, `ERROR`, `CONNECTION_STATUS`, `PRESENCE`, `PING`, and `PONG`.
- **Authenticated WebSocket Server & Room Manager (`wsServer.js`, `rooms/roomManager.js`)**: Reuses `authService` (`authenticateCookieHeader`, `verifyToken`) and `documentService` (`owner | edit | view`), persists operations transactionally via `E3DocumentStore` before sending `ACK`, broadcasts newly accepted `DELTA` frames to authorized room members, and cleans up empty rooms.
- **Client Coordinator & Reconnection (`client/e4ClientEngine.js`, `connection/reconnectionManager.js`)**: Write-ahead persistence in E2 before sending, E1 adaptive mode & endpoint-switch handling, `SYNC_REQ`/`SYNC_RESP` merge without overwriting local pending edits, and exponential reconnect backoff (`500ms..15000ms`).
