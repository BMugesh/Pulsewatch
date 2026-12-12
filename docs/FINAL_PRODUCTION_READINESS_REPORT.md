# PulseWatch — Final Production Readiness Report

**Date:** 2026-12-12  
**Repository Baseline Commit:** `4ad7db1331f398412bd2907cb031d8904f1fdaf4` (`4ad7db1 Render build log fixed`, branch `main`)  
**Hardened State:** Local working tree (uncommitted hardening changes; ready for review/commit/deploy)  
**Target Staging URL:** `https://pulsewatch-staging.onrender.com/`  
**Deployed Staging Commit:** `DEPLOYED_COMMIT_UNVERIFIED`

---

## A. Executive Summary

**Final Verdict:** **2. CONDITIONAL GO FOR STAGING — Code is improved, but staging verification remains incomplete.**

All code-level P0, P1, and P2 findings validated from the baseline audit have been remediated, regression-tested, linted, built, and verified locally without introducing Redis, distributed locking, or architectural complexity. However, PulseWatch **cannot** be declared `PRODUCTION READY` because external infrastructure requirements (`PW-P0-01` Atlas IP restriction, `PW-P0-02` live Atlas least-privilege DB user cutover, `PW-P0-03` Atlas `M10+` backup/PITR & restore drill, `PW-P1-01` Render always-on plan upgrade, `PW-P1-07` live 30-minute staging soak, and live deployment of the hardened code to staging) require operator execution and external verification.

### Major Risks Remaining
1. **External Atlas & Render Infrastructure:** Live Atlas IP list restriction (`0.0.0.0/0` removal), `readWrite`-only DB user rotation, `M10+` backup/PITR activation, restore drill completion, and Render `plan: free` -> `starter`+ upgrade remain unverified externally.
2. **Unattended 30-Minute Staging Soak:** Live 30-minute soak (`SOAK_DURATION_MS=1800000`) against live Atlas `M10+` and always-on Render has not yet been executed.
3. **Deployed Code Lag:** `https://pulsewatch-staging.onrender.com/` is still serving the pre-hardening bundle (`index-BDPbX3Iv.js`, `Cache-Control: public, max-age=0`) until the operator approves and triggers deployment of these changes.

---

## B. Finding-by-Finding Matrix

| Finding | Original Severity | Validation | Change Made | Tests / Evidence | Final Status |
|---|---|---|---|---|---|
| **PW-P0-01** | P0 | Confirmed external risk (app TLS verified) | Documented Render outbound CIDR allowlisting, `0.0.0.0/0` removal, and negative/positive verification checks in [SECURITY_HARDENING.md](file:///c:/Mugi/Projects/Pulsewatch/docs/SECURITY_HARDENING.md) | App `connection.js` TLS verified; live Atlas IP list external | **OPERATOR ACTION REQUIRED** |
| **PW-P0-02** | P0 | Confirmed in `index.js` & `bootstrap.js` | Separated `bootstrapDb.js` (`npm run db:bootstrap`) from runtime `verifyDatabaseReady()` in `index.js`; updated `seedAdmin.js` | `configAndDb.test.js` (runtime skips `collMod`/`createCollection`, idempotent bootstrap, missing-DB & `code: 13` permission errors); live Atlas user external | **PARTIALLY FIXED** |
| **PW-P0-03** | P0 | Confirmed external limitation (`M0` tier) | Defined `RPO <= 5m`, `RTO <= 30m`, `M10+` PITR policy, and isolated restore drill in [BACKUP_AND_RESTORE_RUNBOOK.md](file:///c:/Mugi/Projects/Pulsewatch/docs/BACKUP_AND_RESTORE_RUNBOOK.md) | Runbook complete; Atlas upgrade & drill external | **OPERATOR ACTION REQUIRED** |
| **PW-P0-04** | P0 | Confirmed in `env.js` & `index.js` | Removed `http://localhost:5173` production fallback; enforced canonical `https://` non-local `CLIENT_ORIGIN` (or strict `https://*.onrender.com`), `>=64`-char strong `SESSION_SECRET`, and `ADMIN_PASSWORD` runtime warning | `configAndDb.test.js` (missing/HTTP/localhost/arbitrary `RENDER_EXTERNAL_URL`/weak secrets fail without secret disclosure); Render env inspection external | **PARTIALLY FIXED** |
| **PW-P0-05** | P0 | Confirmed in `socketServer.js`, `authService.js`, docs | Added per-socket `expiresAt` timers, sliding renewal DB recheck, and idle-free `revalidateSessions()` sweep; replaced read-then-`$set` login counter with atomic `$inc` + atomic lock check; documented Render egress limit | `engineAndAnalytics.test.js` (expiry, sliding renewal, password-change revocation) & `authAndMonitors.test.js` (5-way concurrent lockout) | **FIXED** |
| **PW-P1-01** | P1 | Confirmed in `render.yaml` (`plan: free`) | Preserved `render.yaml` (`plan: free`, `numInstances: 1`) per boundary; documented always-on requirement & restart behavior in [SCHEDULER_OPERATIONS.md](file:///c:/Mugi/Projects/Pulsewatch/docs/SCHEDULER_OPERATIONS.md) | Inspected `render.yaml`; plan upgrade external | **OPERATOR ACTION REQUIRED** |
| **PW-P1-02** | P1 | Confirmed in `scheduler.js` | Preserved future `lastCheckedAt + interval` slots on boot recovery, staggered overdue monitors, and replaced N+1 `PingLog.findOne` with batched `PingLog.aggregate` + `Monitor.bulkWrite` | `engineAndAnalytics.test.js` (future/overdue/paused/deleted/config-drift + 303 monitors with `0` `PingLog.findOne` calls) | **FIXED** |
| **PW-P1-03** | P1 | Confirmed in `analyticsService.js` | Replaced unbounded `.lean()` array load in `getMonitorIncidents` with descending `.cursor({ batchSize: 1000 })` + early termination; transition-only incident invalidation | `engineAndAnalytics.test.js` (12,000+ logs, cursor pagination, truncated/resolved/ongoing boundaries) | **FIXED** |
| **PW-P1-04** | P1 | Confirmed in `useRealtimeStatus.js` & pages | Coalesced `summary`/`activity`/`fleetUptime`/`monitorStats` invalidations; added `monitorStats`/`monitorIncidents` to `refreshAllVisible`; added `useAllMonitors` multi-page cursor pagination (`>100` monitors) | `App.test.jsx` (20-event burst coalescing, reconnect refresh, 125-monitor pagination) | **FIXED** |
| **PW-P1-05** | P1 | Confirmed in `persistenceWriter.js`, `safeHttpClient.js`, `executor.js` | Added `configVersion` guard on `Monitor` cache updates & suppressed stale `monitor:status` broadcasts while keeping valid `PingLog`; assessed `dns.lookup` threadpool & documented process-local drop counters | `engineAndAnalytics.test.js` (stale v1 completion after v2 edit preserves PingLog without overwriting cache) | **FIXED** |
| **PW-P1-06** | P1 | Confirmed in `logger.js`, `app.js`, `index.js` | Preserved `err.code` & redacted `err.stack` in logs; added `X-Request-Id` + `http.request` access logs; exposed authenticated `GET /api/dashboard/diagnostics` + 60s `engine.metrics`; added fatal `unhandledRejection`/`uncaughtException` shutdown | `configAndDb.test.js` (log redaction + stack/code) & `authAndMonitors.test.js` (`401` unauth / `200` auth `/api/dashboard/diagnostics`, `X-Request-Id`) | **FIXED** |
| **PW-P1-07** | P1 | Confirmed (`soakTest.js` 30m unrun externally; in-app alerting MVP) | Documented 30m soak thresholds & preserved MVP in-app alerting scope in [STAGING_SOAK_TEST.md](file:///c:/Mugi/Projects/Pulsewatch/docs/STAGING_SOAK_TEST.md) | Harness ready (`npm --workspace=server run reliability:soak`); live soak requires authorization | **OPERATOR ACTION REQUIRED** |
| **PW-P2-01** | P2 | Confirmed via source & browser inspection | Auto-collapsed sidebar `768–1120px`, truncated header email, hid low-priority table columns `<=1120px`/`<=860px`, stacked mobile rows `<=600px`, added mobile drawer close + `Escape` | Browser verified at `1440x900`, `1280x800`, `970x800`, `768x800`, `375x812` + `App.test.jsx` | **FIXED** |
| **PW-P2-02** | P2 | Confirmed (`827.77 kB` entry JS) | Converted all 15 routes to `React.lazy`, dynamic-imported `socket.io-client`, configured `manualChunks` in `vite.config.js` | `npm run build`: `index` reduced from `827.77 kB` to `36.46 kB` (`11.94 kB` gzip); `recharts` & `three` isolated | **FIXED** |
| **PW-P2-03** | P2 | Confirmed in `app.js`, `FacetShardCanvas.jsx`, `MonitoringHistoryPage.jsx`, `ResponseTimeChart.jsx` | Served `/assets/*` with `max-age=31536000, immutable` and `index.html` with `no-cache`; paused `FacetShardCanvas` RAF on `document.hidden`; migrated `MonitoringHistoryPage` to `useInfiniteQuery`; memoized `ResponseTimeChart` callbacks | `authAndMonitors.test.js` (cache headers) & `App.test.jsx` (RAF hidden pause/resume/cleanup + `/history` React Query navigation) | **FIXED** |

---

## C. Changed & Added Files

### Modified Files
- [.env.example](file:///c:/Mugi/Projects/Pulsewatch/.env.example) — Documented `>=64`-char `SESSION_SECRET` production requirement.
- [package.json](file:///c:/Mugi/Projects/Pulsewatch/package.json) & [server/package.json](file:///c:/Mugi/Projects/Pulsewatch/server/package.json) — Added `db:bootstrap` script.
- [server/src/config/env.js](file:///c:/Mugi/Projects/Pulsewatch/server/src/config/env.js) — Fail-fast production `CLIENT_ORIGIN` (`https://`, non-local), strict `RENDER_EXTERNAL_URL`, and `>=64`-char strong `SESSION_SECRET` validation.
- [server/src/db/bootstrap.js](file:///c:/Mugi/Projects/Pulsewatch/server/src/db/bootstrap.js) — Added read-only `verifyDatabaseReady()` and safe permission/missing-schema error wrappers.
- [server/src/index.js](file:///c:/Mugi/Projects/Pulsewatch/server/src/index.js) — Decoupled `bootstrapDatabase()` from startup (`verifyDatabaseReady()`), added `ADMIN_PASSWORD` runtime warning, periodic `engine.metrics` logs, and fatal `unhandledRejection`/`uncaughtException` bounded shutdown.
- [server/src/scripts/seedAdmin.js](file:///c:/Mugi/Projects/Pulsewatch/server/src/scripts/seedAdmin.js) — Switched CLI preflight to `verifyDatabaseReady()` (`--bootstrap` opt-in).
- [server/src/scripts/soakTest.js](file:///c:/Mugi/Projects/Pulsewatch/server/src/scripts/soakTest.js) — Adjusted local soak runner env for non-TLS `http://127.0.0.1` testing.
- [server/src/realtime/socketServer.js](file:///c:/Mugi/Projects/Pulsewatch/server/src/realtime/socketServer.js) — Authoritative session `expiresAt` timers, sliding renewal recheck, and idle-free `revalidateSessions()`.
- [server/src/services/authService.js](file:///c:/Mugi/Projects/Pulsewatch/server/src/services/authService.js) — Atomic `$inc` failed-login counter and concurrency-safe lockout enforcement.
- [server/src/engine/scheduler.js](file:///c:/Mugi/Projects/Pulsewatch/server/src/engine/scheduler.js) — `lastCheckedAt` phase recovery, staggered overdue jitter, and batched `PingLog.aggregate` + `Monitor.bulkWrite` reconciliation.
- [server/src/engine/persistenceWriter.js](file:///c:/Mugi/Projects/Pulsewatch/server/src/engine/persistenceWriter.js) — `configVersion` cache-update guard and stale-config broadcast suppression.
- [server/src/services/analyticsService.js](file:///c:/Mugi/Projects/Pulsewatch/server/src/services/analyticsService.js) — Descending cursor-streamed incident derivation in `getMonitorIncidents`.
- [server/src/utils/logger.js](file:///c:/Mugi/Projects/Pulsewatch/server/src/utils/logger.js) — Preserved `err.code`, redacted `err.stack`, and redacted Bearer/session cookie tokens.
- [server/src/middleware/errorHandler.js](file:///c:/Mugi/Projects/Pulsewatch/server/src/middleware/errorHandler.js) — Included `requestId` in DB outage and unhandled error logs.
- [server/src/routes/dashboardRoutes.js](file:///c:/Mugi/Projects/Pulsewatch/server/src/routes/dashboardRoutes.js) — Added authenticated `GET /api/dashboard/diagnostics`.
- [server/src/app.js](file:///c:/Mugi/Projects/Pulsewatch/server/src/app.js) — Added `X-Request-Id` correlation, `http.request` access logs, event-loop lag telemetry, and `immutable`/`no-cache` static serving.
- [server/tests/helpers/testDb.js](file:///c:/Mugi/Projects/Pulsewatch/server/tests/helpers/testDb.js), [server/tests/configAndDb.test.js](file:///c:/Mugi/Projects/Pulsewatch/server/tests/configAndDb.test.js), [server/tests/authAndMonitors.test.js](file:///c:/Mugi/Projects/Pulsewatch/server/tests/authAndMonitors.test.js), [server/tests/engineAndAnalytics.test.js](file:///c:/Mugi/Projects/Pulsewatch/server/tests/engineAndAnalytics.test.js) — Added P0/P1/P2 regression coverage.
- [client/vite.config.js](file:///c:/Mugi/Projects/Pulsewatch/client/vite.config.js) — Configured `manualChunks` (`react-vendor`, `query-vendor`, `socket-vendor`, `charts-vendor`).
- [client/src/app/routes.jsx](file:///c:/Mugi/Projects/Pulsewatch/client/src/app/routes.jsx) — Converted all 15 route pages to `React.lazy`.
- [client/src/services/realtime.js](file:///c:/Mugi/Projects/Pulsewatch/client/src/services/realtime.js) & [client/src/hooks/useRealtimeStatus.js](file:///c:/Mugi/Projects/Pulsewatch/client/src/hooks/useRealtimeStatus.js) — Dynamic `socket.io-client` import, coalesced invalidations, transition-only incident invalidation, full reconnect refresh.
- [client/src/hooks/useMonitors.js](file:///c:/Mugi/Projects/Pulsewatch/client/src/hooks/useMonitors.js), [OverviewPage.jsx](file:///c:/Mugi/Projects/Pulsewatch/client/src/pages/OverviewPage.jsx), [AlertsPage.jsx](file:///c:/Mugi/Projects/Pulsewatch/client/src/pages/AlertsPage.jsx), [IncidentsPage.jsx](file:///c:/Mugi/Projects/Pulsewatch/client/src/pages/IncidentsPage.jsx), [AnalyticsPage.jsx](file:///c:/Mugi/Projects/Pulsewatch/client/src/pages/AnalyticsPage.jsx), [StatusPagesPage.jsx](file:///c:/Mugi/Projects/Pulsewatch/client/src/pages/StatusPagesPage.jsx), [ReportsPage.jsx](file:///c:/Mugi/Projects/Pulsewatch/client/src/pages/ReportsPage.jsx), [ApplicationHeader.jsx](file:///c:/Mugi/Projects/Pulsewatch/client/src/components/layout/ApplicationHeader.jsx), [MonitorsPage.jsx](file:///c:/Mugi/Projects/Pulsewatch/client/src/pages/MonitorsPage.jsx) — Added `useAllMonitors` multi-page cursor loading (`>100` monitors), Overview 50-row table pagination, and `First page` control.
- [client/src/components/layout/DashboardLayout.jsx](file:///c:/Mugi/Projects/Pulsewatch/client/src/components/layout/DashboardLayout.jsx), [ApplicationSidebar.jsx](file:///c:/Mugi/Projects/Pulsewatch/client/src/components/layout/ApplicationSidebar.jsx), [EndpointTable.jsx](file:///c:/Mugi/Projects/Pulsewatch/client/src/components/monitors/EndpointTable.jsx), [MonitorActions.jsx](file:///c:/Mugi/Projects/Pulsewatch/client/src/components/monitors/MonitorActions.jsx), [global.css](file:///c:/Mugi/Projects/Pulsewatch/client/src/styles/global.css), [responsive.css](file:///c:/Mugi/Projects/Pulsewatch/client/src/styles/responsive.css) — Responsive `375px`–`1440px` fixes & route `Suspense` boundary.
- [client/src/components/visuals/FacetShardCanvas.jsx](file:///c:/Mugi/Projects/Pulsewatch/client/src/components/visuals/FacetShardCanvas.jsx), [MonitoringHistoryPage.jsx](file:///c:/Mugi/Projects/Pulsewatch/client/src/pages/MonitoringHistoryPage.jsx), [ResponseTimeChart.jsx](file:///c:/Mugi/Projects/Pulsewatch/client/src/components/charts/ResponseTimeChart.jsx), [App.test.jsx](file:///c:/Mugi/Projects/Pulsewatch/client/src/tests/App.test.jsx) — RAF visibility pause, React Query history pagination, memoized chart callbacks, and frontend regression tests.

### Added Files
- [server/src/scripts/bootstrapDb.js](file:///c:/Mugi/Projects/Pulsewatch/server/src/scripts/bootstrapDb.js)
- [docs/PRODUCTION_HARDENING_BASELINE.md](file:///c:/Mugi/Projects/Pulsewatch/docs/PRODUCTION_HARDENING_BASELINE.md)
- [docs/STAGING_DEPLOYMENT_VERIFICATION.md](file:///c:/Mugi/Projects/Pulsewatch/docs/STAGING_DEPLOYMENT_VERIFICATION.md)
- [docs/SECURITY_HARDENING.md](file:///c:/Mugi/Projects/Pulsewatch/docs/SECURITY_HARDENING.md)
- [docs/DATABASE_BOOTSTRAP_AND_PERMISSIONS.md](file:///c:/Mugi/Projects/Pulsewatch/docs/DATABASE_BOOTSTRAP_AND_PERMISSIONS.md)
- [docs/BACKUP_AND_RESTORE_RUNBOOK.md](file:///c:/Mugi/Projects/Pulsewatch/docs/BACKUP_AND_RESTORE_RUNBOOK.md)
- [docs/SCHEDULER_OPERATIONS.md](file:///c:/Mugi/Projects/Pulsewatch/docs/SCHEDULER_OPERATIONS.md)
- [docs/STAGING_SOAK_TEST.md](file:///c:/Mugi/Projects/Pulsewatch/docs/STAGING_SOAK_TEST.md)
- [docs/PRODUCTION_READINESS_CHECKLIST.md](file:///c:/Mugi/Projects/Pulsewatch/docs/PRODUCTION_READINESS_CHECKLIST.md)
- [docs/PRODUCTION_HARDENING_CHANGELOG.md](file:///c:/Mugi/Projects/Pulsewatch/docs/PRODUCTION_HARDENING_CHANGELOG.md)
- [docs/FINAL_PRODUCTION_READINESS_REPORT.md](file:///c:/Mugi/Projects/Pulsewatch/docs/FINAL_PRODUCTION_READINESS_REPORT.md)

---

## D. Final Verification & Test Evidence (Executed After Final Edit)

| Check | Command | Measured Result | Scope / Conditions |
|---|---|---|---|
| **Production Build** | `npm run build` | **PASS** (`4.53s`, exit `0`) | `610` modules; `index-BuGRXvlt.js` = **`36.46 kB`** (`11.94 kB` gzip), `react-vendor` = `183.58 kB` (`60.42 kB` gzip), `query-vendor` = `42.42 kB` (`12.52 kB` gzip), `socket-vendor` = `42.07 kB` (`13.16 kB` gzip), `charts-vendor` = `435.31 kB` (`116.61 kB` gzip), `three.module` = `684.15 kB` (`175.82 kB` gzip) |
| **ESLint** | `npm run lint` | **PASS** (exit `0`) | `0` errors, `0` warnings across `@pulsewatch/server` and `@pulsewatch/client` |
| **Backend Tests** | `npm --workspace=server test` | **PASS** (`5/5` files, **`32/32`** tests in `51.83s`) | `mongodb-memory-server` + stubbed DNS/HTTP where noted; includes `authAndMonitors` (7/7), `reliability` (3/3), `engineAndAnalytics` (9/9), `configAndDb` (6/6), `securityAndSsrf` (7/7) |
| **Frontend Tests** | `npm --workspace=client test` | **PASS** (`1/1` file, **`12/12`** tests in `10.23s`) | `jsdom` + mocked API/Socket/Three layers (`App.test.jsx`) |
| **Dependency Audit** | `npm audit` & `npm audit --omit=dev` | **PASS** (exit `0` for both) | `0` vulnerabilities |
| **Browser Validation** | Local Vite + isolated `MongoMemoryServer` | **PASS** across `1440x900`, `1280x800`, `970x800`, `768x800`, `375x812` | `0` console errors, `0` HTTP >= 400 after login, `0` horizontal page overflow; `768px` table actions unclipped; `375px` vertical row blocks + mobile drawer close (`X` and `Escape`) verified |
| **Public Staging Check** | Safe GET checks on `https://pulsewatch-staging.onrender.com/` | **PASS** (pre-hardening deployment live) | `http -> https` `301`, `/health` `200`, `/health/live` `200`, `/socket.io/` `200`, CSP & security headers verified; `DEPLOYED_COMMIT_UNVERIFIED` |

---

## E. Infrastructure Checklist

- **Confirmed (Code / Public Staging Observations):**
  - HTTPS enforcement (`301` redirect), HSTS, strict CSP, `HttpOnly; SameSite=Lax; Secure` cookie flags, CSRF protections, SSRF protections, `/health` & `/health/live` readiness probes.
  - `render.yaml` declares `numInstances: 1`, `SCHEDULER_ENABLED=true`, `NODE_VERSION=24.12.0`.
- **Not Verified (Cannot Confirm Without Dashboard Access):**
  - Currently deployed commit SHA on Render (`DEPLOYED_COMMIT_UNVERIFIED`).
  - Live Render `SESSION_SECRET` strength/uniqueness, `CLIENT_ORIGIN`, `MONGODB_URI` target database, and absence of `ADMIN_PASSWORD`.
- **Operator Action Required (Mandatory Before Production):**
  1. **Atlas Network Access (`PW-P0-01`):** Replace `0.0.0.0/0` with Render regional outbound CIDRs (or PrivateLink) and verify negative connectivity failure from an unauthorized host.
  2. **Atlas Least-Privilege User (`PW-P0-02`):** Run `npm run db:bootstrap` with scoped `dbAdmin` user, then switch Render `MONGODB_URI` to a dedicated `readWrite`-only user scoped strictly to the target DB; delete `atlasAdmin` runtime credentials and local `server/atlas-credentials.env`.
  3. **Atlas M10+ & Backup Restore Drill (`PW-P0-03`):** Upgrade Atlas to `M10+`, enable Continuous Cloud Backup + PITR, and complete the isolated restore drill (`RPO <= 5m`, `RTO <= 30m`).
  4. **Render Always-On Plan (`PW-P1-01`):** Upgrade Render service from `free` to `starter`+ (`numInstances: 1`).
  5. **30-Minute Staging Soak (`PW-P1-07`):** Run `soakTest.js` (`SOAK_DURATION_MS=1800000`) against an isolated Atlas staging database and record pass metrics.

---

## F. Remaining Risks

1. **Render Free Plan Idle Spin-Down (`render.yaml`):** While `plan: free` remains active, background checks pause after 15 minutes without inbound HTTP requests.
2. **Egress Firewall Absence on Render Free/Starter:** L7 SSRF controls (`urlValidator.js`, `ipPolicy.js`, `safeHttpClient.js`) remain the primary SSRF barrier unless deployed on a host/Private Space with VPC/`nftables` egress filtering.
3. **`dns.lookup` Threadpool Contention:** Concurrently checking many unresponsive-DNS hostnames shares Node's libuv threadpool (`UV_THREADPOOL_SIZE=4` default); monitor `engine.metrics` / `eventLoopLagMs` before tuning.
4. **Process-Local Drop Counters & In-App Alerting:** `droppedChecksApprox` resets on restart; external paging (email/Slack/webhooks) remains out of MVP scope.

---

## G. Deployment Instructions (Operator-Executed Only)

1. **Required Environment Variable Names (Set in Render Dashboard — Never Commit Values):**
   - `NODE_ENV=production`
   - `NODE_VERSION=24.12.0`
   - `CLIENT_ORIGIN=https://<your-service>.onrender.com` (canonical `https://` origin)
   - `MONGODB_URI` (least-privilege `readWrite`-only SRV URI to `/pulsewatch_staging` or `/pulsewatch_prod`)
   - `SESSION_SECRET` (>=64 random hex chars, e.g. `openssl rand -hex 32`, unique per environment)
   - `TRUST_PROXY=1`, `CSP_REPORT_ONLY=false`, `MONGO_TLS=true`, `SCHEDULER_ENABLED=true`
   - Ensure `ADMIN_PASSWORD` is **unset** at runtime.
2. **Bootstrap / Migration Procedure (Before Runtime Start with `readWrite` User):**
   - Run once from an allowlisted host with elevated DB-scoped credentials:
     `MONGODB_URI="<bootstrap-dbAdmin-uri>" npm run db:bootstrap`
   - Seed initial admin if database is brand new:
     `MONGODB_URI="<runtime-or-bootstrap-uri>" ADMIN_EMAIL="<email>" ADMIN_PASSWORD="<strong-pw>" npm run seed:admin`
3. **Deployment Sequence:**
   - Review & merge hardened branch -> deploy to Render (`numInstances: 1`, `plan: starter`+ for always-on).
   - Build command: `npm ci --include=dev && npm run build`
   - Start command: `npm start`
4. **Rollback Instructions:**
   - Note that the hardened schema/indexes are backward-compatible with `4ad7db1`. In Render Dashboard -> **Events** -> **Rollback to this deploy** (note: if rolling back to `4ad7db1`, `4ad7db1` still invokes `bootstrapDatabase()` at startup, which requires `dbAdmin` permissions if the runtime user was already restricted to `readWrite`).
5. **Post-Deployment Verification Checks:**
   - `GET https://<host>/health/live` -> `200 {"status":"alive"}`
   - `GET https://<host>/health` -> `200 {"status":"ready","db":"up","scheduler":"ready"}`
   - Verify `GET /` has `Cache-Control: no-cache` and `GET /assets/<chunk>.js` has `Cache-Control: public, max-age=31536000, immutable`.
   - Log in, confirm `wss://` Socket.IO `Live` status, verify authenticated `GET /api/dashboard/diagnostics` returns `200` (and `401` unauthenticated), and verify zero console/CSP errors.

---

## H. Final Verdict

**2. CONDITIONAL GO FOR STAGING — Code is improved, but staging verification remains incomplete.**
