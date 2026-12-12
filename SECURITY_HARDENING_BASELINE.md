# PulseWatch Security Hardening Baseline

**Inspection Date:** 2026-12-12  
**Workspace:** `c:\Mugi\Projects\Pulsewatch`  
**Runtime Environment:** Windows, Node.js `v24.12.0`, npm `11.6.2` (npm workspaces: `server`, `client`)  
**Git Status at Baseline:** Branch `main...origin/main` (implementation code present; `FINAL_AUDIT_REPORT.md`, `server/`, `client/`, `docs/`, `.env.example`, `.gitignore`, `package.json`, `package-lock.json` untracked/modified over initial docs commit)

---

## 1. Existing Architecture

PulseWatch is a full-stack endpoint monitoring application implementing the architecture frozen in [IMPLEMENTATION_BLUEPRINT.md](file:///c:/Mugi/Projects/Pulsewatch/IMPLEMENTATION_BLUEPRINT.md) and [docs/decisions.md](file:///c:/Mugi/Projects/Pulsewatch/docs/decisions.md):

- **Backend (`server/` — `@pulsewatch/server`, ESM):**
  - Express 4 REST API under `/api/*`, plus unauthenticated `/health` and `/health/live` ([app.js](file:///c:/Mugi/Projects/Pulsewatch/server/src/app.js)).
  - In production (`NODE_ENV=production`), serves the compiled static SPA from `client/dist` on the same origin.
  - Authentication via single seeded admin account (`User`), server-side `Session` collection with SHA-256 `sidHash`, `bcrypt(12)` password hashing, account lockout after 5 failures (`423 Locked` + `Retry-After`), and `HttpOnly`, `SameSite=Lax`, `Secure` (in production) session cookies ([authService.js](file:///c:/Mugi/Projects/Pulsewatch/server/src/services/authService.js), [auth.js](file:///c:/Mugi/Projects/Pulsewatch/server/src/middleware/auth.js)).
  - MongoDB persistence via Mongoose with 3-layer validation: Zod + operator-key rejection ([validation.js](file:///c:/Mugi/Projects/Pulsewatch/server/src/utils/validation.js), [monitorValidator.js](file:///c:/Mugi/Projects/Pulsewatch/server/src/validators/monitorValidator.js)), strict Mongoose schemas (`strict: 'throw'`), and MongoDB `$jsonSchema` collection validators (`validationLevel: 'strict'`, `validationAction: 'error'`, `additionalProperties: false`) ([jsonSchemas.js](file:///c:/Mugi/Projects/Pulsewatch/server/src/db/jsonSchemas.js), [bootstrap.js](file:///c:/Mugi/Projects/Pulsewatch/server/src/db/bootstrap.js)).
  - Single-process fixed-slot scheduler ([scheduler.js](file:///c:/Mugi/Projects/Pulsewatch/server/src/engine/scheduler.js)), bounded concurrency executor ([executor.js](file:///c:/Mugi/Projects/Pulsewatch/server/src/engine/executor.js)), deterministic SHA-256 `checkId` ([checkId.js](file:///c:/Mugi/Projects/Pulsewatch/server/src/engine/checkId.js)), and idempotent persistence pipeline ([persistenceWriter.js](file:///c:/Mugi/Projects/Pulsewatch/server/src/engine/persistenceWriter.js)).
  - SSRF protection layer ([ipPolicy.js](file:///c:/Mugi/Projects/Pulsewatch/server/src/security/ipPolicy.js), [urlValidator.js](file:///c:/Mugi/Projects/Pulsewatch/server/src/security/urlValidator.js), [safeHttpClient.js](file:///c:/Mugi/Projects/Pulsewatch/server/src/security/safeHttpClient.js)): WHATWG URL validation, IP policy covering private/loopback/link-local/metadata/CGNAT/IPv4-mapped/IPv4-translated ranges, pre-connect DNS all-record validation, pinned IP `lookup` with SNI and hostname TLS verification, hop-by-hop redirect revalidation (max 5 hops), `agent: false` proxy bypass prevention, and 1 MiB response body cap.
  - Real-time telemetry via Socket.IO ([socketServer.js](file:///c:/Mugi/Projects/Pulsewatch/server/src/realtime/socketServer.js)) using cookie-authenticated handshakes, origin validation, `owner:<ownerId>` rooms, and `monitor:status` post-persistence events.
- **Frontend (`client/` — `@pulsewatch/client`, React 18 + Vite 6):**
  - SPA routed with `react-router-dom` v7, state/fetching via `@tanstack/react-query` v5, charts via `recharts` v2, real-time client via `socket.io-client` v4 ([realtime.js](file:///c:/Mugi/Projects/Pulsewatch/client/src/services/realtime.js)), API client sending `credentials: 'include'` and `X-Requested-With: PulseWatch` on mutations ([apiClient.js](file:///c:/Mugi/Projects/Pulsewatch/client/src/services/apiClient.js)).
  - Login hero 3D visual ([FacetShardCanvas.jsx](file:///c:/Mugi/Projects/Pulsewatch/client/src/components/visuals/FacetShardCanvas.jsx)) dynamically imports Three.js at runtime from `https://cdn.jsdelivr.net/npm/three@0.169.0/build/three.module.js`.
  - Typography (`Inter`, `JetBrains Mono`) loaded via Google Fonts `<link>` in [index.html](file:///c:/Mugi/Projects/Pulsewatch/client/index.html).

---

## 2. Existing Dependency Versions

### Root (`package.json`)
- `engines.node`: `>=22.0.0`
- `devDependencies`: `concurrently@^9.1.2` (resolved `9.2.5`)

### Backend (`server/package.json`)
| Package | Type | `package.json` Spec | Installed Version (`npm ls`) | Latest Available (`npm outdated`) |
|---|---|---|---|---|
| `bcryptjs` | prod | `^2.4.3` | `2.4.3` | `3.0.3` |
| `cookie-parser` | prod | `^1.4.7` | `1.4.7` | `1.4.7` |
| `cors` | prod | `^2.8.5` | `2.8.6` | `2.8.6` |
| `dotenv` | prod | `^16.4.7` | `16.6.1` | `18.0.10` |
| `express` | prod | `^4.21.2` | `4.22.3` | `5.3.0` |
| `express-rate-limit` | prod | `^7.5.0` | `7.5.1` | `8.7.6` |
| `helmet` | prod | `^8.0.0` | `8.3.1` | `9.0.0` |
| `ipaddr.js` | prod | `^2.2.0` | `2.5.0` | `2.5.0` |
| `mongoose` | prod | `^8.9.5` | `8.24.13` (`mongodb@6.20.0`) | `9.13.4` (`mongodb@~7.9`) |
| `socket.io` | prod | `^4.8.1` | `4.8.4` | `4.8.4` |
| `zod` | prod | `^3.24.1` | `3.25.76` | `4.6.7` |
| `eslint` | dev | `^9.18.0` | `9.39.5` | `10.17.0` |
| `mongodb-memory-server` | dev | `^10.1.4` | `10.4.3` (`mongodb@6.22.0`) | `12.0.0` |
| `supertest` | dev | `^7.0.0` | `7.3.2` | `7.3.2` |
| `vitest` | dev | `^2.1.8` | `2.1.9` | `5.1.2` |

### Frontend (`client/package.json`)
| Package | Type | `package.json` Spec | Installed Version (`npm ls`) | Latest Available (`npm outdated`) |
|---|---|---|---|---|
| `@tanstack/react-query` | prod | `^5.64.2` | `5.108.7` | `5.108.7` |
| `react` | prod | `^18.3.1` | `18.3.1` | `19.3.1` |
| `react-dom` | prod | `^18.3.1` | `18.3.1` | `19.3.1` |
| `react-router-dom` | prod | `^7.1.5` | `7.18.7` | `7.18.7` |
| `recharts` | prod | `^2.15.1` | `2.15.4` | `3.11.3` |
| `socket.io-client` | prod | `^4.8.1` | `4.8.4` | `4.8.4` |
| `@testing-library/jest-dom` | dev | `^6.6.3` | `6.9.1` | `8.0.0` |
| `@testing-library/react` | dev | `^16.2.0` | `16.3.3` | `16.3.3` |
| `@testing-library/user-event` | dev | `^14.6.1` | `14.6.15` | `14.6.15` |
| `@vitejs/plugin-react` | dev | `^4.3.4` | `4.7.0` | `6.3.1` |
| `eslint` | dev | `^9.18.0` | `9.39.5` | `10.17.0` |
| `jsdom` | dev | `^25.0.1` | `25.0.1` | `29.1.1` |
| `vite` | dev | `^6.0.11` | `6.4.6` | `8.4.2` |
| `vitest` | dev | `^2.1.8` | `2.1.9` | `5.1.2` |

---

## 3. Current Security Configuration

- **Helmet ([security.js](file:///c:/Mugi/Projects/Pulsewatch/server/src/middleware/security.js)):**
  - `contentSecurityPolicy: false` (**CSP is disabled** — observed `Content-Security-Policy: null` on production startup).
  - `crossOriginResourcePolicy: { policy: 'same-site' }`.
  - Default Helmet headers active: `Cross-Origin-Opener-Policy: same-origin`, `X-Frame-Options: SAMEORIGIN`, `Strict-Transport-Security: max-age=31536000; includeSubDomains`, `Referrer-Policy: no-referrer`, `X-Content-Type-Options: nosniff`.
- **CORS & Socket.IO ([security.js](file:///c:/Mugi/Projects/Pulsewatch/server/src/middleware/security.js), [socketServer.js](file:///c:/Mugi/Projects/Pulsewatch/server/src/realtime/socketServer.js)):**
  - Exact origin allowlist from `CLIENT_ORIGIN` (comma-separated, wildcard `*` rejected by `loadConfig()`), `credentials: true`.
  - Socket.IO checks `socket.handshake.headers.origin` against `config.allowedOrigins` and requires valid session cookie.
- **CSRF ([security.js](file:///c:/Mugi/Projects/Pulsewatch/server/src/middleware/security.js)):**
  - Mutating methods (`POST`, `PUT`, `PATCH`, `DELETE`) on `/api/*` verify `Origin` against `allowedOrigins`, reject `Sec-Fetch-Site: cross-site`, and require `X-Requested-With: PulseWatch`.
- **Session Cookies ([auth.js](file:///c:/Mugi/Projects/Pulsewatch/server/src/middleware/auth.js)):**
  - `httpOnly: true`, `secure: config.isProduction`, `sameSite: 'lax'`, `path: '/'`. Renewed on >25% TTL elapsed.
- **Reverse Proxy ([app.js](file:///c:/Mugi/Projects/Pulsewatch/server/src/app.js), [env.js](file:///c:/Mugi/Projects/Pulsewatch/server/src/config/env.js)):**
  - `TRUST_PROXY` defaults to `false`; accepts booleans, non-negative integer hop counts (e.g. `1`), or Express subnet strings (e.g. `loopback`).
- **Rate Limiting ([security.js](file:///c:/Mugi/Projects/Pulsewatch/server/src/middleware/security.js)):**
  - `globalApi`: 300 req / 60s; `login`: 30 req / 15m; `monitorWrite`: 60 req / 60s.
- **External Frontend Assets:**
  - `FacetShardCanvas.jsx` loads Three.js `0.169.0` at runtime from `https://cdn.jsdelivr.net/npm/three@0.169.0/build/three.module.js` without SRI.
  - `client/index.html` loads `Inter` and `JetBrains Mono` from `https://fonts.googleapis.com` and `https://fonts.gstatic.com`.
- **Client Storage & XSS:**
  - `localStorage` stores only `pw_live_enabled` (boolean preference); no tokens or secrets in browser storage.
  - ESLint bans `dangerouslySetInnerHTML`; monitored URLs are gated by `isSafeHttpUrl()` before rendering `<a href>`.
- **SSRF Controls ([ipPolicy.js](file:///c:/Mugi/Projects/Pulsewatch/server/src/security/ipPolicy.js), [urlValidator.js](file:///c:/Mugi/Projects/Pulsewatch/server/src/security/urlValidator.js), [safeHttpClient.js](file:///c:/Mugi/Projects/Pulsewatch/server/src/security/safeHttpClient.js)):**
  - Blocks private RFC1918, loopback, link-local, CGNAT, documentation/benchmarking, multicast/reserved, IPv6 ULA/link-local/NAT64/Teredo/6to4/IPv4-compatible/IPv4-translated (`::ffff:0:0:0/96`), IPv4-mapped IPv6 (`::ffff:a.b.c.d` unwrapped), and forbidden hostnames/suffixes (`.localhost`, `.local`, `.internal`).
  - Uses pinned `lookup`, `agent: false` (ignores `HTTP_PROXY`/`HTTPS_PROXY`), TLS `servername` SNI + `rejectUnauthorized: true`, hop-by-hop redirect validation (max 5), and 1 MiB body limit.
  - Observation to verify/harden in Phase 5: non-canonical IP literals (e.g. `::ffff:7f00:1`, `0:0:0:0:0:ffff:7f00:1`, zero-padded octets in dotted-quad), redirect to non-http scheme classification (`invalid_response` vs `policy_rejected`), redirect response stream socket cleanup (`res.destroy()` vs `res.resume()`), and `DNS_TIMEOUT` / resolver concurrency bounds.

---

## 4. Existing Baseline Test & Audit Results

All baseline commands were executed on 2026-12-12 before making any code changes:

| Check | Command | Exit Code | Observed Result |
|---|---|---|---|
| ESLint | `npm run lint` | `0` | 0 errors, 0 warnings across `server/src`, `server/tests`, `client/src` |
| Server Tests | `npm --workspace=server test` | `0` | 4 files, **20/20 tests passed** in 35.75s (`engineAndAnalytics`: 5, `authAndMonitors`: 5, `securityAndSsrf`: 6, `configAndDb`: 4) |
| Client Tests | `npm --workspace=client test` | `0` | 1 file, **9/9 tests passed** in 12.34s (`App.test.jsx`) |
| Production Build | `npm run build` | `0` | 602 modules transformed in 4.30s (`dist/index.html` 0.74 kB, CSS 18.97 kB, JS 826.67 kB) |
| Prod Startup Smoke | `NODE_ENV=production node server/src/index.js` (with ephemeral `MongoMemoryServer`, port `5059`) | `0` | `GET /health` -> `200 {"status":"ready","db":"up","scheduler":"ready"}`; `GET /` -> `200 text/html`; `Content-Security-Policy` header `null` |
| Prod Dependency Audit | `npm audit --omit=dev` | `1` | **3 vulnerabilities (2 critical, 1 high)**: `mongodb` (`GHSA-qmhq-mh7j-xr7c`, `GHSA-77w5-j825-v4qm`, `GHSA-c5cf-gf4q-92vj`) via `mongoose@8.24.13`; `zod` (`GHSA-mrhx-c7xc-m3w5`) via `zod@3.25.76` |
| Full Dependency Audit | `npm audit` | `1` | **11 vulnerabilities (6 critical, 2 high, 3 moderate)**: the 3 prod vulnerabilities plus dev-only advisories in `mongodb-memory-server@10.4.3`, `vitest@2.1.9`, `vite-node`, `@vitest/mocker`, `tinypool`, `vite@<=6.4.3`, `esbuild@<=0.24.2` |

---

## 5. Identified Risks

1. **P0 — Production Dependency Advisories (`npm audit --omit=dev`):**
   - `mongoose@8.24.13` (latest 8.x) pins `mongodb@~6.20.0`, which has no patched 6.x release for `GHSA-qmhq-mh7j-xr7c` (`<7.8.0`), `GHSA-77w5-j825-v4qm` (`<6.22.0`), or `GHSA-c5cf-gf4q-92vj` (`<7.9.0`). Major upgrade to `mongoose@9.x` (`9.13.4`, which uses `mongodb@~7.9`) is required to eliminate all 3 `mongodb` advisories in production.
   - `zod@3.25.76` is affected by `GHSA-mrhx-c7xc-m3w5` (`<4.6.6`). Major upgrade to `zod@4.x` (`4.6.7`) is required to remediate this high-severity advisory.
2. **P1 — Disabled Content Security Policy:**
   - `createHelmetMiddleware()` sets `contentSecurityPolicy: false`, removing browser XSS/injection defense-in-depth.
3. **P1 — External Runtime CDN Dependencies:**
   - `FacetShardCanvas.jsx` imports Three.js `0.169.0` from `cdn.jsdelivr.net` at runtime without SRI and fails in offline/strict-CSP environments.
   - `client/index.html` loads Google Fonts externally (`fonts.googleapis.com`, `fonts.gstatic.com`), requiring external CSP allowances or local self-hosting.
4. **P1 — Staging Infrastructure, Atlas & Reverse Proxy Hardening:**
   - No documented MongoDB Atlas staging deployment/backup/PITR/restore-drill guide or concrete Nginx/Caddy HTTPS+WSS reverse-proxy configuration exists yet.
   - `connection.js` uses `serverSelectionTimeoutMS: 5000`, `socketTimeoutMS: 45000`, `autoIndex: false`, and logs connect/disconnect/reconnect, but Atlas TLS/timeout/reconnection diagnostics, `env.js` production `CLIENT_ORIGIN` HTTPS validation/warnings, and outage/failover recovery behavior need explicit verification and documentation.
5. **P2 — SSRF Edge Cases & Host Egress Firewall:**
   - Need regression tests and verification for additional IPv4/IPv6 representations, redirect edge cases (e.g., protocol-relative redirects, redirect response body draining, non-HTTP redirect scheme classification, DNS timeout bounds, and URL parser differentials).
   - Host-level egress firewall rules (blocking private/loopback/link-local/metadata CIDRs while allowing public target HTTP/HTTPS) are documented only as a high-level bullet in `docs/deployment.md`.
6. **P2 — Reliability & Load Verification:**
   - No automated reliability/load test suite or measured evidence exists yet for sustained soak testing, MongoDB outage/recovery, 100-client Socket.IO reconnect storm, or scheduler restart/graceful shutdown behavior.

---

## 6. Blockers & Environment Constraints

- **No Live MongoDB Atlas Cluster / Cloud Credentials:** Atlas tier provisioning, IP allowlists, Atlas automated snapshots / PITR configuration, and a live Atlas restore drill cannot be executed in this workspace without user-supplied Atlas credentials/cluster access. Local Docker daemon is also not running (`docker ps` failed to connect to `dockerDesktopLinuxEngine`), while `mongodb-memory-server` (`mongod` binary) is available locally for isolated automated testing.
- **No Live Reverse Proxy / Public TLS Domain:** Live `https://` and `wss://` termination behind Nginx/Caddy/ALB and host-level OS/VPC outbound firewall verification cannot be tested against a live public cloud host from this local Windows workspace.
- **30-Minute Soak Test:** Can be executed locally against an isolated server + `MongoMemoryServer` (or staged database) if resources/time permit, or configured as an automated repeatable soak script; any unexecuted or local-only aspects must be explicitly classified `[PARTIAL]` or `[BLOCKED]` for staging/production.

---

## 7. Planned Remediation

1. **Phase 1 (P0):** Upgrade `mongoose` to `9.13.4` (`mongodb@~7.9`) and `zod` to `4.6.7`; review and adapt any breaking schema/error-formatting/validation/Mongoose 9 behaviors; verify `npm audit --omit=dev` reports 0 vulnerabilities; evaluate devDependency advisories (`mongodb-memory-server`, `vitest`); run full backend/frontend test suites and production startup checks.
2. **Phase 2 (P1):** Install `three` locally in `client/package.json` and bundle `FacetShardCanvas.jsx` via Vite; self-host `Inter` and `JetBrains Mono` fonts locally (`@fontsource` or static woff2) so zero external runtime CDN dependencies remain; inspect runtime style/script behavior in a real browser and enable a restrictive Helmet CSP policy; document in `CSP_CONFIGURATION_REPORT.md`.
3. **Phase 3 (P1):** Harden MongoDB connection options, TLS/Atlas readiness, and `.env.example` / config safety; create `docs/STAGING_DEPLOYMENT_GUIDE.md` with Atlas tier/PITR requirements and a repeatable backup/restore verification procedure.
4. **Phase 4 (P1):** Verify cookie, CORS, Socket.IO WSS, and `TRUST_PROXY` behavior; provide concrete Nginx and Caddy HTTPS/WSS reverse-proxy configurations and proxy trust documentation.
5. **Phase 5 (P2/P3):** Audit and tighten SSRF edge cases (`urlValidator.js`, `ipPolicy.js`, `safeHttpClient.js`), expand SSRF regression tests, and document host/VPC egress firewall rules + verification steps in `docs/INFRASTRUCTURE_SECURITY.md`.
6. **Phase 6 (P2/P3):** Build repeatable reliability/load test scripts & tests (soak test, MongoDB outage/recovery test, 100-client Socket.IO reconnect storm, scheduler restart/graceful shutdown verification), execute local verification, and record real measurements in `RELIABILITY_TEST_REPORT.md`.
7. **Phase 7:** Run complete regression suite (lint, server tests, client tests, prod build, prod startup + browser CSP/console/UI inspection, `npm audit --omit=dev`, secret scan) and produce `SECURITY_HARDENING_REPORT.md`, `DEPENDENCY_MIGRATION_REPORT.md`, and `PRODUCTION_READINESS_CHECKLIST.md`.
