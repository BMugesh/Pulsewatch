# PulseWatch Security Hardening Report

**Date:** 2026-12-12  
**Overall Verdict:** **SECURITY HARDENING COMPLETE — STAGING DEPLOYMENT PENDING**

---

## 1. Executive Summary

PulseWatch has completed all authorized code-level and local verification security-hardening phases against the existing architecture (`IMPLEMENTATION_BLUEPRINT.md` and `docs/decisions.md`) without introducing new features, altering API contracts, weakening controls, or skipping tests:

- **Dependency Vulnerabilities Remediated (`[PASS]`):** Upgraded `mongoose` (`8.24.13` -> `9.13.4` / `mongodb@7.9.1`), `zod` (`3.25.76` -> `4.6.7`), `mongodb-memory-server` (`10.4.3` -> `12.0.0`), and `vitest` (`2.1.9` -> `4.1.12`). Both `npm audit --omit=dev` and `npm audit` report **0 vulnerabilities**.
- **Frontend Supply Chain & Strict CSP Enabled (`[PASS]`):** Replaced runtime Three.js jsDelivr CDN loading and external Google Fonts `<link>` tags with locally bundled `three@0.169.0`, `@fontsource/inter@5.3.1`, and `@fontsource/jetbrains-mono@5.3.1`. Enabled restrictive Helmet CSP (`useDefaults: false`, `script-src 'self'`, `style-src 'self'`, `font-src 'self'`, `frame-ancestors 'none'`, explicit `connect-src` derived from `CLIENT_ORIGIN`) with **0 CSP violations** and **0 external runtime origins** observed in Chromium.
- **Database & Infrastructure Readiness Prepared (`[PASS]` Code/Local, `[BLOCKED]` Cloud):** Hardened connection options (`MONGO_TLS`, connect/selection/socket/heartbeat timeouts, pool bounds check), credential redaction in structured logs, health telemetry (`getDatabaseHealth()`), graceful `503 Database temporarily unavailable` mapping during DB outages, single-hop Nginx & Caddy TLS/WSS reverse-proxy templates, and Atlas M10+ PITR restore-drill documentation.
- **SSRF & Egress Hardening Verified (`[PASS]` Code/Local, `[BLOCKED]` Host Firewall):** Hardened redirect stream destruction (`res.destroy()`), non-HTTP(S) redirect error classification (`policy_rejected`), expanded IPv4/IPv6/NAT64/rebinding/DNS-timeout regression tests (`7/7` passing), and documented `nftables` outbound CIDR denial rules.
- **Reliability Verification Completed Locally (`[PASS]` Local, `[BLOCKED]` 30-Min Staging Soak):** Verified DB outage `503` degradation & `520 ms` auto-recovery, 100-client Socket.IO reconnect storm (`max 372 ms`, `0` leaked sockets), scheduler restart/graceful abort drain, and a 60-second 50-monitor sustained soak test (`305/305` checks persisted, `-2.98 MB` heap delta, `0` failures).

Live staging verification (Atlas cluster provisioning, PITR backup restore drill, live HTTPS/WSS reverse proxy validation, host `nftables` egress verification, and the full 30-minute staging soak) remains `[BLOCKED]` because cloud/Atlas credentials and a staging server are outside local workspace access.

---

## 2. Phase-by-Phase Hardening Summary & Classification

| Phase | Deliverable / Area | Code (A) | Local (B) | Staging (C) | Production (D) | Reference |
|---|---|---|---|---|---|---|
| 0 | Baseline Inspection | `[PASS]` | `[PASS]` | N/A | N/A | [SECURITY_HARDENING_BASELINE.md](file:///c:/Mugi/Projects/Pulsewatch/SECURITY_HARDENING_BASELINE.md) |
| 1 | P0 Dependency Remediation (`mongoose` 9, `zod` 4, dev deps) | `[PASS]` | `[PASS]` | `[NOT STARTED]` | `[NOT STARTED]` | [DEPENDENCY_MIGRATION_REPORT.md](file:///c:/Mugi/Projects/Pulsewatch/DEPENDENCY_MIGRATION_REPORT.md) |
| 2 | Local Three.js, Self-Hosted Fonts, Restrictive Helmet CSP | `[PASS]` | `[PASS]` | `[PARTIAL]` | `[BLOCKED]` | [CSP_CONFIGURATION_REPORT.md](file:///c:/Mugi/Projects/Pulsewatch/CSP_CONFIGURATION_REPORT.md) |
| 3 | MongoDB Atlas Readiness, Env Safety & Backup/Restore Runbook | `[PASS]` | `[PASS]` | `[BLOCKED]` | `[BLOCKED]` | [docs/STAGING_DEPLOYMENT_GUIDE.md](file:///c:/Mugi/Projects/Pulsewatch/docs/STAGING_DEPLOYMENT_GUIDE.md) |
| 4 | HTTPS/WSS Reverse Proxy Config & Trusted Proxy Hardening | `[PASS]` | `[PASS]` | `[BLOCKED]` | `[BLOCKED]` | [nginx-pulsewatch.conf](file:///c:/Mugi/Projects/Pulsewatch/docs/proxy/nginx-pulsewatch.conf), [Caddyfile](file:///c:/Mugi/Projects/Pulsewatch/docs/proxy/Caddyfile) |
| 5 | SSRF Edge-Case Hardening & Host Egress Firewall Spec | `[PASS]` | `[PASS]` | `[BLOCKED]` | `[BLOCKED]` | [docs/INFRASTRUCTURE_SECURITY.md](file:///c:/Mugi/Projects/Pulsewatch/docs/INFRASTRUCTURE_SECURITY.md) |
| 6 | Reliability Suite (Outage, Storm, Scheduler, Soak) | `[PASS]` | `[PASS]` | `[BLOCKED]` | `[NOT STARTED]` | [RELIABILITY_TEST_REPORT.md](file:///c:/Mugi/Projects/Pulsewatch/RELIABILITY_TEST_REPORT.md) |
| 7 | Full Regression, Audits & Sign-Off Docs | `[PASS]` | `[PASS]` | `[BLOCKED]` | `[BLOCKED]` | [PRODUCTION_READINESS_CHECKLIST.md](file:///c:/Mugi/Projects/Pulsewatch/PRODUCTION_READINESS_CHECKLIST.md) |

---

## 3. Complete Inventory of Code & Configuration Changes

### Modified Files
- [package.json](file:///c:/Mugi/Projects/Pulsewatch/package.json) & [package-lock.json](file:///c:/Mugi/Projects/Pulsewatch/package-lock.json) — Pin `mongodbMemoryServer.version` (`7.0.24`) and update locked dependency graph (`0` vulnerabilities).
- [server/package.json](file:///c:/Mugi/Projects/Pulsewatch/server/package.json) — Upgrade `mongoose@^9.13.4`, `zod@^4.6.7`, `mongodb-memory-server@^12.0.0`, `vitest@^4.1.12`; add `reliability:soak` script.
- [client/package.json](file:///c:/Mugi/Projects/Pulsewatch/client/package.json) — Add `three@^0.169.0`, `@fontsource/inter@^5.3.1`, `@fontsource/jetbrains-mono@^5.3.1`; upgrade `vitest@^4.1.12`.
- [.env.example](file:///c:/Mugi/Projects/Pulsewatch/.env.example) — Document `CSP_REPORT_ONLY`, `TRUST_PROXY=1`, Atlas SRV example, `MONGO_TLS`, and Mongo timeout settings.
- [server/src/config/env.js](file:///c:/Mugi/Projects/Pulsewatch/server/src/config/env.js) — Zod 4 `ctx.addIssue`/`z.NEVER` fix; add `CSP_REPORT_ONLY`, `MONGO_TLS`, `MONGO_*_TIMEOUT_MS`, `MONGO_HEARTBEAT_FREQUENCY_MS`, and `MONGO_POOL_MIN <= MONGO_POOL_MAX` check.
- [server/src/db/connection.js](file:///c:/Mugi/Projects/Pulsewatch/server/src/db/connection.js) — Explicit TLS/timeout options, `getDatabaseHealth()`, reconnect telemetry, and timer cleanup in `pingDatabase()`.
- [server/src/middleware/security.js](file:///c:/Mugi/Projects/Pulsewatch/server/src/middleware/security.js) — Implement `buildCspDirectives()`, enable restrictive Helmet CSP (`reportOnly` configurable), set `X-Frame-Options: DENY`, `HSTS`, `COOP`, `CORP`, `Referrer-Policy`.
- [server/src/middleware/errorHandler.js](file:///c:/Mugi/Projects/Pulsewatch/server/src/middleware/errorHandler.js) — Map Mongo/Mongoose topology/selection/network errors cleanly to `503 Database temporarily unavailable`.
- [server/src/index.js](file:///c:/Mugi/Projects/Pulsewatch/server/src/index.js) — Emit startup warnings in production for broad `TRUST_PROXY=true`, active `CSP_REPORT_ONLY=true`, or non-HTTPS `CLIENT_ORIGIN`.
- [server/src/utils/logger.js](file:///c:/Mugi/Projects/Pulsewatch/server/src/utils/logger.js) — Redact `mongodb(+srv)://user:pass@` inside logged Error messages and string fields.
- [server/src/security/safeHttpClient.js](file:///c:/Mugi/Projects/Pulsewatch/server/src/security/safeHttpClient.js) — Immediately `res.destroy()` redirect streams instead of draining bodies; classify non-HTTP(S) redirect hops (`INVALID_URL` when `hop > 0`) as `policy_rejected`.
- [server/src/engine/persistenceWriter.js](file:///c:/Mugi/Projects/Pulsewatch/server/src/engine/persistenceWriter.js) & [server/src/services/monitorService.js](file:///c:/Mugi/Projects/Pulsewatch/server/src/services/monitorService.js) — Replace Mongoose 9 deprecated `{ new: true }` with `{ returnDocument: 'after' }`.
- [server/src/engine/scheduler.js](file:///c:/Mugi/Projects/Pulsewatch/server/src/engine/scheduler.js) — Expose read-only `getMetrics()` telemetry (`scheduledCount`, `dispatchedCount`, `avgLatenessMs`, `maxLatenessMs`) for soak observability.
- [server/src/validators/monitorValidator.js](file:///c:/Mugi/Projects/Pulsewatch/server/src/validators/monitorValidator.js) — Migrate Zod 3 `{ invalid_type_error }` to Zod 4 `{ error }` handler preserving exact field messages.
- [client/index.html](file:///c:/Mugi/Projects/Pulsewatch/client/index.html) & [client/src/main.jsx](file:///c:/Mugi/Projects/Pulsewatch/client/src/main.jsx) — Remove Google Fonts CDN tags; import local `@fontsource/inter` and `@fontsource/jetbrains-mono`.
- [client/src/components/visuals/FacetShardCanvas.jsx](file:///c:/Mugi/Projects/Pulsewatch/client/src/components/visuals/FacetShardCanvas.jsx) — Replace jsDelivr CDN import with local `await import('three')`.
- [client/vite.config.js](file:///c:/Mugi/Projects/Pulsewatch/client/vite.config.js) — Set `build: { assetsInlineLimit: 0 }` so small font subsets are not `data:`-inlined under strict `font-src 'self'`.
- [server/tests/helpers/testDb.js](file:///c:/Mugi/Projects/Pulsewatch/server/tests/helpers/testDb.js), [server/tests/configAndDb.test.js](file:///c:/Mugi/Projects/Pulsewatch/server/tests/configAndDb.test.js), [server/tests/authAndMonitors.test.js](file:///c:/Mugi/Projects/Pulsewatch/server/tests/authAndMonitors.test.js), [server/tests/engineAndAnalytics.test.js](file:///c:/Mugi/Projects/Pulsewatch/server/tests/engineAndAnalytics.test.js), [server/tests/securityAndSsrf.test.js](file:///c:/Mugi/Projects/Pulsewatch/server/tests/securityAndSsrf.test.js) — Windows `EPERM` test binary fallback plus regression tests for Zod 4 errors, CSP/security headers, WS+polling Socket.IO, DB `503` mapping, log redaction, and expanded SSRF vectors.

### Added Files
- [SECURITY_HARDENING_BASELINE.md](file:///c:/Mugi/Projects/Pulsewatch/SECURITY_HARDENING_BASELINE.md)
- [DEPENDENCY_MIGRATION_REPORT.md](file:///c:/Mugi/Projects/Pulsewatch/DEPENDENCY_MIGRATION_REPORT.md)
- [CSP_CONFIGURATION_REPORT.md](file:///c:/Mugi/Projects/Pulsewatch/CSP_CONFIGURATION_REPORT.md)
- [RELIABILITY_TEST_REPORT.md](file:///c:/Mugi/Projects/Pulsewatch/RELIABILITY_TEST_REPORT.md)
- [PRODUCTION_READINESS_CHECKLIST.md](file:///c:/Mugi/Projects/Pulsewatch/PRODUCTION_READINESS_CHECKLIST.md)
- [SECURITY_HARDENING_REPORT.md](file:///c:/Mugi/Projects/Pulsewatch/SECURITY_HARDENING_REPORT.md)
- [docs/STAGING_DEPLOYMENT_GUIDE.md](file:///c:/Mugi/Projects/Pulsewatch/docs/STAGING_DEPLOYMENT_GUIDE.md)
- [docs/INFRASTRUCTURE_SECURITY.md](file:///c:/Mugi/Projects/Pulsewatch/docs/INFRASTRUCTURE_SECURITY.md)
- [docs/proxy/nginx-pulsewatch.conf](file:///c:/Mugi/Projects/Pulsewatch/docs/proxy/nginx-pulsewatch.conf)
- [docs/proxy/Caddyfile](file:///c:/Mugi/Projects/Pulsewatch/docs/proxy/Caddyfile)
- [server/tests/reliability.test.js](file:///c:/Mugi/Projects/Pulsewatch/server/tests/reliability.test.js)
- [server/src/scripts/soakTest.js](file:///c:/Mugi/Projects/Pulsewatch/server/src/scripts/soakTest.js)

---

## 4. Final Post-Edit Verification Ledger

- `npm run lint`: **PASS** (Exit 0; 0 errors, 0 warnings)
- `npm test`: **PASS** (Exit 0; Server 5 files / **25/25** tests in `50.24s`; Client 1 file / **9/9** tests in `12.43s`; 0 skipped)
- `npm run build`: **PASS** (Exit 0; 610 modules in `7.13s`)
- `npm audit --omit=dev` & `npm audit`: **PASS** (`found 0 vulnerabilities`)
- Secret scan: **PASS** (no real credentials or private keys in repo)
- Production-mode Chromium verification (`http://127.0.0.1:5065`): **PASS** (Three.js canvas `570x698`, all fonts local, `0` CSP violations, `0` external origins, `Live` Socket.IO active)
- 60-second local soak (`SOAK_DURATION_MS=60000`): **PASS** (`305/305` checks persisted, `0` errors/drops, `-2.98 MB` heap delta)

---

## 5. Manual Blockers Required Before Production Sign-Off

1. **Provision MongoDB Atlas M10+ Staging Cluster & PITR:** Enable Cloud Backup snapshots + PITR, restrict network access (IP allowlist / PrivateLink), create least-privilege `pulsewatch_staging_app` credentials.
2. **Execute Live Backup Restore Drill:** Follow [docs/STAGING_DEPLOYMENT_GUIDE.md](file:///c:/Mugi/Projects/Pulsewatch/docs/STAGING_DEPLOYMENT_GUIDE.md) §6 against an actual Atlas staging backup into a separate recovery database and record measured RTO/RPO.
3. **Deploy Single-Instance Staging Backend Behind HTTPS/WSS Proxy:** Use [nginx-pulsewatch.conf](file:///c:/Mugi/Projects/Pulsewatch/docs/proxy/nginx-pulsewatch.conf) or [Caddyfile](file:///c:/Mugi/Projects/Pulsewatch/docs/proxy/Caddyfile) with `TRUST_PROXY=1`, `NODE_ENV=production`, `CSP_REPORT_ONLY=false`, `SCHEDULER_ENABLED=true`, and verify `Secure` cookies + `wss://` upgrade + strict CSP on the HTTPS staging domain.
4. **Enforce & Verify Host/VPC Egress Firewall:** Apply `nftables`/Security Group egress CIDR blocks from [docs/INFRASTRUCTURE_SECURITY.md](file:///c:/Mugi/Projects/Pulsewatch/docs/INFRASTRUCTURE_SECURITY.md) §2 and confirm metadata (`169.254.169.254`), loopback, and RFC1918 destinations fail from the app UID while public HTTPS succeeds.
5. **Run Full 30-Minute Staging Soak:** Execute `SOAK_DURATION_MS=1800000` (`npm --workspace=server run reliability:soak`) against the isolated Atlas staging environment and record results in [RELIABILITY_TEST_REPORT.md](file:///c:/Mugi/Projects/Pulsewatch/RELIABILITY_TEST_REPORT.md).
