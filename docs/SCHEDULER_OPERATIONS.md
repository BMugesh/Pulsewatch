# PulseWatch Scheduler, DNS & Availability Operations Runbook

**Date:** 2026-12-12  
**Related Findings:** `PW-P1-01`, `PW-P1-02`, `PW-P1-05`, `PW-P1-06`

---

## 1. Render Availability & Single-Instance Requirement (`PW-P1-01`)

### Current Configuration & Free-Tier Limitation
- `render.yaml` currently configures `plan: free` and `numInstances: 1` with `SCHEDULER_ENABLED=true`.
- **Impact of `plan: free`:** Render Free web services suspend ("spin down") after 15 minutes with no inbound HTTP traffic and take ~30–60s to cold-start on the next request. **Outbound scheduler probes do not reset Render's ingress idle timer**, so background monitoring stops completely whenever the dashboard is closed for >15 minutes.
- **Production & Always-On Staging Requirement:** Upgrade the Render Web Service plan to **`starter` (always-on) or higher** before production or unattended staging sign-off (**OPERATOR ACTION REQUIRED** — `render.yaml` was intentionally not modified autonomously).

### Why `numInstances: 1` Is Mandatory
- PulseWatch uses an in-process fixed-slot scheduler (`server/src/engine/scheduler.js`) with no Redis, BullMQ, or distributed leader election.
- Running `>1` instance with `SCHEDULER_ENABLED=true` would multiply outbound probe rates, skew phase timing, and create duplicate work before `P3_checkId_unique` deduplication.
- Always keep `numInstances: 1` and autoscaling disabled.

### Operational Implications of Restarts & Deployments
- On `SIGINT`/`SIGTERM`, `server/src/index.js` closes HTTP ingress, drains active checks up to `SHUTDOWN_GRACE_MS` (`10000` ms) without recording false failures for aborted checks, closes Socket.IO, and disconnects MongoDB.
- During a deploy on paid tiers, brief overlap between old and new containers is safely deduplicated by `checkId` (`SHA-256(monitorId + configVersion + intendedSlotMs)`) and `P3_checkId_unique`.

---

## 2. Scheduler Recovery & Batched Reconciliation (`PW-P1-02`)

### Startup & Recovery Phase Preservation
- When recovering monitors on startup or reconciliation (`registerMonitor` with `respectLastCheckedAt: true`):
  - If `lastCheckedAt + intervalMs > now`, the original future due slot (`lastCheckedAt + intervalMs`) is preserved so long-interval monitors (e.g., 1h / 24h) do not fire spurious extra checks on every deploy.
  - If `lastCheckedAt` is null or overdue (`lastCheckedAt + intervalMs <= now`), checks are staggered across `[0, min(intervalMs, 60000ms)]` proportional to the overdue count so restarts do not trigger a thundering-herd burst.
- Paused (`isActive: false`) and soft-deleted (`deletedAt != null`) monitors are excluded from scheduling and immediately removed + aborted during reconciliation.

### Batched Reconciliation (No N+1 Queries)
- `reconcileWithDatabase()` executes a single `Monitor.find` plus batched `PingLog.aggregate` calls (250 monitors per batch, `<= 2` aggregations for 500 monitors) and `Monitor.bulkWrite` for any cache-drift repair matching `configVersion`.

---

## 3. Config-Version Cache Protection, DNS Handling & Drop Counters (`PW-P1-05`)

### A. `configVersion` Cache Guard
- `persistenceWriter.js` verifies `latestMonitor.configVersion === monitorSnapshot.configVersion` before updating `Monitor` cached status fields (`findOneAndUpdate` includes `configVersion` in the filter).
- Historical `PingLog` documents from an already-completed check are preserved with their original `configVersion`, while stale cache updates and stale `monitor:status` Socket.IO broadcasts are suppressed.

### B. DNS Lookup & Threadpool Assessment
- `server/src/security/safeHttpClient.js` resolves target hostnames via `dns.lookup(hostname, { all: true, verbatim: true })` (OS `getaddrinfo` on Node's libuv threadpool, default `UV_THREADPOOL_SIZE=4`) wrapped in a `DNS_TIMEOUT_MS` (`5000` ms) timeout race, then validates every returned IP against `ipPolicy.js` and pins the validated IP via `pinnedLookup`.
- **Constraint:** POSIX `getaddrinfo` cannot be cancelled mid-flight when the JS `DNS_TIMEOUT_MS` timer fires; an unresponsive OS resolver occupies 1 libuv worker thread until OS resolver timeout completes.
- **Assessment & Guidance:**
  - Keeping `dns.lookup` preserves `/etc/hosts` / OS NSS compatibility and existing `lookupFn` injection contracts without altering SSRF or DNS pinning behavior.
  - Under normal public-API monitoring (`EXECUTOR_MAX_CONCURRENT=50`), valid DNS responses take `<50ms` and do not saturate the threadpool.
  - Do **not** blindly set `UV_THREADPOOL_SIZE=16`. Only increase `UV_THREADPOOL_SIZE` (e.g., `8`–`16`) if `engine.metrics` / `eventLoopLagMs` / `DNS_TIMEOUT` telemetry demonstrates libuv threadpool queuing due to many concurrently failing/unresponsive hostnames (remembering `bcryptjs` also uses the libuv threadpool).

### C. Process-Local Drop Counters
- `executor.js` maintains `droppedByMonitorWindow` (`droppedChecksApprox`) strictly in process memory with a 30-day pruning window.
- Because no external state store is used, `droppedChecksApprox` resets to `0` on server restart and is explicitly documented and named as an approximate (`Approx`) process-local diagnostic metric.

---

## 4. Structured Observability & Fatal Error Safety (`PW-P1-06`)

- **Request Correlation & Access Logs:** Every HTTP request receives `X-Request-Id` and emits `http.request` (`requestId`, `method`, `route`, `statusCode`, `durationMs`) with cookies, tokens, and bodies excluded/redacted.
- **Error Logs:** Server-side `logger` includes `err.code` and redacted `err.stack` (`mongodb(+srv)://[REDACTED]:[REDACTED]@`, `Bearer [REDACTED]`, `pw_session=[REDACTED]`) while HTTP error payloads remain sanitized.
- **Operational Telemetry:**
  - Periodic `engine.metrics` log emitted every `60s`.
  - Authenticated diagnostics endpoint `GET /api/dashboard/diagnostics` (requires valid session cookie; returns `401` unauthenticated) exposing `activeMonitorCount`, `scheduler`, `executor`, `persistence`, `database`, `eventLoopLagMs`, and `process` memory/uptime.
- **Fatal Process Handlers:** `unhandledRejection` and `uncaughtException` log the fatal error and trigger bounded `gracefulShutdown(..., 1)` exiting with non-zero code `1` (never swallowing fatal exceptions).
