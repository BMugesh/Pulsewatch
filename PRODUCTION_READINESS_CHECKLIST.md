# PulseWatch Staging & Production Readiness Checklist

**Last Updated:** 2026-12-12  
**Classification Legend:**
- `[PASS]` — Implemented and verified with recorded evidence
- `[PARTIAL]` — Implemented and verified locally; live staging/production verification pending
- `[BLOCKED]` — Requires external infrastructure, credentials, or manual operator action
- `[FAIL]` — Attempted and failed verification
- `[NOT STARTED]` — Not yet started

---

## 1. Security & Dependency Remediation

| Item | Code (A) | Local (B) | Staging (C) | Production (D) | Evidence / Notes |
|---|---|---|---|---|---|
| Eliminate `mongodb` & `zod` critical/high prod CVEs (`mongoose@9.13.4`, `zod@4.6.7`) | `[PASS]` | `[PASS]` | `[NOT STARTED]` | `[NOT STARTED]` | `npm audit --omit=dev` -> `0 vulnerabilities`; see [DEPENDENCY_MIGRATION_REPORT.md](file:///c:/Mugi/Projects/Pulsewatch/DEPENDENCY_MIGRATION_REPORT.md) |
| Eliminate dev dependency advisories (`vitest@4.1.12`, `mongodb-memory-server@12.0.0`) | `[PASS]` | `[PASS]` | N/A | N/A | `npm audit` -> `0 vulnerabilities` |
| Bundle Three.js `0.169.0` locally via Vite | `[PASS]` | `[PASS]` | `[NOT STARTED]` | `[NOT STARTED]` | `three@0.169.0` chunk (`684.15 kB`); Chrome `/login` `<canvas>` `570x698` |
| Self-host `Inter` & `JetBrains Mono` (`@fontsource`, `assetsInlineLimit: 0`) | `[PASS]` | `[PASS]` | `[NOT STARTED]` | `[NOT STARTED]` | 0 external font origins & 0 `data:` font URIs; Chrome `document.fonts` verified |
| Enable restrictive Helmet CSP (`CSP_REPORT_ONLY=false` default) | `[PASS]` | `[PASS]` | `[NOT STARTED]` | `[NOT STARTED]` | Chrome `0` CSP violations; Supertest & live headers verified |
| Configure HSTS, `X-Frame-Options: DENY`, `nosniff`, `Referrer-Policy`, `COOP`, `CORP` | `[PASS]` | `[PASS]` | `[NOT STARTED]` | `[NOT STARTED]` | Verified in `authAndMonitors.test.js` & live `127.0.0.1:5065` headers |
| Secret exposure scan (no committed `.env`, credentials, or private keys) | `[PASS]` | `[PASS]` | `[NOT STARTED]` | `[NOT STARTED]` | Regex scan matched only `.env.example` placeholder |

---

## 2. Application Regression Verification (Post-Final Edit)

| Item | Code (A) | Local (B) | Staging (C) | Production (D) | Evidence / Notes |
|---|---|---|---|---|---|
| ESLint (`npm run lint`) | `[PASS]` | `[PASS]` | N/A | N/A | 0 errors, 0 warnings |
| Backend unit + integration tests (`npm --workspace=server test`) | `[PASS]` | `[PASS]` | `[NOT STARTED]` | N/A | 5 files, **25/25 tests passed** (`50.24s`), 0 skipped |
| Frontend component/integration tests (`npm --workspace=client test`) | `[PASS]` | `[PASS]` | `[NOT STARTED]` | N/A | 1 file, **9/9 tests passed** (`12.43s`), 0 skipped |
| Frontend production bundle (`npm run build`) | `[PASS]` | `[PASS]` | `[NOT STARTED]` | `[NOT STARTED]` | `610` modules in `7.13s` |
| Production-mode server + Chromium UI/CSP/Socket.IO smoke check | `[PASS]` | `[PASS]` | `[BLOCKED]` | `[BLOCKED]` | Local `http://127.0.0.1:5065` verified (`0` JS/CSP errors, `Live` active) |

---

## 3. Database, Backup & Staging Infrastructure

| Item | Code (A) | Local (B) | Staging (C) | Production (D) | Evidence / Notes |
|---|---|---|---|---|---|
| Atlas TLS, timeouts, pool tuning, health telemetry & `503` mapping | `[PASS]` | `[PASS]` | `[BLOCKED]` | `[BLOCKED]` | [connection.js](file:///c:/Mugi/Projects/Pulsewatch/server/src/db/connection.js), [errorHandler.js](file:///c:/Mugi/Projects/Pulsewatch/server/src/middleware/errorHandler.js), `configAndDb.test.js`, `reliability.test.js` |
| Log credential redaction for `mongodb(+srv)://user:pass@` | `[PASS]` | `[PASS]` | `[NOT STARTED]` | `[NOT STARTED]` | [logger.js](file:///c:/Mugi/Projects/Pulsewatch/server/src/utils/logger.js), verified by unit test in `configAndDb.test.js` |
| `.env.example` & staging deployment guide | `[PASS]` | `[PASS]` | `[NOT STARTED]` | `[NOT STARTED]` | [.env.example](file:///c:/Mugi/Projects/Pulsewatch/.env.example), [docs/STAGING_DEPLOYMENT_GUIDE.md](file:///c:/Mugi/Projects/Pulsewatch/docs/STAGING_DEPLOYMENT_GUIDE.md) |
| Provision MongoDB Atlas M10+ cluster, IP allowlist & least-privilege DB user | N/A | N/A | `[BLOCKED]` | `[BLOCKED]` | Manual operator action with Atlas credentials required |
| Enable Cloud Backup + PITR & perform restore drill to separate recovery DB | N/A (runbook `[PASS]`) | N/A | `[BLOCKED]` | `[BLOCKED]` | Runbook in `docs/STAGING_DEPLOYMENT_GUIDE.md` §6; requires live Atlas cluster |

---

## 4. Network, HTTPS/WSS Proxy & SSRF/Egress Security

| Item | Code (A) | Local (B) | Staging (C) | Production (D) | Evidence / Notes |
|---|---|---|---|---|---|
| HTTPS/WSS single-hop Nginx & Caddy configs + `TRUST_PROXY=1` | `[PASS]` | `[PASS]` (config & header logic) | `[BLOCKED]` | `[BLOCKED]` | [nginx-pulsewatch.conf](file:///c:/Mugi/Projects/Pulsewatch/docs/proxy/nginx-pulsewatch.conf), [Caddyfile](file:///c:/Mugi/Projects/Pulsewatch/docs/proxy/Caddyfile) |
| Live HTTPS/WSS termination & `Secure` cookie validation in real browser | `[PASS]` | `[PARTIAL]` (`127.0.0.1` HTTP smoke) | `[BLOCKED]` | `[BLOCKED]` | Requires TLS certificate + public staging hostname |
| SSRF app controls (IPv4/IPv6/mapped/NAT64/rebinding/redirects/proxy bypass) | `[PASS]` | `[PASS]` | `[NOT STARTED]` | `[NOT STARTED]` | 7/7 tests passed in `securityAndSsrf.test.js` |
| Host/VPC egress firewall rules (`nftables` block RFC1918/loopback/metadata) | `[PASS]` (spec) | N/A | `[BLOCKED]` | `[BLOCKED]` | Spec + verification commands in [docs/INFRASTRUCTURE_SECURITY.md](file:///c:/Mugi/Projects/Pulsewatch/docs/INFRASTRUCTURE_SECURITY.md) |

---

## 5. Reliability & Load Verification

| Item | Code (A) | Local (B) | Staging (C) | Production (D) | Evidence / Notes |
|---|---|---|---|---|---|
| MongoDB outage `503` degradation & automatic reconnect recovery | `[PASS]` | `[PASS]` | `[BLOCKED]` | `[NOT STARTED]` | `reliability.test.js` (`520 ms` recovery) |
| 100-client concurrent Socket.IO reconnect storm (`0` leaked sockets) | `[PASS]` | `[PASS]` | `[BLOCKED]` | `[NOT STARTED]` | `reliability.test.js` (`max 372 ms`, `0` leaked) |
| Scheduler restart reconstruction & graceful `SIGTERM` drain | `[PASS]` | `[PASS]` | `[BLOCKED]` | `[NOT STARTED]` | `reliability.test.js`; single-scheduler rule preserved |
| Sustained soak benchmark (`soakTest.js`) | `[PASS]` | `[PASS]` (60s run) | `[BLOCKED]` (30-min run) | N/A | `305/305` checks in 60s local soak; 30-min staging run pending host |
