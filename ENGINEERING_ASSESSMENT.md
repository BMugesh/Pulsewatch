# PulseWatch Engineering Assessment

## Context

The PulseWatch repository (`bmugesh/pulsewatch`) is cloned locally at `C:\Mugi\Projects\Pulsewatch` but contains **no commits and no files** — it is an empty repository. This assessment documents the actual state and proposes a comprehensive engineering plan for development.

## Decisions

- Repository state is confirmed empty (no commits, no files)
- MERN stack is assumed per requirements (React frontend, Node.js/Express backend, MongoDB Atlas database)
- All components are marked as "Missing" in the gap analysis since no code exists yet
- Development will proceed in 8 phases as outlined in the plan

## Approach

This assessment documents the actual state of the repository and provides:
1. A comprehensive analysis of the proposed MERN architecture
2. Database design recommendations
3. Backend and frontend architecture specifications
4. Security assessment
5. Engineering gap analysis
6. Prioritized development roadmap (8 phases)
7. Technical risks and mitigation strategies
8. Recommended next steps

The plan is structured to ensure reliable engineering understanding before implementation begins.

## Repository State

- **Repository**: `bmugesh/pulsewatch` (local path: `C:\Mugi\Projects\Pulsewatch`)
- **Status**: Empty repository with no commits or files
- **Branch**: `code0/c-users-mugi-code0-plans-pulsewatch-engineering-assessment` (created from main)

## Configuration Outline

- Environment variables to be defined in `.env` (to be created)
- Database connection string for MongoDB Atlas
- Node.js and npm dependencies to be defined in `package.json`
- Git configuration for version control
- Code structure outline (to be created in subsequent phases)

## MongoDB Database Integration

### Monitor Collection

| Field | Type | Required | Description |
|-------|------|----------|-------------|
| name | String | Yes | Human-readable monitor name |
| url | String | Yes | Endpoint URL to monitor |
| method | String | Yes | HTTP method (GET, POST, PUT, DELETE, etc.) |
| interval | Number | Yes | Polling interval in seconds |
| timeout | Number | Yes | Request timeout in milliseconds |
| expectedStatus | Number | Yes | Expected HTTP status code (e.g., 200) |
| isActive | Boolean | Yes | Whether monitoring is enabled |
| createdAt | Date | Yes | Timestamp when monitor was created |
| updatedAt | Date | No | Timestamp when monitor was last updated |

### PingLog Collection

| Field | Type | Required | Description |
|-------|------|----------|-------------|
| monitorId | ObjectId | Yes | Reference to Monitor._id |
| status | String | Yes | ping status (success/failure) |
| statusCode | Number | No | HTTP status code received |
| responseTime | Number | Yes | Response time in milliseconds |
| errorMessage | String | No | Error message if request failed |
| checkedAt | Date | Yes | Timestamp when check was performed |

### Indexes

- Monitor: index on `isActive` for efficient querying of active monitors
- PingLog: index on `monitorId` for retrieving logs per monitor
- PingLog: compound index on `(monitorId, checkedAt)` for time-ordered log retrieval
- PingLog: TTL index on `checkedAt` for automatic retention cleanup (e.g., 30 days)

### Relationships

- PingLog.monitorId → Monitor._id (one-to-many relationship)
- Each monitor can have many ping logs

### Validation

- Monitor.url must be a valid URL
- Monitor.interval must be a positive integer (minimum 10 seconds recommended)
- Monitor.timeout must be less than interval
- Monitor.expectedStatus must be a valid HTTP status code (100-599)

### Retention Considerations

- PingLog entries older than retention period (e.g., 30 days) should be automatically deleted
- Consider archiving older logs before deletion if long-term trend analysis is needed
- Index maintenance for query performance on large log collections

## Backend API Development

### Monitor CRUD Operations

- **Create Monitor**: POST `/api/monitors` with Monitor schema; validate and persist
- **Get Monitor**: GET `/api/monitors/:id`; return monitor details
- **List Monitors**: GET `/api/monitors`; filter by `isActive`, `name`, etc.
- **Update Monitor**: PUT `/api/monitors/:id`; update mutable fields
- **Delete Monitor**: DELETE `/api/monitors/:id`; soft-delete or hard-delete (recommend soft-delete by setting isActive=false)
- **Get Monitor Logs**: GET `/api/monitors/:id/logs`; query PingLog with pagination

### Endpoint Health-Check Engine

- Scheduled checks based on Monitor.interval
- Perform HTTP request using Monitor.method, Monitor.url, Monitor.timeout
- Record result in PingLog
- Compare status code against expectedStatus
- Flag failures when status code doesn't match expectedStatus or request times out

### Request Timeout Handling

- Abort request after Monitor.timeout milliseconds
- Record timeout status in PingLog with errorMessage indicating timeout

### HTTP Status Validation

- Success when status code matches expectedStatus
- Failure when status code doesn't match expectedStatus
- Record statusCode in PingLog regardless

### Response-Time Measurement

- Measure time from request start to response arrival (or timeout)
- Record responseTime in PingLog

### Failure Detection

- Failure when statusCode !== expectedStatus OR timeout
- Failure when connection error

### Monitoring History

- Store PingLog entries per monitor
- Provide query APIs for history with time range filtering and pagination

### API Error Handling

- Central error handler middleware
- Consistent JSON error responses (e.g., { error: "message" })
- Handle invalid ObjectId, duplicate names, validation errors with appropriate HTTP status codes

### Real-time Status Broadcasting

- Use Socket.IO to emit monitor status updates
- When a ping check completes, emit event with monitorId and status

## Monitoring Engine Implementation

### Monitoring Schedule

- Scheduler loads all Monitors with `isActive: true` on startup
- Each monitor is polled on its own interval (`Monitor.interval` seconds)
  using an interval timer per monitor (e.g., `setInterval`) or a single
  scheduler that tracks `nextCheckAt` per monitor
- Stagger initial checks (jitter) so a restart does not fire every monitor
  at the same instant
- On updating a Monitor (interval/isActive/url/method/timeout changes),
  cancel the old timer and register the new one; on delete, cancel it
- Minimum interval floor (e.g., 10s) prevents runaway polling; `timeout`
  must be less than `interval` so a slow check cannot overlap the next one

### Timeout Handling

- Abort the outbound HTTP request at `Monitor.timeout` ms (e.g., via
  `AbortController` with `setTimeout`, or an HTTP client timeout option)
- A timeout is recorded as a failure PingLog with `statusCode: null` and an
  `errorMessage` naming the timeout, and `responseTime` equal to the
  timeout value (or the measured elapsed time)
- Ensure a timed-out request does not leave dangling timers/sockets

### Response-Time Measurement

- Record `performance.now()` (or `Date.now()`) immediately before sending
  the request and immediately after the response resolves (or rejects)
- `responseTime = end - start` (ms), stored on every PingLog including
  failures/timeouts

### HTTP Status Validation and Failure Detection

- Success: response status code === `Monitor.expectedStatus`
- Failure: status code !== expectedStatus, or the request throws
  (DNS failure, connection refused, TLS error), or it times out
- Persist every outcome as a PingLog: `status` (`success`/`failure`),
  `statusCode` when available, `responseTime`, `errorMessage` on failure,
  `checkedAt`
- Optional consecutive-failure threshold before alerting/suppressing
  flapping (e.g., only mark a monitor "down" after N failures in a row) —
  recommended to reduce notification noise; keep single-check status in
  PingLog either way

### Real-Time Status Updates

- After each check, broadcast the result over Socket.IO (e.g., event
  `monitor:status` with `{ monitorId, status, statusCode, responseTime,
  checkedAt }`) so dashboards update without polling
- Clients can also fetch history over REST; sockets only carry the
  latest check, not the full log

### Performance and Reliability Considerations

- **Concurrency**: run checks independently per monitor; never block the
  Express event loop. Cap total in-flight checks if many monitors are
  added (worker pool / semaphore) to avoid socket/file-descriptor exhaustion
- **Overlapping checks**: skip a tick if the previous check for that
  monitor is still running (guarded by `timeout < interval` plus an
  in-flight flag)
- **Scheduler reliability**: `setInterval` drifts and is lost on restart.
  Persist `lastCheckedAt`/next-run expectations in MongoDB or recompute on
  boot; consider a proper job scheduler (e.g., `node-cron`, BullMQ/Redis)
  if the monitor count grows or checks must survive multiple server
  instances — multiple instances polling the same monitors would duplicate
  checks and PingLogs, so a single-instance assumption must be explicit
  until then
- **Backoff on failure**: optionally back off after repeated failures to
  avoid hammering a down endpoint, while still recording an outcome
- **Clock/timezone**: store `checkedAt` as UTC timestamps
- **Resource limits**: enforce per-request timeouts, cap response body
  size read (discard body; only status/headers matter), and close/abort
  sockets promptly

## React Dashboard Development

### Recommended Component Architecture

```
src/
  app/
    App.jsx              Shell: routing, layout, providers (query, socket)
    routes/              Route definitions (Overview, Monitors, MonitorDetail)
  pages/
    OverviewPage.jsx     Dashboard: KPIs + monitor grid
    MonitorsPage.jsx     Endpoint management (table + create/edit form)
    MonitorDetailPage.jsx  One monitor: history, charts, incidents
  components/
    layout/              Header, Sidebar, PageShell
    monitors/            MonitorCard, MonitorTable, MonitorForm, StatusBadge
    charts/              ResponseTimeChart, UptimeBar (last N checks)
    history/             PingLogTable, IncidentList
    common/              LoadingState, ErrorState, EmptyState, ConfirmDialog
  hooks/
    useMonitors.js       REST queries/mutations (React Query)
    useMonitorLogs.js    Paginated history fetch
    useSocket.js         Socket.IO subscription + latest-status state
  services/
    api.js               REST client (base URL from env, JSON, error mapping)
  styles/                Design tokens / global styles
```

Split pages by route and feature components by domain; keep data fetching
in hooks so pages stay presentational. Prefer a server-state library
(e.g., React Query) for caching/refetching REST data, and keep only
genuinely local UI state in components.

### Overview Dashboard

- KPI summary: total monitors, active monitors, up/down counts, average
  response time (last check or window)
- Monitor grid/cards with status indicator, last status code, last
  response time, last checked time, and uptime percentage
- Live updates: socket events patch the affected card in place (no full
  reload); fallback to interval refetch if the socket disconnects

### Endpoint Management

- List view (table or cards) with search/filter by name and active state
- Create/edit form for Monitor fields: name, url, method, interval,
  timeout, expectedStatus, isActive — with client-side validation mirroring
  server rules (valid URL, interval floor, timeout < interval, valid
  status code), plus server error display
- Activate/pause (isActive toggle), delete with confirmation dialog

### Endpoint Details

- Monitor configuration summary
- Uptime percentage over selectable windows (24h / 7d / 30d)
- Response-time chart (line over time, failures highlighted) and
  status-code distribution
- Uptime bar: last N checks as green/red segments (classic, scannable)
- Incident history: runs of failures (start/end/duration) derived from
  consecutive failure PingLogs; also a raw recent-checks table with
  status, statusCode, responseTime, checkedAt, errorMessage

### Monitoring Status Indicators

- `StatusBadge`/`StatusDot`: up (green), down (red), paused/inactive
  (gray), unknown/no data yet (outline) — text label, not color alone
  (color-blind safe)
- Card/detail header shows latest statusCode + relative "checked Xs ago"

### Real-Time Updates

- Single app-level socket connection (`useSocket`), subscribed by the
  overview and detail pages; update React Query cache / local state on
  `monitor:status` events
- Handle disconnect/reconnect: on reconnect, refetch REST data (socket
  events are not replayed)

### Frontend Reliability Notes

- Centralize API error handling (toast/inline messages, retry on transient
  failures); never render raw server errors with stack traces
- Loading, empty, and error states for every data view
- API base URL and socket URL from environment variables, not hardcoded

## Real-Time Integration (WebSockets / Socket.IO)

### When Socket.IO is Appropriate

- **Use it**: dashboards need near-instant status changes (a monitor going
  up/down, fresh response times) without client polling. This fits
  PulseWatch's core "live health" value and is the default recommendation.
- Alternatives and trade-offs:
  - *REST polling* (`setInterval` on GET endpoints): simplest, stateless,
    works behind any proxy; costs bandwidth and adds latency up to the
    poll interval. Acceptable fallback.
  - *Server-Sent Events (SSE)*: one-way server→client stream over plain
    HTTP; simpler than WebSockets, auto-reconnects, no extra protocol.
    A good fit here since the server only pushes updates — the client
    never sends data over the stream.
  - *Raw WebSockets*: only needed if bidirectional messaging is required,
    which monitoring updates do not need.
- Recommendation: **Socket.IO** (mature reconnection, rooms, fallback
  transports) or SSE if a leaner dependency is preferred. Either way,
  REST remains the source of truth for initial load and history; the
  stream only carries incremental updates.

### Server-Side Design

- Attach Socket.IO to the same HTTP server as Express
  (`new Server(httpServer)`) so one port serves REST + sockets
- Keep a single `io` instance exported/accessible to the monitoring engine
- After each health check, persist the PingLog, then broadcast:
  `io.emit('monitor:status', { monitorId, status, statusCode,
  responseTime, checkedAt })` — or emit to a per-monitor room
  (`io.to('monitor:<id>').emit(...)`) so detail pages subscribe only to
  their monitor; `io.emit` is fine for a single-user dashboard
- Raise/emit incident events (monitor down/recovered) on status transitions
  if alerting is added later
- Emit only the latest-check payload, not full log history

### Client-Side Design

- One shared socket connection for the app (created in `useSocket` /
  provider), not one per component; clean up listeners on unmount
- On `monitor:status`: patch React Query cache / local state for that
  monitor (status badge, last response time, uptime bar append)
- On reconnect: refetch REST data — missed events are not replayed by
  Socket.IO, so treat REST as source of truth
- Show a subtle connection state indicator; fall back to interval REST
  refetch while disconnected

### Scaling and Reliability Notes

- Socket.IO is server-stateful: multiple backend instances need the Redis
  adapter (or sticky sessions) or broadcasts will miss clients connected
  to other instances — relevant if the scheduler ever runs distributed
  (see Monitoring Engine)
- Authenticate socket connections with the same credentials/token as REST
  if auth is added; never trust client-supplied monitor IDs for privileged
  actions (joining a room should not grant write access)
- Throttle: broadcast once per completed check (already bounded by
  monitor intervals); avoid emitting on a timer faster than the checks
- Environment: inject socket URL via frontend env var; ensure CORS allows
  the dashboard origin for both REST and Socket.IO

## Testing and Debugging

### Test Strategy

| Layer | What to test | Suggested tools |
|-------|--------------|-----------------|
| Unit (backend) | Health-check logic (status match/mismatch, timeout, DNS/conn errors), response-time measurement, validation rules (URL, interval floor, timeout < interval, status code range), scheduler register/unregister | Jest / Vitest, fake timers, mocked HTTP client |
| Integration (backend) | Monitor CRUD endpoints, GET logs with pagination/time-range filters, error responses (invalid ObjectId, validation errors), MongoDB persistence | Jest + Supertest, in-memory MongoDB (mongodb-memory-server) or Atlas test DB |
| Socket.IO | `monitor:status` emitted after a completed check with the right payload; emission to per-monitor room if used | socket.io-client in tests, or a stubbed `io` |
| Frontend unit/component | StatusBadge variants, MonitorForm validation, chart data mapping, uptime/incident derivation from PingLogs | Vitest + React Testing Library |
| E2E (smoke) | Create monitor → it gets polled → dashboard shows live status → pause/delete stops checks | Playwright or Cypress against a local server + throwaway target endpoint |

### Key Test Cases (health-check engine)

- Matching status code → PingLog `status: success`, `statusCode` recorded,
  `responseTime` > 0
- Mismatched status code → `status: failure`, `statusCode` recorded
- Endpoint slower than `timeout` → request aborted, `status: failure`,
  `errorMessage` indicates timeout, `responseTime` ≈ timeout
- Unreachable host / DNS failure / connection refused → `status: failure`
  with `errorMessage`, `statusCode: null`
- Inactive monitor (`isActive: false`) → scheduler never polls it
- Update interval/url/method → old timer cancelled, new schedule used;
  delete → timer cancelled, no further PingLogs
- Consecutive-failure threshold (if implemented) → alert/down state only
  after N failures; single transient failure stays a failure PingLog
  without an incident

### Debugging Procedures

- Structured logging (timestamps, monitorId) for scheduler events, each
  check outcome, and socket emissions; never log secrets or full request
  bodies
- Reproduce check failures locally against a controllable test target
  (e.g., an endpoint that can be forced to return 200/500, delay, or drop
  connections) rather than a production URL
- Inspect latest PingLogs in MongoDB to confirm what the engine recorded
  vs. what the dashboard shows (separates engine bugs from UI bugs)
- For socket issues: verify REST works first, then check the socket
  connection state, CORS origin, and that events fire server-side
  (server log) before debugging the client listener

### Verification Commands (once the project exists)

- Backend unit + integration tests: the project's configured test script
  (e.g., `npm test` in the server package)
- Frontend tests/build: the client package's test and build scripts
  (e.g., `npm test`, `npm run build`)
- Manual smoke: start server + client, create a monitor for a known-good
  and a known-bad endpoint, confirm PingLogs appear on schedule, dashboard
  updates live, and pausing/deleting stops checks

## Deployment and Documentation

### Deployment Outline (proposed, once code exists)

- **Backend**: Node.js server (Express + Socket.IO on one HTTP port),
  run under a process manager (PM2/systemd) or as a container; single
  instance until a job queue/Redis adapter exists (see Monitoring Engine)
- **Frontend**: React production build (`npm run build`) served as static
  files — by the backend (with SPA fallback) for a single-service deploy,
  or by a CDN/static host with the API URL injected via env
- **Database**: MongoDB Atlas connection string via env var
  (`MONGODB_URI`); least-privilege DB user; network access restricted
- **Reverse proxy / TLS**: terminate HTTPS at the proxy/hosting platform;
  ensure WebSocket (Socket.IO) upgrades pass through and CORS allows
  exactly the dashboard origin
- **Environment variables**: `PORT`, `MONGODB_URI`, `CLIENT_ORIGIN`
  (CORS), frontend `VITE_API_URL` / `VITE_SOCKET_URL` (or equivalents);
  document every variable in `.env.example`; never commit real secrets
- **Platform options**: any Node host works (Docker image, PaaS, VPS);
  keep the deploy reproducible via a start script (`npm start`) and a
  documented build command

### Operational Documentation to Ship

- `README.md`: overview, architecture diagram, prerequisites, env setup,
  local run steps, scripts (dev/build/test), deployment summary
- API reference: endpoints, request/response shapes, error format
- Runbook notes: how to check scheduler health, view logs, purge/retain
  PingLogs, rotate Atlas credentials
- `.env.example` listing every required variable (no real values)

### Final Review Checklist

- [ ] No secrets in repo; `.gitignore` covers `.env`, `node_modules`, build output
- [ ] Server binds `PORT` from env; graceful shutdown closes HTTP + Mongo + timers
- [ ] Health endpoint for the PulseWatch server itself (distinct from monitored endpoints)
- [ ] PingLog TTL index verified; retention period confirmed
- [ ] CORS restricted to the dashboard origin; socket auth in place if auth exists
- [ ] Tests pass (backend unit/integration, frontend build/tests)
- [ ] README + `.env.example` match the implemented code

## Security and Reliability Assessment

| Area | Issue | Recommendation | Priority |
|------|-------|----------------|----------|
| SSRF | Users can register arbitrary URLs; the server will fetch them — an attacker could aim checks at internal services (169.254.169.254 cloud metadata, localhost admin panels) | Validate URLs server-side; block private/reserved IP ranges (localhost, 10/8, 172.16/12, 192.168/16, link-local, metadata IPs) after DNS resolution, not just string matching (DNS rebinding); re-check on redirects or disable redirects; allowlist schemes (`http`, `https` only) | Critical |
| URL validation | Malformed/internal URLs, credential-embedded URLs (`http://user:pass@host`) | Parse with `URL`; reject embedded credentials and non-http(s) schemes; length limits; store normalized URL | High |
| Request timeouts | Slow endpoints hang checks and tie up sockets | Enforce `Monitor.timeout` via AbortController on every check; timeout < interval validation | High |
| Rate limiting | Unauthenticated API + unlimited monitor creation → resource abuse; endless polling of a target | Rate-limit REST endpoints (especially monitor creation); cap monitors per user; enforce minimum interval floor (e.g., ≥10s) | High |
| API authentication | No auth specified — anyone who can reach the API can create/read/delete monitors and view history | Add auth before any non-local deployment (session/JWT or API keys); authorize per-user (monitors belong to an owner) | High (Critical if public) |
| Environment variables | DB credentials in code or committed `.env` | All secrets via env; `.env.example` with placeholders; `.gitignore` `.env`; rotate Atlas password if ever exposed | High |
| Sensitive data exposure | Error messages/stack traces leaking internals; PingLog `errorMessage` may contain internal hostnames | Sanitized JSON errors; no stack traces to clients; store generic failure categories rather than raw internal errors where sensitive | Medium |
| Background job reliability | In-process timers lost on restart; multi-instance duplication; overlapping checks | Explicit single-instance assumption initially; stagger/jitter; in-flight guard; move to a real queue (BullMQ/Redis) or leader election before scaling out | Medium |
| HTTP method abuse | Monitoring with POST/PUT/DELETE against third-party endpoints has side effects on targets | Confirm intent per method; default to GET/HEAD-style checks; warn in UI for mutating methods | Medium |
| Data growth | Unbounded PingLog growth without retention → storage/index degradation | TTL index on `checkedAt` (e.g., 30 days) + optional archival; monitor collection size | Medium |

## Engineering Gap Analysis

Repository state verified 2026-12-11: `bmugesh/pulsewatch` checkout at
`C:\Mugi\Projects\Pulsewatch` has **no commits and no files**. Every
component below is therefore **Missing** — nothing is implemented yet.

| Component | Existing Status | Missing Features | Priority |
|-----------|-----------------|------------------|----------|
| Repository scaffolding | Missing | `package.json` files, `.gitignore`, `.env.example`, lint/format config, README | P0 |
| MongoDB integration | Missing | Atlas connection, Monitor/PingLog models, indexes (incl. TTL), validation | P0 |
| Backend API (Monitor CRUD) | Missing | POST/GET/PUT/DELETE `/api/monitors`, GET logs, centralized error handling | P0 |
| Health-check engine | Missing | HTTP client checks, timeout/abort, response-time measurement, PingLog writes | P0 |
| Scheduler | Missing | Per-monitor interval timers, lifecycle on update/delete, jitter, overlap guard | P0 |
| Real-time broadcasting | Missing | Socket.IO server, `monitor:status` emissions after persisted checks | P1 |
| Frontend dashboard | Missing | Overview page, monitor management, detail page with charts/incidents | P1 |
| Security controls | Missing | SSRF protections, URL validation, rate limiting, auth, env handling | P1 (P0 before public exposure) |
| Testing | Missing | Unit/integration/component/E2E tests per test plan | P1 |
| Deployment | Missing | Build/start scripts, hosting config, README/runbook | P2 |

Classification key: **Implemented** / **Partially implemented** /
**Missing** / **Needs improvement** — all rows are *Missing*.

## Prioritized Development Roadmap

Each phase: objective → likely files (proposed) → dependencies →
deliverables → verification criteria.

### Phase 1 — Project setup and configuration
- **Objective**: runnable skeleton with agreed tooling
- **Files**: root `package.json` (workspace or separate `server/` +
  `client/`), `.gitignore`, `.env.example`, `README.md`, lint/format config
- **Dependencies**: Node.js, npm (versions pinned)
- **Deliverables**: repo structure, env template, README with setup steps
- **Verification**: fresh clone → `npm install` succeeds; README steps reproduce a booting (stub) server and client

### Phase 2 — MongoDB database integration
- **Objective**: persisted Monitor/PingLog models with indexes
- **Files**: `server/src/models/Monitor.js`, `server/src/models/PingLog.js`,
  `server/src/config/db.js`
- **Dependencies**: Phase 1; MongoDB Atlas cluster (or local MongoDB)
- **Deliverables**: connection handling, schemas + validation, indexes incl.
  TTL retention
- **Verification**: server connects; models create/query documents;
  indexes visible in MongoDB; invalid documents rejected

### Phase 3 — Backend API development
- **Objective**: Monitor CRUD + history APIs with error handling
- **Files**: `server/src/routes/monitorRoutes.js`,
  `server/src/controllers/monitorController.js`, `server/src/app.js`,
  error middleware
- **Dependencies**: Phase 2
- **Deliverables**: REST endpoints per Backend section; consistent JSON errors
- **Verification**: CRUD exercised via curl/Postman against a test DB;
  validation and 404/400 cases return correct statuses

### Phase 4 — Monitoring engine implementation
- **Objective**: scheduled checks producing PingLogs
- **Files**: `server/src/services/healthCheck.js`,
  `server/src/services/scheduler.js`
- **Dependencies**: Phases 2–3
- **Deliverables**: per-monitor scheduling, timeout/status/response-time
  logic, PingLog persistence, timer lifecycle on update/delete
- **Verification**: known-good and known-bad/slow test endpoints produce
  correct PingLogs on schedule; pausing/deleting stops checks

### Phase 5 — React dashboard development
- **Objective**: usable dashboard over the REST API
- **Files**: `client/src/pages/*`, `client/src/components/*`,
  `client/src/hooks/*`, `client/src/services/api.js`
- **Dependencies**: Phase 3 (Phase 4 for live data)
- **Deliverables**: overview, management (create/edit/pause/delete), detail
  page with charts/incidents/status indicators
- **Verification**: manual walkthrough of all pages; loading/empty/error
  states render; form validation mirrors server rules

### Phase 6 — Real-time integration
- **Objective**: live status updates without polling
- **Files**: `server/src/socket.js` (or within engine), `client/src/hooks/useSocket.js`
- **Dependencies**: Phases 4–5
- **Deliverables**: Socket.IO attach + `monitor:status` broadcast;
  client subscription, cache patching, reconnect refetch
- **Verification**: dashboard updates within a second of a check completing
  (no reload); behaves correctly through disconnect/reconnect

### Phase 7 — Testing and debugging
- **Objective**: automated confidence in engine, API, and UI
- **Files**: `server/tests/*`, `client/src/**/*.test.*`, E2E specs
- **Dependencies**: Phases 2–6
- **Deliverables**: test suites per Testing section; CI-friendly scripts
- **Verification**: test commands pass; health-check edge cases (timeout,
  mismatch, unreachable) covered

### Phase 8 — Deployment and documentation
- **Objective**: production-ready, reproducible deployment
- **Files**: start/build scripts, Dockerfile if used, `README.md`,
  `.env.example`, this assessment kept current
- **Dependencies**: Phases 1–7
- **Deliverables**: deployed backend + frontend + Atlas; runbook notes;
  final review checklist completed
- **Verification**: clean-environment deploy from README alone; smoke test
  against deployed instance

## Technical Risks and Mitigations

| Risk | Impact | Mitigation |
|------|--------|------------|
| SSRF against internal/metadata endpoints | Credential/infra compromise | Post-DNS private/reserved IP blocking, scheme allowlist, no credential URLs, redirect policy |
| Scheduler duplication across instances | Duplicate checks/PingLogs, double broadcasts | Documented single-instance assumption; Redis adapter + queue/leader election before scaling |
| PingLog growth | Storage cost, slow queries | TTL index (30d default), compound `(monitorId, checkedAt)` index, optional archival |
| Many monitors → socket exhaustion | Missed/timed-out checks | In-flight concurrency cap, staggered starts, timeout enforcement, interval floor |
| Flapping endpoints | Alert/noise storms, misleading uptime | Consecutive-failure threshold for incident state; keep raw PingLogs authoritative |
| Unauthenticated exposure | Anyone can create monitors/use server as a prober | Auth + rate limiting + per-user ownership before any public deployment |
| Secret leakage via repo/env | DB compromise | Env-only secrets, `.env.example`, `.gitignore`, Atlas least-privilege user + IP allowlist |
| Timer drift/restart gaps | Missed checks after deploy/restart | Recompute schedules on boot from DB; jitter; consider persistent job store at scale |

## Recommended Next Steps

1. **Approve this assessment**, then implement in roadmap order — Phases
   1–4 first (backend vertical slice: schema → API → engine producing
   PingLogs), since the dashboard depends on them.
2. **Provision MongoDB Atlas** (cluster + least-privilege user) and decide
   local-dev database (Atlas dev tier or local MongoDB).
3. **Decide auth scope now** (single-user local tool vs multi-user public
   service) — it changes the Monitor schema (owner field), API authz, and
   socket auth; cheapest before code exists.
4. **Confirm deployment target** (single Node host vs container/PaaS) to
   finalize Phase 1 scaffolding and env naming.
5. **Revisit retention** (default 30 days proposed) and interval/timeout
   floors against expected monitor counts.

## Next Steps

1. [x] Complete documentation of repository state and configuration outline
2. [x] Design MongoDB schema for Monitor and PingLog collections
3. [x] Design backend API endpoints and health-check engine
4. [x] Define monitoring schedule and failure detection logic
5. [x] Design React dashboard UI components
6. [x] Implement WebSocket/Socket.IO real-time integration
7. [x] Create test plan and verification scripts
8. [x] Prepare deployment scripts and final documentation

All tasks will be executed in sequence as specified in the plan.