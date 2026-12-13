# PulseWatch — Complete Repository Audit (`PROJECT_AUDIT.md`)

**Audit Date:** 2026-12-12  
**Repository:** `c:\Mugi\Projects\Pulsewatch` (`https://github.com/BMugesh/Pulsewatch`)  
**Baseline Verification Executed Before Edits:**
- `npm --workspace=server test`: **42 passed / 0 failed** (6 test files, `vitest run`)
- `npm --workspace=client test`: **17 passed / 0 failed** (2 test files, `vitest run`)
- `npm run lint`: **Passed** (0 errors across `server/src`, `server/tests`, `client/src`)
- `npm run build`: **Passed** (`vite build`, 611 modules transformed)

---

## 1. Architecture & Codebase Inventory

### Backend (`server/src/`)
- **Entry & App:** `index.js` (HTTP server, Socket.IO attachment, scheduler start, periodic metrics, graceful shutdown), `app.js` (Express wiring, `/health`, `/health/live`, `/api/*` routers, production static SPA serving).
- **Config & DB:** `config/env.js` (Zod env validation), `config/constants.js` (policy constants), `db/connection.js`, `db/bootstrap.js`, `db/jsonSchemas.js`, `db/models/{User,Session,Monitor,PingLog}.js`.
- **Routes & Middleware:** `routes/{authRoutes,monitorRoutes,dashboardRoutes}.js`, `middleware/{auth,security,errorHandler}.js`.
- **Services & Validators:** `services/{authService,monitorService,analyticsService}.js`, `validators/monitorValidator.js`, `utils/{errors,logger,validation}.js`.
- **Engine, Security & Realtime:** `engine/{scheduler,executor,persistenceWriter,checkId}.js`, `security/{urlValidator,ipPolicy,safeHttpClient}.js`, `realtime/socketServer.js`.
- **Scripts:** `scripts/{bootstrapDb,seedAdmin,seedDemo,startDemo,soakTest}.js`.

### Frontend (`client/src/`)
- **App & Routing:** `app/{App,providers,routes}.jsx` — 15 lazy-loaded pages wrapped in `ErrorBoundary`, `QueryClientProvider`, `AuthProvider`, `RealtimeProvider`, `ToastProvider`.
- **Pages:** `LoginPage`, `OverviewPage`, `AnalyticsPage`, `MonitorsPage`, `MonitorFormPage`, `MonitorDetailPage`, `MonitoringHistoryPage`, `ActivityLogsPage`, `IncidentsPage`, `AlertsPage`, `ReportsPage`, `StatusPagesPage`, `SettingsPage`, `ProfilePage`, `NotFoundPage`.
- **Hooks & Services:** `hooks/{useAuth,useMonitors,useMonitorForm,useMonitorLogs,useMonitorStats,useIncidents,useDashboardSummary,useFleetUptime,useActivity,useRealtimeStatus}.js`, `services/{apiClient,authApi,monitorApi,dashboardApi,historyApi,statisticsApi,realtime}.js`.

---

## 2. Audit Findings by Severity

### Critical
*No Critical (RCE, auth-bypass, or data-corruption) vulnerabilities were found in the core authentication, SSRF, or persistence layers.*

---

### High

1. **[Broken Functionality / Lifecycle] Graceful Shutdown Hangs When Socket.IO or Keep-Alive Clients Are Connected**
   - **Location:** `server/src/index.js:115-124`, `server/src/scripts/startDemo.js:79-83`
   - **Details:** `gracefulShutdown` awaits `httpServer.close(...)` *before* calling `realtime.close()` and `scheduler.stop()`. In Node.js, `http.Server.close()` waits for all active connections (including open Socket.IO WebSocket/polling connections) to terminate. With any connected client, `httpServer.close()` stalls until `forceExitTimer` (`SHUTDOWN_GRACE_MS + 2000`) fires and calls `process.exit(1)`, bypassing `scheduler.stop()`, `realtime.close()`, and `disconnectDbFn()`.
   - **Category:** Broken functionality / Deployment problem.

2. **[Broken Functionality / Analytics] `getMonitorIncidents` Can Misclassify `ongoing` / `endedAt` for Custom `from`/`to` Ranges**
   - **Location:** `server/src/services/analyticsService.js:382-385, 400-413`
   - **Details:** `latestOverallCheck` is queried without `checkedAt <= windowEnd`. When a custom `from`/`to` window ends before `latestOverallCheck` and no success log falls inside `[windowStart, windowEnd]` after the newest failure run: (a) if the incident recovered *after* `windowEnd` and a *later* failure occurred (`latestOverallCheck.status === 'failure'`), the historical incident is falsely marked `ongoing: true, endedAt: null`; (b) if multiple checks occurred after `windowEnd`, `endedAt` is set to `latestOverallCheck.checkedAt` instead of the first recovery check after the incident.
   - **Category:** Broken functionality / Incorrect API behavior.

3. **[Broken Functionality / Frontend Realtime] `MonitoringHistoryPage` (`/history` and `/activity`) Is Never Refreshed by Socket.IO or Header Refresh**
   - **Location:** `client/src/pages/MonitoringHistoryPage.jsx:21-36`, `client/src/hooks/useRealtimeStatus.js:81, 114`, `client/src/hooks/useMonitors.js:146`
   - **Details:** `MonitoringHistoryPage` uses `queryKey: ['history', ownerId, statusFilter]`, whereas `RealtimeProvider` and `useDeleteMonitor` only invalidate `['activity', ownerId]`. Live `monitor:status` events, reconnect refreshes, and the header `Refresh` button (`refreshAllVisible`) do not refresh `/history` or `/activity`. Additionally, `MonitoringHistoryPage.jsx:68` gates `<ErrorState>` on `historyQuery.error && rows.length === 0`, silently swallowing pagination errors on `fetchNextPage()`.
   - **Category:** Broken functionality / Incomplete implementation.

4. **[Broken Functionality / Frontend Analytics] `AnalyticsPage` Falls Back to Fleet Activity on Empty Monitor Logs & Hides Errors**
   - **Location:** `client/src/pages/AnalyticsPage.jsx:38-58, 90-123, 144-149, 218`
   - **Details:** When a selected monitor has `0` logs (`logsQuery.rows.length === 0`), `statusDistribution` and `failureBreakdown` fall back to fleet-wide `activityItems`, displaying misleading data from other monitors. Furthermore, `fleetQuery.error`, `statsQuery.error`, and `logsQuery.error` are not rendered, and `logsQuery` (`limit: 100`) / `incidentsQuery` (`30d Window`) ignore the selected `windowRange` (`24h`/`7d`/`30d`).
   - **Category:** Broken functionality / Incorrect UI data.

5. **[Broken Functionality / Frontend Detail] `MonitorDetailPage` Charts Mutate When Filtering the Log Table**
   - **Location:** `client/src/pages/MonitorDetailPage.jsx:44, 232, 237`
   - **Details:** `UptimeBar` and `ResponseTimeChart` consume `logsQuery.rows`, which is filtered by `logStatusFilter`. Filtering the table to "Failures only" or "Success only" distorts the latency chart and uptime bar above it.
   - **Category:** Broken functionality / Frontend UX bug.

---

### Medium

6. **[Concurrency / Backend] TOCTOU Race in `setMonitorActive`**
   - **Location:** `server/src/services/monitorService.js:261-331`
   - **Details:** `setMonitorActive` reads `existing`, then updates `{ _id: monitorObjectId, ownerId, deletedAt: null }` without guarding on `isActive: !isActive` (or `configVersion: existing.configVersion`). Concurrent `PATCH /:id/active` requests can increment `configVersion` twice or register stale snapshots in `scheduler`.
   - **Category:** Incomplete implementation / Concurrency.

7. **[Backend Engine] Executor Queue Tombstones Count Toward `queueMax` & Unbounded Drop-History Map**
   - **Location:** `server/src/engine/executor.js:23-36, 60, 128-135`
   - **Details:** `abortMonitor` deletes from `queuedByMonitor` without removing the entry from `queue`, so aborted tombstones count toward `queue.length >= queueMax` until `pump()` drains them. Also, `metrics.droppedByMonitorWindow` entries are never evicted when a monitor is removed.
   - **Category:** Incomplete implementation.

8. **[Backend Activity] `getGlobalActivity` 5-Round Cutoff Drops Live Logs Behind Soft-Deleted Monitor Logs**
   - **Location:** `server/src/services/analyticsService.js:626-687`
   - **Details:** Queries `PingLog.find({ ownerId })` without filtering by live `monitorId`s, discarding soft-deleted monitors in JS for up to 5 batches (`<= 1000` rows). If a recently soft-deleted monitor has `> 1000` recent logs, `getGlobalActivity` returns empty or partial results even when live monitors have older logs.
   - **Category:** Broken functionality.

9. **[Backend Monitoring] `consecutiveFailures` Carried Across Target Changes in `updateMonitor`**
   - **Location:** `server/src/services/monitorService.js:208-228`
   - **Details:** Updating `url` or `expectedStatus` increments `configVersion` without resetting `consecutiveFailures` or `currentStatus`, so a monitor with `consecutiveFailures: 2` on an old URL transitions to `down` after a single failure on the new URL.
   - **Category:** Broken functionality.

10. **[Security / Validation / API] Loose ISO Date Parsing, Inconsistent `ETag` Headers, and `400` vs `413` on Payload Limit**
    - **Locations:**
      - `server/src/services/analyticsService.js:86-94, 111, 269` (`parseIsoDateParam` accepts non-ISO strings like `'12345'`; `resolveAnalyticsWindow` rejects `from >= to` while `getMonitorLogs` allows `from === to`).
      - `server/src/routes/monitorRoutes.js:9-73` (`GET /:id` and `PUT /:id` set `ETag`, whereas `POST /` and `PATCH /:id/active` do not).
      - `server/src/middleware/errorHandler.js:19-25` (`entity.too.large` returns `400` instead of `413`).
      - `server/src/routes/authRoutes.js:39, 75` (`/login` and `/change-password` share the same `loginLimiter` instance).
    - **Category:** Missing validations / Incorrect API contracts.

11. **[Frontend Services / Error Handling] Abort Signal Message Mismatch & Missing 401 Session-Expiry Handling**
    - **Location:** `client/src/services/apiClient.js:27, 79-81`, `client/src/hooks/useMonitorLogs.js:10, 16, 29`, `client/src/pages/SettingsPage.jsx:29`
    - **Details:** `apiClient.js` throws `'Request aborted'` for pre-aborted signals, but `'Request timed out or was cancelled'` when an in-flight `fetch` is aborted. Callers checking `err?.message !== 'Request aborted'` fail to ignore mid-flight cancellations on unmount. Also, `useMonitorLogs` leaves `isLoading` stuck `true` when `!monitorId`.
    - **Category:** Broken functionality / Error handling.

12. **[Frontend UX / State] `OverviewPage` Pagination & Loading States, `SettingsPage` / `StatusPagesPage` Error States**
    - **Locations:**
      - `client/src/pages/OverviewPage.jsx:38, 71-76, 164-173` (`tablePage` does not reset to `1` on search/filter changes; chart components render empty states while loading).
      - `client/src/pages/SettingsPage.jsx:23-34` (lacks loading skeleton / retry button for `/health`).
      - `client/src/pages/StatusPagesPage.jsx:15, 34-37` (`fleetQuery.error` is ignored).
      - `client/src/pages/ReportsPage.jsx:113` (empty state uses plain `<p>` instead of `<EmptyState>`).
    - **Category:** Incomplete implementations / Frontend UX.

13. **[Missing Test Coverage] Untested HTTP Analytics Routes, List Filters, Auth/Middleware Edge Cases, and Frontend Pages**
    - **Backend gaps:** `GET /api/monitors/:id/stats`, `GET /api/monitors/:id/incidents`, `GET /api/dashboard/fleet-uptime`, `GET /api/activity`, `GET /api/dashboard/summary` (200 path), `GET /api/monitors` filters, `MAX_MONITORS_PER_OWNER`, `PUT` missing/malformed `If-Match`, `PATCH /:id/active` resume (`false -> true`), DNS prevalidation private-IP rejection, lockout expiration recovery, `errorHandler` branches, `HEAD` probes, `executor` `queue_full`/`stale_drop`, `scheduler` `interval_only` phase-anchoring.
    - **Frontend gaps:** `SettingsPage`, `IncidentsPage`, `StatusPagesPage`, `NotFoundPage`, `apiClient.js` directly, `ProfilePage` password change, `OverviewPage`/`MonitorsPage` pause/resume rollback & delete confirmation, `useRealtimeStatus` polling fallback.
    - **Category:** Missing test coverage.

---

### Low

14. **[Duplicate / Unused Code] Unused Frontend Pass-Through Components & Dead Backend Code**
    - **Frontend unused files (0 imports in `client/src`):**
      - `client/src/components/dashboard/RecentActivity.jsx` (wraps `ActivityFeed`)
      - `client/src/components/layout/AppShell.jsx` (wraps `DashboardLayout`)
      - `client/src/components/layout/Header.jsx` (wraps `ApplicationHeader` with no-op `onOpenMobileNav`)
      - `client/src/components/layout/Navigation.jsx` (legacy 4-link nav superseded by `ApplicationSidebar.jsx`)
      - `client/src/components/monitors/MonitorTable.jsx` (wraps `EndpointTable`)
      - `client/src/components/monitors/MonitorCard.jsx`
      - `client/src/components/monitors/HealthIndicator.jsx`
      - `client/src/components/feedback/LoadingState.jsx` (`LoadingSkeleton` unused alias)
    - **Frontend redundant pages:** `ActivityLogsPage.jsx` is a thin wrapper around `MonitoringHistoryPage.jsx`; `ProfilePage.jsx` and `SettingsPage.jsx` duplicate the Change Password form.
    - **Backend dead code:**
      - `server/src/security/safeHttpClient.js:503-505` (unreachable `loopErr` throw after redirect loop).
      - `server/src/engine/executor.js:56, 68, 99, 118, 134, 151` (`job.onSettled?.()` is never passed by any caller).
      - `server/src/scripts/startDemo.js:34` (`config.ADMIN_EMAIL` is always `undefined` because `envSchema` strips unknown keys; falls back to `process.env.ADMIN_EMAIL`).
      - `server/src/scripts/seedAdmin.js:61-63` (fragile `import.meta.url.endsWith(...basename)` entrypoint check).
    - **Category:** Duplicate or unnecessary code.

15. **[Accessibility / UI Polish] Missing `Tab` Focus Trap in Modals & Hardcoded Sidebar Footer Status**
    - **Locations:** `client/src/components/ui/Modal.jsx`, `client/src/components/feedback/ConfirmDialog.jsx`, `client/src/components/layout/ApplicationSidebar.jsx:220-232`, `client/src/components/layout/ApplicationHeader.jsx:71-72` (`alertBadgeCount` only counts `downMonitors.length`, excluding warning monitors).
    - **Category:** Incomplete implementations.

16. **[Documentation / Deployment] README Mermaid Compatibility, Root Report Clutter, and Build Chunk Warning**
    - **Details:**
      - `README.md` `High-Level Architecture` Mermaid diagram previously used `<-->|"..."|` edges which caused GitHub's renderer to display `Unable to render rich display` (fixed in this session).
      - Root directory contains 15+ pre-implementation/hardening markdown reports (`ENGINEERING_ASSESSMENT.md`, `QUALITY_AUDIT.md`, `IMPLEMENTATION_BLUEPRINT.md`, etc.) — preserved as historical engineering records, but assessment-specific deliverables (`PROJECT_AUDIT.md`, `TESTING_REPORT.md`, `CODE0_USAGE.md`, `ASSESSMENT_READINESS_REPORT.md`) were missing.
      - `npm run build` outputs a Vite chunk-size warning for `three.module` (`684.15 kB` > `500 kB`) because Three.js is a single large dependency on `/login` (lazy-loaded).
      - `server/src/middleware/security.js:88` comment mentions `Origin/Referer` verification, while `csrfProtection` checks `Origin`, `Sec-Fetch-Site`, and `X-Requested-With` (does not inspect `Referer`).
    - **Category:** Inconsistent documentation / Deployment & configuration.

---

## 3. Remediation Plan (Phases 2–10)

1. **Backend & Engine Fixes (Phases 2 & 3):** Fix graceful shutdown order in `index.js` & `startDemo.js`, `getMonitorIncidents` `windowEnd` bounding, `setMonitorActive` atomic guard, `executor.js` queue tombstone cleanup & dead `onSettled`, `getGlobalActivity` live-monitor filtering, `updateMonitor` target-change failure reset, strict ISO date validation, `ETag` consistency, `413` on `entity.too.large`, separate `/change-password` rate limiter, and `safeHttpClient.js` / `startDemo.js` / `seedAdmin.js` cleanups.
2. **Frontend Fixes (Phase 4):** Fix `MonitoringHistoryPage` query key & pagination error display, `AnalyticsPage` empty-log fallback & error states & `windowRange` wiring, `MonitorDetailPage` separate chart logs from table filter, `OverviewPage` `tablePage` reset & loading states, `apiClient.js` abort error handling + `useMonitorLogs` `!monitorId` fix, `SettingsPage` / `StatusPagesPage` / `ReportsPage` states, and remove unused dead wrapper components.
3. **Testing (Phase 5):** Add backend and frontend tests covering all identified gaps and document everything in `TESTING_REPORT.md`.
4. **Documentation & Readiness (Phases 6–10):** Update `README.md`, create `CODE0_USAGE.md`, verify deployment readiness, and write `ASSESSMENT_READINESS_REPORT.md`.
