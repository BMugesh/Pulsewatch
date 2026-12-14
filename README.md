# PulseWatch

PulseWatch is a full-stack MERN (`MongoDB`, `Express`, `React`, `Node.js`) API endpoint monitoring platform that helps developers and operators monitor HTTP/HTTPS endpoint availability, track uptime and latency, detect outages through consecutive-failure rules, and inspect historical monitoring activity through a centralized real-time dashboard.

---

## Quick Start

### Option A: Evaluate the Live Staging Deployment
- **URL:** [https://pulsewatch-staging.onrender.com/](https://pulsewatch-staging.onrender.com/) *(Render free-tier instance; allow 30–60 seconds on initial load if waking from inactivity)*
- **Evaluator Login Email:** `admin@pluse.com`
- **Evaluator Password:** `Pass@1377!`

### Option B: Run Locally with Zero Configuration (Demo Mode)
Requires **Node.js `>=22.0.0`** (no external MongoDB installation needed — uses `mongodb-memory-server`):

```bash
git clone https://github.com/BMugesh/Pulsewatch.git
cd Pulsewatch
npm install
npm run demo
```

- **Frontend UI:** `http://localhost:5173`
- **Backend API & Socket.IO:** `http://localhost:5000`
- **Local Demo Login:** `admin@pulsewatch.local` / `PulseWatchDemo!123` *(seeded automatically with 3 sample monitors)*

---

## Table of Contents

1. [Project Introduction & Problem Statement](#1-pulsewatch--project-introduction)
2. [Key Features](#2-key-features)
3. [Screenshots and Deployment Links](#3-screenshots-and-deployment-links)
4. [Technology Stack](#4-technology-stack)
5. [System Architecture](#5-system-architecture)
6. [Monitoring Lifecycle and Status Logic](#6-monitoring-lifecycle-and-status-logic)
7. [Security and Reliability](#7-security-and-reliability)
8. [Installation and Environment Configuration](#8-installation-and-setup)
9. [Running the Application](#9-running-the-application)
10. [API Endpoint Summary](#10-api-endpoint-summary)
11. [Testing and Quality Assurance](#11-testing-and-quality-assurance)
12. [AI Development Experience – Code0 VS Code Extension](#12-ai-assisted-development-experience--code0)
13. [Known Limitations](#13-known-limitations)
14. [Future Improvements](#14-future-improvements)
15. [Project Structure](#15-project-structure)
16. [License](#16-license)

---

## 1. PulseWatch — Project Introduction

### What PulseWatch Solves
Modern web and mobile applications depend on external and internal HTTP APIs. Silent endpoint degradation, TLS certificate failures, DNS resolution issues, or unexpected HTTP status codes often go unnoticed until end users report errors.

PulseWatch provides automated, periodic endpoint probing backed by persistent check history and a live dashboard. Instead of relying on manual health checks or scattered logs, an operator can register target endpoints in one console, track response latency and availability over time, and spot consecutive failures as they occur.

### Intended Users and Use Cases
- **Developers and Solo Operators:** Monitor public-facing REST APIs, webhooks, and service health endpoints from a single self-hosted console.
- **Technical Evaluators and Small Teams:** Inspect endpoint availability, latency trends, and derived outage timelines with SSRF-hardened outbound checks and cookie-authenticated access.

> **Current Release Scope:** PulseWatch is implemented as an authenticated single-administrator MVP (`role: admin`) with `ownerId`-scoped database models, API queries, and Socket.IO rooms so multi-user support can be added later without schema backfills.

---

## 2. Key Features

Only implemented features verified in the codebase are listed below:

- **HTTP/HTTPS Endpoint Monitoring:** Registers and monitors public `http://` and `https://` endpoints using non-mutating `GET` and `HEAD` requests (defined by `ENABLED_EXECUTION_METHODS` in [`server/src/config/constants.js`](server/src/config/constants.js)).
- **Configurable Check Intervals and Deadlines:** Supports per-monitor check intervals (`10`–`86400` seconds), request timeout deadlines (`100`–`300000` ms, validated strictly less than `interval * 1000`), and expected HTTP status codes (`100`–`599`).
- **Endpoint Response Tracking:** Records HTTP status code, end-to-end response time (`ms`), check timestamp, categorized `errorType` (`timeout`, `dns_failure`, `connection_error`, `tls_error`, `status_mismatch`, `invalid_response`, `policy_rejected`, `other`), and sanitized error messages.
- **UP/DOWN Status Transitions:** Monitors begin in `unknown` state, transition to `down` after `3` consecutive failures, and recover to `up` after `1` successful check matching the configured `expectedStatus`.
- **Consecutive Failure Detection and Warning Visibility:** Tracks `consecutiveFailures` on every monitor so pre-outage failures (`1`–`2` consecutive failures) are visible on the dashboard and Alerts view before reaching the `down` threshold.
- **Uptime and Availability Analytics:** Computes per-monitor windowed statistics (`24h`, `7d`, `30d`, or custom UTC ranges via `GET /api/monitors/:id/stats`) and check-weighted active fleet uptime (`GET /api/dashboard/fleet-uptime`).
- **Historical `PingLog` Retention:** Stores check records in MongoDB with keyset cursor pagination (`GET /api/monitors/:id/logs` and `GET /api/activity`) and a `35`-day automatic MongoDB TTL index (`expireAfterSeconds: 3024000`).
- **Derived Incident Visibility:** Derives maximal consecutive failure runs directly from `PingLog` history via `GET /api/monitors/:id/incidents` (reporting `startedAt`, `endedAt`, `durationSeconds`, `failureCount`, `ongoing`, and `truncatedAtStart`), surfaced in Monitor Detail, Analytics, and Incidents views.
- **Dashboard Charts and Exportable Reports:** Renders chronological response-time line charts (with accessible tabular view toggles), HTTP status-code distribution charts, error-type breakdowns via Recharts, and client-side CSV/JSON snapshot exports on `/reports`.
- **Real-Time Updates via Socket.IO:** Pushes `monitor:status` and lifecycle (`monitor:created`, `monitor:updated`, `monitor:deleted`) events to authenticated `owner:<ownerId>` rooms strictly after MongoDB persistence, with client-side `pingLogId` deduplication, query-invalidation coalescing, and an automatic `30`-second REST polling fallback.
- **Monitor Pause and Resume:** Toggles monitoring via `PATCH /api/monitors/:id/active` idempotently, aborting any in-flight check and removing paused monitors from the scheduler while preserving history.
- **Monitor Soft Deletion:** Soft-deletes monitors via `DELETE /api/monitors/:id` by setting `deletedAt` and `isActive: false`, retaining historical `PingLog` documents until TTL expiration while freeing `(ownerId, url, method)` uniqueness for future re-registration.
- **Optimistic Concurrency Control:** Enforces `ETag` / `If-Match` `configVersion` checks on `PUT /api/monitors/:id`, returning `412 Precondition Failed` on concurrent edits.
- **Authentication and Session Management:** Uses a seeded administrator account, `bcryptjs` (`12` rounds) password hashing, `HttpOnly` + `SameSite=Lax` cookie sessions (`Secure` in production), sliding session renewal (>25% TTL elapsed), brute-force account lockout (`5` failed attempts → `423 Locked` for `15` minutes), and password-change revocation of other active sessions.
- **Three-Layer Input Validation and Error Handling:** Combines strict Zod request schemas (with MongoDB `$`-operator and dotted/prototype key rejection), Mongoose `strict: 'throw'` schemas, and MongoDB `$jsonSchema` collection validators, paired with centralized HTTP error mapping (`400`, `401`, `403`, `404`, `409`, `412`, `423`, `429`, `503`) and React `ErrorBoundary` fallbacks.
- **Responsive Dark Interface:** Built with custom CSS design tokens, self-hosted `Inter` and `JetBrains Mono` fonts, a collapsible sidebar / mobile drawer, keyboard-accessible controls, and a Three.js WebGL shard backdrop on `/login` with CSS gradient fallback when WebGL is unavailable or `prefers-reduced-motion` is enabled.

---

## 3. Screenshots and Deployment Links

### Screenshots
Captured from the running PulseWatch application (`npm run demo`) and stored in [`docs/screenshots/`](docs/screenshots):

#### Login (`/login`)
![PulseWatch Login](docs/screenshots/login.png)

#### Dashboard (`/`)
![PulseWatch Dashboard](docs/screenshots/dashboard.png)

#### Monitor Listing (`/monitors`)
![PulseWatch Monitors](docs/screenshots/monitors.png)

#### Monitor Configuration (`/monitors/new`)
![PulseWatch Monitor Configuration](docs/screenshots/monitor-form.png)

#### Monitor Detail & History (`/monitors/:id`)
![PulseWatch Monitor Detail](docs/screenshots/monitor-detail.png)

#### Analytics (`/analytics`)
![PulseWatch Analytics](docs/screenshots/analytics.png)

#### Incidents (`/incidents`)
![PulseWatch Incidents](docs/screenshots/incidents.png)

#### Mobile Layout (`375px` viewport)
![PulseWatch Mobile Dashboard](docs/screenshots/mobile.png)

### Live Staging Deployment & Evaluator Access
- **Staging URL:** [https://pulsewatch-staging.onrender.com/](https://pulsewatch-staging.onrender.com/)
- **Evaluator / Tester Login Credentials:**
  - **Email:** `admin@pluse.com`
  - **Password:** `Pass@1377!`
- **Verification Status (Verified `2026-12-14` via read-only browser session):**

| Check | Status | Observed Result |
|---|---|---|
| **Application Load & Cold Start** | **VERIFIED** | Initial request hit Render free-tier cold start (`HTTP 503` loading screen), then booted cleanly to the SPA. |
| **Login Page (`/login`)** | **VERIFIED** | Unauthenticated `GET /` returned `401` from `/api/auth/me` and redirected to `/login` with zero console errors. |
| **Authentication (`admin@pluse.com`)** | **VERIFIED** | `POST /api/auth/login` returned `HTTP 200` and navigated to `/`. |
| **Dashboard (`/`)** | **VERIFIED** | Loaded summary cards (`5` total endpoints: `3` Up, `1` Down, `1` Unknown; `57.21%` 7d fleet uptime), `Live` Socket.IO badge, and SVG charts. |
| **Monitor Listing & Form UI (`/monitors`, `/monitors/new`)** | **VERIFIED (Read-Only)** | Listed all `5` monitors with live-updating timestamps/latencies; `/monitors/new` form rendered all 7 fields cleanly. |
| **Monitor Creation / Mutation on Staging** | **NOT VERIFIED** | Not submitted on live staging to avoid modifying staging data; `POST /api/monitors` and form submission are verified locally via automated tests. |
| **Monitoring Status Updates** | **VERIFIED** | Live checks updated `lastCheckedAt` and `lastResponseTime` in place (e.g., `JSONPlaceholder Posts API`, `GitHub Zen API`, `Cloudflare Edge Trace`). |
| **Monitor Details, Analytics & Incidents (`/monitors/:id`, `/analytics`, `/incidents`, `/history`)** | **VERIFIED** | Per-monitor stats, 7d analytics charts, active outage (`Payment Gateway Health (503 Demo)`), and 50-row check history loaded cleanly. |
| **Browser Reload Persistence (`/analytics`)** | **VERIFIED** | Hard reload returned `HTTP 200` (no SPA 404), retained the authenticated session, and re-established the `Live` WebSocket badge. |

> **Note:** See [`docs/STAGING_DEPLOYMENT_VERIFICATION.md`](docs/STAGING_DEPLOYMENT_VERIFICATION.md) for lower-level HTTP/CSP header probes. Because Render's `free` plan sleeps after inactivity, `npm run demo` or `npm run dev` remains the fastest zero-cold-start option for local evaluation.

---

## 4. Technology Stack

| Layer | Technologies Used | Purpose in PulseWatch |
|---|---|---|
| **Frontend** | React `18.3.1`, Vite `6.0.11`, JavaScript (ESM), React Router DOM `7.1.5` | Lazy-loaded SPA routing, protected layouts, and UI components |
| **Client State & Data** | TanStack React Query `5.64.2`, Socket.IO Client `4.8.1` | Server-state caching, coalesced invalidation, and WebSocket/polling sync |
| **Visualization & Styling** | Recharts `2.15.1`, Three.js `0.169.0`, custom CSS tokens, `@fontsource/inter`, `@fontsource/jetbrains-mono` | Latency/status charts, login WebGL shard canvas, self-hosted typography, responsive dark UI |
| **Backend** | Node.js (`>=22.0.0`), Express `4.21.2`, Socket.IO `4.8.1`, Zod `4.6.7` | REST API, cookie-authenticated WebSocket rooms, strict schema validation |
| **Security & Network** | `helmet` `8.0.0`, `cors` `2.8.5`, `express-rate-limit` `7.5.0`, `cookie-parser` `1.4.7`, `bcryptjs` `2.4.3`, `ipaddr.js` `2.2.0` | CSP & security headers, CORS/CSRF defense, rate limiting, bcrypt hashing, SSRF IP policy |
| **Database** | MongoDB, Mongoose `9.13.4` | Persistence for `users`, `sessions`, `monitors`, and `pinglogs` with `$jsonSchema` validators and TTL indexes |
| **Testing & Linting** | Vitest `4.1.12`, Supertest `7.0.0`, `mongodb-memory-server` `12.0.0`, Testing Library (`@testing-library/react` `16.2.0`), `jsdom` `25.0.1`, ESLint `9.18.0` | Server integration/reliability tests, client component/regression tests, static linting |
| **Deployment** | Render (`render.yaml`), Nginx / Caddy templates (`docs/proxy/`) | Single-instance Node web service serving `client/dist`, `/api/*`, and `/socket.io/` |

---

## 5. System Architecture

PulseWatch runs as a single Node.js backend process (`server/src/index.js`) hosting the Express REST API, the Socket.IO server, and the in-process fixed-slot monitoring scheduler. In production (`NODE_ENV=production`), Express also serves the built `client/dist` static bundle on the same origin, avoiding cross-site cookie and CORS complexity.

### High-Level Architecture

```mermaid
flowchart LR
    UI["Browser / React SPA"] -->|"HTTPS REST + Cookie + X-Requested-With"| API["Express API"]
    UI -->|"WSS / Socket.IO (owner room)"| WS["Socket.IO Server"]
    WS -->|"Real-time monitor events"| UI

    API --> SEC["Helmet / CORS / Rate Limit / CSRF"]
    SEC --> AUTH["Session Auth Middleware"]
    AUTH --> VAL["Zod & Operator-Key Validation"]
    VAL --> SVC["Auth, Monitor & Analytics Services"]

    SVC -->|"Mongoose + $jsonSchema"| DB[("MongoDB")]
    SVC -->|"register / update / remove"| SCH["Fixed-Slot Scheduler (Single Instance)"]

    SCH -->|"enqueue slot job"| EXEC["Bounded Executor (Concurrency + Queue)"]
    EXEC -->|"SSRF-safe pinned HTTP/HTTPS"| TARGET["Monitored Public Endpoints"]
    TARGET -->|"status, latency, error"| EXEC
    EXEC --> PW["PersistenceWriter"]

    PW -->|"1. Insert PingLog (checkId unique)"| DB
    PW -->|"2. Atomic Monitor cache update"| DB
    PW -->|"3. Post-persistence emit"| WS
```

### Single-Instance Fixed-Slot Scheduler
- **No Horizontal Scheduler Coordination:** By design (`SCHEDULER_ENABLED=true`), exactly one backend process runs the scheduler.
- **Drift-Free Fixed Slots:** When a monitor timer fires in [`server/src/engine/scheduler.js`](server/src/engine/scheduler.js), `advanceNextSlot` computes the next intended slot strictly from `intendedSlotMs + k * intervalMs` before handing the job to the executor. Slow target responses or transient delays do not shift future slot anchors or trigger catch-up bursts.
- **Startup Jitter & Overdue Staggering:** Newly registered monitors receive random initial jitter up to `min(interval, 60s)`. On process restart, overdue monitors are staggered evenly across the recovery window.
- **Periodic Reconciliation (`60s`):** `reconcileWithDatabase()` synchronizes active monitors from MongoDB, detects `configVersion` drift, removes paused/deleted monitors, and repairs stale `Monitor` cache fields from `PingLog` in batched aggregations (`RECONCILE_BATCH_SIZE = 250`).
- **Bounded Executor (`server/src/engine/executor.js`):** Caps active in-flight probes (`EXECUTOR_MAX_CONCURRENT`, default `50`) and queued jobs (`EXECUTOR_QUEUE_MAX`, default `100`), enforces per-monitor single-flight coalescing (at most one running or queued check per monitor), and drops stale queued jobs older than `min(30s, interval / 2)`.

---

## 6. Monitoring Lifecycle and Status Logic

```mermaid
sequenceDiagram
    participant S as Scheduler
    participant E as Bounded Executor
    participant H as SSRF-Safe HTTP Client
    participant P as PersistenceWriter
    participant DB as MongoDB
    participant IO as Socket.IO Server
    participant C as React Client

    S->>E: Enqueue monitorSnapshot + intendedSlotMs
    E->>H: executeSafeHealthCheck(snapshot, adminAbortSignal)
    H->>H: Validate URL, resolve DNS, pin public IP, follow <=5 redirects
    H-->>E: Outcome (success/failure, statusCode, responseTime, errorType)
    E->>P: persistCheckOutcome(snapshot, intendedSlotMs, outcome)
    P->>P: Compute SHA-256 checkId
    P->>DB: Insert PingLog (retry up to 3x on transient errors)
    P->>DB: Atomic Monitor update (guard configVersion & lastCheckedAt)
    P->>IO: Emit monitor:status to owner:<ownerId>
    IO->>C: Deliver event (deduped by pingLogId, coalesced query invalidation)
```

### Step-by-Step Lifecycle
1. **Scheduling:** Active, non-deleted monitors (`isActive: true, deletedAt: null`) are held in an in-memory registry keyed by `monitorId` with a snapshot of the current `configVersion`.
2. **Execution:** The executor runs `executeSafeHealthCheck`, which validates the URL, resolves DNS within `5000` ms, pins the socket to validated public IPs, enforces the monitor's overall timeout deadline, follows up to `5` redirects (re-validating every hop), and caps response bodies at `1 MiB`.
3. **Result Persistence & Deterministic `checkId`:** [`server/src/engine/checkId.js`](server/src/engine/checkId.js) computes:
   ```text
   checkId = SHA-256("${monitorId}|${configVersion}|${intendedSlot.toISOString()}")
   ```
   `PersistenceWriter` inserts the `PingLog` document with up to `3` exponential-backoff retries (`100` ms base, `2000` ms cap) on transient MongoDB errors. Unique index `P3_checkId_unique` prevents duplicate `PingLog` insertion for the same slot and configuration version (`code === 11000` is recorded as a deduplicated no-op).
4. **Status Update Rules:** After `PingLog` insertion succeeds, `PersistenceWriter` performs a conditional `Monitor.findOneAndUpdate` guarded by `deletedAt: null`, `configVersion`, and `lastCheckedAt` recency (preventing stale or out-of-order checks from overwriting newer state). Status transitions follow [`computeNextMonitorState`](server/src/engine/persistenceWriter.js):
   - **Failure outcome:** Increments `consecutiveFailures` by `1`. Once `consecutiveFailures >= 3`, `currentStatus` transitions to `'down'`; for `1`–`2` consecutive failures, `currentStatus` remains unchanged (initially `'unknown'` or previously `'up'`).
   - **Success outcome (`statusCode === expectedStatus`):** Immediately resets `consecutiveFailures` to `0` and transitions `currentStatus` to `'up'`.
5. **Real-Time Delivery:** Strictly after both `PingLog` insertion and the `Monitor` update succeed, `Socket.IO` emits `monitor:status` to `owner:<ownerId>`. On the frontend, `RealtimeProvider` ignores duplicate/older `pingLogId` events, patches cached monitor details/lists directly, marks monitor history stale, and coalesces dashboard summary (`2.5s`) and fleet uptime (`10s`) query invalidations.

### Pause and Soft-Delete Semantics
- **Pause (`PATCH /api/monitors/:id/active` with `{ isActive: false }`):** Increments `configVersion`, aborts any in-flight check via `AbortController` (aborted checks do not write `PingLog` records), removes the monitor from the scheduler, and keeps `currentStatus` and historical logs intact. Resuming (`isActive: true`) re-registers the monitor with the scheduler.
- **Soft Delete (`DELETE /api/monitors/:id`):** Sets `deletedAt` to the current timestamp, sets `isActive: false`, increments `configVersion`, aborts any in-flight check, and emits `monitor:deleted`. All standard reads (`GET /api/monitors`, `/api/dashboard/*`, `/api/activity`) filter `deletedAt: null`, while `PingLog` records remain in MongoDB until the `35`-day TTL (`P2_checkedAt_ttl`) expires them. Partial unique index `M4_owner_url_method_unique` (`deletedAt: null`) allows a deleted `(ownerId, url, method)` target to be registered again later.

---

## 7. Security and Reliability

> Note: These controls are verified against the codebase and automated test suites; PulseWatch has not undergone an external security audit or formal certification.

### Authentication, Sessions, and CSRF
- **Password Hashing:** `bcryptjs` with `12` rounds (`AUTH_POLICY.BCRYPT_ROUNDS`). Unknown-email login attempts still execute a dummy `bcrypt.compare` to reduce timing differences.
- **Brute-Force Account Lockout:** `5` consecutive failed logins lock the account for `15` minutes (`423 Locked` with `Retry-After` header) using atomic MongoDB update pipelines to prevent lost increments under concurrent requests.
- **Cookie Sessions:** Raw `32`-byte random session tokens are stored only as SHA-256 hashes (`sidHash`) in MongoDB `sessions` with a TTL index on `expiresAt`. Cookies are `HttpOnly`, `SameSite=Lax`, `Path=/`, and `Secure` when `NODE_ENV=production`.
- **Sliding Renewal and Revocation:** Active sessions past `25%` of `SESSION_TTL_MS` renew automatically. `POST /api/auth/logout` deletes the session and disconnects its Socket.IO connections; `POST /api/auth/change-password` revokes all other sessions for the user and disconnects their sockets. Socket.IO also schedules fail-closed expiry timers and runs a `15`-minute session sweep.
- **CSRF and CORS Defense:** CORS allows only explicit origins in `CLIENT_ORIGIN` (wildcards `*` are rejected; production requires `https://` and non-local hosts). Mutating `/api/*` requests (`POST`, `PUT`, `PATCH`, `DELETE`) verify `Origin`, reject `Sec-Fetch-Site: cross-site`, and require `X-Requested-With: PulseWatch`.
- **Security Headers and Rate Limiting:** Helmet enforces `Content-Security-Policy` (`default-src 'self'`, `connect-src` scoped to `CLIENT_ORIGIN` HTTP/WS origins, `frame-ancestors 'none'`, `object-src 'none'`), `X-Frame-Options: DENY`, `Referrer-Policy: no-referrer`, `Cross-Origin-Opener-Policy: same-origin`, `Cross-Origin-Resource-Policy: same-site`, and HSTS in production. Express rate limiters cap global `/api` traffic (`300/min`), login/password-change (`30/15min`), and monitor writes (`60/min`), respecting configurable `TRUST_PROXY`.

### SSRF Protection and Outbound Request Isolation
- **Strict URL Normalization (`server/src/security/urlValidator.js`):** Allows only `http:`/`https:`, rejects embedded credentials, whitespace/control characters, backslashes, trailing dots, percent-encoded/zone-qualified hosts, and non-canonical IPv4 forms (decimal integer, hex `0x...`, octal, or shortened forms).
- **Non-Public IP Blocking (`server/src/security/ipPolicy.js`):** Uses `ipaddr.js` to block loopback, RFC1918 private networks, link-local (`169.254.0.0/16`, `fe80::/10`), cloud metadata (`169.254.169.254`, `metadata.google.internal`, `fd00:ec2::254`), CGNAT (`100.64.0.0/10`), multicast, documentation, benchmarking, Teredo/6to4/NAT64, and IPv4-mapped/translated IPv6 addresses.
- **DNS Validation & IP Pinning (`server/src/security/safeHttpClient.js`):** Resolves all A/AAAA records (`{ all: true, verbatim: true }`) before connecting, rejects the destination if any returned IP is non-public, and passes a custom `lookup` pinned to those validated IPs (preventing DNS rebinding) while preserving TLS SNI (`servername`) and strict certificate verification (`rejectUnauthorized: true`).
- **Redirect, Proxy, and Resource Caps:** Re-validates every redirect target and DNS resolution hop-by-hop up to `5` redirects, sets `agent: false` (bypassing socket reuse and ambient proxy environment variables), enforces the monitor's timeout deadline across the full check, and aborts response streams exceeding `1 MiB` (`1048576` bytes).

### Input Validation, Ownership, Database Resilience, and Redaction
- **NoSQL Injection Prevention & Ownership:** Rejects `$`-prefixed keys, dotted keys, `__proto__`, `constructor`, and `prototype` recursively. All monitor/log/analytics queries scope by `req.principal.ownerId` and return uniform `404` for malformed, missing, or cross-owner monitor IDs.
- **Database Availability & Least Privilege:** Startup (`verifyDatabaseReady`) verifies collections, `$jsonSchema` validators, and required indexes using read-only inspection so runtime processes only need `readWrite` permissions (`npm run db:bootstrap` handles elevated DDL setup separately). Transient MongoDB driver/selection failures map to `503 Service Unavailable`.
- **Log & Error Redaction:** Structured JSON logs (`server/src/utils/logger.js`) redact passwords, secrets, cookies, authorization headers, and `mongodb://` / `mongodb+srv://` credentials. Check error messages strip accidental IP literals, and the React `ErrorBoundary` redacts query strings and Bearer tokens from console diagnostics.

---

## 8. Installation and Setup

### Prerequisites
- **Node.js:** `>=22.0.0` (verified in root `package.json`; `render.yaml` pins `24.12.0`).
- **npm:** Included with Node.js (uses npm workspaces: `server` and `client`).
- **MongoDB:** A local MongoDB instance (`mongodb://127.0.0.1:27017/pulsewatch`) or MongoDB Atlas cluster. *(For quick local exploration without installing MongoDB, `npm run demo` uses `mongodb-memory-server` automatically.)*

### 1. Clone and Install Dependencies
```bash
git clone https://github.com/BMugesh/Pulsewatch.git
cd Pulsewatch
npm install
```

### 2. Configure Environment Variables
Copy the environment template to `.env` in the repository root and update the values for your environment:

```bash
cp .env.example .env
```
*(On Windows PowerShell: `Copy-Item .env.example .env`)*

#### Environment Variable Reference
Verified against [`.env.example`](.env.example), [`server/src/config/env.js`](server/src/config/env.js), [`client/src/config/env.js`](client/src/config/env.js), [`server/src/scripts/seedAdmin.js`](server/src/scripts/seedAdmin.js), and [`render.yaml`](render.yaml):

| Variable | Purpose | Required |
|---|---|---|
| `NODE_ENV` | Runtime mode (`development`, `test`, `production`). Enables `Secure` cookies, HSTS, and static `client/dist` serving in `production`. | No (default: `development`) |
| `PORT` | HTTP and Socket.IO listening port. | No (default: `5000`) |
| `CLIENT_ORIGIN` | Comma-separated exact browser origins allowed for CORS, CSP `connect-src`, and CSRF checks (never `*`; must be `https://` and non-local in `production`). | Yes in `production` (defaults to `http://localhost:5173` in non-prod, or `*.onrender.com` `RENDER_EXTERNAL_URL` fallback) |
| `TRUST_PROXY` | Express `trust proxy` setting (`false`, hop count like `1`, `true`, or CIDR) for client IP / `X-Forwarded-*` behind reverse proxies. | No (default: `false`) |
| `CSP_REPORT_ONLY` | When `true`, sends Helmet CSP as `Content-Security-Policy-Report-Only`. Keep `false` in production. | No (default: `false`) |
| `MONGODB_URI` | MongoDB or MongoDB Atlas connection string. | Yes (no default) |
| `MONGO_TLS` | Explicit TLS override (`true`/`false`); leave unset for auto (enabled automatically on `mongodb+srv://`). | No (optional) |
| `MONGO_POOL_MAX` | Mongoose maximum connection pool size (`2`–`200`). | No (default: `25`) |
| `MONGO_POOL_MIN` | Mongoose minimum connection pool size (`0`–`50`, `<= MONGO_POOL_MAX`). | No (default: `5`) |
| `MONGO_CONNECT_TIMEOUT_MS` | MongoDB initial TCP/TLS connect timeout in ms. | No (default: `10000`) |
| `MONGO_SERVER_SELECTION_TIMEOUT_MS` | MongoDB server selection timeout in ms. | No (default: `5000`) |
| `MONGO_SOCKET_TIMEOUT_MS` | MongoDB socket inactivity timeout in ms. | No (default: `45000`) |
| `MONGO_HEARTBEAT_FREQUENCY_MS` | MongoDB topology heartbeat frequency in ms. | No (default: `10000`) |
| `SESSION_SECRET` | Secret for session configuration (`>=16` chars in dev; `>=64` diverse non-placeholder chars required in `production`). | Yes |
| `SESSION_COOKIE_NAME` | Name of the HTTP-only session cookie. | No (default: `pw_session`) |
| `SESSION_TTL_MS` | Sliding session lifetime in ms (`>= 60000`). | No (default: `604800000`, 7 days) |
| `SCHEDULER_ENABLED` | Enables the in-process monitoring scheduler (`true`/`false`). Only one instance may enable this. | No (default: `true`) |
| `EXECUTOR_MAX_CONCURRENT` | Maximum concurrent outbound HTTP checks (`1`–`500`). | No (default: `50`) |
| `EXECUTOR_QUEUE_MAX` | Maximum queued check jobs (`1`–`2000`). | No (default: `100`) |
| `SHUTDOWN_GRACE_MS` | Graceful drain timeout in ms during `SIGINT`/`SIGTERM` shutdown (`500`–`60000`). | No (default: `10000`) |
| `MAX_MONITORS_PER_OWNER` | Maximum live (active + paused) monitors per owner (`1`–`10000`). | No (default: `500`) |
| `ADMIN_EMAIL` | Administrator email used only by `npm run seed:admin` / `npm run demo`. | Only when seeding admin |
| `ADMIN_PASSWORD` | Administrator password (`10`–`128` chars) used only by `npm run seed:admin` / `npm run demo`. Unset in production runtime after seeding. | Only when seeding admin |
| `VITE_API_BASE_URL` | Frontend build/dev API base URL (e.g., `http://localhost:5000`). Leave unset in same-origin production builds. | No (optional) |
| `VITE_SOCKET_URL` | Frontend build/dev Socket.IO URL (e.g., `http://localhost:5000`). Leave unset in same-origin production builds. | No (optional) |
| `MONGOMS_DISABLE_POSTINSTALL` | Set to `true` in production builds (`render.yaml`) to skip downloading `mongodb-memory-server` binaries during `npm ci`. | No (optional) |

### 3. Safe MongoDB Setup (Bootstrap vs. Runtime)
PulseWatch separates privileged schema setup from normal application runtime:

1. **Bootstrap collections, `$jsonSchema` validators, and indexes** (requires `dbAdmin` + `readWrite` on the target database, or local MongoDB):
   ```bash
   npm run db:bootstrap
   ```
2. **Seed the single administrator account** (requires `ADMIN_EMAIL` and `ADMIN_PASSWORD` in `.env` or environment):
   ```bash
   npm run seed:admin
   ```
   To reset the password or unlock an account later:
   ```bash
   npm --workspace=server run seed:admin -- --reset-password
   ```
3. **Production least privilege:** After bootstrapping and seeding, point the runtime server's `MONGODB_URI` to a database user that only has `readWrite` privileges on the PulseWatch database, and remove `ADMIN_PASSWORD` from the runtime environment.

---

## 9. Running the Application

All scripts below are verified against [`package.json`](package.json), [`server/package.json`](server/package.json), and [`client/package.json`](client/package.json).

### Development (Backend + Frontend)
Starts the Express API/scheduler (`http://localhost:5000`) and Vite dev server (`http://localhost:5173`) concurrently:
```bash
npm run dev
```
- Frontend UI: `http://localhost:5173` (Vite proxies `/api`, `/health`, and `/socket.io` to `http://localhost:5000`)
- Backend Health Check: `http://localhost:5000/health`

### Zero-Config Local Demo Mode
Starts an in-memory MongoDB server (`mongodb-memory-server`), bootstraps schemas, seeds demo admin credentials and 3 sample monitors, and runs both backend and frontend:
```bash
npm run demo
```
*(Demo credentials are printed in the server startup logs; defaults are `admin@pulsewatch.local` / `PulseWatchDemo!123` unless overridden via `ADMIN_EMAIL` / `ADMIN_PASSWORD`.)*

### Starting Frontend and Backend Separately
- **Backend only (`node --watch src/index.js`):**
  ```bash
  npm run dev:server
  ```
- **Frontend only (`vite` on port `5173`):**
  ```bash
  npm run dev:client
  ```

### Production Build and Execution
1. **Build the Vite production bundle (`client/dist`):**
   ```bash
   npm run build
   ```
2. **Start the production Node server (`NODE_ENV=production`):**
   ```bash
   npm start
   ```
   When `NODE_ENV=production` and `client/dist` exists, Express serves the compiled SPA on `PORT` (default `5000`) alongside `/api/*`, `/health`, `/health/live`, and `/socket.io/`.

---

## 10. API Endpoint Summary

All `/api/*` endpoints (except `POST /api/auth/login`) require an authenticated `HttpOnly` session cookie. Mutating requests (`POST`, `PUT`, `PATCH`, `DELETE`) require `X-Requested-With: PulseWatch` and same-origin headers.

| Method & Path | Auth | Purpose |
|---|---|---|
| `GET /health` | Public | Readiness check (verifies MongoDB connectivity; returns `200` or `503`) |
| `GET /health/live` | Public | Liveness probe (`200` when process is up) |
| `POST /api/auth/login` | Public | Authenticates admin credentials, sets `pw_session` cookie, enforces 5-attempt lockout (`423`) |
| `POST /api/auth/logout` | Required | Destroys current session, disconnects Socket.IO clients, clears cookie (`204`) |
| `GET /api/auth/me` | Required | Returns authenticated user profile (`200`) |
| `POST /api/auth/change-password` | Required | Updates password, revokes other active sessions (`204`) |
| `GET /api/monitors` | Required | Lists owned live monitors with `isActive`, `currentStatus`, `limit`, and `cursor` pagination |
| `POST /api/monitors` | Required | Creates a monitor with Zod + SSRF prevalidation; returns `201` + `ETag` |
| `GET /api/monitors/:id` | Required | Fetches monitor detail (`200` + `ETag`; uniform `404` on missing/cross-owner/malformed ID) |
| `PUT /api/monitors/:id` | Required | Updates monitor with `If-Match` optimistic concurrency (`412` on conflict) |
| `PATCH /api/monitors/:id/active` | Required | Idempotently pauses or resumes a monitor (`200` + `ETag`) |
| `DELETE /api/monitors/:id` | Required | Soft-deletes monitor (`deletedAt`), stops scheduling, preserves 35-day `PingLog` history |
| `GET /api/monitors/:id/logs` | Required | Keyset-paginated `PingLog` history (`status`, `from`, `to`, `limit`, `cursor`) |
| `GET /api/monitors/:id/stats` | Required | Windowed uptime, latency (`avg`, success-only `avg`, `max`), and check counts (`24h`/`7d`/`30d` or `from`/`to`) |
| `GET /api/monitors/:id/incidents` | Required | Derives maximal consecutive-failure incidents from `PingLog` history |
| `GET /api/dashboard/summary` | Required | Total/active/paused counts, status breakdown, avg latency, and 1-hour failure count |
| `GET /api/dashboard/fleet-uptime` | Required | Check-weighted uptime percentage across active monitors |
| `GET /api/dashboard/diagnostics` | Required | Operational scheduler/executor metrics |
| `GET /api/activity` | Required | Global cursor-paginated `PingLog` feed across live monitors |
| `WS /socket.io/` | Cookie | Emits `monitor:status`, `monitor:created`, `monitor:updated`, `monitor:deleted` to `owner:<ownerId>` |

---

## 11. Testing and Quality Assurance

### Available Verification Commands
```bash
# Lint server (src, tests) and client (src)
npm run lint

# Build frontend production bundle
npm run build

# Run backend unit, integration, security, and reliability tests
npm run test:server

# Run frontend component and integration tests
npm run test:client

# Run all server and client tests sequentially
npm test

# Run the backend reliability soak test harness (configurable via SOAK_* env vars)
npm --workspace=server run reliability:soak
```

### Latest Verified Execution Results
All primary project verification commands were re-executed locally on `2026-12-14` (Node.js `v24.12.0`, npm `11.6.2`):

| Check | Command | Observed Result | Test Environment / Scope |
|---|---|---|---|
| **Linter** | `npm run lint` | Passed (0 errors, 0 warnings) | ESLint across `server/src`, `server/tests`, and `client/src` |
| **Production Build** | `npm run build` | Passed (`611` modules transformed in `5.17s`) | Vite `6.4.6` production bundle in `client/dist` |
| **Server Tests** | `npm run test:server` | **47 tests passed** across 7 test files (`79.08s`) | Vitest + Supertest + `mongodb-memory-server` (in-process MongoDB) |
| **Client Tests** | `npm run test:client` | **21 tests passed** across 3 test files (`12.41s`) | Vitest + Testing Library + `jsdom` (mocked APIs, Socket.IO, and Three.js) |
| **Combined Suite** | `npm test` | **68 total tests passed** (`0` failed) | Sequential `test:server` + `test:client` execution |
| **Demo Mode** | `npm run demo` | Started cleanly & executed live HTTP probes | In-memory `MongoMemoryServer`, seeded admin + 3 monitors, Express + Vite dev server |

### What the Test Suites Cover
- **Authentication & Lockout (`server/tests/authAndMonitors.test.js`, `server/tests/regressions.test.js`):** Unauthenticated route protection, CSRF header/origin enforcement, login/logout/`/me`, atomic `5`-attempt lockout under concurrent invalid logins, password change session revocation, sliding session cookie renewal, rate limiting with `TRUST_PROXY`, and Helmet CSP headers.
- **Monitor Workflows & Config (`server/tests/authAndMonitors.test.js`, `server/tests/configAndDb.test.js`):** Environment validation fail-fast rules, `$jsonSchema` & index bootstrap/verification, Monitor CRUD, duplicate `409`, `If-Match` `412` optimistic concurrency, pause idempotency, soft-delete semantics, and uniform `404` owner isolation.
- **Scheduler, Persistence & Analytics (`server/tests/engineAndAnalytics.test.js`, `server/tests/regressions.test.js`):** Drift-free fixed-slot advancement, interval phase anchoring, deterministic `checkId` deduplication, bounded executor single-flight/staleness/queue limits, batched reconciliation without N+1 queries, windowed stats (`7/3 = 70%`, empty = `null`), fleet uptime, and streaming incident derivation over `12,000+` `PingLog` records.
- **Socket.IO Session Lifecycle & Reliability (`server/tests/engineAndAnalytics.test.js`, `server/tests/reliability.test.js`, `server/tests/regressions.test.js`):** Cookie handshake auth, owner room isolation, disconnect on logout/password-change/expiry, fail-closed DB recheck on expiry, `100`-client concurrent reconnect storm, graceful `503` degradation and recovery across MongoDB outage, and graceful shutdown drain.
- **SSRF & Network Security (`server/tests/securityAndSsrf.test.js`):** Blocked IPv4/IPv6 ranges (RFC1918, loopback, link-local, metadata, CGNAT, NAT64, IPv4-mapped/translated), non-canonical IP URL bypass defenses, DNS rebinding IP pinning, redirect hop validation, response size limits, and IP redaction in error messages.
- **Frontend UI, WebGL Lifecycle & ErrorBoundary (`client/src/tests/App.test.jsx`, `client/src/tests/regressions.test.jsx`):** Unauthenticated `/login` redirect, form submission, keyboard search navigation, modal reset on reopen, Socket.IO burst coalescing, reconnect refresh, pagination across `>100` monitors, `FacetShardCanvas` WebGL instance stability and cleanup (using a mocked Three.js harness), and `ErrorBoundary` recovery and diagnostic sanitization.

> **Test Boundary Clarification:** Client tests run in `jsdom` with mocked `socket.io-client` and a fake Three.js harness—real-browser GPU rendering and WebGL context loss/restoration are **not** covered by automated `jsdom` tests. Server tests run against local `mongodb-memory-server` rather than a live MongoDB Atlas cluster or Render staging instance.

---

## 12. AI-Assisted Development Experience — Code0

### AI Development Experience – Code0 VS Code Extension

Code0 usage during PulseWatch was constrained by its paid code-generation feature limits, so it was used strictly for **engineering assessment planning, architecture analysis, database/backend design reviews, API contract gap identification, security/quality audits, and implementation blueprint consolidation**—not for generating application source code. All `server/` and `client/` source-code implementation, bug fixes, automated testing, and verification remained my responsibility. Full artifact references are recorded in [`CODE0_USAGE.md`](CODE0_USAGE.md) and [`.code0/tasks/6b1c1e87cefa7ecc436671f2.md`](.code0/tasks/6b1c1e87cefa7ecc436671f2.md).

#### Activity 1: Project Architecture Review
1. **Development task:** Establish the initial MERN architecture, React routing and component organization, and frontend–backend integration boundaries before writing application code.
2. **Prompt or instructions provided to Code0:** Instructed Code0 under plan [`6b1c1e87cefa7ecc436671f2`](.code0/tasks/6b1c1e87cefa7ecc436671f2.md) to inspect the empty repository state and produce an engineering assessment and integration architecture covering frontend/backend layering, React routing/components, state ownership, and API integration structure without implementing source files.
3. **How Code0 assisted:** Generated [`ENGINEERING_ASSESSMENT.md`](ENGINEERING_ASSESSMENT.md) (618 lines) outlining the 8-phase roadmap and repository baseline, and later authored [`INTEGRATION_ASSESSMENT.md`](INTEGRATION_ASSESSMENT.md) (1,674 lines) detailing the React folder layout, route map, React Query cache ownership, API client layer, error boundaries, and REST-as-source-of-truth + Socket.IO integration pattern.
4. **What I independently verified:** Verified both files on disk (byte counts, section headings via `grep '^## '`), confirmed via `git status` that no application code was created prematurely, and reviewed the sub-agent outputs critically (flagging that a specialist `test-writer` sub-agent lacked in-session file access and treating its section as a draft needing manual review).
5. **Final outcome:** Established the layered Express + React SPA architecture (`client/src/{app,components,hooks,pages,services}` and `server/src/{routes,services,engine,db,middleware}`) with REST polling fallback (`30s`) alongside Socket.IO live updates.

#### Activity 2: MongoDB Database Design
1. **Development task:** Design the MongoDB collections, Mongoose schemas, query-supporting indexes, and `PingLog` data retention strategy.
2. **Prompt or instructions provided to Code0:** Directed Code0 (Activity 2 task in plan `6b1c1e87cefa7ecc436671f2`) to produce a database architecture and schema validation specification for `monitors` and `pinglogs` covering field types, relationships, indexes, and TTL retention.
3. **How Code0 assisted:** Authored [`DATABASE_DESIGN.md`](DATABASE_DESIGN.md) (771 lines), proposing unidirectional `pinglogs.monitorId -> monitors._id` references (avoiding 16 MB unbounded array growth), denormalized latest-status cache fields on `Monitor`, `$jsonSchema` collection validators, compound/partial indexes, and a `35`-day TTL (`3024000`s) on `PingLog.checkedAt` so `30`-day analytics windows remain complete.
4. **What I independently verified:** Audited the proposed schema against `QUALITY_AUDIT.md` findings—catching that Activity 2's random-UUID `checkId` conflicted with deterministic slot idempotency, confirming `_id` tie-breakers were needed on `P1`/`P4` sort indexes, and verifying `ownerId` + `deletedAt` fields were added before creating [`server/src/db/models/`](server/src/db/models) and [`server/src/db/jsonSchemas.js`](server/src/db/jsonSchemas.js).
5. **Final outcome:** Finalized four Mongoose schemas (`User`, `Session`, `Monitor`, `PingLog`) with strict `$jsonSchema` validation, partial unique index `M4_owner_url_method_unique`, deterministic SHA-256 `P3_checkId_unique`, and the `35`-day `P2_checkedAt_ttl` index.

#### Activity 3: Backend API Integration
1. **Development task:** Specify the monitoring engine lifecycle, dashboard API contracts, monitor management endpoints, fleet uptime, global activity, and incident derivation APIs.
2. **Prompt or instructions provided to Code0:** Scoped Activity 3 and Activity 4 planning tasks to define backend monitoring contracts (scheduler, bounded executor, safe HTTP probing, Express routes) and resolve missing API contracts needed by the React dashboard.
3. **How Code0 assisted:** Produced [`BACKEND_MONITORING_ASSESSMENT.md`](BACKEND_MONITORING_ASSESSMENT.md) (1,641 lines) defining fixed-slot scheduling, `3`-failure `down` / `1`-success `up` transitions, and core monitor/stats/logs/summary endpoints; then in [`INTEGRATION_ASSESSMENT.md`](INTEGRATION_ASSESSMENT.md) identified and specified contracts for the three missing dashboard APIs (`GET /api/dashboard/fleet-uptime`, `GET /api/activity`, and `GET /api/monitors/:id/incidents`).
4. **What I independently verified:** Verified endpoint contract consistency across Activity 3 and Activity 4, confirmed how `PUT` full-replacement vs `If-Match` `configVersion` concurrency and `DELETE` soft-delete (`200` with `deletedAt`) needed explicit resolution, and implemented/tested all endpoints in [`server/src/routes/`](server/src/routes) and [`server/src/services/`](server/src/services).
5. **Final outcome:** Delivered frozen, REST-consistent API contracts across `/api/auth/*`, `/api/monitors/*`, `/api/dashboard/*`, `/api/activity`, and `/health`, verified by Supertest integration suites (`server/tests/`).

#### Activity 4: Security and Code Quality
1. **Development task:** Review authentication/authorization boundaries, SSRF protections, input validation, error envelopes, and cross-document engineering quality.
2. **Prompt or instructions provided to Code0:** Initiated the Activity 5 critical audit workflow (`code0_start_work` -> plan submission) instructing Code0 to challenge all prior assessment documents for security flaws, validation gaps, and contradictions rather than assuming readiness.
3. **How Code0 assisted:** Generated [`QUALITY_AUDIT.md`](QUALITY_AUDIT.md) (446 lines), cataloging contradictions (`C-01`–`C-21`), security findings (`S-01`–`S-12`, highlighting unresolved `D1` owner-scoping, CSRF/cookie posture, and SSRF execution-time DNS pinning), and `P0`–`P2` remediation gates.
4. **What I independently verified:** Verified `QUALITY_AUDIT.md` §12 noting that Code0's spawned `security-reviewer` sub-agent could not access repository files in-session, so I treated §5 as a draft requiring independent human verification. During implementation, I independently verified and tested `bcryptjs` locking (`423`), `SameSite=Lax` + `Origin` + `X-Requested-With` CSRF checks, Helmet CSP, operator-key NoSQL sanitization, and `ipaddr.js` SSRF IP pinning.
5. **Final outcome:** Prevented premature readiness claims and drove the security controls later verified in [`server/tests/securityAndSsrf.test.js`](server/tests/securityAndSsrf.test.js) and [`server/tests/authAndMonitors.test.js`](server/tests/authAndMonitors.test.js).

#### Activity 5: Testing and Implementation Planning
1. **Development task:** Consolidate test coverage requirements (`T-01`–`T-15`), resolve open design contradictions, sequence the phased implementation roadmap, and define build/lint/test acceptance gates.
2. **Prompt or instructions provided to Code0:** Ran the Activity 10 consolidation workflow (`code0_start_work` -> `code0_task_start` -> `code0_task_complete`) to synthesize Activities 1–5 into a single authoritative blueprint with verifiable phase acceptance criteria and test plans.
3. **How Code0 assisted:** Produced [`IMPLEMENTATION_BLUEPRINT.md`](IMPLEMENTATION_BLUEPRINT.md) (673 lines, 14 sections), closing `P0-01`–`P0-10` items (marking random-UUID `checkId` and pause-as-delete as `SUPERSEDED`, standardizing `35`-day TTL, defining `configVersion` + `pingLogId` dedupe) and laying out the 10-phase roadmap (Phases 0–9) with required test suites and build/evidence gates.
4. **What I independently verified:** Verified `IMPLEMENTATION_BLUEPRINT.md` structure and `SUPERSEDED` markers on disk, confirmed prior documents remained byte-unchanged, and then independently implemented the codebase, executed `npm run lint`, `npm run build`, and `npm test` (`47` server tests + `21` client tests passing), and fixed edge-case bugs recorded in [`PROJECT_AUDIT.md`](PROJECT_AUDIT.md) and [`TESTING_REPORT.md`](TESTING_REPORT.md).
5. **Final outcome:** Completed a blueprint-aligned, lint-clean, tested MERN application with all `68` automated tests and production build passing locally.

---

## 13. Known Limitations

- **Single-Administrator Authentication Model:** Uses a single seeded administrator account (`role: admin`) with no public registration, multi-user workspaces, role-based access control, or unauthenticated public status pages (`StatusPagesPage` is an authenticated internal view).
- **Single-Instance Scheduler Only:** Only one backend process can run with `SCHEDULER_ENABLED=true`. There is no distributed leader election, shard partitioning, or multi-instance scheduler coordination; deployments must perform single-instance cutovers to avoid duplicate check scheduling.
- **Render Free-Tier Cold Starts (Staging):** The staging deployment (`render.yaml`, `plan: free`) sleeps during inactivity; initial requests after idle periods experience a `30`–`60` second cold start (observed as an initial `HTTP 503` loading response before booting cleanly) and pause background monitoring while spun down.
- **Ephemeral In-Memory Demo Database:** `npm run demo` uses `mongodb-memory-server`, so all seeded monitors, session records, and `PingLog` check history live only in memory and reset whenever the demo process stops.
- **Monitoring Frequency and Retention Restrictions:** Check intervals are bounded to `10`–`86400` seconds (with timeout strictly `< interval * 1000`), raw `PingLog` documents automatically expire after `35` days (`3024000` seconds), analytics queries are capped at `30` days, and latency stats report mean, success-only mean, and max rather than `p95`/`p99` percentiles or long-term rollups.
- **`GET` and `HEAD` Probes Only:** Mutating HTTP methods (`POST`, `PUT`, `PATCH`, `DELETE`) are blocked behind `ENABLED_EXECUTION_METHODS` in MVP to prevent unintended side effects on third-party APIs.
- **No External Alert Delivery:** Email, SMS, Slack, PagerDuty, and outgoing webhook notifications are not implemented in the backend; alerts are surfaced inside the dashboard UI and `/alerts` view.
- **Client-Side Search Scope:** Global header search and Overview filtering search across up to the first `100` loaded monitors (`MonitorsPage` supports full cursor pagination).
- **Simulated Test Environments:** Automated `jsdom` client tests do not exercise real-browser WebGL GPU rendering or hardware `webglcontextlost`/`webglcontextrestored` events, and automated server tests use local `mongodb-memory-server` rather than live MongoDB Atlas / Render infrastructure.

---

## 14. Future Improvements

The following items are **not** implemented in the current codebase and represent potential future enhancements:

- **Distributed Monitoring Coordination:** Lease-based work partitioning or leader election so multiple backend replicas can coordinate monitoring without duplicate probes.
- **External Alerting & Webhooks:** Configurable notification channels (Slack, email, PagerDuty, signed webhooks) triggered on `up` ↔ `down` transitions with alert deduplication and cooldowns.
- **Long-Term Rollups & Percentile Latency:** Hourly/daily summary rollups beyond 35 days and `p95`/`p99` latency tracking.
- **Public Status Pages & Multi-User RBAC:** Opt-in unauthenticated status pages and multi-user workspaces.
- **Browser End-to-End & WebGL Testing:** Playwright or real headless Chromium tests covering login, Socket.IO reconnects, responsive layouts, and WebGL fallback/restoration.
- **External Observability Export:** Prometheus metrics endpoint or OpenTelemetry traces for scheduler, executor, and HTTP probe telemetry.

---

## 15. Project Structure

```text
Pulsewatch/
├── .env.example                 # Environment variable template
├── package.json                 # Root npm workspace scripts & Node >=22 engine constraint
├── render.yaml                  # Render single-instance web service blueprint
├── client/                      # React + Vite frontend workspace
│   ├── index.html               # SPA HTML entry
│   ├── package.json             # Client dependencies & Vite/Vitest/ESLint scripts
│   ├── vite.config.js           # Vite build chunking, dev proxy (/api, /health, /socket.io), Vitest config
│   └── src/
│       ├── app/                 # App shell, React Query/Auth/Realtime providers, lazy routes
│       ├── components/          # UI primitives, layout, charts, monitor forms/tables, ErrorBoundary, FacetShardCanvas
│       ├── config/              # Client env configuration (VITE_API_BASE_URL, VITE_SOCKET_URL)
│       ├── hooks/               # Auth, monitors, activity, stats, incidents, and Socket.IO realtime hooks
│       ├── pages/               # Overview, Analytics, Monitors, Detail, History, Incidents, Alerts, Reports, Settings, Profile, Login
│       ├── services/            # Fetch API wrapper (CSRF header, credentials) & Socket.IO client wrapper
│       ├── styles/              # Design tokens, global styles, and responsive breakpoints
│       ├── tests/               # Client component, integration, and regression tests (Vitest + jsdom)
│       └── utils/               # Date formatting, duration formatting, status helpers, form validation
├── server/                      # Node.js + Express backend workspace
│   ├── package.json             # Server dependencies & scripts
│   ├── vitest.config.js         # Server Vitest configuration
│   ├── src/
│   │   ├── app.js               # Express app wiring, /health, /api/* routers, production static serving
│   │   ├── index.js             # Server bootstrap, Socket.IO setup, periodic metrics, graceful shutdown
│   │   ├── config/              # Zod env validation (env.js) & policy constants (constants.js)
│   │   ├── db/                  # MongoDB connection, $jsonSchema definitions, bootstrap/verify, Mongoose models
│   │   ├── engine/              # Fixed-slot scheduler, bounded executor, persistenceWriter, SHA-256 checkId
│   │   ├── middleware/          # Auth cookie verification, Helmet/CORS/CSRF/rate limiters, errorHandler
│   │   ├── realtime/            # Cookie-authenticated Socket.IO server & session expiry/sweep logic
│   │   ├── routes/              # /api/auth, /api/monitors, /api/dashboard, /api/activity routers
│   │   ├── scripts/             # CLI scripts: db:bootstrap, seed:admin, demo runner, soakTest
│   │   ├── security/            # SSRF URL validator, IP CIDR policy (ipaddr.js), pinned HTTP/HTTPS client
│   │   ├── services/            # Auth, Monitor CRUD/concurrency, and Analytics/Incident derivation services
│   │   ├── utils/               # AppError factories, structured secret-redacting logger, cursor/Zod helpers
│   │   └── validators/          # Monitor Zod schemas & If-Match version parser
│   └── tests/                   # Server integration, SSRF, reliability, and regression test suites
└── docs/                        # Architecture decisions, deployment/operations runbooks, proxy configs, and screenshots
    ├── decisions.md             # Approved & deferred architecture decision register
    ├── deployment.md            # Production deployment & operations checklist
    ├── proxy/                   # Sample Nginx and Caddy reverse-proxy configurations
    └── screenshots/             # Captured UI screenshots (login, dashboard, monitors, form, detail, analytics, incidents, mobile)
```

---

## 16. License

No `LICENSE` file is currently present in this repository. License terms are unspecified until a license file is added by the repository owner.
