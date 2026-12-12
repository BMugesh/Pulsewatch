# PulseWatch Architecture Decisions & Blueprint Record

This document records the architecture decisions from `IMPLEMENTATION_BLUEPRINT.md` §9, §10, and §13, including approved items, adopted blueprint defaults, deferred items, and reconciliation notes against the initial project brief.

## Decision Register (§9)

| ID | Decision | Status | Adopted Choice | Notes |
|----|----------|--------|----------------|-------|
| D1 | Authentication & tenancy | **APPROVED** | Single seeded administrator account (`role: admin`); `ownerId` required on `Monitor` and `PingLog`; all queries & Socket.IO rooms owner-scoped; no public registration. | Enables future multi-user support without schema backfill. |
| D2 | PingLog retention | **DEFAULT ADOPTED** | 35-day MongoDB TTL (`expireAfterSeconds: 3024000` on `checkedAt`); 30-day maximum analytics window in UI/API. | Guarantees complete 30-day windows without silent day-30 truncation. |
| D3 | Deletion semantics | **DEFAULT ADOPTED** | Soft-delete via `deletedAt` timestamp (`DELETE /api/monitors/:id` returns `200` with deleted resource). Distinct from `isActive: false` (pause). | Normal reads filter `deletedAt: null`; PingLogs expire via TTL. |
| D4 | Duplicate identity | **APPROVED SCOPE + DEFAULT** | Unique partial index M4 on `(ownerId, url, method)` where `deletedAt: null`. Duplicate create/update returns `409`. | Query-string variants are distinct URLs; deleted monitors can be re-registered. |
| D5 | HTTP methods | **DEFAULT ADOPTED** | `GET` and `HEAD` execution enabled in MVP; schema enum retains `GET, HEAD, POST, PUT, PATCH, DELETE` behind a single execution gate (`src/config/constants.js`). | Prevents accidental mutating probes against third-party APIs. |
| D6 | Multi-instance scheduling | **UNRESOLVED (MVP constraint)** | Single scheduler-enabled process (`SCHEDULER_ENABLED=true`). Deterministic `checkId` (§5.4) and index P3 keep future scale-out safe. | Rolling deploys must avoid overlapping scheduler processes (G-6). |
| D7 | Historical rollups | **DEFERRED** | TTL-only in MVP; rollups deferred until >30d retention is required. | — |
| D8 | MongoDB tier/capabilities | **ENVIRONMENT-CONFIGURED** | Local/dev MongoDB or Atlas URI via `MONGODB_URI`; `mongodb-memory-server` used in automated test suites. Production Atlas sizing verified in deployment phase. | Majority write concern for `users`/`monitors`; `w:1` with `retryWrites` for `pinglogs`. |
| D9 | Percentile latency | **DEFERRED** | Average, success-only average, and max response time in MVP. | — |
| R1 | Real-time transport | **DEFAULT ADOPTED** | Socket.IO with cookie-authenticated handshake, `owner:<ownerId>` rooms, and `monitor:status` post-persistence events. | — |
| R2 | Polling fallback interval | **DEFAULT ADOPTED** | 30s polling fallback when Socket.IO is disconnected, backed off/paused when tab hidden or offline. | — |
| G-1 | Fleet uptime contract | **DEFAULT ADOPTED** | Check-weighted ratio across live owner monitors via `GET /api/dashboard/fleet-uptime`. | Separate from `/api/dashboard/summary` so summary polls stay cheap. |
| G-2 | Recent activity contract | **DEFAULT ADOPTED** | `GET /api/activity` backed by `PingLog.ownerId` and index P4 `(ownerId, checkedAt, _id)`. | — |
| G-3 | Incident contract | **DEFAULT ADOPTED** | Backend-derived failure runs via `GET /api/monitors/:id/incidents` (maximal consecutive failure runs in window, `ongoing`, `truncatedAtStart`). | No separate `Incident` collection in MVP; avoids stale/split state. |
| G-4 | Scale envelope | **DEFAULT ADOPTED** | ≤500 monitors per owner (`MAX_MONITORS_PER_OWNER=500`), executor max concurrency 50, queue bound 100 (`2 × cap`). | Configurable via environment variables. |
| G-5 | Edit concurrency | **DEFAULT ADOPTED** | `configVersion` integer + `If-Match` header on `PUT /api/monitors/:id`; mismatch returns `412 Precondition Failed`. | Prevents lost updates across tabs. |
| G-6 | Deploy topology | **DEFAULT ADOPTED** | Single scheduler process cutover; graceful shutdown via `SHUTDOWN_GRACE_MS=10000`. | — |

## Blueprint Precedence Reconciliation (Section 20 Rules)

Where general feature descriptions in the project prompt differed from the frozen specifications in `IMPLEMENTATION_BLUEPRINT.md`, the Blueprint governs:

1. **Status Enum (`unknown | up | down`):** Blueprint §4.2 freezes `currentStatus` to `unknown | up | down` (enforced by MongoDB `$jsonSchema` `additionalProperties: false`). A `degraded` status is not part of the frozen schema; sub-threshold failures are surfaced explicitly via `consecutiveFailures`, `lastStatusCode`, `lastErrorMessage`, and `lastResponseTime`.
2. **Derived Incidents (No Separate `Incident` Collection):** Blueprint §7.4 defines `GET /api/monitors/:id/incidents` as backend-derived maximal runs of consecutive failure `PingLog` records, with Overview showing currently `down` monitors as active incident proxies (§8.3). The frontend also includes an `/incidents` view built strictly atop frozen endpoints (`GET /api/monitors` + `GET /api/monitors/:id/incidents`) without altering backend contracts.
3. **No Manual Check Endpoint (`POST /api/monitors/:id/check`):** Explicitly excluded in MVP per Blueprint §1.3 and §7.2 ("No manual-check endpoint. No registration endpoint. No `/v1` prefix in MVP") to prevent synchronous SSRF/backpressure bypass.
4. **Frozen Endpoint Paths:**
   - `GET /api/dashboard/summary` (not `/stats`)
   - `GET /api/dashboard/fleet-uptime`
   - `GET /api/activity`
   - `GET /api/monitors/:id/logs` (not `/history`)
   - `GET /api/monitors/:id/stats` (not `/uptime`)
   - `GET /api/monitors/:id/incidents`
   - `PATCH /api/monitors/:id/active`
   - `POST /api/auth/login`, `POST /api/auth/logout`, `GET /api/auth/me`, `POST /api/auth/change-password`
   - `GET /health`
5. **CSRF Mechanism (Phase 2 Freeze):** Cookie-authenticated mutations require **both** `SameSite=Lax` cookie attributes and an `Origin` / `Sec-Fetch-Site` validation check (accepting explicit `CLIENT_ORIGIN` origins) plus an `X-Requested-With: PulseWatch` custom header on state-changing `/api/*` requests.
