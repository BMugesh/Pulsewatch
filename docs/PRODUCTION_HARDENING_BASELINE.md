# PulseWatch — Production Hardening Baseline (Wave 0)

**Date:** 2026-12-12  
**Repository Baseline Commit:** `4ad7db1331f398412bd2907cb031d8904f1fdaf4` (`4ad7db1 Render build log fixed`)  
**Branch:** `main`  
**Working Tree Status at Inspection:** Tracked files clean (`0` modified/deleted tracked files); one untracked file present (`PRODUCTION_READINESS_AUDIT.md`, preserved intact).

---

## 1. Repository & Architecture Overview

PulseWatch is an API endpoint monitoring platform implemented as an npm workspaces monorepo (`server` + `client`):

- **Backend (`@pulsewatch/server`, ESM Node.js `>=22.0.0`, Render `NODE_VERSION: 24.12.0`):**
  - Express HTTP API (`server/src/app.js`), HTTP server + Socket.IO server (`server/src/realtime/socketServer.js`).
  - MongoDB Atlas / Mongoose 9 (`server/src/db/connection.js`, `bootstrap.js`, `jsonSchemas.js`, models: `User`, `Session`, `Monitor`, `PingLog`).
  - Single-instance fixed-slot in-process scheduler (`server/src/engine/scheduler.js`), bounded executor (`server/src/engine/executor.js`), deterministic SHA-256 `checkId` (`server/src/engine/checkId.js`), and idempotent persistence writer (`server/src/engine/persistenceWriter.js`).
  - SSRF-resistant HTTP/HTTPS client (`server/src/security/urlValidator.js`, `ipPolicy.js`, `safeHttpClient.js`).
- **Frontend (`@pulsewatch/client`, React 18 + Vite 6):**
  - React Router v7 (`client/src/app/routes.jsx`), TanStack React Query v5 (`client/src/app/providers.jsx`), Socket.IO client (`client/src/services/realtime.js`, `client/src/hooks/useRealtimeStatus.js`), Recharts v2, Three.js v0.169.0 (`FacetShardCanvas.jsx`), and self-hosted `@fontsource/inter` and `@fontsource/jetbrains-mono`.
- **Combined Production Serving:** In `NODE_ENV=production`, Express serves `client/dist` via `express.static` and a wildcard SPA fallback (excluding `/api*` and `/health*`).

---

## 2. Existing Deployment Configuration (`render.yaml`)

- **File:** `render.yaml`
- **Service:** `pulsewatch-staging` (`type: web`, `runtime: node`, `plan: free`, `numInstances: 1`)
- **Build Command:** `npm ci --include=dev && npm run build`
- **Start Command:** `npm start` (`npm --workspace=server run start` -> `node src/index.js`)
- **Health Check:** `healthCheckPath: /health`
- **Auto-Deploy:** `autoDeployTrigger: commit`
- **Declared Env Vars:** `NODE_VERSION=24.12.0`, `NODE_ENV=production`, `MONGOMS_DISABLE_POSTINSTALL=true`, `TRUST_PROXY=1`, `CSP_REPORT_ONLY=false`, `CLIENT_ORIGIN` (`sync: false`), `MONGODB_URI` (`sync: false`), `MONGO_TLS=true`, `MONGO_POOL_MAX=25`, `MONGO_POOL_MIN=5`, `MONGO_CONNECT_TIMEOUT_MS=10000`, `MONGO_SERVER_SELECTION_TIMEOUT_MS=15000`, `MONGO_SOCKET_TIMEOUT_MS=45000`, `MONGO_HEARTBEAT_FREQUENCY_MS=10000`, `SESSION_SECRET` (`sync: false`), `SESSION_COOKIE_NAME=pw_session`, `SESSION_TTL_MS=604800000`, `SCHEDULER_ENABLED=true`, `EXECUTOR_MAX_CONCURRENT=50`, `EXECUTOR_QUEUE_MAX=100`, `SHUTDOWN_GRACE_MS=10000`, `MAX_MONITORS_PER_OWNER=500`.

---

## 3. Current Dependency Versions

### Root (`pulsewatch@1.0.0`)
- `devDependencies`: `concurrently@^9.1.2`
- `optionalDependencies`: `@esbuild/linux-x64@0.25.12`, `@rollup/rollup-linux-x64-gnu@4.70.2`

### Server (`@pulsewatch/server@1.0.0`)
- `dependencies`: `bcryptjs@^2.4.3`, `cookie-parser@^1.4.7`, `cors@^2.8.5`, `dotenv@^16.4.7`, `express@^4.21.2`, `express-rate-limit@^7.5.0`, `helmet@^8.0.0`, `ipaddr.js@^2.2.0`, `mongoose@^9.13.4`, `socket.io@^4.8.1`, `zod@^4.6.7`
- `devDependencies`: `eslint@^9.18.0`, `mongodb-memory-server@^12.0.0`, `supertest@^7.0.0`, `vitest@^4.1.12`

### Client (`@pulsewatch/client@1.0.0`)
- `dependencies`: `@fontsource/inter@^5.3.1`, `@fontsource/jetbrains-mono@^5.3.1`, `@tanstack/react-query@^5.64.2`, `react@^18.3.1`, `react-dom@^18.3.1`, `react-router-dom@^7.1.5`, `recharts@^2.15.1`, `socket.io-client@^4.8.1`, `three@^0.169.0`
- `devDependencies`: `@testing-library/jest-dom@^6.6.3`, `@testing-library/react@^16.2.0`, `@testing-library/user-event@^14.6.1`, `@vitejs/plugin-react@^4.3.4`, `eslint@^9.18.0`, `jsdom@^25.0.1`, `vite@^6.0.11`, `vitest@^4.1.12`

---

## 4. Baseline Test, Lint, Build, and Audit Results (Freshly Verified)

| Check | Command | Baseline Result | Notes |
|---|---|---|---|
| ESLint | `npm run lint` | **PASS** (exit `0`) | 0 errors/warnings across `server` and `client` |
| Backend Tests | `npm --workspace=server test` | **PASS** (`5` files, **25/25** tests) | Executed in `46.17s` using `mongodb-memory-server` and mock/stubbed HTTP/DNS where appropriate |
| Frontend Tests | `npm --workspace=client test` | **PASS** (`1` file, **9/9** tests) | Executed in `8.62s` (`jsdom` + mocked API/Socket layers in `App.test.jsx`) |
| Production Build | `npm run build` | **PASS** (`5.37s`, exit `0`) | 610 modules; `index-BDPbX3Iv.js` = `827.77 kB` (`236.87 kB` gzip), `three.module-D5rf0S9N.js` = `684.15 kB` (`175.82 kB` gzip), `index-DTQG56sP.css` = `32.79 kB` (`6.06 kB` gzip); Vite >500 kB chunk warning emitted |
| Dependency Audit (all) | `npm audit` | **PASS** (exit `0`) | 0 vulnerabilities |
| Dependency Audit (prod) | `npm audit --omit=dev` | **PASS** (exit `0`) | 0 vulnerabilities |

---

## 5. Existing Security, Scheduler, DB Init, and Env Validation Snapshot

- **Security Controls:** `HttpOnly`, `SameSite=Lax`, `Secure` (in `NODE_ENV=production`) session cookies; SHA-256 `sidHash` with TTL index; `bcrypt` cost `12` with dummy hash comparison; `423` lockout at 5 failures for 15 minutes; CORS allowlist + `Sec-Fetch-Site: cross-site` rejection + `X-Requested-With: PulseWatch` CSRF header; Helmet CSP (`useDefaults: false`, `'self'` scripts/styles/fonts, `frame-ancestors 'none'`, `object-src 'none'`); URL canonicalization + IPv4/IPv6 CIDR SSRF policy + DNS pinning + SNI/TLS cert verification + `agent: false` + 5-hop redirect revalidation + 1 MiB response cap; `assertNoOperatorKeys` + Zod strict validation + MongoDB `$jsonSchema` (`strict`/`error`); ownerId scoping with `404` concealment; `If-Match` `configVersion` `412`; `503` DB outage mapping; `mongodb(+srv)://` credential redaction in logger.
- **Scheduler (`server/src/engine/scheduler.js`):** Single-instance fixed-slot `setTimeout` loop per active monitor (`SCHEDULER_ENABLED=true`), bounded executor (`maxConcurrent: 50`, `queueMax: 100`), deterministic SHA-256 `checkId` (`P3_checkId_unique`), persistence ordering `PingLog -> Monitor cache -> Socket.IO`, `60000ms` `reconcileWithDatabase()`.
- **Database Initialization (`server/src/index.js` -> `server/src/db/bootstrap.js`):** Currently `index.js` line 27 unconditionally calls `await bootstrapDatabase()` on every server startup, executing `createCollection`, `collMod` (`$jsonSchema`), and `createIndexes()` across `users`, `sessions`, `monitors`, and `pinglogs`.
- **Environment Validation (`server/src/config/env.js`):** Uses Zod `envSchema`. `CLIENT_ORIGIN` defaults to `'http://localhost:5173'` even when `NODE_ENV === 'production'` if `CLIENT_ORIGIN` and `RENDER_EXTERNAL_URL` are unset; `SESSION_SECRET` requires `>=16` chars overall and `>=32` in production (below the hardened `>=64` target); `index.js` only logs `config.non_https_origin_in_production` rather than failing fast.

---

## 6. Audit Finding Validation Matrix

| Finding | Severity | Validated Status in Source | Root Cause / Exact Source Evidence |
|---|---|---|---|
| **PW-P0-01** | P0 | **OPERATOR ACTION REQUIRED (External)** | Atlas IP Access List is external infrastructure (`ATLAS_LIVE_INTEGRATION_REPORT.md` historically noted `0.0.0.0/0`). App `connection.js` enforces TLS/timeouts properly. |
| **PW-P0-02** | P0 | **CONFIRMED** | `server/src/index.js:27` unconditionally calls `bootstrapDatabase()`, which executes `createCollection`, `collMod`, and `createIndexes()` (`server/src/db/bootstrap.js:21-55`). |
| **PW-P0-03** | P0 | **OPERATOR ACTION REQUIRED (External)** | Atlas tier/backup/PITR is external infrastructure (`M0` lacks Cloud Backup/PITR). No automated restore drill evidence exists yet. |
| **PW-P0-04** | P0 | **CONFIRMED** | `server/src/config/env.js:44` defaults `CLIENT_ORIGIN` to `http://localhost:5173`, `env.js:67` only enforces `>=32` chars on `SESSION_SECRET` in production, and `index.js:21-23` only logs a warning on `http://` origin in production. |
| **PW-P0-05** | P0 | **CONFIRMED** | (A) `server/src/realtime/socketServer.js:66-70` stores `userId/ownerId/sessionId` without `expiresAt` or expiration enforcement after handshake. (B) `server/src/services/authService.js:46-59` uses read-then-`$set` for `failedLoginCount`. (C) Render Free/Starter lacks host egress firewall (`docs/RENDER_STAGING_DEPLOYMENT.md:203`). |
| **PW-P1-01** | P1 | **CONFIRMED** | `render.yaml:9` specifies `plan: free`, which spins down after 15m inactivity and stops the in-process scheduler (`numInstances: 1`). Plan upgrade is an operator action. |
| **PW-P1-02** | P1 | **CONFIRMED** | `server/src/engine/scheduler.js:98-102` (`registerMonitor`) sets `nextSlotMs = now + jitterMs` ignoring `lastCheckedAt`; `scheduler.js:269-300` (`reconcileWithDatabase`) runs sequential `PingLog.findOne` per active monitor every 60s. |
| **PW-P1-03** | P1 | **CONFIRMED** | `server/src/services/analyticsService.js:378-390` (`getMonitorIncidents`) loads all 30-day `PingLog` docs into memory via `.lean()` with no cursor/batching; `useRealtimeStatus.js:172` invalidates `monitorIncidents` on every check. |
| **PW-P1-04** | P1 | **CONFIRMED** | `client/src/hooks/useRealtimeStatus.js:168-173` invalidates 5 query keys per `monitor:status` event; `refreshAllVisible` (`lines 47-55`) omits `monitorStats` and `monitorIncidents`; dashboard pages/header hardcode `useMonitorsList({ limit: 100 })`. |
| **PW-P1-05** | P1 | **CONFIRMED** | (A) `server/src/engine/persistenceWriter.js:136-141` `Monitor.findOneAndUpdate` filter omits `configVersion`. (B) `safeHttpClient.js:57` uses `dns.lookup` on libuv threadpool (4 default threads). (C) `executor.js:23` `droppedByMonitorWindow` is process-local in memory. |
| **PW-P1-06** | P1 | **CONFIRMED** | `logger.js:27-32` omits `err.code` and `err.stack`; `app.js` lacks HTTP request access logs / `requestId`; `index.js` never logs/exposes engine/DB metrics and lacks `unhandledRejection`/`uncaughtException` handlers. |
| **PW-P1-07** | P1 | **CONFIRMED** | External alerting is explicitly out of MVP scope (`AlertsPage.jsx`, `docs/decisions.md`); 30-min live Atlas soak (`soakTest.js`) has not been executed externally. |
| **PW-P2-01** | P2 | **CONFIRMED** | At `970px` (`768px–1023px`), `250px` sidebar stays expanded (`DashboardLayout.jsx` + `responsive.css`), leaving `~672px` main width where 3-col KPIs crowd (`Overall Uptime` wraps controls), header email lacks truncation (`ApplicationHeader.jsx:365`), and `EndpointTable.jsx` (`769px` table) overflows horizontally. |
| **PW-P2-02** | P2 | **CONFIRMED** | `client/src/app/routes.jsx:6-20` statically imports all 15 pages (`recharts` bundled in entry chunk); `npm run build` outputs `827.77 kB` (`236.87 kB` gzip) entry JS. |
| **PW-P2-03** | P2 | **CONFIRMED** | `server/src/app.js:125` serves `client/dist` with default `max-age=0`; `FacetShardCanvas.jsx:149-163` lacks `visibilitychange` RAF pause; `MonitoringHistoryPage.jsx` uses raw `useEffect` instead of React Query; `ResponseTimeChart.jsx` creates inline `dot` callback. |

---

## 7. Differences Between Audit Baseline and Current Source

- `HEAD` is `4ad7db1` (`Render build log fixed`), matching the baseline audit reference commit.
- Tracked files match `4ad7db1` identically with zero local modifications; `PRODUCTION_READINESS_AUDIT.md` exists as an untracked file in the workspace root.
- Fresh re-verification reproduced identical test/lint/audit counts (`25/25` backend, `9/9` frontend, `0` lint issues, `0` npm audit vulnerabilities) and identical build bundle sizes (`827.77 kB` entry JS, `684.15 kB` Three.js chunk).
