# PulseWatch Production Readiness Acceptance Checklist

**Date:** 2026-12-12  
**Baseline Commit:** `4ad7db1` (`main` + hardened working tree)  
**Overall Readiness Verdict:** **CONDITIONAL GO FOR STAGING** (All code-level P0/P1/P2 findings remediated and verified locally; external Render/Atlas operator actions, deployment of hardened code, and 30-minute live staging soak remain).

---

## Acceptance Criteria Matrix

| Requirement | Acceptance Criteria | Status | Verification Evidence |
|---|---|---|---|
| **P0 Code Findings** | All validated code findings resolved and regression-tested | **PASS** | `PW-P0-02`, `PW-P0-04`, `PW-P0-05` code fixes implemented and passing (`32/32` server, `12/12` client) |
| **Atlas Network Restrictions (`PW-P0-01`)** | `0.0.0.0/0` removed; Render regional CIDRs / PrivateLink active & externally verified | **OPERATOR ACTION REQUIRED** | Runbook in [SECURITY_HARDENING.md](file:///c:/Mugi/Projects/Pulsewatch/docs/SECURITY_HARDENING.md#L48-L78); external negative/positive checks pending |
| **Runtime DB Permissions (`PW-P0-02`)** | Least-privilege `readWrite`-only runtime user scoped to target DB verified | **OPERATOR ACTION REQUIRED** | App decoupling verified locally (`configAndDb.test.js`); live Atlas user rotation pending ([DATABASE_BOOTSTRAP_AND_PERMISSIONS.md](file:///c:/Mugi/Projects/Pulsewatch/docs/DATABASE_BOOTSTRAP_AND_PERMISSIONS.md)) |
| **Database Bootstrap (`PW-P0-02`)** | Separated from ordinary runtime startup | **PASS** | `npm run db:bootstrap` (`bootstrapDb.js`); `index.js` runs read-only `verifyDatabaseReady()` |
| **Production Environment (`PW-P0-04`)** | Fail-fast validation verified (`https://` `CLIENT_ORIGIN`, `>=64`-char strong `SESSION_SECRET`, no localhost/HTTP) | **PASS (Code) / VERIFY LIVE** | Unit-tested in `configAndDb.test.js`; Render dashboard secrets require operator audit |
| **Socket Authentication (`PW-P0-05`)** | Expiry, sliding renewal, and revocation verified | **PASS** | Tested in `engineAndAnalytics.test.js` (`disconnects expired Socket.IO sessions, respects sliding renewal, and revokes other sessions on password change`) |
| **Login Lockout (`PW-P0-05`)** | Concurrency-safe `$inc` lockout verified | **PASS** | 5-way concurrent login lockout test in `authAndMonitors.test.js` |
| **Backup / PITR (`PW-P0-03`)** | Atlas `M10+` backup/PITR enabled and restore drill completed (`RPO <= 5m`, `RTO <= 30m`) | **OPERATOR ACTION REQUIRED** | Procedure documented in [BACKUP_AND_RESTORE_RUNBOOK.md](file:///c:/Mugi/Projects/Pulsewatch/docs/BACKUP_AND_RESTORE_RUNBOOK.md) |
| **Render Availability (`PW-P1-01`)** | Always-on plan (`starter`+) with `numInstances: 1` verified | **OPERATOR ACTION REQUIRED** | `render.yaml` remains `plan: free`, `numInstances: 1` pending operator upgrade |
| **Scheduler Recovery (`PW-P1-02`)** | Verified under restart, future/overdue slots, and batched reconciliation | **PASS** | Tested across 303 monitors with `0` `PingLog.findOne` calls in `engineAndAnalytics.test.js` |
| **Incident Processing (`PW-P1-03`)** | Bounded streaming processing verified | **PASS** | Tested across `12,000` logs with cursor pagination in `engineAndAnalytics.test.js` |
| **Realtime Updates (`PW-P1-04`)** | Coalesced invalidations; no invalidation storm | **PASS** | 20-event burst test + reconnect `refreshAllVisible` test in `App.test.jsx` |
| **Monitor Pagination (`PW-P1-04`)** | Full supported quota (`>100` up to `500`) accessible | **PASS** | `useAllMonitors` + 125-monitor cursor pagination test in `App.test.jsx` |
| **Cache Consistency (`PW-P1-05`)** | Stale `configVersion` updates rejected; `PingLog` preserved | **PASS** | Verified in `engineAndAnalytics.test.js` |
| **Observability (`PW-P1-06`)** | Structured access logs, `X-Request-Id`, redacted stacks/codes, authenticated `/api/dashboard/diagnostics`, fatal process handlers | **PASS** | Verified in `configAndDb.test.js` and `authAndMonitors.test.js` |
| **Soak Testing (`PW-P1-07`)** | 30-minute live Atlas staging soak passed | **OPERATOR ACTION REQUIRED** | Procedure in [STAGING_SOAK_TEST.md](file:///c:/Mugi/Projects/Pulsewatch/docs/STAGING_SOAK_TEST.md) |
| **Responsive Design (`PW-P2-01`)** | `375x812`, `768x800`, `970x800`, `1280x800`, `1440x900` verified | **PASS** | Verified via browser automation against local dev server (and pre-change staging probe) |
| **Bundle Optimization (`PW-P2-02`)** | Entry JS reduced and measured (`36.46 kB` / `11.94 kB` gzip) | **PASS** | Verified in `npm run build` (`vite build`) |
| **Asset Caching & Runtime (`PW-P2-03`)** | `immutable` `/assets/*`, `no-cache` HTML, RAF pause on hidden tab, `useInfiniteQuery` history | **PASS** | Verified in `authAndMonitors.test.js` and `App.test.jsx` |
| **Security Regression** | All baseline security controls preserved & tested | **PASS** | `securityAndSsrf.test.js` (7/7), `authAndMonitors.test.js` (7/7), `npm audit` (0 vulns) |
| **Documentation** | All 9 operational & hardening runbooks + final report complete | **PASS** | Complete in `docs/` |
