# PulseWatch Render Staging Deployment Guide

**Target Provider:** Render (`render.yaml` Blueprint)  
**Database:** MongoDB Atlas (`M0` / Shared Tier staging; upgrade to `M10+` before production PITR)  
**Deployment Model:** Combined Single-Instance Web Service (`NODE_ENV=production`)  
**Status Summary:**
- Repository, build/start configuration & `render.yaml`: `[PASS]`
- Local production-mode build, proxy header & SPA verification: `[PASS]`
- Live Render service provisioning, Atlas IP tightening & HTTPS/WSS browser test: `[BLOCKED]` (requires operator Render account & Atlas dashboard actions)

---

## 1. Architecture Diagram & Topology Rationale

### Recommended Topology: Combined Single Render Web Service

```mermaid
flowchart LR
    Browser["Browser Client (HTTPS / WSS)"] -->|"HTTPS :443 + WSS /socket.io/"| RenderEdge["Render Edge TLS Proxy (TRUST_PROXY=1)"]
    RenderEdge -->|"HTTP localhost:PORT + X-Forwarded-*"| PulseApp["PulseWatch Node Service (1 Instance, SCHEDULER_ENABLED=true)"]
    PulseApp -->|"Serves client/dist SPA + Assets"| PulseApp
    PulseApp -->|"mongodb+srv TLSv1.3 + zlib"| Atlas["MongoDB Atlas Cluster (pulsewatch_staging)"]
    PulseApp -->|"SSRF-Pinned HTTP/HTTPS (agent:false)"| Targets["Monitored Public Endpoints"]
```

### Why Combined Web Service (Not Split Static Site + Backend API)
1. **Cookie & CSRF Invariants ([auth.js](file:///c:/Mugi/Projects/Pulsewatch/server/src/middleware/auth.js), [security.js](file:///c:/Mugi/Projects/Pulsewatch/server/src/middleware/security.js)):**
   - PulseWatch issues `HttpOnly; Secure; SameSite=Lax` cookies and explicitly rejects `Sec-Fetch-Site: cross-site` on API mutations.
   - `*.onrender.com` is on the Public Suffix List: a split Static Site (`pulsewatch-web.onrender.com`) calling a separate Web Service (`pulsewatch-api.onrender.com`) is treated by browsers as **cross-site**, causing `SameSite=Lax` cookie blocking and `403 Cross-site request rejected` errors.
2. **Built-In Same-Origin Production SPA Serving ([app.js](file:///c:/Mugi/Projects/Pulsewatch/server/src/app.js#L122-L133)):**
   - When `NODE_ENV=production`, Express already serves `client/dist` static files and SPA client-side route fallbacks (`/* -> client/dist/index.html`, keeping `/api/*` and `/health*` returning JSON `404`), keeping API fetches, Socket.IO (`wss://`), Three.js, and `@fontsource` fonts strictly same-origin under `default-src 'self'`.
3. **Single-Scheduler Constraint (`D6`):**
   - Exactly **one** running instance with `SCHEDULER_ENABLED=true` is enforced (`numInstances: 1`). Never enable multi-instance autoscaling for the scheduler service.

---

## 2. Render Account Setup

1. Create or log into a Render workspace (`dashboard.render.com`).
2. Ensure GitHub integration is authorized for the PulseWatch repository.
3. Have a strong 64-character `SESSION_SECRET` ready locally (e.g., `openssl rand -hex 32` or Node `crypto.randomBytes(32).toString('hex')`). Never reuse your local `.env` secret or commit secrets.

---

## 3. GitHub Repository Connection

1. Before pushing, verify `.env` and `server/atlas-credentials.env` are ignored cleanly via [`.gitignore`](file:///c:/Mugi/Projects/Pulsewatch/.gitignore):
   ```powershell
   git status --short
   git check-ignore -v .env server/atlas-credentials.env
   ```
2. Push the hardened branch (including [render.yaml](file:///c:/Mugi/Projects/Pulsewatch/render.yaml)) to GitHub.
3. In Render Dashboard: **New -> Blueprint** (recommended, reads `render.yaml` automatically) or **New -> Web Service** targeting the GitHub repo and `main` (or staging branch).

---

## 4. Exact Service Configuration

Configured declaratively in [render.yaml](file:///c:/Mugi/Projects/Pulsewatch/render.yaml):

| Setting | Value | Rationale |
|---|---|---|
| Service Type | `web` (`runtime: node`) | Single Node process serves API, WebSocket, scheduler, and static React bundle |
| Name | `pulsewatch-staging` | Determines `https://pulsewatch-staging.onrender.com` origin |
| Plan | `free` (initial staging) / `starter`+ (always-on staging) | `numInstances: 1` strictly enforced |
| Root Directory | Repository root (leave blank) | Uses npm workspaces (`server` + `client`) cleanly |
| Node Version | `24.12.0` (`engines.node: >=22.0.0`) | Matches verified runtime |
| Health Check Path | `/health` | Returns `200` only after MongoDB `ping` + scheduler `ready` |
| Instances | `1` (`SCHEDULER_ENABLED=true`) | Preserves single-scheduler invariant (D6 / G-6) |
| Autoscaling | Disabled | Multiple concurrent scheduler instances would double-check/skew state |

---

## 5. Exact Build Commands

```bash
npm ci --include=dev && npm run build
```

> **Important:** Because `NODE_ENV=production` is configured on Render, plain `npm ci` skips `devDependencies` (`vite` and `@vitejs/plugin-react` in `client/package.json`). `--include=dev` ensures Vite compiles `client/dist` reliably on Render build runners.

---

## 6. Exact Start Commands & Initial Admin Seed

### Service Start Command
```bash
npm start
```
(Executes `npm --workspace=server run start` -> `node src/index.js`, listening on `process.env.PORT` wildcard bind `::` / `0.0.0.0`, serving `client/dist`, `/api/*`, `/health`, `/health/live`, and Socket.IO.)

### One-Time Admin Account Seed (After First Deploy)
Do **not** store `ADMIN_PASSWORD` permanently in Render runtime environment variables. After the first deploy connects cleanly to Atlas, open **Render Dashboard -> `pulsewatch-staging` -> Shell** (or run from a trusted allowlisted machine using a temporary script) and seed once:
```bash
ADMIN_EMAIL="admin@pulsewatch.local" ADMIN_PASSWORD="<use-unique-strong-password>" npm run seed:admin
```
Verify `seed.admin.created` appears cleanly in the output without printing the password.

---

## 7. Environment Variable Checklist (Verified Against `server/src/config/env.js`)

| Variable | Render Setting | Required | Notes |
|---|---|---|---|
| `NODE_VERSION` | `24.12.0` | Yes | Pins verified Node 24 LTS runtime on Render |
| `NODE_ENV` | `production` | Yes | Enables SPA static serving, `Secure` cookies, HSTS |
| `TRUST_PROXY` | `1` | Yes | Single Render edge proxy hop; required for accurate `rateLimit` IP & `X-Forwarded-Proto` |
| `CSP_REPORT_ONLY` | `false` | Yes | Enforces strict Helmet CSP header |
| `CLIENT_ORIGIN` | `sync: false` -> `https://<service>.onrender.com` | Yes | Exact HTTPS origin (no trailing slash, no `*`) |
| `MONGODB_URI` | `sync: false` -> Atlas SRV URI | Yes | Set DB path `/pulsewatch_staging?retryWrites=true&w=majority&compressors=zlib&appName=PulseWatch` |
| `MONGO_TLS` | `true` | Yes | Explicit TLS enforcement |
| `MONGO_POOL_MAX` | `25` | No | Total M0 connection cap is 500; 25 leaves wide headroom |
| `MONGO_POOL_MIN` | `5` | No | Warm minimum pool |
| `MONGO_CONNECT_TIMEOUT_MS` | `10000` | No | Initial Atlas TCP/TLS handshake bound |
| `MONGO_SERVER_SELECTION_TIMEOUT_MS` | `15000` | No | Accommodates multi-shard Atlas SRV cold WAN handshakes reliably |
| `MONGO_SOCKET_TIMEOUT_MS` | `45000` | No | Socket inactivity timeout |
| `MONGO_HEARTBEAT_FREQUENCY_MS` | `10000` | No | Topology monitor interval |
| `SESSION_SECRET` | `sync: false` (>=64 random hex) | Yes | Distinct from local `.env` |
| `SESSION_COOKIE_NAME` | `pw_session` | No | Default cookie identifier |
| `SESSION_TTL_MS` | `604800000` | No | 7-day sliding session |
| `SCHEDULER_ENABLED` | `true` | Yes | Only 1 instance enabled |
| `EXECUTOR_MAX_CONCURRENT` | `50` | No | Bounded outbound probe concurrency |
| `EXECUTOR_QUEUE_MAX` | `100` | No | Bounded executor queue (`2 x cap`) |
| `SHUTDOWN_GRACE_MS` | `10000` | No | `SIGTERM` graceful drain timeout |
| `MAX_MONITORS_PER_OWNER` | `500` | No | Owner monitor quota |

- Do **not** hardcode `PORT` (Render injects `PORT` dynamically).
- Do **not** set `VITE_API_BASE_URL` or `VITE_SOCKET_URL` (same-origin default `''` ensures zero cross-origin drift and avoids embedding URLs into static JS bundles). Never put any secrets into `VITE_*` variables.

---

## 8. MongoDB Atlas IP Allowlisting & Security Hardening

1. **Retrieve Render Outbound IP Ranges:**
   - Open your Render Dashboard -> click the **`pulsewatch-staging`** service -> top-right **Connect** menu -> **Outbound** tab.
   - Copy every listed CIDR range for your service's Render region.
2. **Replace `0.0.0.0/0` in MongoDB Atlas:**
   - In MongoDB Atlas -> **Security -> Network Access -> IP Access List**:
     - Add each Render regional outbound CIDR block (plus your admin IP `/32` only when running manual admin tasks if needed).
     - **Delete `0.0.0.0/0`** before opening staging for general use.
3. **Create Least-Privilege Staging DB User (`[RECOMMENDED]`):**
   - In Atlas -> **Security -> Database Access**, replace `atlasAdmin@admin` runtime credentials with a dedicated user (e.g. `pulsewatch_staging_app`) scoped only to `pulsewatch_staging` (if `bootstrapDatabase` runs at app boot, scope permissions tightly to that single database rather than cluster-wide `atlasAdmin`).
4. **Database Selection & Pool Health:**
   - Ensure the URI path points to `/pulsewatch_staging` (keeping staging isolated from dev `pulsewatch`), keeping `?retryWrites=true&w=majority&compressors=zlib` and `MONGO_TLS=true`.

---

## 9. Frontend & Backend URL Alignment

Once Render assigns your live service URL (e.g. `https://pulsewatch-staging.onrender.com`):
1. Set `CLIENT_ORIGIN=https://pulsewatch-staging.onrender.com` in Render -> **Environment** (redeploy or restart).
2. `buildCspDirectives()` ([security.js](file:///c:/Mugi/Projects/Pulsewatch/server/src/middleware/security.js#L9-L44)) will automatically derive:
   - `connect-src 'self' https://pulsewatch-staging.onrender.com wss://pulsewatch-staging.onrender.com`
   - `upgrade-insecure-requests`
   - `frame-ancestors 'none'`, `script-src 'self'`, `style-src 'self'`, `font-src 'self'`
3. Socket.IO CORS & CSRF middleware will permit exact `https://pulsewatch-staging.onrender.com` origin only.

---

## 10. HTTPS, WSS, Cookie & CSP Verification (After Deploy)

Once deployed on Render, verify from browser DevTools on `https://pulsewatch-staging.onrender.com`:
1. **Response Security Headers (`GET /`):** Confirm `Content-Security-Policy` (no `report-only`, `upgrade-insecure-requests` present), `Strict-Transport-Security`, `X-Frame-Options: DENY`, `X-Content-Type-Options: nosniff`, `Referrer-Policy: no-referrer`, `Cross-Origin-Opener-Policy: same-origin`, and `Cross-Origin-Resource-Policy: same-site`.
2. **Cookies (`POST /api/auth/login`):** Confirm `Set-Cookie` contains `HttpOnly; Secure; SameSite=Lax`.
3. **Three.js & Self-Hosted Fonts (`/login` & `/`):** Confirm **0 external origins** (`jsDelivr` / `fonts.googleapis.com` absent) and **0 CSP violations** in Console.
4. **Socket.IO WSS Upgrade:** Confirm Network -> WS tab shows `wss://pulsewatch-staging.onrender.com/socket.io/?EIO=4&transport=websocket` (`101 Switching Protocols`) and dashboard status badge reads `Live`.
5. **SPA Deep-Link Routing:** Reload `https://pulsewatch-staging.onrender.com/monitors` and `/settings` directly — confirm `200 text/html` renders cleanly without `404`.

---

## 11. Health-Check Verification

Verify both probes against your live Render URL:
```bash
curl -i https://pulsewatch-staging.onrender.com/health/live
# Expected: HTTP/2 200 {"status":"alive"}

curl -i https://pulsewatch-staging.onrender.com/health
# Expected: HTTP/2 200 {"status":"ready","db":"up","scheduler":"ready"}
```
(If Atlas is temporarily unreachable, `/health` returns `503 {"status":"degraded","db":"down","scheduler":"ready"}` and API endpoints return `503 Database temporarily unavailable` without exposing secrets.)

---

## 12. Deployment Rollback Instructions

1. **Instant Rollback in Render:**
   - Render Dashboard -> `pulsewatch-staging` -> **Events** -> locate previous healthy deploy commit -> click **Rollback to this deploy**.
2. **Single-Scheduler Safety Note:**
   - Keep `numInstances: 1` (`SCHEDULER_ENABLED=true`). On paid tiers using zero-downtime deploys, Render sends `SIGTERM` to the previous container after the new container passes `/health`; `server/src/index.js` drains in-flight checks cleanly within `SHUTDOWN_GRACE_MS` (`10000` ms), while `checkId` uniqueness (`P3_checkId_unique`) prevents duplicate `PingLog` records during brief cutover overlap.
3. **Environment Variable Rollback:**
   - If an environment edit breaks boot/health, Render's health check aborts cutover on paid instances or logs startup failures on free instances; revert the modified variable under **Environment -> Save & Deploy**.

---

## 13. Known Free-Tier Limitations (Render Free + Atlas M0)

1. **15-Minute Idle Spin-Down (Render Free):** Free web services sleep after 15 minutes without inbound HTTP requests and take ~30–60s to cold-start on the next request. **Background endpoint monitoring stops while the container is asleep.** Staging always-on monitoring requires upgrading to Render `Starter` (\$7/mo) or higher.
2. **750 Workspace Hours/Month (Render Free):** Free hours are shared across all free web services in a Render workspace.
3. **Shared Dynamic Outbound IPs (Render Free):** Dedicated static outbound IPs are not available on the Free plan; you must allowlist Render's shared regional CIDR ranges from the **Connect -> Outbound** menu (less strict than a dedicated static IP or AWS PrivateLink on paid tiers).
4. **TLS Overlaps / Zero-Downtime Limitations:** Free-tier deploys stop the existing instance during restart/rebuild (~30–60s brief monitoring gap during deploys).
5. **MongoDB Atlas M0 Constraints:** 500 total connections max, no Continuous Cloud Backup or Point-in-Time Recovery (PITR), and multi-tenant shared IOPS. Upgrade Atlas to **M10+** before production backup/PITR compliance sign-off.
6. **App-Layer SSRF vs Outbound Firewall:** PulseWatch's app-level SSRF filters ([ipPolicy.js](file:///c:/Mugi/Projects/Pulsewatch/server/src/security/ipPolicy.js), [safeHttpClient.js](file:///c:/Mugi/Projects/Pulsewatch/server/src/security/safeHttpClient.js)) protect against internal/cloud-metadata access from monitored URLs, but Render Free containers do not expose host `nftables`/VPC security groups (metadata isolation relies on Render platform isolation + PulseWatch L7 SSRF filters).

---

## 14. Remaining Manual Dashboard Actions Required Before Live Staging Sign-Off

1. Connect GitHub repository to Render (`New -> Blueprint` using `render.yaml`) in the region closest to your Atlas M0 cluster.
2. Populate the 3 `sync: false` secrets in Render Dashboard: `MONGODB_URI` (targeting `/pulsewatch_staging`), `SESSION_SECRET`, and `CLIENT_ORIGIN` (`https://<service>.onrender.com`).
3. Retrieve Render's outbound CIDR ranges (**Connect -> Outbound**) and add them to Atlas Network Access, then remove `0.0.0.0/0`.
4. (Recommended) Create a least-privilege Atlas DB user scoped only to `pulsewatch_staging` for runtime use.
5. Run one-time `npm run seed:admin` in Render Shell after first healthy deploy.
6. Execute Section 10 & Section 11 browser/HTTPS/WSS/CSP/health checks against the live `https://*.onrender.com` URL.
