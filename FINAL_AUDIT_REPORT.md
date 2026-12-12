# PulseWatch — Final Production Readiness Audit Report

**Audit Date:** 2026-12-11  
**Auditor Role:** Principal Software Engineer, QA Architect, and Application Security Engineer  
**Reference Specifications:** `IMPLEMENTATION_BLUEPRINT.md`, `docs/decisions.md`, `docs/deployment.md`, `QUALITY_AUDIT.md`, `BACKEND_MONITORING_ASSESSMENT.md`

---

## 1. Overall Completion Status

PulseWatch's full-stack implementation (Node.js/Express REST API, MongoDB/Mongoose persistence with `$jsonSchema` backstops, fixed-slot scheduler & bounded executor, SSRF-hardened HTTP checker, Socket.IO real-time server, and React + Facet smoked-glass UI/UX) is **functionally complete for local and single-instance staging execution**.

During this final audit:
- **4 backend defects** were identified and fixed (`::ffff:0:0:0/96` IPv4-translated SSRF range coverage, IP literal redaction in `sanitizeErrorMessage`, browser cookie renewal on sliding session refresh, `NODE_ENV` vs `sourceEnv.NODE_ENV` validation in `loadConfig`, and configurable `TRUST_PROXY` support for reverse-proxy rate limiting).
- **9 frontend UI/UX & accessibility defects** were identified via code inspection and live Chromium verification and fixed (`320px` mobile horizontal overflow on `/login` and `/`, Notification Center popover clipping at `320px`, narrow-desktop `~847px` header/KPI card overflow, Global Endpoint Search keyboard navigation, `EndpointFormModal` stale state/error reset, empty KPI icon boxes on `/monitors/:id`, `/activity` heading duplication, and `NotFoundPage` `<h1>` heading hierarchy).
- **6 new test cases** (4 backend, 2 frontend) were added to close genuine coverage gaps.
- **All post-fix automated checks** (`npm run lint`, `npm --workspace=server test` [20/20], `npm --workspace=client test` [9/9], `npm run build`) and **live browser E2E re-verification** on the compiled production bundle (`http://localhost:5055`) passed with zero console errors.

However, **production launch gates** defined in `IMPLEMENTATION_BLUEPRINT.md` §6.7, §9, §11 (Phases 8–9), and §13—including production dependency remediation (`npm audit --omit=dev`), Helmet CSP enablement, host egress firewall verification, MongoDB Atlas tier sizing & backup/restore drills, TLS/WSS reverse-proxy smoke verification, and load/soak testing—remain **unverified in a target staging/production environment**.

---

## 2. Architecture Verification

### 2.1 Alignment with `IMPLEMENTATION_BLUEPRINT.md` and `docs/decisions.md`

| Decision / Contract | Blueprint Specification | Implementation Verification | Status |
|---|---|---|---|
| **D1 — Auth & Tenancy** | Seeded single admin; `ownerId` required on `Monitor` and `PingLog`; owner-scoped queries and Socket.IO rooms; no public signup | Verified in `server/src/scripts/seedAdmin.js`, `Monitor.js`, `PingLog.js`, `monitorService.js`, `analyticsService.js`, `socketServer.js`, `authRoutes.js` | **Intact** |
| **D2 — Retention** | 35-day `PingLog` TTL (`3024000s`); max 30d analytics query window | Verified `P2_checkedAt_ttl` (`expireAfterSeconds: 3024000`) in `PingLog.js` and `MAX_ANALYTICS_WINDOW_DAYS = 30` in `constants.js` / `analyticsService.js` | **Intact** |
| **D3 — Soft-Delete** | `deletedAt` timestamp distinct from `isActive`; `DELETE /api/monitors/:id` returns `200` with `deletedAt`; reads exclude `deletedAt != null`; logs retained | Verified in `Monitor.js`, `monitorService.js` (`deleteMonitor`), `analyticsService.js` | **Intact** |
| **D4 — Duplicate Identity** | Unique partial index `M4` on `(ownerId, url, method)` where `deletedAt: null`; `409` on duplicate | Verified `M4_owner_url_method_unique` in `Monitor.js` and `409` handling in `monitorService.js` | **Intact** |
| **D5 — HTTP Methods** | `GET` and `HEAD` execution enabled in MVP; schema retains all 6 methods behind `ENABLED_EXECUTION_METHODS` gate | Verified `ENABLED_EXECUTION_METHODS = ['GET', 'HEAD']` in `constants.js` and `monitorValidator.js` | **Intact** |
| **D6 / G-6 — Single Scheduler** | Single scheduler-enabled process (`SCHEDULER_ENABLED`), deterministic `checkId`, graceful shutdown drain | Verified `checkId.js` SHA-256 recipe (`monitorId\|configVersion\|slotKey`), `P3_checkId_unique`, `scheduler.js`, `index.js` `SIGTERM`/`SIGINT` drain | **Intact** |
| **G-1 / G-2 / G-3 — Analytics & Incidents** | Separate `/api/dashboard/fleet-uptime` (check-weighted), `/api/activity` on `P4`, backend-derived `/api/monitors/:id/incidents` | Verified in `dashboardRoutes.js`, `monitorRoutes.js`, `analyticsService.js` | **Intact** |
| **G-5 — Edit Concurrency** | `configVersion` integer + `If-Match` header on `PUT /api/monitors/:id`; mismatch returns `412` | Verified in `monitorRoutes.js`, `monitorValidator.js`, `monitorService.js` | **Intact** |
| **§4.6 — 3-Layer Validation** | Zod + operator-key check, Mongoose schema (`strict: 'throw'`), MongoDB `$jsonSchema` (`validationLevel: 'strict'`, `validationAction: 'error'`) | Verified in `validation.js`, `monitorValidator.js`, `jsonSchemas.js`, `bootstrap.js` | **Intact** |
| **§7 — API Contracts & Envelopes** | Frozen paths (no `/v1`, no manual check endpoint, no registration), `{data, nextCursor, hasNextPage}` pagination, uniform `404` for malformed/missing/cross-owner IDs | Verified across `app.js`, `authRoutes.js`, `monitorRoutes.js`, `dashboardRoutes.js`, `errorHandler.js` | **Intact** |

### 2.2 Architectural Deviations & Observations

1. **Facet UI/UX Additional Pages Built Strictly Over Frozen Endpoints (Approved Reconciliation):**  
   In addition to the core Blueprint §8.1 routes (`/login`, `/`, `/monitors`, `/monitors/new`, `/monitors/:id`, `/monitors/:id/edit`, `/settings`, `*`), the Facet upgrade adds `/analytics`, `/history`, `/status-pages`, `/incidents`, `/alerts`, `/activity`, `/reports`, and `/profile`. All added views consume only the frozen Blueprint §7 REST endpoints and Socket.IO stream without modifying backend API contracts or database schemas (consistent with `docs/decisions.md` §2).
2. **Client-Side Endpoint Search:**  
   Blueprint §11 Phase 7 noted "no search box (deferred contract)" due to the absence of a backend `?search=` query contract. The Facet UI implements client-side filtering over the loaded monitor list (`limit: 100`) in `OverviewPage`, `MonitorsPage`, and `ApplicationHeader` (`Jump to endpoint...`), labeled honestly on `MonitorsPage` as `"Search Loaded Endpoints"` without adding unapproved backend query endpoints. Note: owners with `> 100` monitors will only see the first `100` monitors in Dashboard/Overview/Header search (`MonitorsPage` paginates via `limit=50` + cursor).
3. **`HEAD` Redirect Handling (`server/src/security/safeHttpClient.js`):**  
   Blueprint §6.4 states a parenthetical default for `HEAD` on `301/302/303` ("treat as final response" unless rewrite to `GET` is implemented). `safeHttpClient.js` follows `301/302/303/307/308` while preserving the configured `method` (`HEAD` stays `HEAD`), remaining strictly non-mutating while supporting redirected `HEAD` targets.
4. **Runtime CDN Import for Three.js & Google Fonts (`FacetShardCanvas.jsx`, `client/index.html`):**  
   Instead of bundling `three` in `client/package.json`, `FacetShardCanvas.jsx` imports `https://cdn.jsdelivr.net/npm/three@0.169.0/build/three.module.js` dynamically at runtime (falling back to CSS radial gradients on network/WebGL failure or `prefers-reduced-motion: reduce`), and `client/index.html` loads `Inter` and `JetBrains Mono` from Google Fonts. This affects offline/airgapped rendering and strict CSP configuration (see §4).
5. **Helmet CSP Disabled (`server/src/middleware/security.js`):**  
   `createHelmetMiddleware()` sets `contentSecurityPolicy: false` instead of Blueprint §6.6's recommended restrictive CSP aligned to API/WSS origins.

---

## 3. Functional Verification

### 3.1 Verified Locally via Automated Integration Tests & Live Browser + Production Demo Server (`http://localhost:5055`)

- **Authentication & Session Lifecycle:**
  - Unauthenticated requests to `/api/*` return `401` and unauthenticated `/` redirects to `/login`.
  - Admin login (`POST /api/auth/login`) issues `HttpOnly`, `SameSite=Lax` cookie (`Secure` when `NODE_ENV=production`) and connects Socket.IO.
  - 5 failed logins trigger `423 Locked` with `Retry-After`; `seed:admin --reset-password` resets lock state.
  - `POST /api/auth/change-password` verifies current password, updates bcrypt(12) hash, revokes other DB sessions, and disconnects other Socket.IO sessions.
  - `POST /api/auth/logout` destroys DB session, disconnects active Socket.IO client (`server namespace disconnect`), clears cookie, and redirects to `/login`.
- **Monitor CRUD & Concurrency:**
  - `POST /api/monitors` applies defaults (`GET`, `60s`, `10000ms`, `200`, `isActive: true`), enforces cross-field validation (`timeout < interval * 1000`), enforces `MAX_MONITORS_PER_OWNER`, rejects `$`/dotted operator keys and unknown fields, and rejects duplicate `(ownerId, url, method)` with `409`.
  - `PUT /api/monitors/:id` enforces `If-Match` `configVersion` (`412` on stale version) and increments `configVersion`.
  - `PATCH /api/monitors/:id/active` idempotently pauses/resumes monitoring without altering stored history; status badge accurately displays `Paused` when `isActive === false`.
  - `DELETE /api/monitors/:id` soft-deletes (`200` with `deletedAt`), conceals from subsequent reads (`404`), allows recreation of same `(url, method)`, and retains `PingLog` history.
- **Scheduler, Executor & Real HTTP Endpoint Checks:**
  - Live production-mode demo server (`NODE_ENV=production`, `PORT=5055`) executed real scheduled outbound HTTPS checks with fixed-slot lateness `0–15 ms` against `https://jsonplaceholder.typicode.com/posts/1` (`200` success), `https://api.github.com/zen` (`200` success), `https://httpbin.org/status/503` (`503` `status_mismatch` failure), and a browser-created monitor targeting `https://httpbin.org/status/200` (`200` success).
  - Bounded concurrency (`EXECUTOR_MAX_CONCURRENT`, `EXECUTOR_QUEUE_MAX`), single-flight coalescing, stale drop accounting, and `SIGTERM` graceful drain verified via unit/integration suites.
- **Failure Detection, Recovery & Incident Derivation:**
  - Persistence pipeline (`persistenceWriter.js`) verified for `N=3` consecutive failures → `down`, `M=1` success → `up`, idempotent `checkId` `P3` deduplication without double-counting, transient DB retry (up to 3 attempts), and `reconcileWithDatabase()` cache drift repair.
  - Backend-derived incidents (`GET /api/monitors/:id/incidents`) verified for consecutive failure runs, `ongoing` flag, `truncatedAtStart` flag, and duration calculation.
- **Analytics, History, Pagination & Exports:**
  - `GET /api/dashboard/summary`, `GET /api/dashboard/fleet-uptime`, `GET /api/monitors/:id/stats` (`7/3` fixture → `70%`, zero checks → `null`), `GET /api/monitors/:id/logs`, and `GET /api/activity` verified for accuracy and index-backed `(checkedAt, _id)` keyset cursor pagination (`explain()` confirms `P1_monitor_checked_id_desc` and `P4_owner_checked_id_desc`).
  - Browser verification confirmed CSV (`pulsewatch-report-7d.csv`) and JSON (`pulsewatch-report-7d.json`) downloads on `/reports`, plus chart `"View as table"` toggle on `/`.
- **Socket.IO Real-Time Telemetry & Polling Fallback:**
  - Verified live `monitor:status` events emitted strictly post-persistence to owner room `owner:<ownerId>`, cross-owner room isolation, client `pingLogId` deduplication, and toggling live updates off/on in `/settings` (transitioning between `live` and 30s REST polling fallback).

---

## 4. Security Findings

| ID | Severity | Finding & Details | Disposition |
|---|---|---|---|
| **SEC-01** | **High** | **Transitive Production Dependency Advisories (`npm audit --omit=dev`):** `mongoose@8.9.5` pulls `mongodb` driver versions affected by 2 critical / 1 high advisories (`GHSA-qmhq-mh7j-xr7c`, `GHSA-77w5-j825-v4qm`, `GHSA-c5cf-gf4q-92vj`), and `zod@^3.24.1` has 1 high advisory (`GHSA-mrhx-c7xc-m3w5`). Fixes reported by `npm audit` require major upgrades (`mongoose@9`, `zod@4`). | **Open (Production Blocker — review & upgrade/mitigate before prod)** |
| **SEC-02** | **Medium** | **Content Security Policy Disabled (`server/src/middleware/security.js`):** `createHelmetMiddleware()` sets `contentSecurityPolicy: false`. Additionally, `FacetShardCanvas.jsx` imports Three.js at runtime from `https://cdn.jsdelivr.net/npm/three@0.169.0/build/three.module.js` without SRI, and `client/index.html` loads Google Fonts externally. | **Open (Hardening item — bundle `three` & enable restrictive CSP)** |
| **SEC-03** | **Medium** | **IPv4-Translated IPv6 Range (`::ffff:0:0:0/96`) Missing from SSRF Policy (`server/src/security/ipPolicy.js`):** Verified with `ipaddr.js` that `::ffff:0:127.0.0.1` has `isIPv4MappedAddress() === false` and previously bypassed `BLOCKED_IPV6_CIDRS`. | **Fixed & Tested** |
| **SEC-04** | **Medium** | **Missing Reverse-Proxy `trust proxy` Configuration (`server/src/app.js`, `env.js`):** `docs/deployment.md` instructs placing Express behind a reverse proxy forwarding `X-Forwarded-*`, which triggered `express-rate-limit` `ERR_ERL_UNEXPECTED_X_FORWARDED_FOR` and caused all clients to share `127.0.0.1` rate-limit buckets. Added configurable `TRUST_PROXY` env setting (default `false`). | **Fixed & Tested** |
| **SEC-05** | **Medium** | **Error Message IP Redaction Incomplete & `NODE_ENV` Validation Bug (`safeHttpClient.js`, `env.js`):** `sanitizeErrorMessage` did not strip IPv4/IPv6 literals as documented, and `envSchema` checked `process.env.NODE_ENV` instead of `sourceEnv.NODE_ENV` for the 32-char `SESSION_SECRET` check. | **Fixed & Tested** |
| **SEC-06** | **Low** | **Sliding Session Cookie Not Refreshed on Browser (`middleware/auth.js`, `authService.js`):** DB `Session.expiresAt` renewed after >25% TTL elapsed, but browser cookie `Expires` remained pinned to initial login time. Fixed so `requireAuth` re-issues the cookie on renewal. | **Fixed & Tested** |
| **SEC-07** | **Low** | **CSV Formula Injection Consideration (`ReportsPage.jsx`):** CSV export quotes fields (`"..."`), but does not neutralize leading `=`, `+`, `-`, `@` characters in monitor names when opened in Excel/Sheets (low risk in single-admin MVP; sanitize if multi-user/untrusted monitor names are introduced). | **Known Limitation** |
| **SEC-08** | **Info** | **No Active Socket Expiry Timer / Egress Firewall Unverified:** Socket.IO drops connections on handshake expiry and explicit logout/password change, though an already-open socket is not actively timed out upon TTL expiration without activity/disconnect. Host-level outbound firewall blocking private/metadata CIDRs (`169.254.169.254`, RFC1918, `fd00:ec2::254`) cannot be verified in local dev. | **Deployment Prerequisite** |

Verified strong controls intact:
- **CSRF:** Double defense (`SameSite=Lax` cookie + `Origin` allowlist + `Sec-Fetch-Site !== 'cross-site'` + `X-Requested-With: PulseWatch`).
- **SSRF Core:** Canonical WHATWG parsing, non-canonical IPv4 (octal/hex/int/shortened) & trailing-dot & userinfo/backslash rejection, pre-connect all-record DNS validation, `pinnedLookup` IP pinning + SNI/TLS verification, redirect hop revalidation (≤5 hops), ambient proxy bypass prevention (`agent: false`), and 1 MiB streaming body cap.
- **Owner Isolation & XSS:** Uniform `404` for malformed/missing/cross-owner IDs; ESLint rule banning `dangerouslySetInnerHTML`; `isSafeHttpUrl` guard on rendered monitor links; structured logger redacting sensitive keys.

---

## 5. UI/UX Findings

### 5.1 Defects Found and Fixed During Audit

| # | Area / Route | Defect Observed | Fix Applied & Verified |
|---|---|---|---|
| **UI-01** | `/` (320×640 mobile) | `279.2px` horizontal page overflow + header breadcrumb collided with `Live` / Refresh button (`1fr 1fr` grid track in `.pw-two-col` expanded to table width) | Changed `.pw-two-col` to `minmax(0, 1fr) minmax(0, 1fr)`, added `min-width: 0` on `.pw-card`/`.pw-kpi-card`, and truncated/compact-styled mobile breadcrumb -> **`0px` overflow verified in Chromium** |
| **UI-02** | `/login` (320×640 mobile) | `10px` horizontal overflow (`314.8px` vs `304.8px`) | Updated `.pw-login-shell` mobile grid to `minmax(0, 1fr)`, added `min-width: 0`, and scaled hero H1 to `26px` on `<480px` -> **`0px` overflow verified in Chromium** |
| **UI-03** | Header Notification Popover (320×640) | Right-aligned `.pw-popover` clipped off left edge (`x = -28px`) | Positioned `.pw-popover` fixed full-width (`left: 12px; right: 12px`) on `<768px`, plus added `Escape` key and outside-click dismissal -> **Verified cleanly framed & Escape-closable** |
| **UI-04** | Narrow Desktop (`~847px`) | Header search input overlapped breadcrumb; `Overall Uptime` `24h/7d/30d` buttons overflowed card border | Hid global search below `1024px`, made search width fluid (`clamp(140px, 18vw, 240px)`), and added `flex-wrap: wrap` to `.pw-kpi-top` -> **Verified zero overlap at `847×800` & `1440×900`** |
| **UI-05** | Header Global Search | `<button role="option">` only used `onMouseDown` while `onBlur` closed dropdown after `160ms`; keyboard `Tab + Enter` and `ArrowDown + Enter` failed to navigate | Added `role="combobox"` keyboard navigation (`ArrowDown`/`ArrowUp`/`Enter`/`Escape`), `onClick` selection, and `relatedTarget`-aware blur -> **Verified `ArrowDown + Enter` navigates to detail page** |
| **UI-06** | `EndpointFormModal` | Reopening `+ Add Endpoint` retained unsaved input; reopening `Quick Edit` retained previous `"Could not save monitor"` error alert | Added `resetForm` in `useMonitorForm` and reset `formError`, `conflictStale`, and form values when `open` or `monitor` changes -> **Verified clean reset on reopen** |
| **UI-07** | `/monitors/:id` & `/analytics` | `MetricCard` rendered empty `.pw-kpi-icon` squares when `icon` prop was omitted | Conditionally rendered `.pw-kpi-icon` only when `icon` is truthy -> **Verified 0 empty icon containers** |
| **UI-08** | `/activity` | Rendered identical `"Monitoring History"` title as `/history` | Parameterized `MonitoringHistoryPage` `title`/`subtitle` and passed `"Activity Logs"` from `ActivityLogsPage` -> **Verified distinct `<h1>`** |
| **UI-09** | `/does-not-exist` | Rendered `"Page Not Found"` as `<h2>` with no `<h1>` | Added `<PageHeader title="Page Not Found" ... />` (`<h1>`) -> **Verified `<h1>` hierarchy** |

### 5.2 Three.js, Accessibility, and Visual Observations

- **Three.js Resource Cleanup (`FacetShardCanvas.jsx`):** Verified in code (`cancelled = true`, `cancelAnimationFrame`, `removeEventListener` for `pointermove`/`resize`, `geometry.dispose()`, `material.dispose()`, `renderer.dispose()`, `renderer.domElement?.remove()`) and confirmed in live browser that navigating from `/login` to `/` leaves `0` `<canvas>` elements and `0` `.pw-facet-canvas-layer` nodes in DOM.
- **Reduced Motion:** `FacetShardCanvas.jsx` checks `window.matchMedia('(prefers-reduced-motion: reduce)')` to render a static gradient fallback, and `global.css` sets `0.01ms` animation/transition durations under `@media (prefers-reduced-motion: reduce)`. *(Note: Playwright `page.emulateMedia()` was unsupported in the browser verification harness, so reduced-motion rendering was verified by code inspection rather than live media-query override.)*
- **Every Page Verified:** `/login`, `/`, `/analytics`, `/monitors`, `/monitors/:id`, `/monitors/:id/edit`, `/history`, `/status-pages`, `/incidents`, `/alerts`, `/activity`, `/reports`, `/settings`, `/profile`, and `*` (404) all rendered cleanly with loading, empty, error+retry, and non-color-only status indicators (`●`, `▲`, `❚❚`, `○`).

---

## 6. Test Results

All automated checks below were executed **after the final code edits** and observed to pass completely without skipped assertions:

| Command | Scope | Result | Observed Details |
|---|---|---|---|
| `npm run lint` | Server (`eslint src tests`) + Client (`eslint src`) | **PASS (Exit 0)** | Zero ESLint errors or warnings (includes `dangerouslySetInnerHTML` ban) |
| `npm --workspace=server test` | Vitest (`mongodb-memory-server`) | **PASS (Exit 0)** | **4 files, 20 tests passed** (`engineAndAnalytics`: 5, `authAndMonitors`: 5, `securityAndSsrf`: 6, `configAndDb`: 4) in 29.22s |
| `npm --workspace=client test` | Vitest + Testing Library (`jsdom`) | **PASS (Exit 0)** | **1 file, 9 tests passed** (`App.test.jsx`) in 9.27s *(Recharts warns about 0×0 container in jsdom; all assertions pass)* |
| `npm run build` | Vite production bundle (`client/dist`) | **PASS (Exit 0)** | 602 modules transformed in 4.44s (`dist/index.html` 0.74 kB, CSS 18.97 kB, JS 826.67 kB) |
| Live Browser E2E (`http://localhost:5055`) | Rebuilt `client/dist` served by `server/src/scripts/startDemo.js` (`NODE_ENV=production`) in Chromium | **PASS** | All 15 routes, real outbound HTTP checks, Socket.IO `Live` updates, Monitor CRUD/Pause/Resume/Delete, CSV/JSON exports, `320×640`/`847×800`/`1440×900` layouts, keyboard search, modal resets, and Three.js unmount verified with `0` console errors |
| `npm audit --omit=dev` | Production dependency vulnerability scan | **NON-ZERO (Exit 1)** | **3 advisories** (`mongodb` via `mongoose@8.9.5`: 2 critical, 1 high; `zod@3.24.1`: 1 high) |

---

## 7. Production Blockers

The following items **block claiming Production Ready** until resolved and evidenced:

1. **Production Dependency Vulnerabilities (`SEC-01`):** Resolve or mitigate the `mongodb` driver advisories (`mongoose@^8.9.5`) and `zod@^3.24.1` advisory flagged by `npm audit --omit=dev`.
2. **Content Security Policy & External CDN Assets (`SEC-02`):** Enable a restrictive CSP in `server/src/middleware/security.js` (per Blueprint §6.6) and decide whether to bundle `three` and fonts locally in `client/` so the app operates without external CDN runtime dependencies (`cdn.jsdelivr.net`, `fonts.googleapis.com`).
3. **MongoDB Atlas Production Tier & Backup/Restore Proof (D8 / Phase 8 & 9):** Production `MONGODB_URI` (replica set tier sized for G-4 ≤500 monitors), Point-In-Time Recovery (PITR), and a timed restore-to-scratch verification drill have not been executed.
4. **Host Egress Firewall Verification (Blueprint §6.7 / P1-09):** Staging/production VPC or host firewall rules denying outbound RFC1918, loopback, link-local (`169.254.0.0/16`), and cloud metadata (`169.254.169.254`, `fd00:ec2::254`) have not been tested from the deployment host.
5. **Phase 8 Soak, Failover & Reconnect Storm Gates (`QUALITY_AUDIT.md` T-02, T-04, T-05, T-08):** 30-minute envelope soak test, MongoDB step-down/outage duration drill, and 100-client Socket.IO reconnect storm test have not been executed.
6. **Live TLS/WSS Reverse Proxy & Single-Instance Cutover Verification (G-6):** End-to-end verification over `https://` + `wss://` behind the production reverse proxy (with `TRUST_PROXY` set and `Secure` cookies verified over HTTPS) and single-scheduler stop/drain/start cutover rehearsal remain deployment-only checks.

---

## 8. Known Limitations

1. **Single-Scheduler Process Ceiling (D6 / G-6):** Horizontal scaling across multiple scheduler instances is not supported in MVP (`SCHEDULER_ENABLED=true` must run on exactly one process with non-overlapping deploy cutovers).
2. **In-Memory Executor Drop Counter:** `droppedChecksApprox` in `GET /api/monitors/:id/stats` (`executor.js`) is stored in process memory and resets on server restart.
3. **100-Monitor Cap on Client Dashboards / Exports:** `OverviewPage`, `AnalyticsPage`, `IncidentsPage`, `AlertsPage`, `StatusPagesPage`, `ReportsPage`, and `ApplicationHeader` fetch `limit=100` monitors (while `MAX_MONITORS_PER_OWNER` defaults to `500`). Owners exceeding 100 monitors must use `/monitors` pagination (which currently provides `"Next page"` forward cursor navigation; browser Back returns to prior cursors).
4. **Count-Based Failure Policy (Blueprint §5.3):** `N=3` consecutive failures → `down` is time-blind across long intervals (e.g., 1h interval takes ~2h+ to declare `down`).
5. **Analytics & Incident Semantics (Blueprint §7.4):**
   - Raw `PingLog` history expires at 35 days; maximum query window is 30 days (historical rollups D7 and percentile latencies D9 deferred).
   - Fleet uptime excludes currently paused monitors' historical logs within the window.
   - Incident derivation merges adjacent failures across pause/downtime gaps within the window.
6. **In-App Scope Boundaries (D1 / MVP):** No public registration, no email/Slack/webhook alert delivery, no unauthenticated public status pages, no `POST/PUT/PATCH/DELETE` probe execution (D5), and no manual `"check now"` trigger endpoint.
7. **Bundle Chunk Size Warning:** `vite build` produces a single main JS bundle of `826.67 kB` (minified; `236.36 kB` gzipped) due to `recharts`, `react-router-dom`, and `@tanstack/react-query` in one chunk (functional, but lazy route code-splitting would improve initial load).

---

## 9. Deployment Readiness

### Local vs. Deployment-Only Verification Boundary

- **Verified Locally:**
  - `server/src/config/env.js` fail-fast validation (`MONGODB_URI`, `SESSION_SECRET` ≥32 chars in `production`, `CLIENT_ORIGIN` non-wildcard allowlist, `TRUST_PROXY` parsing).
  - Production static SPA serving (`client/dist` served from Express when `NODE_ENV=production`) on `http://localhost:5055`.
  - Readiness (`GET /health` → `200 ready` / `503` when DB down) and liveness (`GET /health/live` → `200 alive`).
  - Admin & collection/index/$jsonSchema bootstrap (`seedAdmin.js` + `bootstrap.js`) verified against `mongodb-memory-server`.
- **Deployment-Only (Not Verified in Live Cloud/Staging Environment):**
  - TLS termination (`https://` & `wss://`) at Nginx/Caddy/ALB/Cloud Run with forwarded `X-Forwarded-*` headers and `TRUST_PROXY` enabled.
  - External MongoDB Atlas authentication, TLS connection, pool sizing, PITR backups, and restore drill.
  - Host egress firewall deny-private verification (`169.254.169.254`, `10.0.0.0/8`, `172.16.0.0/12`, `192.168.0.0/16`, `fc00::/7`).
  - Process manager / orchestrator `SIGTERM` drain alignment (`SHUTDOWN_GRACE_MS=10000`) and single-scheduler cutover (G-6).

### Missing Prerequisites for Production Deployment
- Provision strong production secrets (`MONGODB_URI`, 32+ char `SESSION_SECRET`, `ADMIN_EMAIL`/`ADMIN_PASSWORD` for initial seed).
- Set exact `CLIENT_ORIGIN` matching the deployed `https://` origin and set `TRUST_PROXY` appropriately (e.g. `1` behind a single reverse proxy).
- Address `SEC-01` (`npm audit --omit=dev` advisories) and `SEC-02` (CSP policy / bundled Three.js).
- Execute Phase 8/9 staging evidence pack (`docs/deployment.md` checklist + `IMPLEMENTATION_BLUEPRINT.md` §6.7 & §11).

---

## 10. Final Recommendation

1. **Immediate Action Before Staging/Production Cutover:**
   - Evaluate and upgrade `mongoose` and `zod` (with full regression re-test) to clear the 3 production `npm audit --omit=dev` advisories (`SEC-01`).
   - Bundle `three` in `client/package.json` (or self-host static assets) and enable a restrictive Helmet Content Security Policy aligned with API/WSS origins (`SEC-02`).
2. **Staging Verification Pack:**
   - Deploy single-instance staging behind a TLS-terminating reverse proxy (`NODE_ENV=production`, `TRUST_PROXY=1`), verify `Secure` cookies and `WSS`, run the host egress firewall probe against private/metadata IPs, execute a 30-minute soak test at target monitor count, and run a timed MongoDB Atlas backup/restore drill.

---

## Explicit Final Classification

- **Development Complete:** **YES**  
  *Evidence:* All MVP and Facet UI/UX modules match `IMPLEMENTATION_BLUEPRINT.md` and `docs/decisions.md`. Post-fix runs of `npm run lint` (0 errors), `npm --workspace=server test` (4/4 files, 20/20 tests), `npm --workspace=client test` (1/1 file, 9/9 tests), `npm run build` (`vite build`), and live Chromium browser E2E verification on `http://localhost:5055` (`NODE_ENV=production` serving `client/dist` with real HTTP probes and Socket.IO) all passed.

- **Deployment Ready:** **CONDITIONAL (Ready for Staging Deployment; Not Unconditionally Ready for Public Production)**  
  *Evidence:* Production build (`client/dist`), static serving (`server/src/app.js`), health endpoints (`/health`, `/health/live`), fail-fast env validation, reverse-proxy `TRUST_PROXY` support, DB bootstrap/seed CLI, graceful `SIGTERM` drain, and `docs/deployment.md` runbook are complete and locally verified. However, `npm audit --omit=dev` flags 3 production advisories (`mongodb` via `mongoose@8.9.5`, `zod@3.24.1`), Helmet CSP is currently disabled (`contentSecurityPolicy: false`), and `FacetShardCanvas.jsx` relies on an external CDN (`cdn.jsdelivr.net`) at runtime.

- **Production Ready:** **NO**  
  *Evidence:* Per `IMPLEMENTATION_BLUEPRINT.md` §6.7, §9, §11 (Phases 8–9), and §13, production readiness requires executed evidence that does not exist yet in this workspace: (1) zero unresolved critical/high production dependency advisories, (2) enabled restrictive CSP, (3) live MongoDB Atlas tier sizing + PITR backup/restore drill (D8/G-4), (4) verified host egress firewall blocking private/metadata networks from the deployed host (P1-09), (5) live TLS/WSS reverse-proxy validation, and (6) Phase 8 soak/chaos/reconnect-storm evidence pack (T-02, T-04, T-05, T-08).
