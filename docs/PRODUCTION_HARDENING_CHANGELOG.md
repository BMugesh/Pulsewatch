# PulseWatch Production Hardening Changelog

**Baseline:** Commit `4ad7db1` (`Render build log fixed`)  
**Date:** 2026-12-12

---

## Wave 0 — Repository & Staging Baseline
- Reconciled all 15 audit findings (`PW-P0-01` through `PW-P2-03`) against current repository source and live test/lint/build outputs.
- Performed safe, non-destructive public checks against `https://pulsewatch-staging.onrender.com/` (HTTPS redirect, `/health`, `/health/live`, `/socket.io/` handshake, CSP/security headers, `Cache-Control` headers, and browser console/layout observation); recorded `DEPLOYED_COMMIT_UNVERIFIED`.
- Created [docs/PRODUCTION_HARDENING_BASELINE.md](file:///c:/Mugi/Projects/Pulsewatch/docs/PRODUCTION_HARDENING_BASELINE.md) and [docs/STAGING_DEPLOYMENT_VERIFICATION.md](file:///c:/Mugi/Projects/Pulsewatch/docs/STAGING_DEPLOYMENT_VERIFICATION.md).

## Wave 1 — P0 Security Hardening
- **`PW-P0-02` (DB Bootstrap Separation):**
  - Added `verifyDatabaseReady()` in `server/src/db/bootstrap.js` and safe `DB_BOOTSTRAP_UNAUTHORIZED` / `DB_RUNTIME_UNAUTHORIZED` / `DB_NOT_INITIALIZED` error handling.
  - Added dedicated CLI script `server/src/scripts/bootstrapDb.js` and `db:bootstrap` npm scripts in `package.json` and `server/package.json`.
  - Updated `server/src/index.js` to call `verifyDatabaseReady()` instead of `bootstrapDatabase()`, and updated `server/src/scripts/seedAdmin.js` CLI to default to `verifyDatabaseReady()` (`--bootstrap` opt-in).
- **`PW-P0-04` (Production Env Validation):**
  - Updated `server/src/config/env.js` to remove the `http://localhost:5173` fallback in `NODE_ENV=production`, require canonical `https://` non-local `CLIENT_ORIGIN` (or strict `https://*.onrender.com` `RENDER_EXTERNAL_URL`), enforce `>=64`-char strong `SESSION_SECRET` diversity checks in production without leaking secrets in error messages.
  - Updated `server/src/index.js` to warn if `ADMIN_PASSWORD` is present in production runtime (without logging values).
  - Updated `.env.example`, `server/src/scripts/soakTest.js`, and `server/tests/helpers/testDb.js`.
- **`PW-P0-05` (Socket.IO Session Expiry & Atomic Lockout):**
  - Updated `server/src/realtime/socketServer.js` with per-socket `expiresAt` timers, authoritative DB recheck respecting sliding session renewal, and idle-free batched `revalidateSessions()` sweeps.
  - Updated `server/src/services/authService.js` to use atomic `$inc` on `failedLoginCount` and atomic conditional `lockedUntil` updates/checks.
- **Runbooks Created:** [docs/SECURITY_HARDENING.md](file:///c:/Mugi/Projects/Pulsewatch/docs/SECURITY_HARDENING.md), [docs/DATABASE_BOOTSTRAP_AND_PERMISSIONS.md](file:///c:/Mugi/Projects/Pulsewatch/docs/DATABASE_BOOTSTRAP_AND_PERMISSIONS.md), and [docs/BACKUP_AND_RESTORE_RUNBOOK.md](file:///c:/Mugi/Projects/Pulsewatch/docs/BACKUP_AND_RESTORE_RUNBOOK.md).

## Wave 2 — P1 Reliability Hardening
- **`PW-P1-02` (Scheduler Recovery & Batched Reconciliation):**
  - Updated `server/src/engine/scheduler.js` to preserve future `lastCheckedAt + interval` phases on boot recovery, stagger overdue monitors across `[0, min(interval, 60s)]`, and replace sequential `PingLog.findOne` queries in `reconcileWithDatabase()` with batched `PingLog.aggregate` (250 monitors/batch) + `Monitor.bulkWrite`.
- **`PW-P1-03` (Bounded Incident Derivation):**
  - Updated `server/src/services/analyticsService.js` (`getMonitorIncidents`) to stream `PingLog` via descending `.cursor({ batchSize: 1000 })` with early termination after `limit + 1` incidents.
- **`PW-P1-04` (Realtime Coalescing & >100 Monitor Pagination):**
  - Updated `client/src/hooks/useRealtimeStatus.js` to coalesce `summary`, `activity`, `fleetUptime`, and `monitorStats` invalidations, limit `monitorIncidents` invalidations to failure/recovery transitions, and include `monitorStats`/`monitorIncidents` in `refreshAllVisible()`.
  - Added `useAllMonitors` cursor pagination in `client/src/hooks/useMonitors.js` and integrated across `OverviewPage.jsx` (with 50-row table pagination), `AlertsPage.jsx`, `IncidentsPage.jsx`, `AnalyticsPage.jsx`, `StatusPagesPage.jsx`, `ReportsPage.jsx`, and `ApplicationHeader.jsx`; added `First page` control in `MonitorsPage.jsx`.
- **`PW-P1-05` (Config-Version Cache Guard):**
  - Updated `server/src/engine/persistenceWriter.js` to require `configVersion` equality before updating `Monitor` cache state and suppress stale `monitor:status` emissions while preserving valid `PingLog` history.

## Wave 3 — P1 Observability & Process Safety
- **`PW-P1-06` (Logging, Diagnostics & Fatal Handlers):**
  - Updated `server/src/utils/logger.js` to preserve `err.code` and redacted `err.stack` and redact `Bearer` / `pw_session=` tokens.
  - Updated `server/src/app.js`, `server/src/middleware/errorHandler.js`, and `server/src/routes/dashboardRoutes.js` with `X-Request-Id` correlation, `http.request` access logs, event-loop lag telemetry, and authenticated `GET /api/dashboard/diagnostics`.
  - Updated `server/src/index.js` with 60s `engine.metrics` emission and bounded non-zero shutdown on `unhandledRejection` / `uncaughtException`.
- **Runbooks Created:** [docs/SCHEDULER_OPERATIONS.md](file:///c:/Mugi/Projects/Pulsewatch/docs/SCHEDULER_OPERATIONS.md) and [docs/STAGING_SOAK_TEST.md](file:///c:/Mugi/Projects/Pulsewatch/docs/STAGING_SOAK_TEST.md).

## Wave 4 & 5 — P2 Frontend, Caching, Verification & Documentation
- **`PW-P2-01` (Responsive Dashboard):**
  - Updated `client/src/components/layout/DashboardLayout.jsx`, `ApplicationSidebar.jsx`, `ApplicationHeader.jsx`, `EndpointTable.jsx`, `MonitorActions.jsx`, `global.css`, and `responsive.css` for auto-collapsed tablet sidebar (`768–1120px`), email ellipsis truncation, clean `768px` table fit, stacked mobile endpoint rows (`<=600px`), and `Escape`/close button support in the mobile nav drawer.
- **`PW-P2-02` (Bundle Splitting):**
  - Updated `client/src/app/routes.jsx` (`React.lazy` routes), `client/src/components/layout/DashboardLayout.jsx` (`Suspense` boundary around `<Outlet />`), `client/src/services/realtime.js` (dynamic `socket.io-client` import), and `client/vite.config.js` (`manualChunks`), cutting entry JS from `827.77 kB` to `36.46 kB` (`11.94 kB` gzip).
- **`PW-P2-03` (Caching & Runtime Performance):**
  - Updated `server/src/app.js` (`immutable` 1y caching on `/assets/*`, `no-cache` on `index.html`).
  - Updated `client/src/components/visuals/FacetShardCanvas.jsx` (`visibilitychange` RAF pause/resume, loop deduplication, cleanup), `client/src/pages/MonitoringHistoryPage.jsx` (`useInfiniteQuery`), and `client/src/components/charts/ResponseTimeChart.jsx` (`useCallback` memoized dot/tooltip renderers).
- **Tests & Docs:** Expanded server tests (`25 -> 32`) and client tests (`9 -> 12`); completed [docs/PRODUCTION_READINESS_CHECKLIST.md](file:///c:/Mugi/Projects/Pulsewatch/docs/PRODUCTION_READINESS_CHECKLIST.md), [docs/PRODUCTION_HARDENING_CHANGELOG.md](file:///c:/Mugi/Projects/Pulsewatch/docs/PRODUCTION_HARDENING_CHANGELOG.md), and [docs/FINAL_PRODUCTION_READINESS_REPORT.md](file:///c:/Mugi/Projects/Pulsewatch/docs/FINAL_PRODUCTION_READINESS_REPORT.md).
