# PulseWatch Staging Deployment Guide (MongoDB Atlas + HTTPS/WSS Reverse Proxy)

**Date:** 2026-12-12  
**Status Summary:**
- Code-level Atlas/timeout/HTTPS/proxy readiness: `[PASS]`
- Local verification (failover, error mapping, config validation, redaction): `[PASS]`
- Live MongoDB Atlas staging deployment & restore drill: `[BLOCKED]` (requires external MongoDB Atlas account, provisioned cluster, domain/TLS host, and staging credentials)

---

## 1. Architecture & Single-Scheduler Deployment Constraint

Per [IMPLEMENTATION_BLUEPRINT.md](file:///c:/Mugi/Projects/Pulsewatch/IMPLEMENTATION_BLUEPRINT.md) (§2, §9 D6/G-6) and [docs/deployment.md](file:///c:/Mugi/Projects/Pulsewatch/docs/deployment.md):
- PulseWatch uses an in-process fixed-slot scheduler with no distributed lock or leader election.
- **Run strictly ONE backend instance with `SCHEDULER_ENABLED=true`.**
- If an additional read-only HTTP worker were ever introduced, it must set `SCHEDULER_ENABLED=false`; for staging, deploy a single backend Node instance (`v22+` / verified `v24.12.0`).
- **Zero-overlap upgrade / deploy procedure:** Stop the running process with `SIGTERM`, wait up to `SHUTDOWN_GRACE_MS` (`10000` ms) for in-flight checks to abort/drain and sockets/MongoDB to close cleanly (`server.shutdown_complete`), then start the new release.

---

## 2. MongoDB Atlas Staging Provisioning Requirements

### 2.1 Cluster Tier & Point-in-Time Recovery (PITR)
- **Important Atlas Tier Distinction:**
  - **M0 Free / Flex / Shared tiers:** Do **NOT** support Continuous Cloud Backups or Point-in-Time Recovery (PITR) oplog restoration (`M0` has no automated Cloud Backups; Flex provides limited scheduled snapshots without granular PITR).
  - **Staging & Production Requirement:** Provision **M10 or higher Dedicated Replica Set** (3-node PSA/PSS replica set across availability zones) to enable **Cloud Backup Continuous Snapshots + PITR**.
- **Recommended Backup Policy:**
  - Cloud Backup enabled: Continuous snapshots every 6–24 hours, daily retention 7+ days, weekly retention 4+ weeks.
  - PITR restore window: Minimum **24–72 hours** (matching recovery point objective **RPO <= 5 minutes**, **RTO <= 30 minutes**).
  - Encrypt snapshots at rest using Atlas default encryption (or KMS CMK for production compliance).

### 2.2 Least-Privilege Database User & Collections
Create a dedicated database user `pulsewatch_staging_app` scoped ONLY to the staging database (`pulsewatch_staging`):
- **Privileges:** Built-in role `readWrite` on database `pulsewatch_staging` **plus** `dbAdmin` on `pulsewatch_staging` ONLY if bootstrap (`collMod` / `createIndex`) is executed by the app user at startup, **OR** run initial `bootstrapDatabase` once with an admin CI role and run the runtime process strictly with `readWrite@pulsewatch_staging`.
- Note on current code behavior: `bootstrapDatabase()` in [server/src/db/bootstrap.js](file:///c:/Mugi/Projects/Pulsewatch/server/src/db/bootstrap.js) runs `db.createCollection()`, `collMod` (`$jsonSchema`), and `syncIndexes()` at startup; verify role permissions in staging before startup or ensure `readWrite` + collection validation adjustment rights on `pulsewatch_staging` only (never `atlasAdmin` or `root` on runtime credentials).

### 2.3 Network Access & TLS
- Disable open `0.0.0.0/0` IP access list entries.
- Allowlist only the exact outbound static NAT / EIP of the PulseWatch staging server (or configure VPC Peering / AWS PrivateLink / GCP Private Service Connect).
- Always connect via `mongodb+srv://...` (TLS enabled automatically, certificate hostname verified) and optionally set `MONGO_TLS=true` explicitly ([connection.js](file:///c:/Mugi/Projects/Pulsewatch/server/src/db/connection.js#L65-L88)).
- App logger redacts embedded credentials (`mongodb(+srv)?://[REDACTED]:[REDACTED]@`) across error objects and string values ([logger.js](file:///c:/Mugi/Projects/Pulsewatch/server/src/utils/logger.js#L16-L54)).

---

## 3. Environment Configuration (Staging vs Production)

Copy [.env.example](file:///c:/Mugi/Projects/Pulsewatch/.env.example) to the staging host secret store (never commit `.env` files to Git):

| Variable | Staging Value | Notes |
|---|---|---|
| `NODE_ENV` | `production` | Enables SPA static serving (`client/dist`), `Secure` cookies, HSTS, and `upgrade-insecure-requests` when `CLIENT_ORIGIN` is `https://` |
| `PORT` | `5000` | Bind localhost behind reverse proxy (`127.0.0.1:5000`) |
| `CLIENT_ORIGIN` | `https://staging.monitor.example.com` | Must match exact browser origin (`https://`); comma-separated if multi-origin; never `*` |
| `TRUST_PROXY` | `1` | Single reverse proxy hop (Nginx/Caddy/ALB). Startup warns if `TRUST_PROXY=true` in production ([index.js](file:///c:/Mugi/Projects/Pulsewatch/server/src/index.js#L13-L23)) |
| `CSP_REPORT_ONLY` | `false` | Enforce CSP headers |
| `MONGODB_URI` | `mongodb+srv://pulsewatch_staging_app:<pw>@<cluster>.mongodb.net/pulsewatch_staging?retryWrites=true&w=majority&appName=PulseWatch` | Use separate cluster/DB from production |
| `MONGO_TLS` | `true` | Explicitly enforces TLS even on non-SRV URIs |
| `MONGO_POOL_MAX` / `MONGO_POOL_MIN` | `25` / `5` | Validated `MONGO_POOL_MIN <= MONGO_POOL_MAX` |
| `MONGO_CONNECT_TIMEOUT_MS` | `10000` | Initial TCP/TLS handshake timeout |
| `MONGO_SERVER_SELECTION_TIMEOUT_MS` | `5000` | Bounded fast failure during primary election / outage (prevents hanging requests) |
| `MONGO_SOCKET_TIMEOUT_MS` | `45000` | Socket inactivity bound |
| `MONGO_HEARTBEAT_FREQUENCY_MS` | `10000` | SDAM replica-set heartbeat frequency |
| `SESSION_SECRET` | `openssl rand -hex 32` (>=64 hex chars) | Separate random secret per environment; min 16 enforced, >=32 recommended |
| `SESSION_COOKIE_NAME` | `pw_session` | Overridable if co-hosted; keep per-env isolated domains |
| `SESSION_TTL_MS` | `604800000` | 7 days sliding TTL |
| `SCHEDULER_ENABLED` | `true` | Exactly 1 instance enabled |
| `VITE_API_BASE_URL` / `VITE_SOCKET_URL` | *Leave unset* for same-origin build | Only set if frontend is served on a distinct API origin |

Wait: `ADMIN_EMAIL` / `ADMIN_PASSWORD` should only be provided during the initial `npm run seed:admin` bootstrap step and removed immediately afterward.

---

## 4. HTTPS & WSS Reverse Proxy Setup

Two hardened single-hop configurations are provided:
- **Nginx:** [docs/proxy/nginx-pulsewatch.conf](file:///c:/Mugi/Projects/Pulsewatch/docs/proxy/nginx-pulsewatch.conf)
- **Caddy:** [docs/proxy/Caddyfile](file:///c:/Mugi/Projects/Pulsewatch/docs/proxy/Caddyfile)

Key invariants enforced in both configurations:
1. HTTP port `80` redirects `301` to HTTPS `443`.
2. TLS 1.2 / 1.3 only, `server_tokens off`, client request body limited to `128k` (backend Express JSON limit is `64kb`).
3. Reverse proxy strips/overwrites incoming `X-Forwarded-For`, `X-Forwarded-Proto`, `X-Forwarded-Host`, `X-Real-IP` with `$remote_addr` / `$scheme` / `$host`, paired with backend `TRUST_PROXY=1`.
4. Dedicated `/socket.io/` block passes `Upgrade`, `Connection`, disables buffering (`proxy_buffering off`), and raises read/send timeouts (`86400s`) for long-lived `wss://` Socket.IO connections.
5. Backend issues `Set-Cookie: pw_session=...; Path=/; HttpOnly; Secure; SameSite=Lax` automatically when `NODE_ENV=production`. Verify HTTPS/WSS, cookies, and CSP directly on the deployed staging URL before sign-off.

---

## 5. Build, Seed, Start & Health Verification

```bash
# On staging host
npm ci --omit=dev
npm --workspace=client ci --include=dev # only if building frontend on host; CI artifact preferred
npm run build
NODE_ENV=production npm run seed:admin
NODE_ENV=production npm start
```

### Health Endpoints
- **Liveness (`GET /health/live`):** `200 {"status":"alive"}`
- **Readiness (`GET /health`):** `200 {"status":"ready","db":"up","scheduler":"ready"}` when DB ping succeeds and scheduler is started; returns `503 {"status":"degraded","db":"down","scheduler":...}` during DB outage or startup.
- Internal diagnostic accessor `getDatabaseHealth()` ([connection.js](file:///c:/Mugi/Projects/Pulsewatch/server/src/db/connection.js#L20-L30)) tracks `readyState`, `state`, `reconnectCount`, `disconnectedSince`, `lastReconnectedAt`, and `lastErrorAt`.

---

## 6. MongoDB Backup Verification & Restore Drill Procedure (`[BLOCKED]` Pending Atlas Access)

> **Important:** Automated snapshots enabled in Atlas do **not** establish backup integrity. Staging sign-off requires executing this drill once against an actual Atlas staging backup and recording the output evidence.

### Procedure (Execute on Separate Recovery Database)
1. **Verify Active Snapshot/Oplog:** In Atlas Console -> *Backup -> Snapshots*, confirm the most recent completed snapshot timestamp and confirm PITR oplog timestamp lag (< 5 minutes).
2. **Create an Isolated Recovery Target:** Restore either to an isolated temporary Atlas cluster (e.g. `pulsewatch-staging-restore-drill`) OR export via Atlas backup download / `mongorestore` into a separate recovery database (`pulsewatch_recovery_drill`) — **never overwrite the active staging database during verification**.
3. **Measure RTO:** Record start timestamp when restore job is initiated and completion timestamp when recovery database accepts connections.
4. **Validate Collections, Data & Indexes:**
   Connect `mongosh` to the recovery URI and check:
   ```js
   use pulsewatch_recovery_drill;
   // Check document counts match pre-snapshot staging baseline
   db.users.countDocuments({});
   db.monitors.countDocuments({ deletedAt: null });
   db.pinglogs.countDocuments({});
   db.sessions.countDocuments({});

   // Verify latest PingLog timestamp matches expected RPO window
   db.pinglogs.find().sort({ checkedAt: -1 }).limit(1).toArray();

   // Verify critical indexes exist (unique dedupe checkId & TTL 35-day expiry)
   db.pinglogs.getIndexes();
   db.monitors.getIndexes();

   // Verify $jsonSchema validators remain intact
   db.getCollectionInfos({ name: 'monitors' })[0].options.validator;
   db.getCollectionInfos({ name: 'pinglogs' })[0].options.validator;
   ```
5. **Application Smoke Test Against Recovery DB:** Temporarily point a non-scheduler verification run (`SCHEDULER_ENABLED=false`, `PORT=5098`) against the recovery URI, verify `/health` (`200`), log in, and confirm `GET /api/monitors`, `GET /api/dashboard/summary`, and `GET /api/monitors/:id/logs` succeed with historical metrics intact.
6. **Tear Down Recovery Target & Record Evidence:** Capture recovery cluster/DB teardown confirmation, measured RTO, observed RPO lag, and index/schema check results in [PRODUCTION_READINESS_CHECKLIST.md](file:///c:/Mugi/Projects/Pulsewatch/PRODUCTION_READINESS_CHECKLIST.md).
