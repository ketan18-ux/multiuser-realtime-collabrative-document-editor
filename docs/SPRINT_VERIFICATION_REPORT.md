# Sprint Verification & Test Execution Report (Chapters 4 & 5)

**Team:** 6 — Collaborative Multi-User Real-Time Document Editor  
**Artefact:** Bandwidth-Aware Adaptive Sync for Low-Connectivity Collaboration (Hybrid Local SQLite + Cloud PostgreSQL)  
**Verified Run Date:** 17 December 2026

---

## 1. Automated Verification Summary

Command executed at repository root (`e:\document_project`):

```powershell
npm run build
npm test
```

- **Client Production Build (`npm run build`):** Exited `0` in `922 ms` (`185` modules transformed, PWA Service Worker `dist/sw.js` generated).
- **Full Test Suite (`npm test`):** **27 / 27 test files passed**, **211 / 211 tests passed**, **0 failed**, **0 skipped** (`59.58 s` total).

| Project / Engine                                          | Test Files | Tests Passed | Status       |
| --------------------------------------------------------- | ---------- | ------------ | ------------ |
| E1 — Network-Aware Adaptive Sync (`tests/e1`)             | 4          | 20           | Pass         |
| E2 — Offline Persistence & Queue (`tests/e2`)             | 5          | 19           | Pass         |
| E3 — Delta & Conflict Resolution (`tests/e3`)             | 6          | 24           | Pass         |
| E4 — Real-Time Collaboration (`tests/e4`)                 | 4          | 10           | Pass         |
| Frontend UI & End-to-End Pipeline (`tests/frontend`)      | 4          | 12           | Pass         |
| Backend REST API, Auth & SQLite (`tests/backend`)         | 3          | 72           | Pass         |
| PostgreSQL Integration & Migrations (`tests/integration`) | 1          | 54           | Pass         |
| **Total**                                                 | **27**     | **211**      | **All Pass** |

---

## 2. Handbook Section 9 — Mandatory Test Case Execution Register

| Test ID / Engine       | FR / NFR                   | Verification Source                                                          | Observed Actual Result                                                                                                                                                                                                 | Status |
| ---------------------- | -------------------------- | ---------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------ |
| `TC-E1-01` · E1        | FR-2.3 (normal)            | `tests/e1/classificationAndWindow.test.js`                                   | Classified `good` at RTT `150 ms`, downlink `2 Mbps`, mode `full`.                                                                                                                                                     | Pass   |
| `TC-E1-02` · E1        | FR-2.3 (boundary)          | `tests/e1/classificationAndWindow.test.js`                                   | Exact boundary verified: `200 ms` -> `good`, `201 ms` -> `low` (`delta`).                                                                                                                                              | Pass   |
| `TC-E1-03` · E1        | FR-2.3 (boundary)          | `tests/e1/classificationAndWindow.test.js`                                   | `2000 ms` / `0.1 Mbps` -> `low`; `2001 ms` / `0.09 Mbps` -> `offline`.                                                                                                                                                 | Pass   |
| `TC-E1-04` · E1        | FR-2.3 / NFR-2.1 (failure) | `tests/e1/probes.test.js`, `stabilityGuard.test.js`                          | Transitions immediately to `offline` on browser `offline` event or 3 consecutive 5 s probe timeouts; `mode = queue`.                                                                                                   | Pass   |
| `TC-E1-05` · E1        | NFR-2.2 (stability)        | `tests/e1/stabilityGuard.test.js`                                            | `StabilityGuard` holds current classification until 2 consecutive samples agree.                                                                                                                                       | Pass   |
| `TC-E1-06` · E1        | FR-4.1 (endpoint)          | `tests/e1/endpointAndIntegration.test.js`                                    | Prefers `local` when usable, fails over immediately to `cloud` on local loss, returns after 2 recovery samples.                                                                                                        | Pass   |
| `TC-E2-01` · E2        | FR-3.1, NFR-5.1            | `tests/e2/storage.test.js`, `editorEnginePipeline.test.jsx`                  | Operations persist write-ahead in IndexedDB `opLog` and survive page reload while offline.                                                                                                                             | Pass   |
| `TC-E2-02` · E2        | FR-3.3 (checkpoints)       | `tests/e2/queueAndCheckpoints.test.js`                                       | `local` server `ACK` advances only `local` checkpoint; `cloud` retains pending operations independently.                                                                                                               | Pass   |
| `TC-E2-03` · E2        | FR-3.3 (retry)             | `tests/e2/retryAndOffline.test.js`                                           | Verified retry schedule `1s -> 2s -> 4s -> 8s -> 16s -> 30s` (capped at `30s`).                                                                                                                                        | Pass   |
| `TC-E2-04` · E2        | FR-4.2, FR-4.3, NFR-3.2    | `tests/e2/retryAndOffline.test.js`                                           | Verified `none` at `11h 59m`, `extended` at `12h` & `23h 59m`, `longterm` at `24h`; survives reload.                                                                                                                   | Pass   |
| `TC-E2-05` · E2        | FR-3.1 (failure/limit)     | `tests/e2/failureHandling.test.js`                                           | Classifies `QuotaExceededError` & storage unavailability, buffers in memory up to `maxMemoryFallbackOps` (`5,000` default), emits `memoryLimitReached`, and pauses editing/sending until flush (`memoryLimitCleared`). | Pass   |
| `TC-E2-06` · E2        | NFR-5.1 (recovery)         | `tests/e2/recovery.test.js`                                                  | `RecoveryManager` restores documents, checkpoints, offline duration, and replays `opLog` through E3 `RgaEngine` accurately.                                                                                            | Pass   |
| `TC-E3-01` · E3        | FR-3.4 (normal)            | `tests/e3/rga.test.js`                                                       | Insert/delete operations update visible text while keeping deleted nodes as tombstones for anchor addressing.                                                                                                          | Pass   |
| `TC-E3-02` · E3        | FR-3.4 (concurrency)       | `tests/e3/conflict.test.js`                                                  | Concurrent inserts at same anchor tie-break deterministically by `(ts, site, seq)` across both arrival orders.                                                                                                         | Pass   |
| `TC-E3-03` · E3        | FR-3.4 (duplicate)         | `tests/e3/conflict.test.js`                                                  | Duplicate arrivals rejected idempotently via `AppliedOperations` set; text unchanged.                                                                                                                                  | Pass   |
| `TC-E3-04` · E3        | FR-3.4 (hold buffer)       | `tests/e3/conflict.test.js`                                                  | Out-of-order operations with missing anchors stay in `HoldBuffer` and drain deterministically when dependencies arrive.                                                                                                | Pass   |
| `TC-E3-05` · E3        | FR-2.2 (boundary)          | `tests/e3/delta.test.js`, `operations.test.js`                               | `deltaEncoder` returns only missing ops in frames `<= 200` ops; `operationValidator` rejects malformed inputs.                                                                                                         | Pass   |
| `TC-E3-06` · E3        | FR-3.4 (convergence)       | `tests/e3/convergence.test.js`                                               | 15 randomized 3-replica chaos trials (shuffled + duplicated ops) converged 100% with identical SHA-256 digests (`0` held).                                                                                             | Pass   |
| `TC-E3-07` · E3        | NFR-4.1 (efficiency)       | `tests/e3/delta.test.js`, `suites/documentApiSuite.js`                       | Single-char delta ratio verified well below the `<= 10%` (`0.10`) target; `GET /api/documents/:id/metrics` reports `meanPayloadRatio`.                                                                                 | Pass   |
| `TC-E4-01` · E4        | FR-1.1, FR-2.1             | `tests/e4/wsServerAndAuth.test.js`                                           | Authenticated user receives `CONNECTION_STATUS` (`joined`) + `collaborators` presence list.                                                                                                                            | Pass   |
| `TC-E4-02` · E4        | FR-2.1, NFR-1.1            | `tests/e4/collaborationAndSync.test.js`                                      | `DELTA` persisted before `ACK`; relayed to collaborators; `DIGEST` verifies SHA-256 convergence across client and server.                                                                                              | Pass   |
| `TC-E4-03` · E4        | FR-1.1 (security)          | `tests/e4/wsServerAndAuth.test.js`                                           | Unauthenticated connections close with `4401`; `view`-only members receive `FORBIDDEN` on `DELTA`.                                                                                                                     | Pass   |
| `TC-E4-04` · E4        | FR-2.1 (invalid)           | `tests/e4/protocolAndRooms.test.js`                                          | Malformed JSON, unsupported `v != 1`, oversized frames, and `> 200` ops return structured `ERROR` frames.                                                                                                              | Pass   |
| `TC-E4-05` · E4        | FR-3.3 (reconnect)         | `tests/e4/e1AndE2Integration.test.js`                                        | Exponential reconnect -> rejoin -> `SYNC_REQ` -> `SYNC_RESP` -> drain pending E2 ops with zero loss.                                                                                                                   | Pass   |
| `TC-E4-06` · E4        | FR-2.1 (duplicate/cap)     | `tests/e4/protocolAndRooms.test.js`, `wsServerAndAuth.test.js`               | Duplicate `msgId` ignored; paused slow clients exceeding `maxBufferedAmountBytes` are skipped cleanly without unbounded buffering.                                                                                     | Pass   |
| `TC-E4-07` · E4        | FR-3.1 (write-ahead)       | `tests/e4/e1AndE2Integration.test.js`, `editorEnginePipeline.test.jsx`       | Every local edit persists to IndexedDB (`opLog`) before WebSocket transmission.                                                                                                                                        | Pass   |
| `TC-DB-01` · Platform  | FR-5.1 (contract)          | `tests/backend/api.sqlite.test.js`, `tests/integration/api.postgres.test.js` | Identical adapter behavior verified on both SQLite (`53` tests) and PostgreSQL (`54` tests) including duplicate `(doc_id, site_id, seq)` protection and migrations `001` -> `002`.                                     | Pass   |
| `TC-API-01` · Platform | FR-1.1 (security)          | `tests/backend/security.test.js`                                             | Enforces wrong-password rejection, login rate limiting, Helmet CSP, CORS, and optional `ALLOWED_EMAILS` allowlist.                                                                                                     | Pass   |

---

## 3. Additions Implemented Beyond Sprint 2 Remaining Items

1. **E2 In-Memory Buffer Saturation Backpressure & Auto-Pause (`LIM-01`)**:
   - `E2Storage` emits `MEMORY_LIMIT_REACHED` / `MEMORY_LIMIT_CLEARED` and throws `memory_limit_exceeded` if the fallback buffer reaches `maxMemoryFallbackOps` (`5,000`).
   - `E4ClientEngine` applies transport backpressure and `EditorPage.jsx` automatically switches CodeMirror to `readOnly` with a recovery banner (`Retry storage flush`) until IndexedDB recovers.
2. **E4 `DIGEST` Convergence Frame (`LIM-03`) & 15 s Heartbeat**:
   - `DIGEST` added to `messageProtocol.js`, `wsServer.js`, and `e4ClientEngine.js` (`verifyConvergence()`) using FIPS 180-4 SHA-256 (`computeDocumentDigest`).
   - Server compares client digest against reconstructed `E3DocumentStore` state and automatically sends `SYNC_RESP` catch-up operations if diverged.
   - `E4ClientEngine` sends 15 s `PING` heartbeats while connected and cleans up timers on close/shutdown.
3. **Slow-Client Broadcast Buffer Cap**:
   - `RoomManager.broadcastToRoom` skips sockets whose `ws.bufferedAmount` exceeds `maxBufferedAmountBytes` (`1 MB` default), preventing memory buildup on stalled clients.
4. **Email Allowlist (`ALLOWED_EMAILS`) & Document KPI Endpoint (`GET /api/documents/:id/metrics`)**:
   - Optional `ALLOWED_EMAILS` enforcement in `env.js` & `authService.js`.
   - `GET /api/documents/:id/metrics` returns persisted `sync_metrics` rows and computed `summary` KPIs (`successRate`, `convergenceRate`, `meanPayloadRatio`).
