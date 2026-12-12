# PulseWatch — Production Readiness Master Audit (Phase 0)

**Audit Type:** Read-Only Engineering, Security, SRE, DBRE & QA Assessment  
**Date:** 2026-12-12  
**Repository Commit:** `4ad7db1` (`Render build log fixed`)  
**Architecture Baseline:** Node.js / Express + React / Vite + MongoDB Atlas (Mongoose) + Socket.IO + Single-Instance Fixed-Slot Scheduler on Render Combined Web Service  

---

## 1. Executive Summary & Overall Readiness Assessment

**Overall Verdict:** **CONDITIONAL GO FOR STAGING ONLY — NOT READY FOR PRODUCTION**

PulseWatch has a well-structured MVP codebase that faithfully implements the core security and reliability architecture in [IMPLEMENTATION_BLUEPRINT.md](file:///c:/Mugi/Projects/Pulsewatch/IMPLEMENTATION_BLUEPRINT.md) and [docs/decisions.md](file:///c:/Mugi/Projects/Pulsewatch/docs/decisions.md). All re-run automated repository checks pass cleanly on the current working tree:

| Verification Check | Command | Current Result (Observed 2026-12-12) | Scope / Limitation |
|---|---|---|---|
| ESLint | `npm run lint` | **PASS** (exit `0`, `0` errors/warnings across `server` and `client`) | Static analysis only |
| Backend Tests | `npm test` (`@pulsewatch/server`) | **PASS** (`5` files, **25/25** tests passed in `50.71s`, `0` skipped) | Uses `mongodb-memory-server` / local `mongod` + stubbed HTTP/DNS where noted |
| Frontend Tests | `npm test` (`@pulsewatch/client`) | **PASS** (`1` file, **9/9** tests passed in `10.29s`, `0` skipped) | Uses `jsdom` + mocked API/Socket layers (`App.test.jsx`) |
| Production Build | `npm run build` | **PASS** (`610` modules transformed in `6.52s`) | Emits Vite chunk-size warning (`index-BDPbX3Iv.js` = `827.77 kB`) |
| Dependency Audit | `npm audit` & `npm audit --omit=dev` | **PASS** (`0` vulnerabilities in both) | Current lockfile only |
| Secret Scan & Gitignore | `git grep` & `git check-ignore -v` | **PASS** (`0` tracked secrets; `.env` & `server/atlas-credentials.env` gitignored) | Untracked local `.env` files exist on workstation (uninspected) |

### Repository Verification vs. Live Infrastructure Verification

- **Repository Verification (Directly Observed):** All code paths, schemas, middleware, scheduler/executor logic, client bundles, and automated tests in this workspace were directly inspected and re-verified.
- **Live Infrastructure Verification (Not Verifiable in Read-Only Local Audit):** Live MongoDB Atlas network access rules, live Atlas DB user roles, Atlas cluster tier (`M0` vs `M10+`), Cloud Backup / Point-in-Time Recovery (PITR) snapshots, live Render environment secrets (`MONGODB_URI`, `SESSION_SECRET`, `CLIENT_ORIGIN`), Render plan tier (`free` vs `starter+`), and live HTTPS/WSS/egress behavior cannot be verified from the repository alone. Historical evidence in [ATLAS_LIVE_INTEGRATION_REPORT.md](file:///c:/Mugi/Projects/Pulsewatch/ATLAS_LIVE_INTEGRATION_REPORT.md) and [docs/RENDER_STAGING_DEPLOYMENT.md](file:///c:/Mugi/Projects/Pulsewatch/docs/RENDER_STAGING_DEPLOYMENT.md) documents several **unresolved P0/P1 infrastructure blockers** (`0.0.0.0/0` IP access, `atlasAdmin` runtime user, `M0` tier without PITR, `plan: free` 15-minute idle spin-down, and unexecuted 30-minute staging soak / backup restore drill).

---

## 2. Detailed Findings Register

### P0 — Security and Data Protection

---

#### Finding PW-P0-01: MongoDB Atlas Network Access Restriction Unverified / Historically Open (`0.0.0.0/0`)
1. **Finding ID:** `PW-P0-01`
2. **Priority:** `P0`
3. **Category:** Security & Data Protection — Atlas Network Restrictions
4. **Actual Evidence from Repository:**
   - [ATLAS_LIVE_INTEGRATION_REPORT.md](file:///c:/Mugi/Projects/Pulsewatch/ATLAS_LIVE_INTEGRATION_REPORT.md#L22) reports: *"IP Access List currently permits `0.0.0.0/0` (screenshot-verified)"* and §7 line 103 directs removing `0.0.0.0/0`.
   - [docs/RENDER_STAGING_DEPLOYMENT.md](file:///c:/Mugi/Projects/Pulsewatch/docs/RENDER_STAGING_DEPLOYMENT.md#L134-L140) and §13 line 200 explain that Render Free/Starter services use shared dynamic regional outbound CIDRs (no static IP or PrivateLink without paid tiers), requiring explicit regional CIDR allowlisting and deletion of `0.0.0.0/0`.
   - [render.yaml](file:///c:/Mugi/Projects/Pulsewatch/render.yaml#L9) specifies `plan: free` with `MONGODB_URI` marked `sync: false`.
5. **Affected Files and Code Locations:**
   - [ATLAS_LIVE_INTEGRATION_REPORT.md](file:///c:/Mugi/Projects/Pulsewatch/ATLAS_LIVE_INTEGRATION_REPORT.md#L22)
   - [docs/RENDER_STAGING_DEPLOYMENT.md](file:///c:/Mugi/Projects/Pulsewatch/docs/RENDER_STAGING_DEPLOYMENT.md#L132-L140)
   - [docs/STAGING_DEPLOYMENT_GUIDE.md](file:///c:/Mugi/Projects/Pulsewatch/docs/STAGING_DEPLOYMENT_GUIDE.md#L37-L40)
6. **Root Cause:** Initial Atlas cluster setup used `0.0.0.0/0` for local development convenience, and live Atlas Network Access configuration is outside version control.
7. **Security or Operational Impact:** Any internet host knowing or discovering database credentials could reach the Atlas cluster directly, bypassing Render edge controls and exposing admin credentials, sessions, and monitor configurations.
8. **Verification Status:** **Not verifiable live** (confirmed as an open blocker in historical live integration documentation).
9. **Recommended Minimal Remediation:** Keep `connection.js` TLS enforcement intact; restrict Atlas IP Access List strictly to Render's regional outbound CIDR blocks (or PrivateLink/static NAT egress on dedicated production tiers) and remove `0.0.0.0/0`.
10. **Regression Tests Required:** Live connection verification from deployed Render instance + negative connection check from a non-allowlisted external IP verifying connection refusal/timeout.
11. **Acceptance Criteria:** `0.0.0.0/0` is absent from Atlas Network Access; only Render outbound CIDRs (or PrivateLink) are active; `/health` returns `200 {"status":"ready","db":"up"}` from Render.
12. **External Actions Required from Operator:**
    - Retrieve Render outbound CIDRs (**Render Dashboard -> Service -> Connect -> Outbound**).
    - Add those CIDRs in **MongoDB Atlas -> Security -> Network Access -> IP Access List** and delete `0.0.0.0/0`.

---

#### Finding PW-P0-02: Database Least-Privilege Violation & Startup `collMod` Privilege Coupling
1. **Finding ID:** `PW-P0-02`
2. **Priority:** `P0`
3. **Category:** Security & Data Protection — Database Least-Privilege Access
4. **Actual Evidence from Repository:**
   - [server/src/index.js](file:///c:/Mugi/Projects/Pulsewatch/server/src/index.js#L27) unconditionally executes `await bootstrapDatabase();` on every runtime startup.
   - [server/src/db/bootstrap.js](file:///c:/Mugi/Projects/Pulsewatch/server/src/db/bootstrap.js#L21-L55) invokes `db.createCollection()`, `db.command({ collMod: ... })`, and `model.createIndexes()` on `users`, `sessions`, `monitors`, and `pinglogs`.
   - [ATLAS_LIVE_INTEGRATION_REPORT.md](file:///c:/Mugi/Projects/Pulsewatch/ATLAS_LIVE_INTEGRATION_REPORT.md#L22) documents that the tested Atlas runtime user held `atlasAdmin@admin`.
   - [docs/STAGING_DEPLOYMENT_GUIDE.md](file:///c:/Mugi/Projects/Pulsewatch/docs/STAGING_DEPLOYMENT_GUIDE.md#L32-L35) explicitly warns that `readWrite`-only runtime users cannot execute `collMod` / `createCollection` if `bootstrapDatabase()` runs on every boot.
5. **Affected Files and Code Locations:**
   - [server/src/index.js](file:///c:/Mugi/Projects/Pulsewatch/server/src/index.js#L26-L27)
   - [server/src/db/bootstrap.js](file:///c:/Mugi/Projects/Pulsewatch/server/src/db/bootstrap.js#L21-L58)
   - [docs/STAGING_DEPLOYMENT_GUIDE.md](file:///c:/Mugi/Projects/Pulsewatch/docs/STAGING_DEPLOYMENT_GUIDE.md#L32-L35)
6. **Root Cause:** Schema validation and index provisioning (`bootstrapDatabase()`) are coupled directly into the production HTTP server boot path rather than gated as an admin/deploy-time migration step, pressuring operators to grant elevated `dbAdmin` or `atlasAdmin` roles to the runtime app user.
7. **Security or Operational Impact:**
   - If runtime credentials remain `atlasAdmin`, any server-side compromise grants cluster-wide administrative control across all databases and users.
   - Conversely, if an operator provisions a strict `readWrite`-only runtime user without decoupling `bootstrapDatabase()`, `server/src/index.js` will fail to boot with MongoDB authorization errors on `collMod`.
8. **Verification Status:** **Confirmed** (code-level startup coupling in `index.js`/`bootstrap.js`) and **Not verifiable live** (actual Atlas DB user permissions in staging/prod).
9. **Recommended Minimal Remediation:**
   - Add an explicit opt-in or separate CLI script (`npm run db:bootstrap` or `DB_BOOTSTRAP_ON_START=false` in production after initial provisioning) so runtime processes can operate strictly with `readWrite` on the single target database (`pulsewatch_prod` / `pulsewatch_staging`), OR document and enforce a custom single-DB role limited to `readWrite` + `collMod`/`createCollection`/`createIndex` on that single DB only (never `atlasAdmin`/`root`). Separating bootstrap from runtime boot is cleaner and safer.
10. **Regression Tests Required:** Integration test verifying app boot succeeds with `DB_BOOTSTRAP_ON_START=false` against an already-bootstrapped DB, and a test verifying `bootstrapDatabase()` still enforces `$jsonSchema` and indexes when explicitly invoked.
11. **Acceptance Criteria:** Runtime `MONGODB_URI` uses a dedicated user scoped exclusively to the single application database with `readWrite` only (no `atlasAdmin`, `readWriteAnyDatabase`, or cluster-wide roles), and `server/src/index.js` boots cleanly without `collMod` authorization failures.
12. **External Actions Required from Operator:**
    - In **Atlas -> Security -> Database Access**, create a dedicated least-privilege runtime user scoped strictly to the target database (and separate staging/production databases), and rotate/delete `atlasAdmin` runtime credentials.

---

#### Finding PW-P0-03: Backup Configuration & Restore Readiness Blocked on Atlas Shared/M0 Tier
1. **Finding ID:** `PW-P0-03`
2. **Priority:** `P0`
3. **Category:** Security & Data Protection — Backup Configuration & Restore Readiness
4. **Actual Evidence from Repository:**
   - [ATLAS_LIVE_INTEGRATION_REPORT.md](file:///c:/Mugi/Projects/Pulsewatch/ATLAS_LIVE_INTEGRATION_REPORT.md#L23) and [§7](file:///c:/Mugi/Projects/Pulsewatch/ATLAS_LIVE_INTEGRATION_REPORT.md#L97-L105) confirm the tested cluster has a `500` connection cap, `hostInfo: Unauthorized`, and `mem.resident: 0` (Atlas `M0 Free` / shared tier), where **Continuous Cloud Backups and PITR are not supported**.
   - [docs/RENDER_STAGING_DEPLOYMENT.md](file:///c:/Mugi/Projects/Pulsewatch/docs/RENDER_STAGING_DEPLOYMENT.md#L4) and [§13](file:///c:/Mugi/Projects/Pulsewatch/docs/RENDER_STAGING_DEPLOYMENT.md#L202) acknowledge `M0` lacks Cloud Backup/PITR.
   - [PRODUCTION_READINESS_CHECKLIST.md](file:///c:/Mugi/Projects/Pulsewatch/PRODUCTION_READINESS_CHECKLIST.md#L46-L47) marks `M10+` provisioning and the restore drill (`docs/STAGING_DEPLOYMENT_GUIDE.md` §6) as `[BLOCKED]`.
5. **Affected Files and Code Locations:**
   - [ATLAS_LIVE_INTEGRATION_REPORT.md](file:///c:/Mugi/Projects/Pulsewatch/ATLAS_LIVE_INTEGRATION_REPORT.md#L95-L106)
   - [docs/STAGING_DEPLOYMENT_GUIDE.md](file:///c:/Mugi/Projects/Pulsewatch/docs/STAGING_DEPLOYMENT_GUIDE.md#L21-L30)
   - [docs/STAGING_DEPLOYMENT_GUIDE.md](file:///c:/Mugi/Projects/Pulsewatch/docs/STAGING_DEPLOYMENT_GUIDE.md#L106-L136)
6. **Root Cause:** Staging/dev provisioning uses Atlas `M0 Free` / shared tier, which cannot execute automated Cloud Backup snapshots or oplog-based Point-in-Time Recovery.
7. **Security or Operational Impact:** Accidental deletion, operator error, or data corruption in production cannot be recovered to a recent point in time; RPO/RTO targets (`RPO <= 5m`, `RTO <= 30m`) are unachievable and untested.
8. **Verification Status:** **Not verifiable live** (confirmed unsupported on documented `M0` tier; restore drill unexecuted).
9. **Recommended Minimal Remediation:** No code changes needed; upgrade the production (and pre-prod verification) Atlas cluster to `M10+` Dedicated Replica Set, enable Continuous Cloud Backup + PITR, and execute the restore drill in [docs/STAGING_DEPLOYMENT_GUIDE.md](file:///c:/Mugi/Projects/Pulsewatch/docs/STAGING_DEPLOYMENT_GUIDE.md#L106-L136) into an isolated recovery database.
10. **Regression Tests Required:** Post-restore verification script/checks confirming document counts, `P2_checkedAt_ttl`, `P3_checkId_unique`, `$jsonSchema` validators, and `/health` + `/api/monitors` read smoke tests against the restored DB.
11. **Acceptance Criteria:** Atlas `M10+` cluster running with Cloud Backup + PITR enabled; documented restore drill completed to an isolated recovery DB with recorded RTO (`<= 30m`) and RPO (`<= 5m`).
12. **External Actions Required from Operator:**
    - Upgrade Atlas cluster to `M10+`, enable Continuous Cloud Backup & PITR, execute the restore drill, and record RTO/RPO evidence.

---

#### Finding PW-P0-04: Secret Management & Production `CLIENT_ORIGIN` Non-Fail-Fast Fallback
1. **Finding ID:** `PW-P0-04`
2. **Priority:** `P0`
3. **Category:** Security & Data Protection — Secret Management & Credential Exposure
4. **Actual Evidence from Repository:**
   - Tracked-file secret scan (`git grep`) returned zero hardcoded credentials, private keys, or real `MONGODB_URI` strings. `.gitignore` (`*.env`, `!.env.example`) ignores `.env` and `server/atlas-credentials.env` (verified via `git check-ignore -v`).
   - However, in [server/src/config/env.js](file:///c:/Mugi/Projects/Pulsewatch/server/src/config/env.js#L44) and [lines 85–91](file:///c:/Mugi/Projects/Pulsewatch/server/src/config/env.js#L85-L91), `CLIENT_ORIGIN` defaults to `'http://localhost:5173'` even in `NODE_ENV=production` if both `CLIENT_ORIGIN` and `RENDER_EXTERNAL_URL` are unset.
   - [server/src/index.js](file:///c:/Mugi/Projects/Pulsewatch/server/src/index.js#L21-L23) only logs a warning (`config.non_https_origin_in_production`) rather than failing fast.
   - [server/src/middleware/security.js](file:///c:/Mugi/Projects/Pulsewatch/server/src/middleware/security.js#L25-L43) derives `upgradeInsecureRequests` from `allHttps` (`config.allowedOrigins.every(o => o.startsWith('https://'))`), so a `http://` fallback silently disables `upgrade-insecure-requests` and breaks CORS/CSRF/Socket.IO on the real domain.
   - Additionally, `server/atlas-credentials.env` is present locally on disk in `server/` (untracked and gitignored; contents not read).
5. **Affected Files and Code Locations:**
   - [server/src/config/env.js](file:///c:/Mugi/Projects/Pulsewatch/server/src/config/env.js#L44-L118)
   - [server/src/index.js](file:///c:/Mugi/Projects/Pulsewatch/server/src/index.js#L12-L24)
   - [server/src/middleware/security.js](file:///c:/Mugi/Projects/Pulsewatch/server/src/middleware/security.js#L25-L43)
6. **Root Cause:** Development-friendly default (`http://localhost:5173`) is permitted by `envSchema` in production without a `.superRefine()` guard rejecting localhost/HTTP origins when `NODE_ENV === 'production'`.
7. **Security or Operational Impact:** Deploying to any production environment where `CLIENT_ORIGIN` is omitted and `RENDER_EXTERNAL_URL` is absent (or misconfigured as `http://`) leaves CORS, Socket.IO origin checks, CSRF checks, and CSP `upgrade-insecure-requests` misaligned or degraded instead of failing fast at startup.
8. **Verification Status:** **Confirmed** (code-level non-fail-fast `CLIENT_ORIGIN` default in production) and **Not verifiable live** (live Render `SESSION_SECRET` / `MONGODB_URI` / absence of `ADMIN_PASSWORD`).
9. **Recommended Minimal Remediation:** In `envSchema.superRefine` ([server/src/config/env.js](file:///c:/Mugi/Projects/Pulsewatch/server/src/config/env.js#L66-L81)), require explicit `CLIENT_ORIGIN` (or `RENDER_EXTERNAL_URL`) when `NODE_ENV === 'production'` (or allow opt-in `ALLOW_LOCAL_HTTP_PROD=true` solely for local production smoke tests like `soakTest.js`), and reject `http://localhost` defaults in production. Also remove local `server/atlas-credentials.env` once credentials are rotated into Render/secret manager.
10. **Regression Tests Required:** Unit test in [server/tests/configAndDb.test.js](file:///c:/Mugi/Projects/Pulsewatch/server/tests/configAndDb.test.js) asserting `loadConfig({ NODE_ENV: 'production', MONGODB_URI: ..., SESSION_SECRET: ... })` throws when neither `CLIENT_ORIGIN` nor `RENDER_EXTERNAL_URL` is provided.
11. **Acceptance Criteria:** Production boot fails fast on missing/HTTP `CLIENT_ORIGIN`; Render environment contains unique `>= 64`-char `SESSION_SECRET`, least-privilege `MONGODB_URI`, exact `https://` `CLIENT_ORIGIN`, and **no** `ADMIN_PASSWORD` runtime variable.
12. **External Actions Required from Operator:**
    - Verify in Render Dashboard that `SESSION_SECRET` is unique per environment (not copied from local `.env`), `ADMIN_PASSWORD` is unset after initial `seed:admin`, and delete/rotate local `server/atlas-credentials.env`.

---

#### Finding PW-P0-05: Long-Lived Socket.IO Connections Do Not Enforce Session Expiry & Host Egress Firewall Missing on Render Free/Starter
1. **Finding ID:** `PW-P0-05`
2. **Priority:** `P0`
3. **Category:** Security & Data Protection — Authentication, Session & Authorization Security
4. **Actual Evidence from Repository:**
   - [server/src/realtime/socketServer.js](file:///c:/Mugi/Projects/Pulsewatch/server/src/realtime/socketServer.js#L45-L96) validates the session token (`validateSessionFn(rawSid)`) **only once** inside `io.use` at initial handshake. Once connected, `socket` stores `socket.data.principal` (`userId`, `ownerId`, `sessionId`) without storing `expiresAt` or scheduling/checking session expiration. Only explicit `POST /api/auth/logout` or `POST /api/auth/change-password` triggers `disconnectRevokedSessions`.
   - [server/src/services/authService.js](file:///c:/Mugi/Projects/Pulsewatch/server/src/services/authService.js#L46-L59) updates `failedLoginCount` via read-then-`$set` (`{ $set: { failedLoginCount: nextFailCount, lockedUntil } }`) instead of atomic `$inc`, allowing concurrent login requests to lose failure increments.
   - [docs/RENDER_STAGING_DEPLOYMENT.md](file:///c:/Mugi/Projects/Pulsewatch/docs/RENDER_STAGING_DEPLOYMENT.md#L203) confirms Render Free containers do not expose host `nftables`/VPC egress firewalls, meaning production SSRF defense-in-depth (`IMPLEMENTATION_BLUEPRINT.md` §6.4 / §6.7) relies solely on L7 checks (`urlValidator.js`, `ipPolicy.js`, `safeHttpClient.js`).
5. **Affected Files and Code Locations:**
   - [server/src/realtime/socketServer.js](file:///c:/Mugi/Projects/Pulsewatch/server/src/realtime/socketServer.js#L45-L116)
   - [server/src/services/authService.js](file:///c:/Mugi/Projects/Pulsewatch/server/src/services/authService.js#L44-L74)
   - [docs/RENDER_STAGING_DEPLOYMENT.md](file:///c:/Mugi/Projects/Pulsewatch/docs/RENDER_STAGING_DEPLOYMENT.md#L203)
6. **Root Cause:** Socket.IO connection lifecycle lacks periodic/scheduled expiration re-validation against `Session` TTL, and login failure counter uses non-atomic write. On PaaS free/starter tiers, host-level egress firewall controls are unavailable.
7. **Security or Operational Impact:**
   - A browser tab kept open past the 7-day `SESSION_TTL_MS` (or whose session expires via DB TTL without clicking Logout) continues receiving real-time `monitor:status` and lifecycle events indefinitely over an open WebSocket until the process restarts or socket drops.
   - Concurrent brute-force attempts within the rate-limit window can undercount `failedLoginCount`.
   - Without host/VPC egress firewalling, any hypothetical future Node/dependency parser bug would lack network-layer containment.
8. **Verification Status:** **Confirmed** (code inspection for socket expiry & non-atomic `failedLoginCount`; documented platform limitation for Render Free/Starter egress firewall).
9. **Recommended Minimal Remediation:**
   - In `socketServer.js`: attach `expiresAt` from `principal` to `socket.data.principal`, and either set a per-socket expiry timer (capped at `2^31 - 1` ms) or run a lightweight periodic sweep (e.g., every 15 minutes) that re-validates or disconnects sockets whose `expiresAt <= Date.now()` unless renewed by active HTTP activity (check DB session `expiresAt` before disconnecting).
   - In `authService.js`: use atomic `User.findOneAndUpdate({ _id: user._id }, { $inc: { failedLoginCount: 1 }, ... })` when recording failed logins.
   - For production SSRF defense-in-depth (`IMPLEMENTATION_BLUEPRINT.md` §6.4): deploy on infrastructure supporting outbound VPC Security Groups / `nftables` ([docs/INFRASTRUCTURE_SECURITY.md](file:///c:/Mugi/Projects/Pulsewatch/docs/INFRASTRUCTURE_SECURITY.md)) or verify Render Private Spaces / dedicated egress isolation if strict compliance is required.
10. **Regression Tests Required:**
    - Socket.IO test verifying an already-connected socket is disconnected once its underlying `Session` expires or is deleted from MongoDB (without calling `/logout`).
    - Concurrency test sending parallel invalid password attempts verifying `failedLoginCount` reaches `LOCKOUT_THRESHOLD` (`5`) accurately.
11. **Acceptance Criteria:** Expired sessions cannot continue receiving Socket.IO events; atomic failed-login counting enforced; egress firewall posture documented and verified on target production host.
12. **External Actions Required from Operator:**
    - Decide whether production stays on standard Render Web Service (accepting platform isolation + L7 SSRF controls) or moves to a host/VPC with explicit `nftables`/Security Group egress blocking (`docs/INFRASTRUCTURE_SECURITY.md` §2.4).

---

### P1 — Reliability and Observability

---

#### Finding PW-P1-01: Render Free Tier 15-Minute Spin-Down Halts Single-Instance Scheduler
1. **Finding ID:** `PW-P1-01`
2. **Priority:** `P1`
3. **Category:** Reliability & Observability — Scheduler Availability
4. **Actual Evidence from Repository:**
   - [render.yaml](file:///c:/Mugi/Projects/Pulsewatch/render.yaml#L9) explicitly sets `plan: free`.
   - [docs/RENDER_STAGING_DEPLOYMENT.md](file:///c:/Mugi/Projects/Pulsewatch/docs/RENDER_STAGING_DEPLOYMENT.md#L198) documents: *"Free web services sleep after 15 minutes without inbound HTTP requests and take ~30–60s to cold-start on the next request. Background endpoint monitoring stops while the container is asleep."*
5. **Affected Files and Code Locations:**
   - [render.yaml](file:///c:/Mugi/Projects/Pulsewatch/render.yaml#L9)
   - [docs/RENDER_STAGING_DEPLOYMENT.md](file:///c:/Mugi/Projects/Pulsewatch/docs/RENDER_STAGING_DEPLOYMENT.md#L196-L201)
6. **Root Cause:** `render.yaml` targets Render's free tier, which suspends containers when no external HTTP traffic arrives for 15 minutes (outbound checks do not keep the Render ingress idle timer alive).
7. **Security or Operational Impact:** Continuous endpoint monitoring ceases whenever the admin dashboard is closed for >15 minutes, producing false gaps in `PingLog` history, delayed outage detection, and 30–60s login/dashboard cold starts.
8. **Verification Status:** **Confirmed**.
9. **Recommended Minimal Remediation:** Change production (and always-on staging) Render service tier to `starter` (or higher always-on plan) while keeping `numInstances: 1` (`SCHEDULER_ENABLED=true`).
10. **Regression Tests Required:** Post-deploy 30-minute unattended soak/observation verifying scheduled checks continue firing with zero inbound HTTP traffic.
11. **Acceptance Criteria:** Production `render.yaml` / Render service runs on an always-on instance (`numInstances: 1`), and `PingLog` timestamps advance continuously across >30 minutes with no dashboard open.
12. **External Actions Required from Operator:**
    - Upgrade Render Web Service plan from `free` to `starter`+ before production/always-on staging sign-off.

---

#### Finding PW-P1-02: Scheduler Boot Reconstruction Ignores `lastCheckedAt` & Reconciler Executes Sequential N+1 DB Queries
1. **Finding ID:** `PW-P1-02`
2. **Priority:** `P1`
3. **Category:** Reliability & Observability — Scheduler Reliability & Recovery
4. **Actual Evidence from Repository:**
   - [server/src/engine/scheduler.js](file:///c:/Mugi/Projects/Pulsewatch/server/src/engine/scheduler.js#L88-L114) (`registerMonitor`) always sets `nextSlotMs = now + jitterMs` where `jitterMs` is uniform in `[0, min(interval, 60s)]`, ignoring `monitorDoc.lastCheckedAt`. This diverges from [BACKEND_MONITORING_ASSESSMENT.md](file:///c:/Mugi/Projects/Pulsewatch/BACKEND_MONITORING_ASSESSMENT.md#L179-L182) (*"if `lastCheckedAt + interval` is in the future, schedule at that approximate slot; if it is overdue, schedule one near-term check with staggered jitter"*).
   - [server/src/engine/scheduler.js](file:///c:/Mugi/Projects/Pulsewatch/server/src/engine/scheduler.js#L268-L300) (`reconcileWithDatabase`) loops `for (const doc of activeMonitors)` and executes `await PingLog.findOne({ monitorId: doc._id }).sort({ checkedAt: -1, _id: -1 }).lean()` sequentially for every active monitor every `60000` ms (`reconcileIntervalMs`).
5. **Affected Files and Code Locations:**
   - [server/src/engine/scheduler.js](file:///c:/Mugi/Projects/Pulsewatch/server/src/engine/scheduler.js#L88-L114)
   - [server/src/engine/scheduler.js](file:///c:/Mugi/Projects/Pulsewatch/server/src/engine/scheduler.js#L268-L300)
6. **Root Cause:** `registerMonitor` serves both brand-new monitor creation and startup/reconciler recovery without checking `lastCheckedAt`, and `reconcileWithDatabase` performs an unbatched N+1 `PingLog` scan across all active monitors on every 60s tick.
7. **Security or Operational Impact:**
   - Every deploy or restart immediately triggers redundant checks within 60 seconds for all long-interval monitors (e.g., 1h or 24h monitors), skewing sampling cadence and creating an unnecessary post-restart burst.
   - At `MAX_MONITORS_PER_OWNER = 500`, `reconcileWithDatabase()` issues up to `501` sequential MongoDB queries every 60 seconds; over WAN to Atlas (e.g., 10–20ms RTT), this consumes 5–10 seconds of sequential I/O per minute.
8. **Verification Status:** **Confirmed**.
9. **Recommended Minimal Remediation:**
   - In `registerMonitor` (or a boot-only flag `respectLastCheckedAt: true`): if `monitorDoc.lastCheckedAt` exists and `lastCheckedAt.getTime() + intervalMs > now`, set `nextSlotMs = lastCheckedAt.getTime() + intervalMs`; if overdue or null, use `now + jitterMs`.
   - In `reconcileWithDatabase`: run the `PingLog` cache-drift repair only at startup (or on a slower cadence / via a single batched `$match` + `$sort` + `$group` `$first` aggregation across `activeIds` rather than 500 sequential `findOne` calls).
10. **Regression Tests Required:**
    - Unit test in [server/tests/engineAndAnalytics.test.js](file:///c:/Mugi/Projects/Pulsewatch/server/tests/engineAndAnalytics.test.js) verifying a 3600s monitor checked 60s ago resumes at `lastCheckedAt + 3600s` on `scheduler.start()`, while an overdue monitor runs within `[0, 60s]`.
    - Test verifying reconciler cache repair uses batched/bounded queries without sequential N+1 storms.
11. **Acceptance Criteria:** Long-interval monitors retain their phase on restart without spurious extra checks; reconciler executes `O(1)`–`O(2)` DB round-trips per reconciliation cycle regardless of monitor count.
12. **External Actions Required from Operator:** None.

---

#### Finding PW-P1-03: Unbounded In-Memory `PingLog` Materialization in `getMonitorIncidents`
1. **Finding ID:** `PW-P1-03`
2. **Priority:** `P1`
3. **Category:** Reliability & Observability — Load, Memory & Incident Derivation
4. **Actual Evidence from Repository:**
   - [server/src/services/analyticsService.js](file:///c:/Mugi/Projects/Pulsewatch/server/src/services/analyticsService.js#L378-L390) (`getMonitorIncidents`) runs:
     ```js
     PingLog.find({
       monitorId: monitor._id,
       checkedAt: { $gte: windowStart, $lte: windowEnd },
     })
       .sort({ checkedAt: 1, _id: 1 })
       .select('_id status statusCode errorType checkedAt')
       .lean()
     ```
     with **no `.limit()`** and **no streaming/aggregation** across a default `30d` window.
   - [client/src/hooks/useRealtimeStatus.js](file:///c:/Mugi/Projects/Pulsewatch/client/src/hooks/useRealtimeStatus.js#L172) invalidates `['monitorIncidents', ownerId, event.monitorId]` on every `monitor:status` event.
5. **Affected Files and Code Locations:**
   - [server/src/services/analyticsService.js](file:///c:/Mugi/Projects/Pulsewatch/server/src/services/analyticsService.js#L369-L419)
   - [client/src/hooks/useRealtimeStatus.js](file:///c:/Mugi/Projects/Pulsewatch/client/src/hooks/useRealtimeStatus.js#L168-L173)
6. **Root Cause:** Incident derivation loads every raw `PingLog` in the 30-day window into a single Node.js array before scanning for consecutive `failure` runs.
7. **Security or Operational Impact:** A single monitor at a 10-second interval generates up to **259,200 `PingLog` documents** in 30 days. Materializing 259k objects into V8 heap on every `GET /api/monitors/:id/incidents` request (and re-triggering it every 10s via Socket.IO invalidation) can exhaust the 512 MB RAM ceiling on Render Free/Starter, spike Atlas network egress, and block the Node.js event loop (increasing scheduler lateness).
8. **Verification Status:** **Confirmed**.
9. **Recommended Minimal Remediation:**
   - Use MongoDB cursor streaming (`PingLog.find(...).cursor({ batchSize: 1000 })`) or query only failure logs + transition boundaries / bounded scan, AND apply keyset cursor bound (`checkedAt <= cursorTs`) directly in the MongoDB filter when paginating, or derive runs incrementally in batches of 2,000 docs instead of `.lean()` all-at-once.
   - Stop invalidating `monitorIncidents` on every `success` check event when the monitor was already healthy (only invalidate on failure or recovery transition).
10. **Regression Tests Required:** Benchmark/unit test in [server/tests/engineAndAnalytics.test.js](file:///c:/Mugi/Projects/Pulsewatch/server/tests/engineAndAnalytics.test.js) verifying `getMonitorIncidents` produces identical incident output across >10,000 logs using bounded cursor batching with bounded heap overhead.
11. **Acceptance Criteria:** `getMonitorIncidents` never loads an unbounded array of 30d `PingLog` documents into memory; peak RSS stays flat during 30d incident queries on 10s-interval monitors.
12. **External Actions Required from Operator:** None.

---

#### Finding PW-P1-04: Real-Time Invalidation Storm Can Exhaust `globalApi` Rate Limit (`300 req/min`) & Client Hardcodes `limit: 100`
1. **Finding ID:** `PW-P1-04`
2. **Priority:** `P1`
3. **Category:** Reliability & Observability — Load, Concurrency & Data Completeness
4. **Actual Evidence from Repository:**
   - [server/src/middleware/security.js](file:///c:/Mugi/Projects/Pulsewatch/server/src/middleware/security.js#L136-L140) sets `globalApi` rate limit to `max: 300` requests per `60 * 1000` ms (`5 req/sec` per IP).
   - [client/src/hooks/useRealtimeStatus.js](file:///c:/Mugi/Projects/Pulsewatch/client/src/hooks/useRealtimeStatus.js#L168-L173) fires 3–5 `queryClient.invalidateQueries(...)` calls (`summary`, `fleetUptime`, `activity`, `monitorStats`, `monitorIncidents`) synchronously on **every single `monitor:status` event**.
   - [client/src/hooks/useRealtimeStatus.js](file:///c:/Mugi/Projects/Pulsewatch/client/src/hooks/useRealtimeStatus.js#L47-L55) (`refreshAllVisible`) omits `monitorStats` and `monitorIncidents`.
   - [client/src/pages/OverviewPage.jsx](file:///c:/Mugi/Projects/Pulsewatch/client/src/pages/OverviewPage.jsx#L44), [AlertsPage.jsx](file:///c:/Mugi/Projects/Pulsewatch/client/src/pages/AlertsPage.jsx#L14), [IncidentsPage.jsx](file:///c:/Mugi/Projects/Pulsewatch/client/src/pages/IncidentsPage.jsx#L14), [AnalyticsPage.jsx](file:///c:/Mugi/Projects/Pulsewatch/client/src/pages/AnalyticsPage.jsx#L24), [StatusPagesPage.jsx](file:///c:/Mugi/Projects/Pulsewatch/client/src/pages/StatusPagesPage.jsx#L14), [ReportsPage.jsx](file:///c:/Mugi/Projects/Pulsewatch/client/src/pages/ReportsPage.jsx#L14), and [ApplicationHeader.jsx](file:///c:/Mugi/Projects/Pulsewatch/client/src/components/layout/ApplicationHeader.jsx#L71) all query `useMonitorsList({ limit: 100 })` without following `nextCursor`, despite `MAX_MONITORS_PER_OWNER = 500` ([server/src/config/env.js](file:///c:/Mugi/Projects/Pulsewatch/server/src/config/env.js#L57)).
5. **Affected Files and Code Locations:**
   - [client/src/hooks/useRealtimeStatus.js](file:///c:/Mugi/Projects/Pulsewatch/client/src/hooks/useRealtimeStatus.js#L47-L55)
   - [client/src/hooks/useRealtimeStatus.js](file:///c:/Mugi/Projects/Pulsewatch/client/src/hooks/useRealtimeStatus.js#L168-L173)
   - [server/src/middleware/security.js](file:///c:/Mugi/Projects/Pulsewatch/server/src/middleware/security.js#L136-L140)
   - [client/src/pages/OverviewPage.jsx](file:///c:/Mugi/Projects/Pulsewatch/client/src/pages/OverviewPage.jsx#L44) (and sibling pages noted above)
6. **Root Cause:** Every check completion across any monitor triggers immediate full-dashboard REST refetches (including a 7-day `PingLog.aggregate` via `/api/dashboard/fleet-uptime`), and dashboard pages fetch only a single 100-item monitor page.
7. **Security or Operational Impact:**
   - With just 20 monitors at 10-second intervals (`2 checks/sec`), an idle open dashboard triggers `>= 6 REST requests/sec` (`360+ req/min`), tripping `429 API rate limit exceeded` and hammering Atlas with continuous 7-day aggregations.
   - If an owner registers >100 monitors (up to the supported `500` quota), monitors 101–500 silently disappear from Overview KPIs, Alerts, Incidents, Global Search, and Reports.
8. **Verification Status:** **Confirmed**.
9. **Recommended Minimal Remediation:**
   - Debounce/coalesce `summary`, `fleetUptime`, and `activity` invalidations in `useRealtimeStatus.js` (e.g., max once per `5000ms` for `summary`/`activity` and once per `30000ms` for `fleetUptime`, or patch `activity` cache directly in memory for the top item).
   - Add `monitorStats` and `monitorIncidents` to `refreshAllVisible()` so socket reconnects refresh detail views.
   - Document or paginate >100 monitors on Overview/Alerts/Incidents/Search (or fetch subsequent cursor pages cleanly when `hasNextPage` is true up to `MAX_MONITORS_PER_OWNER`).
10. **Regression Tests Required:** Frontend test emitting a burst of 20 `monitor:status` events within 1 second and asserting `summary`/`fleetUptime`/`activity` refetches are coalesced (not 20x calls); test verifying reconnect `refreshAllVisible()` invalidates `monitorStats` and `monitorIncidents`.
11. **Acceptance Criteria:** A 50-monitor @ 10s dashboard remains well below `globalApi` rate limits (`< 30 req/min` background REST chatter while `Live`), and all owned monitors up to 500 are represented accurately.
12. **External Actions Required from Operator:** None.

---

#### Finding PW-P1-05: Narrow `configVersion` Cache-Write Race, Uncancellable `dns.lookup` Threadpool Risk, & Ephemeral Drop Counters
1. **Finding ID:** `PW-P1-05`
2. **Priority:** `P1`
3. **Category:** Reliability & Observability — Duplicate Execution, Concurrency & Stats Accuracy
4. **Actual Evidence from Repository:**
   - [server/src/engine/persistenceWriter.js](file:///c:/Mugi/Projects/Pulsewatch/server/src/engine/persistenceWriter.js#L136-L154) guards `Monitor.findOneAndUpdate` with `deletedAt: null` and `$or: [{ lastCheckedAt: null }, { lastCheckedAt: { $lte: checkedAt } }]`, but omits `configVersion: monitorSnapshot.configVersion`.
   - [server/src/security/safeHttpClient.js](file:///c:/Mugi/Projects/Pulsewatch/server/src/security/safeHttpClient.js#L56-L75) calls `dns.lookup(hostname, { all: true, verbatim: true }, ...)` inside a Promise race with `DNS_TIMEOUT_MS` (`5000ms`). Because `dns.lookup` uses `getaddrinfo` on Node's `UV_THREADPOOL_SIZE` (default `4` threads) and cannot be cancelled on timeout, slow OS DNS lookups remain queued in libuv.
   - [server/src/engine/executor.js](file:///c:/Mugi/Projects/Pulsewatch/server/src/engine/executor.js#L23-L46) tracks `droppedByMonitorWindow` (`droppedChecksApprox`) strictly in process memory, resetting to `0` on restart.
5. **Affected Files and Code Locations:**
   - [server/src/engine/persistenceWriter.js](file:///c:/Mugi/Projects/Pulsewatch/server/src/engine/persistenceWriter.js#L123-L155)
   - [server/src/security/safeHttpClient.js](file:///c:/Mugi/Projects/Pulsewatch/server/src/security/safeHttpClient.js#L26-L76)
   - [server/src/engine/executor.js](file:///c:/Mugi/Projects/Pulsewatch/server/src/engine/executor.js#L26-L46)
6. **Root Cause:** Cache write assumes `abortMonitor` prevents post-HTTP persistence from an older `configVersion`; DNS relies on blocking `getaddrinfo` threads; drop tracking is in-memory only.
7. **Security or Operational Impact:**
   - If a `PUT /api/monitors/:id` (`target_or_active`) commits between HTTP completion and `Monitor.findOneAndUpdate` in `persistenceWriter`, the pre-edit check's status briefly overwrites the newly edited monitor's `currentStatus`/`lastCheckedAt`.
   - Four simultaneous unresponsive DNS targets can stall `UV_THREADPOOL_SIZE=4` for OS resolver timeouts, delaying unrelated monitor DNS lookups.
   - `droppedChecksApprox` resets on container restart (acceptable as documented `Approx`, provided operators understand it).
8. **Verification Status:** **Confirmed** (code inspection for `configVersion` filter omission & memory-only drops; **Suspected** under load for `UV_THREADPOOL_SIZE` DNS saturation).
9. **Recommended Minimal Remediation:**
   - Add `configVersion` check (`latestMonitor.configVersion === monitorSnapshot.configVersion` and filter `{ _id: monitorId, deletedAt: null, configVersion: monitorSnapshot.configVersion, ... }`) in `persistenceWriter.js` Step 3 (`Monitor` cache update) — note that `PingLog` history for the completed old check remains validly preserved under its own `configVersion`!
   - Consider setting `UV_THREADPOOL_SIZE=16` (or `dns.Resolver` with `timeout` where appropriate, while preserving `/etc/hosts` & system resolver behavior via `dns.lookup` if needed) in production start configuration so 4 slow DNS queries cannot stall the pool.
10. **Regression Tests Required:** Test in `engineAndAnalytics.test.js` asserting `persistenceWriter` does not overwrite `Monitor.currentStatus` if `Monitor.configVersion` incremented after snapshot capture, while still recording the `PingLog`.
11. **Acceptance Criteria:** Stale-`configVersion` check completions cannot clobber post-edit Monitor cache; DNS pool sizing is documented and tested under concurrent slow-DNS simulation.
12. **External Actions Required from Operator:** Optionally set `UV_THREADPOOL_SIZE=16` in Render environment variables if monitoring >20 distinct hostnames with unreliable DNS.

---

#### Finding PW-P1-06: Observability Gaps — No HTTP Access Logs, Stripped Error Codes/Stacks, Unexposed Engine Metrics, No Global Rejection Handlers
1. **Finding ID:** `PW-P1-06`
2. **Priority:** `P1`
3. **Category:** Reliability & Observability — Structured Logging, Metrics & Error Monitoring
4. **Actual Evidence from Repository:**
   - [server/src/utils/logger.js](file:///c:/Mugi/Projects/Pulsewatch/server/src/utils/logger.js#L27-L32) serializes `Error` instances as `{ name: value.name, message: redactConnectionSecrets(value.message || '') }`, omitting `err.code` and `err.stack` from internal server logs.
   - [server/src/app.js](file:///c:/Mugi/Projects/Pulsewatch/server/src/app.js) has no HTTP request access/latency logging middleware or correlation `requestId` (`only` `http.db_unavailable` and `http.unhandled_error` log in `errorHandler.js`).
   - `executor.getMetrics()`, `scheduler.getMetrics()`, `persistenceWriter.getMetrics()`, and `getDatabaseHealth()` ([server/src/db/connection.js](file:///c:/Mugi/Projects/Pulsewatch/server/src/db/connection.js#L20-L30)) are implemented, **but never exposed** via any HTTP diagnostics endpoint or periodic telemetry log in [server/src/index.js](file:///c:/Mugi/Projects/Pulsewatch/server/src/index.js).
   - [server/src/index.js](file:///c:/Mugi/Projects/Pulsewatch/server/src/index.js#L90-L97) handles `SIGINT`/`SIGTERM` and `main().catch()`, but registers no `process.on('unhandledRejection')` or `process.on('uncaughtException')` handlers.
5. **Affected Files and Code Locations:**
   - [server/src/utils/logger.js](file:///c:/Mugi/Projects/Pulsewatch/server/src/utils/logger.js#L27-L32)
   - [server/src/app.js](file:///c:/Mugi/Projects/Pulsewatch/server/src/app.js#L66-L140)
   - [server/src/index.js](file:///c:/Mugi/Projects/Pulsewatch/server/src/index.js#L50-L97)
6. **Root Cause:** Observability was built for soak/test instrumentation (`soakTest.js`) and secret-safe error responses, leaving runtime HTTP access logging, periodic operational metrics, and process-level error traps unattached in `index.js`/`app.js`.
7. **Security or Operational Impact:**
   - Diagnosing production `500` errors, slow API routes, rate-limit abuse (`429`), executor queue saturation (`droppedQueueFullCount`/`droppedStaleCount`), or scheduler drift (`maxLatenessMs`) is blind without metrics exposure and HTTP request logs.
   - An unhandled promise rejection in Node 24 crashes the process immediately without structured log context (`logger.error`).
8. **Verification Status:** **Confirmed**.
9. **Recommended Minimal Remediation:**
   - Include sanitized `code: value.code` and redacted `stack` (in `logger.js`, strictly for server-side structured logs — never in HTTP responses) when logging `Error` instances.
   - Add lightweight request logging middleware in `app.js` logging `{ requestId, method, path, statusCode, durationMs }` (excluding health noise if desired, never logging cookies/headers/bodies).
   - Emit a periodic structured `engine.metrics` log (e.g., every 60s in `index.js`) or expose an authenticated `GET /api/dashboard/diagnostics` / enriched `/health` (without secrets) reporting `scheduler.getMetrics()`, `executor.getMetrics()`, `persistenceWriter.getMetrics()`, and `getDatabaseHealth()`.
   - Register `unhandledRejection` / `uncaughtException` structured logging handlers in `index.js` that trigger `gracefulShutdown` / exit `1`.
10. **Regression Tests Required:** Unit test in `configAndDb.test.js` verifying `logger` preserves `err.code` and redacts any `mongodb(+srv)://user:pass@` inside `err.stack`; integration test verifying `X-Request-Id` or structured request logging without credential leakage.
11. **Acceptance Criteria:** Every `500` error logs sanitized stack/code + `requestId`; HTTP status/latency and engine saturation metrics (`droppedStaleCount`, `persistenceFailureCount`, `maxLatenessMs`) are observable in Render logs.
12. **External Actions Required from Operator:** Configure Render Log Streams / alert rules on `level: "error"`, `check.persistence_failed`, `executor.queue_full_drop`, and `http.db_unavailable`.

---

#### Finding PW-P1-07: Live 30-Minute Staging Soak Unexecuted & External Alert Delivery Explicitly Out of MVP Scope
1. **Finding ID:** `PW-P1-07`
2. **Priority:** `P1`
3. **Category:** Reliability & Observability — Alert Delivery & Sustained Load Verification
4. **Actual Evidence from Repository:**
   - [IMPLEMENTATION_BLUEPRINT.md](file:///c:/Mugi/Projects/Pulsewatch/IMPLEMENTATION_BLUEPRINT.md#L52), [docs/decisions.md](file:///c:/Mugi/Projects/Pulsewatch/docs/decisions.md#L16), and [client/src/pages/AlertsPage.jsx](file:///c:/Mugi/Projects/Pulsewatch/client/src/pages/AlertsPage.jsx#L30-L34) explicitly define external alert delivery (email, SMS, Slack, PagerDuty, webhooks) as **out of MVP scope**; alerts are generated via `N=3` failures -> `down` / `M=1` success -> `up` and delivered in-app over Socket.IO (`monitor:status`) with no delivery retry (REST refetch on reconnect).
   - [RELIABILITY_TEST_REPORT.md](file:///c:/Mugi/Projects/Pulsewatch/RELIABILITY_TEST_REPORT.md#L12) and [§1.2](file:///c:/Mugi/Projects/Pulsewatch/RELIABILITY_TEST_REPORT.md#L43-L47) mark the 30-minute staging soak (`SOAK_DURATION_MS=1800000`) against live Atlas as `[BLOCKED]` (only a 60-second local `MongoMemoryServer` soak was executed).
5. **Affected Files and Code Locations:**
   - [client/src/pages/AlertsPage.jsx](file:///c:/Mugi/Projects/Pulsewatch/client/src/pages/AlertsPage.jsx#L30-L34)
   - [server/src/scripts/soakTest.js](file:///c:/Mugi/Projects/Pulsewatch/server/src/scripts/soakTest.js#L36-L42)
   - [RELIABILITY_TEST_REPORT.md](file:///c:/Mugi/Projects/Pulsewatch/RELIABILITY_TEST_REPORT.md#L12-L47)
6. **Root Cause:** External notification channels are intentionally deferred post-MVP; sustained 30-minute Atlas WAN soak requires live `M10+` Atlas staging credentials.
7. **Security or Operational Impact:** Operators do not receive out-of-band paging (email/webhook/Slack) when endpoints go down unless watching the dashboard, and sustained 30-minute Atlas memory/latency/TTL behavior under 50 monitors @ 10s remains unverified on live Atlas hardware.
8. **Verification Status:** **Confirmed** (external alerts intentionally out of MVP; 30-min Atlas soak **Not verifiable** locally).
9. **Recommended Minimal Remediation:** Preserve MVP boundary (do not bolt on unrequested email/webhook subsystems during Phase 0/1 unless product-approved). Execute the existing `server/src/scripts/soakTest.js` for 30 minutes against the isolated Atlas staging/recovery DB before production sign-off.
10. **Regression Tests Required:** Existing `reliability.test.js` + `soakTest.js` 30-minute run on staging Atlas.
11. **Acceptance Criteria:** Product owner acknowledges in-app-only alerting for MVP (or approves Phase 2 alerting spec); 30-minute staging soak passes with `0` persistence failures, `p99 eventLoop <= 250ms`, and stable RSS/heap.
12. **External Actions Required from Operator:**
    - Run `SOAK_DURATION_MS=1800000 SOAK_MONGODB_URI="..." npm --workspace=server run reliability:soak` against an isolated Atlas staging database.

---

### P2 — Performance and UX

---

#### Finding PW-P2-01: Responsive Dashboard Crowding & Table Horizontal Overflow Around `970px`
1. **Finding ID:** `PW-P2-01`
2. **Priority:** `P2`
3. **Category:** Performance & UX — Responsive Dashboard Behaviour (`~970px`)
4. **Actual Evidence from Repository:**
   - [client/src/styles/tokens.css](file:///c:/Mugi/Projects/Pulsewatch/client/src/styles/tokens.css#L78-L79) defines `--pw-sidebar-width: 250px`.
   - [client/src/styles/responsive.css](file:///c:/Mugi/Projects/Pulsewatch/client/src/styles/responsive.css#L1-L55) switches `.pw-kpi-grid` to 3 columns at `max-width: 1320px`, hides `.pw-global-search-wrap` and collapses `.pw-analytics-grid`/`.pw-two-col` at `max-width: 1023px`, **but only hides `.pw-sidebar` into a drawer and hides `.pw-desktop-only` at `max-width: 767px`**.
   - At **`970px`** viewport width (`768px <= 970px <= 1023px`), the `250px` sidebar remains open (`DashboardLayout.jsx:10`), leaving `.pw-workspace` at `720px` and `.pw-main` inner content at `672px`:
     1. **KPI Grid Crowding:** 3 KPI columns across `672px` give each card `~214px` outer (`182px` inner), crowding `SummaryCards.jsx:130-160` (`Overall Uptime (7d)` + `DateRangeSelector` 3-button segmented control) and `Avg Response Time` (`26px` value + `68px` `Sparkline` SVG).
     2. **Header Email Overflow Risk:** `ApplicationHeader.jsx:365` renders `<span className="pw-desktop-only">{user.email}</span>` inside `.pw-header-right` (`flex-shrink: 0`) with no `max-width` or `text-overflow: ellipsis`, compressing `.pw-breadcrumb` when emails are long.
     3. **Endpoint Table Horizontal Overflow:** `EndpointTable.jsx:51-151` + `MonitorActions.jsx:13-38` renders 7 columns including `url` (`maxWidth: 320`) and **5 buttons** per row (`Quick Edit`, `Details`, `Edit`, `Pause/Resume`, `Delete`) inside a `632px` card container, forcing horizontal scrolling and hiding row actions off-screen at `970px`.
5. **Affected Files and Code Locations:**
   - [client/src/styles/responsive.css](file:///c:/Mugi/Projects/Pulsewatch/client/src/styles/responsive.css#L1-L94)
   - [client/src/styles/global.css](file:///c:/Mugi/Projects/Pulsewatch/client/src/styles/global.css#L246-L295)
   - [client/src/components/layout/DashboardLayout.jsx](file:///c:/Mugi/Projects/Pulsewatch/client/src/components/layout/DashboardLayout.jsx#L10-L25)
   - [client/src/components/layout/ApplicationHeader.jsx](file:///c:/Mugi/Projects/Pulsewatch/client/src/components/layout/ApplicationHeader.jsx#L365)
   - [client/src/components/monitors/EndpointTable.jsx](file:///c:/Mugi/Projects/Pulsewatch/client/src/components/monitors/EndpointTable.jsx#L127-L147)
6. **Root Cause:** Tablet breakpoint (`768px–1023px`) leaves the full `250px` desktop sidebar expanded while keeping 3-column KPIs, un-truncated header email, and a 5-button-per-row table inside a `632px–672px` content region.
7. **Security or Operational Impact:** Degraded usability on `970px` viewports (common tablet landscape, split-screen laptop, and small desktop windows): awkward KPI card wrapping, squeezed breadcrumbs, and obscured table action buttons behind horizontal scrollbars.
8. **Verification Status:** **Confirmed** via CSS/JSX layout inspection (live headless screenshot at `970x800` not run during this read-only audit).
9. **Recommended Minimal Remediation:**
   - Auto-collapse sidebar (`is-collapsed` `68px` or drawer) at `<= 1023px` (or switch `.pw-kpi-grid` to `repeat(2, minmax(0, 1fr))` below `1120px`).
   - Add `max-width: 160px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap;` on the header email label (`ApplicationHeader.jsx:365`).
   - Consolidate redundant `Quick Edit` + `Edit` or collapse secondary row actions (`Details` is already linked via monitor name; keep `Pause`/`Delete`/`Edit` compact) or hide low-priority columns (`Method` badge folded under name) below `1023px`.
10. **Regression Tests Required:** Playwright/Chromium viewport check at `970x800`, `1280x800`, and `375x812` asserting `document.documentElement.scrollWidth <= window.innerWidth` and zero overlapping/clipped controls in header, KPI grid, and EndpointTable.
11. **Acceptance Criteria:** At `970px` width, zero horizontal page overflow, header breadcrumb and controls remain readable, KPI cards maintain balanced alignment, and EndpointTable primary actions are visible without awkward clipping.
12. **External Actions Required from Operator:** None.

---

#### Finding PW-P2-02: Oversized Monolithic Entry JS Bundle (`827.77 kB`) & Missing Route-Level Code Splitting
1. **Finding ID:** `PW-P2-02`
2. **Priority:** `P2`
3. **Category:** Performance & UX — Frontend Bundle Size & Code Splitting
4. **Actual Evidence from Repository:**
   - Re-running `npm run build` produced:
     - `dist/assets/index-BDPbX3Iv.js`: **827.77 kB** (`236.87 kB` gzipped) — triggers Vite's `(!) Some chunks are larger than 500 kB after minification` warning.
     - `dist/assets/three.module-D5rf0S9N.js`: **684.15 kB** (`175.82 kB` gzipped) — dynamically imported in [FacetShardCanvas.jsx](file:///c:/Mugi/Projects/Pulsewatch/client/src/components/visuals/FacetShardCanvas.jsx#L37).
   - [client/src/app/routes.jsx](file:///c:/Mugi/Projects/Pulsewatch/client/src/app/routes.jsx#L6-L20) statically imports all 15 route pages (`OverviewPage`, `AnalyticsPage`, `MonitorDetailPage`, `MonitorsPage`, `MonitorFormPage`, `MonitoringHistoryPage`, `StatusPagesPage`, `IncidentsPage`, `AlertsPage`, `ActivityLogsPage`, `ReportsPage`, `SettingsPage`, `ProfilePage`, `LoginPage`, `NotFoundPage`), with zero `React.lazy()` / `Suspense` boundaries.
   - Because `OverviewPage`, `AnalyticsPage`, and `MonitorDetailPage` statically import `recharts`, the entire `recharts` + `d3-*` bundle ships inside the single `index.js` entry chunk—even for `/login` or `/settings`.
   - [client/src/main.jsx](file:///c:/Mugi/Projects/Pulsewatch/client/src/main.jsx#L3-L8) imports full `@fontsource/inter` and `@fontsource/jetbrains-mono` CSS, emitting 80 font files in `dist/assets/` (though browsers only fetch matching `unicode-range` `.woff2` subsets at runtime).
5. **Affected Files and Code Locations:**
   - [client/src/app/routes.jsx](file:///c:/Mugi/Projects/Pulsewatch/client/src/app/routes.jsx#L1-L70)
   - [client/vite.config.js](file:///c:/Mugi/Projects/Pulsewatch/client/vite.config.js#L4-L8)
   - [client/src/main.jsx](file:///c:/Mugi/Projects/Pulsewatch/client/src/main.jsx#L3-L8)
6. **Root Cause:** All routes and `recharts` visualizations are eagerly bundled into one entry chunk without `React.lazy` or Rollup `manualChunks`.
7. **Security or Operational Impact:** Unauthenticated users visiting `/login` download and parse ~828 kB of JS (including all authenticated dashboard pages and Recharts) in addition to `three.module.js` (684 kB), slowing First Contentful Paint / Time to Interactive on slower networks and mobile devices.
8. **Verification Status:** **Confirmed** (observed directly in `npm run build`).
9. **Recommended Minimal Remediation:**
   - Convert route page imports in `client/src/app/routes.jsx` to `React.lazy()` wrapped in `<Suspense fallback={<LoadingState ... />}>` (keeping `LoginPage` / `OverviewPage` split cleanly from `AnalyticsPage`, `MonitorDetailPage`, `ReportsPage`, etc., and separating `recharts` out of the login entry path).
   - Optionally configure Vite `build.rollupOptions.output.manualChunks` for `react-vendor` and `recharts` so vendor caches stay stable across app deploys.
   - Optionally import only `latin.css` subsets from `@fontsource/inter` and `@fontsource/jetbrains-mono` if non-Latin scripts are not needed, reducing build asset count cleanly.
10. **Regression Tests Required:** `npm run build` verifying zero `>500 kB` chunk warnings on the entry `index-*.js` chunk; `npm --workspace=client test` (`App.test.jsx`) passing with lazy routes and `<Suspense>`.
11. **Acceptance Criteria:** Initial entry JS chunk for `/login` is `< 250 kB` minified (`< 90 kB` gzipped), `recharts` loads only on chart-bearing routes, and `vite build` emits no entry-chunk size warnings.
12. **External Actions Required from Operator:** None.

---

#### Finding PW-P2-03: Initial Page Loading & Runtime Performance (Uncached Static Assets, Background WebGL Loop, Uncached History Route)
1. **Finding ID:** `PW-P2-03`
2. **Priority:** `P2`
3. **Category:** Performance & UX — Initial Page Loading & Runtime Performance
4. **Actual Evidence from Repository:**
   - [server/src/app.js](file:///c:/Mugi/Projects/Pulsewatch/server/src/app.js#L125-L132) serves `client/dist` via `app.use(express.static(clientDistPath))` with default Express settings (`Cache-Control: public, max-age=0`), meaning Vite's content-hashed `/assets/*.js`, `/assets/*.css`, and `/assets/*.woff2` files require conditional `304` revalidation on reload rather than immutable caching (and `index.html` has no explicit `no-cache` separation).
   - [client/src/components/visuals/FacetShardCanvas.jsx](file:///c:/Mugi/Projects/Pulsewatch/client/src/components/visuals/FacetShardCanvas.jsx#L148-L163) runs a continuous `requestAnimationFrame` 3D `MeshPhysicalMaterial` (`clearcoat`, `iridescence`) loop on `/login` without pausing when `document.visibilityState === 'hidden'`.
   - [client/src/pages/MonitoringHistoryPage.jsx](file:///c:/Mugi/Projects/Pulsewatch/client/src/pages/MonitoringHistoryPage.jsx#L16-L51) manages state with raw `useState`/`useEffect` instead of React Query, causing a full refetch spinner on every navigation to `/history` or `/activity`.
   - [client/src/components/charts/ResponseTimeChart.jsx](file:///c:/Mugi/Projects/Pulsewatch/client/src/components/charts/ResponseTimeChart.jsx#L141-L158) passes an inline `dot={(dotProps) => ...}` render function on every render.
5. **Affected Files and Code Locations:**
   - [server/src/app.js](file:///c:/Mugi/Projects/Pulsewatch/server/src/app.js#L123-L133)
   - [client/src/components/visuals/FacetShardCanvas.jsx](file:///c:/Mugi/Projects/Pulsewatch/client/src/components/visuals/FacetShardCanvas.jsx#L141-L163)
   - [client/src/pages/MonitoringHistoryPage.jsx](file:///c:/Mugi/Projects/Pulsewatch/client/src/pages/MonitoringHistoryPage.jsx#L16-L51)
   - [client/src/components/charts/ResponseTimeChart.jsx](file:///c:/Mugi/Projects/Pulsewatch/client/src/components/charts/ResponseTimeChart.jsx#L141-L158)
6. **Root Cause:** Express static serving lacks asset-specific cache headers; Three.js loop lacks `visibilitychange` throttling; `/history` & `/activity` bypass the app's React Query cache.
7. **Security or Operational Impact:** Unnecessary repeat 304 round-trips on reload, wasted GPU/battery on backgrounded `/login` tabs, and redundant loading flashes when switching between `/activity`, `/history`, and `/`.
8. **Verification Status:** **Confirmed**.
9. **Recommended Minimal Remediation:**
   - In `server/src/app.js`: serve `/assets` with `maxAge: '1y', immutable: true` while ensuring `index.html` uses `Cache-Control: no-cache` so deployments propagate immediately while hashed bundles cache permanently.
   - In `FacetShardCanvas.jsx`: listen to `document.visibilitychange` and pause `requestAnimationFrame` when `document.hidden` is true.
   - Memoize the custom `dot` renderer in `ResponseTimeChart.jsx` (`useCallback`) and optionally migrate `MonitoringHistoryPage.jsx` to `useInfiniteQuery`.
10. **Regression Tests Required:** Supertest header assertion verifying `/assets/*` returns `Cache-Control: public, max-age=31536000, immutable` and `/` (`index.html`) returns `no-cache`; unit test verifying `FacetShardCanvas` pauses RAF when `document.hidden` is toggled.
11. **Acceptance Criteria:** Repeat loads serve hashed JS/CSS/fonts from browser cache (`0` network revalidations for `/assets/*`); backgrounded `/login` tabs consume `0%` WebGL frame time.
12. **External Actions Required from Operator:** None.

---

## 3. Existing Safeguards That Must Be Preserved

The following controls are verified working in the current codebase and tests and **must not** be weakened or replaced during remediation:

1. **Same-Origin Deployment & Cookie Security:** Combined Node/Express serving `client/dist` in `NODE_ENV=production` ([server/src/app.js](file:///c:/Mugi/Projects/Pulsewatch/server/src/app.js#L123-L133)), `HttpOnly; Secure (prod); SameSite=Lax` cookies ([server/src/middleware/auth.js](file:///c:/Mugi/Projects/Pulsewatch/server/src/middleware/auth.js#L5-L17)), SHA-256 session token hashing (`sessions` collection with TTL), `bcrypt(12)`, timing-safe dummy hash compare, and `423` account lockout ([server/src/services/authService.js](file:///c:/Mugi/Projects/Pulsewatch/server/src/services/authService.js#L11-L113)).
2. **CSRF & CORS Protections:** `Origin` allowlist verification (`CLIENT_ORIGIN`, wildcard rejected), `Sec-Fetch-Site: cross-site` rejection, and mandatory `X-Requested-With: PulseWatch` header on all mutating `/api/*` requests ([server/src/middleware/security.js](file:///c:/Mugi/Projects/Pulsewatch/server/src/middleware/security.js#L64-L118)).
3. **Strict Same-Origin CSP & Local Supply Chain:** Helmet CSP (`useDefaults: false`, `script-src 'self'`, `style-src 'self'`, `font-src 'self'`, `frame-ancestors 'none'`, `object-src 'none'`, explicit `connect-src`, `CSP_REPORT_ONLY=false` default), locally bundled `three@0.169.0`, and self-hosted `@fontsource` fonts with `assetsInlineLimit: 0` ([client/vite.config.js](file:///c:/Mugi/Projects/Pulsewatch/client/vite.config.js#L6-L8)).
4. **SSRF Defense-in-Depth:** Canonical URL validation rejecting non-HTTP(S), embedded credentials, non-canonical IPv4 encodings, trailing dots, backslashes, and `%` zone IDs ([server/src/security/urlValidator.js](file:///c:/Mugi/Projects/Pulsewatch/server/src/security/urlValidator.js)); comprehensive IPv4/IPv6/mapped/NAT64 CIDR rejection (`any-forbidden => reject all` in [server/src/security/ipPolicy.js](file:///c:/Mugi/Projects/Pulsewatch/server/src/security/ipPolicy.js)); pinned IP connection (`pinnedLookup`), SNI preservation, `rejectUnauthorized: true`, `agent: false` ignoring proxy env vars, per-hop redirect revalidation (max 5 hops) with immediate `res.destroy()`, overall deadline, and 1 MiB body cap ([server/src/security/safeHttpClient.js](file:///c:/Mugi/Projects/Pulsewatch/server/src/security/safeHttpClient.js)). Verified `7/7` in [securityAndSsrf.test.js](file:///c:/Mugi/Projects/Pulsewatch/server/tests/securityAndSsrf.test.js).
5. **Single-Instance Fixed-Slot Scheduler & Deterministic Idempotency:** Fixed-slot advancement without completion-time drift ([server/src/engine/scheduler.js](file:///c:/Mugi/Projects/Pulsewatch/server/src/engine/scheduler.js#L39-L83)), bounded executor (`maxConcurrent: 50`, `queueMax: 100`, single-flight per monitor, stale drop in [server/src/engine/executor.js](file:///c:/Mugi/Projects/Pulsewatch/server/src/engine/executor.js)), deterministic SHA-256 `checkId` + `P3_checkId_unique` ([server/src/engine/checkId.js](file:///c:/Mugi/Projects/Pulsewatch/server/src/engine/checkId.js)), and strict `PingLog -> Monitor cache -> Socket.IO` ordering ([server/src/engine/persistenceWriter.js](file:///c:/Mugi/Projects/Pulsewatch/server/src/engine/persistenceWriter.js)).
6. **Input Validation, Operator Injection Defense & Owner Concealment:** `assertNoOperatorKeys` (`$`/dotted/`__proto__` rejection in [server/src/utils/validation.js](file:///c:/Mugi/Projects/Pulsewatch/server/src/utils/validation.js#L12-L36)), Zod strict schemas, MongoDB `$jsonSchema` (`validationLevel: strict`, `additionalProperties: false` in [server/src/db/jsonSchemas.js](file:///c:/Mugi/Projects/Pulsewatch/server/src/db/jsonSchemas.js)), `ownerId` scoping + `404` concealment, and `If-Match` `configVersion` `412` concurrency guard.
7. **Outage Resilience & Credential Redaction:** `503 Database temporarily unavailable` mapping ([server/src/middleware/errorHandler.js](file:///c:/Mugi/Projects/Pulsewatch/server/src/middleware/errorHandler.js#L60-L79)) and `mongodb(+srv)://[REDACTED]:[REDACTED]@` log scrubbing ([server/src/utils/logger.js](file:///c:/Mugi/Projects/Pulsewatch/server/src/utils/logger.js#L16-L56)).

---

## 4. Areas Where Evidence Is Insufficient (Live Infrastructure Verification Required)

The following items **cannot** be verified from the repository and require live console/runtime inspection by the operator:

1. **Live MongoDB Atlas Network Access List:** Whether `0.0.0.0/0` has been deleted and replaced by Render regional outbound CIDRs (or PrivateLink).
2. **Live MongoDB Atlas Database User Privileges:** Whether `atlasAdmin@admin` was replaced by a least-privilege user scoped strictly to the target staging/production database.
3. **Live Atlas Cluster Tier, Cloud Backup & PITR:** Whether the target cluster has been upgraded from `M0 Free` to `M10+`, whether Continuous Cloud Backup + PITR snapshots are active, and actual measured RTO/RPO from a live restore drill.
4. **Live Render Dashboard Configuration & Secrets:** Whether `MONGODB_URI`, `SESSION_SECRET` (`>= 64` hex chars, unique from `.env`), `CLIENT_ORIGIN` (`https://...`), and `plan` (`starter`+ for always-on) are set correctly in Render, and whether `ADMIN_PASSWORD` is absent from runtime env vars.
5. **Live 30-Minute Staging Soak & Multi-Monitor Atlas Performance:** Sustained 30-minute soak (`SOAK_DURATION_MS=1800000`) against live Atlas `M10+` has not been executed.
6. **Live `970px` Browser Visual Inspection:** CSS/DOM overflow findings (`PW-P2-01`) were confirmed via source analysis; live Chromium rendering/screenshot verification at `970x800` was not executed in this read-only phase.

---

## 5. Issues That Should NOT Be Changed (Already Working Correctly)

1. **Single-instance in-process scheduler (`SCHEDULER_ENABLED=true`, `numInstances: 1`)**: Working as designed; do not introduce Redis, BullMQ, or leader election (`D6`).
2. **GET/HEAD-only execution gate (`ENABLED_EXECUTION_METHODS`)**: Correctly prevents mutating probes against third-party APIs (`D5`).
3. **35-day `PingLog` TTL (`3024000`s) & 30-day analytics cap**: Correctly prevents silent day-30 truncation (`D2`).
4. **Soft-delete (`deletedAt`) vs. Pause (`isActive: false`) separation**: Working cleanly without requiring multi-document transactions (`D3`).
5. **No manual "run check now" endpoint & no public signup**: Intentionally omitted per `IMPLEMENTATION_BLUEPRINT.md` §1.3 & §6.1 (`D1`).
6. **`N=3` failures to `down` / `M=1` success to `up` state machine**: Implemented accurately with `consecutiveFailures` exposed in UI and `PingLog` accuracy preserved (`§5.3`).
7. **Deterministic `checkId` (`SHA-256`) & `PingLog` metadata minimization (`finalHost` + `redirectCount` only, no `finalUrl` query string)**: Prevents duplicate logs and query-token leakage.
8. **XSS protections (`isSafeHttpUrl` allowlist on `href`, no `dangerouslySetInnerHTML`)**: Verified across all components.

---

## 6. Recommended Implementation Order & Dependencies

```mermaid
flowchart TD
    O1["Operator P0: Atlas M10+ Upgrade, IP Allowlist, Least-Priv User & PITR Drill (PW-P0-01..03)"] --> R1
    C1["Code P0: Decouple runtime bootstrapDatabase + Fail-fast prod CLIENT_ORIGIN (PW-P0-02, PW-P0-04)"] --> O1
    C2["Code P0: Socket.IO session expiry enforcement + Atomic failedLoginCount (PW-P0-05)"] --> V1
    C3["Code P1: Reconciler N+1 batching, lastCheckedAt boot slot, configVersion cache guard (PW-P1-02, PW-P1-05)"] --> C4
    C4["Code P1: Bounded incident cursor scan + Debounced WS invalidation (PW-P1-03, PW-P1-04)"] --> R1
    C5["Code P1: Access logs, Error stack/code in logs, Engine metrics exposure, Process traps (PW-P1-06)"] --> R1
    C6["Code P2: Route React.lazy code splitting, static asset cache headers, 970px responsive fixes (PW-P2-01..03)"] --> V1
    R1["Staging P1: Upgrade Render to Starter+, run 30-min Atlas Soak & 970px Playwright/Chrome checks (PW-P1-01, PW-P1-07)"] --> V1["Production Sign-Off"]
```

### Sequenced Remediation Plan

1. **Wave 1 — P0 Security & Boot Decoupling (Code + Operator Parallel Prep):**
   - **Code (`PW-P0-02`, `PW-P0-04`, `PW-P0-05`):** Gate `bootstrapDatabase()` behind explicit CLI/flag (`DB_BOOTSTRAP_ON_START=false` option) so runtime works with `readWrite`-only; require explicit HTTPS `CLIENT_ORIGIN`/`RENDER_EXTERNAL_URL` in production; enforce Socket.IO session `expiresAt` disconnect/re-check and atomic `$inc` for `failedLoginCount`.
   - **Operator (`PW-P0-01`, `PW-P0-02`, `PW-P0-03`):** Provision Atlas `M10+`, remove `0.0.0.0/0` (add Render outbound CIDRs), create least-privilege `readWrite`-only DB user, enable Cloud Backup + PITR, and run the restore drill.
   - *Dependency:* `PW-P0-02` code decoupling must land **before** switching the runtime `MONGODB_URI` to a `readWrite`-only Atlas user, otherwise app boot will fail on `collMod`.
2. **Wave 2 — P1 Reliability, Scalability & Observability (Code):**
   - **Code (`PW-P1-03`, `PW-P1-04`):** Bound `getMonitorIncidents` memory with MongoDB cursor streaming + transition-only invalidation; debounce/throttle `useRealtimeStatus.js` query invalidations (preventing `429` rate-limit exhaustion) and handle >100 monitors in UI lists/search.
   - **Code (`PW-P1-02`, `PW-P1-05`):** Respect `lastCheckedAt + interval` during `scheduler.start()`; replace N+1 sequential `PingLog.findOne` in `reconcileWithDatabase` with a single batched aggregation/startup check; guard `Monitor` cache updates on `configVersion`.
   - **Code (`PW-P1-06`):** Add HTTP request access logging, preserve `err.code`/redacted `err.stack` in server logs, expose `getMetrics()`/`getDatabaseHealth()` telemetry, and add `unhandledRejection`/`uncaughtException` handlers.
   - *Dependency:* `PW-P1-03` + `PW-P1-04` should precede the 30-minute soak test (`PW-P1-07`) so soak load reflects final query/invalidation behavior.
3. **Wave 3 — P2 Frontend Bundle, Caching & 970px UX (Code):**
   - **Code (`PW-P2-02`, `PW-P2-03`, `PW-P2-01`):** Add `React.lazy()` + `<Suspense>` route splitting in `routes.jsx` (removing `recharts` from `/login` entry), configure `immutable` static caching on `/assets/*` (`no-cache` on `index.html`), pause `FacetShardCanvas` RAF when tab hidden, and refine `768px–1023px` (`970px`) sidebar/KPI/table responsiveness and email truncation.
4. **Wave 4 — Live Staging Verification (`PW-P1-01`, `PW-P1-07`):**
   - Upgrade Render plan to `starter`+ (`numInstances: 1`), deploy, run `30-minute` Atlas soak (`SOAK_DURATION_MS=1800000`), verify HTTPS/WSS/CSP headers, and run `970px` viewport UI checks.

---

**Audit Status:** Complete. No source files, configuration files, dependencies, database state, or infrastructure settings were modified during this Phase 0 read-only audit. Awaiting explicit approval before beginning remediation.
