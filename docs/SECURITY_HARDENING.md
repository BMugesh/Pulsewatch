# PulseWatch Security Hardening & Network Posture

**Date:** 2026-12-12  
**Scope:** Application-layer protections, production environment validation, session/authentication concurrency, Atlas network restriction posture, and Render egress limitations.

---

## 1. Preserved Application Security Controls

All baseline security controls remain active and regression-tested:
- **Session Cookies (`server/src/middleware/auth.js`):** `HttpOnly`, `SameSite=Lax`, `Secure` (when `NODE_ENV=production`), `Path=/`, with SHA-256 `sidHash` persistence and MongoDB TTL (`sessions_ttl`).
- **Authentication & Lockout (`server/src/services/authService.js`):** `bcrypt` cost factor `12`, timing-safe dummy hash comparison for unknown emails, atomic `$inc` failed-login counter, and `423 Locked` (`Retry-After`) after `5` failed attempts for `15` minutes.
- **CSRF & CORS (`server/src/middleware/security.js`):** Exact `CLIENT_ORIGIN` allowlist (wildcard `*` rejected), `Sec-Fetch-Site: cross-site` rejection, and mandatory `X-Requested-With: PulseWatch` header on mutating `/api/*` endpoints.
- **CSP & Headers (`server/src/middleware/security.js`):** Strict `useDefaults: false` Helmet CSP (`script-src 'self'`, `style-src 'self'`, `font-src 'self'`, `object-src 'none'`, `frame-ancestors 'none'`, `upgrade-insecure-requests` in HTTPS production), HSTS (`max-age=31536000; includeSubDomains`), `X-Frame-Options: DENY`, `Referrer-Policy: no-referrer`, `COOP: same-origin`, `CORP: same-site`. Locally bundled `three@0.169.0` and `@fontsource` fonts.
- **SSRF Defense-in-Depth (`server/src/security/`):** Canonical URL parsing, private/reserved IPv4 & IPv6 CIDR rejection, DNS pinning (`pinnedLookup`), SNI & TLS certificate verification (`rejectUnauthorized: true`), `agent: false` ignoring ambient proxy env vars, per-hop redirect revalidation (max 5 hops), deadlines, and 1 MiB response cap.
- **Validation & Concealment:** `assertNoOperatorKeys`, Zod `.strict()` schemas, MongoDB `$jsonSchema` (`validationLevel: strict`, `validationAction: error`), `ownerId`-scoped queries with uniform `404` concealment, `If-Match` `configVersion` `412` optimistic concurrency, `503` DB outage mapping, and `mongodb(+srv)://` credential redaction in logs.

---

## 2. Production Environment Validation (`PW-P0-04`)

`server/src/config/env.js` enforces fail-fast startup validation when `NODE_ENV=production`:
- **Required Variables (Names Only — Never Store Values in Git or Docs):**
  - `NODE_ENV=production`
  - `MONGODB_URI`
  - `SESSION_SECRET` (minimum **64 characters**, diversity/pattern checked against weak/placeholder strings)
  - `CLIENT_ORIGIN` (comma-separated canonical `https://` origins; `http://`, `localhost`, `127.0.0.1`, `[::1]`, raw IP literals, trailing slashes/paths, and `*` are rejected)
  - `RENDER_EXTERNAL_URL` (optional fallback **only** if `CLIENT_ORIGIN` is unset and the URL is canonical `https://*.onrender.com`; arbitrary domains are rejected unless explicitly listed in `CLIENT_ORIGIN`)
  - `TRUST_PROXY=1` (recommended for single reverse proxy hop; `true` triggers a warning)
  - `CSP_REPORT_ONLY=false`
  - `SCHEDULER_ENABLED=true` (strictly single instance `numInstances: 1`)
  - `MONGO_TLS=true`
- **No Runtime `ADMIN_PASSWORD` Dependency:** `ADMIN_PASSWORD` is read only by `npm run seed:admin`. If `ADMIN_PASSWORD` is still present in `process.env` when `NODE_ENV=production`, `server/src/index.js` logs `config.admin_password_present_in_runtime` (without printing any value) as a reminder to remove it.

---

## 3. Socket.IO Session Expiry & Revocation (`PW-P0-05 Part A`)

`server/src/realtime/socketServer.js` enforces authoritative session validity across the entire Socket.IO connection lifecycle:
- On handshake (`io.use`), the session token is validated and `principal.expiresAt` is recorded on `socket.data.principal`.
- On connection, a per-socket timer (`scheduleSessionExpiry`) waits until `expiresAt` (clamped at Node's 32-bit `setTimeout` limit of `2147483647` ms). When `expiresAt` arrives, the server queries the authoritative `Session` record in MongoDB:
  - If deleted or expired, it emits `session:expired` and disconnects the socket (`socket.disconnect(true)`).
  - If sliding HTTP session renewal extended `Session.expiresAt` in MongoDB, `socket.data.principal.expiresAt` is updated and the timer is rescheduled without disconnecting the user.
- A batched periodic sweep (`revalidateSessions()`, default every 15 minutes) runs **only when active sockets are connected** (zero DB queries when idle) using a single `Session.find({ _id: { $in: sessionIds } })` query to catch out-of-band DB deletions before 7-day TTL expiry.
- `POST /api/auth/logout` disconnects the revoked session's sockets immediately; `POST /api/auth/change-password` revokes and disconnects all other sessions for that user while keeping the current session alive.

---

## 4. MongoDB Atlas Network Access (`PW-P0-01` — OPERATOR ACTION REQUIRED)

**Current Status:** **OPERATOR ACTION REQUIRED** (External Atlas configuration cannot be verified from repository code).

### Risk of `0.0.0.0/0`
Permitting `0.0.0.0/0` on MongoDB Atlas exposes the cluster TCP/TLS endpoint to the entire public internet. Any leaked, guessed, or brute-forced credential could connect directly from outside Render, bypassing Render edge rate limiting and proxy protections.

### Operator Procedure
1. In **Render Dashboard -> `pulsewatch-staging` -> Connect -> Outbound**, copy all regional outbound CIDR blocks for the service's Render region (Render shared services use dynamic regional outbound IP pools, not a single static IP).
2. In **MongoDB Atlas -> Security -> Network Access -> IP Access List**:
   - Add every Render regional outbound CIDR block (with descriptive comments, e.g., `Render Oregon Outbound`).
   - Add a temporary `/32` operator IP **only** when running administrative `db:bootstrap` or `seed:admin` from a workstation (and remove it afterward if not needed).
   - **Delete `0.0.0.0/0`.**
   - For higher-compliance production tiers (`M10+` with Render Private Spaces / VPC peering / AWS PrivateLink), prefer private connectivity or dedicated static NAT egress over shared regional CIDRs.

### Verification Criteria (External)
- **Negative Connectivity Check (from an un-allowlisted external host):**
  Attempting `mongosh "$MONGODB_URI" --eval "db.runCommand({ ping: 1 })"` or TLS TCP connect to port `27017` from an IP outside the Atlas IP Access List must fail with connection timeout / server selection failure (`MongoServerSelectionError`).
- **Positive Application Check (from deployed Render service):**
  `GET https://<service>.onrender.com/health` must return `200 OK` with `{"status":"ready","db":"up","scheduler":"ready"}`.

---

## 5. Render Egress Limitations vs. Host Egress Firewall (`PW-P0-05 Part C`)

- **Application-layer SSRF checks (`urlValidator.js`, `ipPolicy.js`, `safeHttpClient.js`) are NOT equivalent to an OS or VPC egress firewall.**
- On standard Render Web Services (`Free` / `Starter`), containers do not expose host `nftables`, `iptables`, or customer-managed VPC Security Groups. Outbound network containment relies on Render's multi-tenant platform/cloud-metadata isolation combined with PulseWatch's L7 SSRF defenses (canonical URL checks, all-record IPv4/IPv6 CIDR rejection, pinned IP lookup, `agent: false`, and redirect revalidation).
- If strict defense-in-depth network egress filtering (`docs/INFRASTRUCTURE_SECURITY.md` §2.3 `nftables` / VPC Security Group blocking RFC1918 + `169.254.0.0/16` + `fc00::/7`) is required by production compliance, deploy on a VPC/VM or Render Private Space tier supporting custom egress firewall rules.
