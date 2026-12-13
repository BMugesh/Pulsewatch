# PulseWatch — Testing & Debugging Report (`TESTING_REPORT.md`)

**Report Date:** 2026-12-12  
**Test Environment:** Windows 11, Node.js `v24.12.0`, Vitest `4.1.12`, Supertest `7.0.0`, `mongodb-memory-server` `7.0.24`, `@testing-library/react` `16.2.0`, `jsdom` `25.0.1`

---

## 1. Baseline Execution (Before Any Code Changes)

| Suite / Check | Command | Initial Result | Notes |
|---|---|---|---|
| **Backend Tests** | `npm --workspace=server test` | **42 passed / 0 failed** (6 files, `70.72s`) | Executed against in-memory MongoDB (`mongodb-memory-server`) |
| **Frontend Tests** | `npm --workspace=client test` | **17 passed / 0 failed** (2 files, `13.48s`) | Executed in `jsdom` with mocked APIs/Socket.IO/Three.js |
| **ESLint** | `npm run lint` | **Passed** (0 errors) | `server/src`, `server/tests`, `client/src` |
| **Production Build** | `npm run build` | **Passed** (`5.04s`, 611 modules) | Vite `6.4.6` bundle in `client/dist` (`three.module` chunk `684.15 kB`) |

---

## 2. Bugs Identified During Audit & Test Expansion

1. **Graceful Shutdown Hang (`server/src/index.js`, `server/src/scripts/startDemo.js`):** `httpServer.close()` was awaited before `realtime.close()` and `scheduler.stop()`, causing shutdown to stall on active Socket.IO/keep-alive connections until the force-exit timeout. **Fixed:** Stop `scheduler`, close `realtime`, call `httpServer.closeAllConnections?.()`, then await `httpServer.close()`.
2. **Custom Window Incident Boundary (`server/src/services/analyticsService.js`):** `getMonitorIncidents` used `latestOverallCheck` across all time when no recovery check fell inside `[windowStart, windowEnd]`, misclassifying recovered historical incidents as `ongoing: true` if a later failure occurred. **Fixed:** Query the first `success` log strictly after the newest failure in the run.
3. **Global Activity Cutoff (`server/src/services/analyticsService.js`):** `getGlobalActivity` queried `PingLog` without filtering `monitorId` and stopped after 5 JS-filtering rounds, dropping live monitor logs behind `>1,000` soft-deleted monitor logs. **Fixed:** Filter `{ monitorId: { $in: liveMonitorIds } }` directly in MongoDB.
4. **Target-Change Failure Carryover & `setMonitorActive` Race (`server/src/services/monitorService.js`):** `updateMonitor` carried `consecutiveFailures` across `url`/`method`/`expectedStatus` changes, and `setMonitorActive` lacked an `isActive: !isActive` filter guard. **Fixed:** Reset `consecutiveFailures: 0` and `currentStatus: 'unknown'` on target changes; guard `setMonitorActive` atomically. (Verified by new test: initial run caught that `classifyConfigChange` returned `'target_or_active'` rather than `'target_changed'`, which was corrected and re-verified.)
5. **ISO Date Validation, `ETag` Headers, `413` Status, Executor Queue Tombstones:** Tightened `parseIsoDateParam` in `analyticsService.js`, added `ETag` on `POST /api/monitors` and `PATCH /api/monitors/:id/active` in `monitorRoutes.js`, mapped `entity.too.large` to `413` in `errorHandler.js`, and spliced aborted jobs out of `queue` in `executor.js`.
6. **Frontend Sync & State Bugs:**
   - `MonitoringHistoryPage.jsx`, `useRealtimeStatus.js`, `useMonitors.js`: Included `['history', ownerId]` in Socket.IO/delete invalidations and rendered pagination errors via `InlineAlert`.
   - `AnalyticsPage.jsx`: Removed misleading fallback to fleet-wide `activityItems` when a monitor has `0` logs; surfaced `fleetQuery`/`statsQuery`/`logsQuery` errors.
   - `MonitorDetailPage.jsx`: Separated `chartLogsQuery` (unfiltered) from `logsQuery` (table filter) so filtering logs does not mutate charts.
   - `apiClient.js` & `useMonitorLogs.js` & `SettingsPage.jsx`: Distinguished external `AbortSignal` cancellation (`isAborted: true`, `'Request aborted'`) from timeout; ensured `useMonitorLogs` sets `isLoading: false` when `!monitorId`.
   - `OverviewPage.jsx`, `StatusPagesPage.jsx`, `ReportsPage.jsx`: Reset `tablePage` on search/filter change, surfaced `fleetQuery.error`, and used `<EmptyState>`.

---

## 3. Final Automated Test Results (After All Fixes)

| Suite / Check | Command | Final Result | Duration |
|---|---|---|---|
| **Backend Tests** | `npm --workspace=server test` | **47 passed / 0 failed** (7 files) | `71.11s` |
| **Frontend Tests** | `npm --workspace=client test` | **21 passed / 0 failed** (3 files) | `10.03s` |
| **ESLint** | `npm run lint` | **Passed** (0 errors, 0 warnings) | `<5s` |
| **Production Build** | `npm run build` | **Passed** (611 modules) | `4.75s` |
| **Total Automated Tests** | `test:server` + `test:client` | **68 passed / 0 failed** | — |

---

## 4. Detailed Test Case Matrix

### Automated Backend Tests (`server/tests/`)

| ID | Feature | Test Scenario | Expected Result | Actual Result | Status | Evidence / Command |
|---|---|---|---|---|---|---|
| **BE-01** | Auth & CSRF | Unauthenticated requests to `/api/monitors`, `/api/dashboard/*`; mutating requests without `X-Requested-With` | `401 Unauthorized` for unauth; `403` for CSRF | `401` and `403` returned | **PASS** | `npm --workspace=server test` (`authAndMonitors.test.js`) |
| **BE-02** | Auth & Lockout | Login, `/me`, 5 failed logins (`423 Locked`), concurrent 8-request lockout race, password change revoking other sessions, logout | Account locks at 5 failures without lost increments; sessions revoked | All assertions passed | **PASS** | `npm --workspace=server test` (`authAndMonitors.test.js`, `regressions.test.js`) |
| **BE-03** | Monitor CRUD & Concurrency | Create (`201`), duplicate (`409`), `If-Match` (`412`), pause idempotency, soft-delete + recreate, cross-owner/malformed ID (`404`) | Strict validation, `ETag`/`If-Match` enforced, uniform `404` | All assertions passed | **PASS** | `npm --workspace=server test` (`authAndMonitors.test.js`) |
| **BE-04** | Security & SSRF | Private/loopback/metadata/NAT64 IPs, non-canonical IPv4, DNS rebinding, redirect SSRF, proxy env isolation | All non-public targets rejected before socket connect | Blocked cleanly | **PASS** | `npm --workspace=server test` (`securityAndSsrf.test.js`) |
| **BE-05** | Scheduler, Executor & Analytics | Fixed-slot scheduling, 300-monitor reconciliation, `PingLog` dedupe, 3-fail `down`, 12k-log streaming incidents | Exact uptime (`70%`, `null`), no N+1 queries, accurate incidents | All assertions passed | **PASS** | `npm --workspace=server test` (`engineAndAnalytics.test.js`) |
| **BE-06** | Reliability & Socket.IO | MongoDB outage (`503` + recovery), 100-client Socket.IO reconnect storm, shutdown abort without false `PingLog`s | Graceful `503`, `0` leaked sockets, clean recovery | All assertions passed | **PASS** | `npm --workspace=server test` (`reliability.test.js`) |
| **BE-07** | Config & DB Bootstrap | Env validation fail-fast, `$jsonSchema` strictness, index `explain()`, secret redaction in logs | Invalid env rejected; indexes used; secrets redacted | All assertions passed | **PASS** | `npm --workspace=server test` (`configAndDb.test.js`) |
| **BE-08** | HTTP Analytics & Bug Fixes | `/stats`, `/incidents`, `/fleet-uptime`, `/summary`, `/activity`, strict ISO-8601 rejection, custom window incident `endedAt`, `>1000` deleted logs filter, `setMonitorActive` race, target-change failure reset, `413` payload limit, executor queue tombstone cleanup | All HTTP endpoints return expected JSON/status; bug fixes verified | 5/5 new tests passed | **PASS** | `npm --workspace=server test` (`assessmentCoverage.test.js`) |

### Automated Frontend Tests (`client/src/tests/`)

| ID | Feature | Test Scenario | Expected Result | Actual Result | Status | Evidence / Command |
|---|---|---|---|---|---|---|
| **FE-01** | Auth & Routing | Unauthenticated redirect to `/login`, login submission, dashboard render | Redirects to `/login`, signs in, renders dashboard | Passed | **PASS** | `npm --workspace=client test` (`App.test.jsx`) |
| **FE-02** | Monitor Creation & Conflict | Add Endpoint modal submit (`monitorApi.create`), `412` conflict handling on edit | Creates monitor; displays `412` conflict alert | Passed | **PASS** | `npm --workspace=client test` (`App.test.jsx`) |
| **FE-03** | Real-Time & Pagination | 20-event `monitor:status` burst coalescing, `pingLogId` dedupe, reconnect refresh, `>100` pagination | Coalesces invalidations, deduplicates events, paginates | Passed | **PASS** | `npm --workspace=client test` (`App.test.jsx`) |
| **FE-04** | WebGL & ErrorBoundary | `FacetShardCanvas` stability on typing, `webglcontextlost`/`restored`, `ErrorBoundary` secret redaction & recovery | Zero WebGL re-inits on typing; stack details redacted | Passed | **PASS** | `npm --workspace=client test` (`regressions.test.jsx`) |
| **FE-05** | Services, History & Analytics Fixes | `apiRequest` abort vs timeout, `useMonitorLogs` without `monitorId`, `MonitoringHistoryPage` invalidation & pagination error, `AnalyticsPage` zero-log empty state, `SettingsPage`/`StatusPagesPage`/`NotFoundPage` | Abort throws `isAborted: true`; history refreshes & shows error; analytics does not show fleet fallback | 4/4 new tests passed | **PASS** | `npm --workspace=client test` (`assessmentCoverage.test.jsx`) |

---

## 5. Untested / Out-of-Scope Areas (Clearly Distinguished)

- **Not Executed in This Session (Manual / External Infrastructure):**
  - Live Render staging deployment (`https://pulsewatch-staging.onrender.com/`) — public unauthenticated endpoints (`/`, `/health`, `/health/live`, `/api/auth/me`) responded (`200` / `401`) on `2026-12-13`, but authenticated end-to-end staging flows, live MongoDB Atlas access, and the deployed commit SHA (`DEPLOYED_COMMIT_UNVERIFIED`) remain unverified because staging credentials were unavailable.
  - Real-browser GPU WebGL rendering & hardware `webglcontextlost` events (client tests run in `jsdom` with a mocked Three.js harness).
  - Long-running soak test (`npm --workspace=server run reliability:soak`) — not re-run in this session (documented in `RELIABILITY_TEST_REPORT.md`).
- **Remaining Automated Coverage Gaps:**
  - `server/src/index.js` `startServer({ listen: true })` SIGINT/SIGTERM process-level signal test with live Socket.IO clients (shutdown ordering was fixed by code inspection and unit-level verification).
  - `client/src/pages/IncidentsPage.jsx` and `client/src/pages/MonitorFormPage.jsx` create-mode / 409 conflict UI paths.
