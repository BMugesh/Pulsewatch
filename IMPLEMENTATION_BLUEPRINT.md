# PulseWatch Implementation Blueprint

**Status:** Architecture freeze for implementation. This document is the **single authoritative implementation reference** for the Antigravity implementation agent.
**Sources consolidated:** `ENGINEERING_ASSESSMENT.md` (A1), `DATABASE_DESIGN.md` (A2), `BACKEND_MONITORING_ASSESSMENT.md` (A3), `INTEGRATION_ASSESSMENT.md` (A4), `QUALITY_AUDIT.md` (A5)
**Repository state at freeze:** Documentation only. **Nothing in this blueprint is implemented yet.** No phase may be claimed complete without the verification evidence specified in §11.

### How to read this document — decision labels

Every normative statement carries one of these labels. Antigravity must not upgrade a label:

| Label | Meaning |
|-------|---------|
| **[APPROVED]** | Explicit product-owner decision. Implement as stated; do not relitigate. |
| **[DEFAULT]** | Proposed engineering default recommended by this blueprint. Implement unless the product owner directs otherwise; changes require updating §9. |
| **[UNRESOLVED]** | Open decision recorded in §9 with a recommended choice. Build only behind the seam described, or obtain approval first. |
| **[SUPERSEDED]** | Earlier recommendation explicitly replaced. Do not implement (§10.2). |
| **[MANDATORY]** | Security/correctness requirement. Must be implemented and tested before deployment (§6). |

Precedence rule: where sources conflict, this blueprint governs. Activity 1 is a superseded sketch wherever later documents refine it (§10.2).

---

## 1. Product direction

### 1.1 D1 — Authentication and tenancy **[APPROVED]**

Per explicit product-owner decision:

- PulseWatch starts as a **single-user application with one seeded administrator account**, and evolves later into a multi-user SaaS platform.
- **No public registration** in the MVP. No organizations, invitations, or team roles.
- The dashboard is **login-protected**. Only the administrator can manage monitors.
- **Every monitor belongs to the authenticated owner.** Every protected backend operation requires authentication and authorization. There are **no unauthenticated monitoring APIs**.
- `ownerId` is in the Monitor schema **from day one**, every monitor query is scoped by the authenticated owner, duplicate identity includes `ownerId`, and authorization middleware is designed to support multiple accounts later (§2).

### 1.2 Why this enables the future migration without redesign

The expensive part of going from one user to many is not the login form — it is data that lacks ownership and queries that return everything. This design pre-pays the cheap, irreversible parts:

1. **Data carries ownership from the first write.** `monitors.ownerId` (required, indexed) exists before the first production monitor is created. Future multi-user migration needs *no backfill* for MVP-era data beyond assigning the seeded admin's ID (already present) and creating new accounts.
2. **Every query already filters by owner.** List/detail/logs/stats/summary/activity/incidents all take `ownerId` from the authenticated principal. Adding accounts later changes *who the principal can be*, not query shapes.
3. **Uniqueness is already per-owner.** Duplicate identity `(ownerId, url, method)` (D4) means a second user may legitimately monitor the same URL without a uniqueness migration.
4. **The socket layer already scopes fan-out by owner** (§8), so per-tenant live updates are a configuration/account change, not a transport redesign.
5. **Authorization middleware resolves "current owner" once** and passes it down; handlers never parse identity ad hoc. Multi-user support plugs new account/session issuers into the same seam.
6. **PingLogs denormalize `ownerId`** (§4.3) so global owner-scoped queries (activity feed, fleet uptime) remain index-supported without joins.

What is deliberately **not** built now: signup, password-reset email flows, organizations/RBAC, per-user quotas UI, billing. The seams above make them additive.

### 1.3 MVP scope boundaries

**In MVP:** login (seeded admin), Monitor CRUD + pause/resume, scheduler + GET/HEAD health checks, PingLog history (35-day TTL), per-monitor stats, dashboard summary + fleet uptime + recent activity + incidents (contracts frozen in §7), Socket.IO live updates with polling fallback, simple responsive React UI.

**Out of MVP:** public registration, teams/roles, alert notifications (email/SMS/webhook), manual "run check now," mutating HTTP probe methods (D5), multi-instance scheduling (D6), history beyond 30-day windows (D2/D7), percentile latency (D9), offline mutation queues, native mobile apps, finalized visual theme.

---

## 2. Consolidated architecture

```text
┌─────────────────────────────── Browser ───────────────────────────────┐
│ React SPA (login, dashboard, monitors, detail)                        │
│  API client ──REST/HTTPS──► Express API ◄──polling fallback (30s)     │
│  Socket.IO client ◄──WSS (monitor:status, after persistence)          │
└──────────────────────────────────┬────────────────────────────────────┘
                                   │ authenticated, owner-scoped
┌──────────────────────────────────▼────────────────────────────────────┐
│ Node.js / Express server (single process, single scheduler role)      │
│  Auth middleware ─► ownerId principal                                   │
│  REST: monitors · logs · stats · summary · activity · incidents · auth│
│  Scheduler (fixed-slot) ─► Bounded executor ─► Safe HTTP engine (SSRF)│
│  Persistence writer: PingLog insert → Monitor cache update → broadcast│
│  Socket.IO broadcaster (owner-scoped rooms)                           │
└──────────────────────────────────┬────────────────────────────────────┘
                                   │ Mongoose, pooled, majority config writes
┌──────────────────────────────────▼────────────────────────────────────┐
│ MongoDB Atlas: users · monitors · pinglogs (TTL 35d)                  │
└───────────────────────────────────────────────────────────────────────┘
```

| Component | MVP | Future extension |
|-----------|-----|------------------|
| React frontend | Login, Overview, Monitors, Detail, Settings (non-secret prefs) | Registration/account UI, themes |
| Express REST API | §7 contract, cookie-session auth **[DEFAULT mechanism, §5]** | API versioning `/api/v1` on breaking change |
| Scheduler | Single-process fixed-slot, one scheduler role **[APPROVED constraint]** | Queue/leader election + multi-instance (D6) |
| HTTP engine | GET/HEAD, SSRF-safe, pinned IPs, overall deadline | Mutating methods only via D5 policy |
| MongoDB Atlas | `users`, `monitors`, `pinglogs`; indexes §4.4; TTL 35d | Rollups collection (D7) |
| Socket.IO | Owner-room broadcast after persistence (§8) | Redis adapter / SSE (R1 evolution) |

Deployment constraint **[APPROVED]**: exactly **one scheduler-enabled process** until D6 is implemented. Rolling deploys must not overlap two scheduler processes (G-6, §9).

---

## 3. Section map

Database contract §4 · Monitoring engine §5 · Security §6 · REST API §7 · Frontend §8 · Decision register §9 · P0 closure §10 · Roadmap §11 · Standards §12 · Readiness §13.

---

## 4. Database contract freeze

Authoritative schemas. `DATABASE_DESIGN.md` is **not** modified; this section supersedes its conditional/omitted options where D1 now resolves them (noted as blueprint amendments).

### 4.1 Users collection (new in this blueprint — required by D1)

| Field | Type | Required | Rules |
|-------|------|----------|-------|
| `_id` | ObjectId | Yes | Server-generated |
| `email` | string | Yes | Normalized lowercase, unique index |
| `passwordHash` | string | Yes | Salted adaptive hash (e.g., bcrypt/argon2 via server library) **[DEFAULT]**; never returned by any API |
| `role` | string | Yes | Enum `admin` (MVP); future roles additive |
| `createdAt` / `updatedAt` | date | Yes | UTC; `updatedAt` bumped on account change only |
| `failedLoginCount`, `lockedUntil` | int/date\|null | Yes | Brute-force throttling state **[DEFAULT]** |

MVP contains exactly one user, created by a seed script (§11 Phase 2). No registration endpoint exists.

### 4.2 Monitors collection

| Field | Type | Required | Default | Validation / semantics |
|-------|------|----------|---------|------------------------|
| `_id` | ObjectId | Yes | generated | Public API exposes as `id` |
| `ownerId` | ObjectId | **Yes** | from principal | **[APPROVED]** Always set by server from authenticated principal; never accepted from request bodies. Indexed (M4/M5). Amendment to A2: required from day one (A2 made it conditional/null). |
| `name` | string | Yes | — | Trimmed, 1–120 chars |
| `url` | string | Yes | — | Normalized server-side; http/https only; no embedded credentials; ≤2048 chars (A2/A3 URL rules, §6) |
| `method` | string | Yes | `GET` | Enum stored: GET, HEAD, POST, PUT, PATCH, DELETE (A2); **execution enabled MVP: GET, HEAD only [APPROVED via D5 default §9]** |
| `interval` | int | Yes | `60` | Seconds, integer **10–86400** |
| `timeout` | int | Yes | `10000` | ms, integer **100–300000** and **`< interval × 1000`** (cross-field, app-enforced) |
| `expectedStatus` | int | Yes | `200` | Integer **100–599**; check succeeds iff final status equals it exactly |
| `isActive` | boolean | Yes | `true` | `false` = paused (display only; not deletion — §10.2) |
| `currentStatus` | string | Yes | `unknown` | Enum `unknown\|up\|down`; thresholded by §5.3, never client-set |
| `lastCheckedAt` | date\|null | Yes | `null` | Latest persisted check time; null until first check |
| `lastStatusCode` | int\|null | Yes | `null` | Final status of latest check; null when no complete response (timeout before headers, DNS/TLS/conn failure) |
| `lastResponseTime` | int\|null | Yes | `null` | Duration ms of latest check (incl. failures/timeouts) |
| `lastErrorMessage` | string\|null | Yes | `null` | Sanitized, ≤500 chars; null on success/latest-success |
| `consecutiveFailures` | int | Yes | `0` | ≥0; reset on success (policy §5.3) |
| `configVersion` | int | **Yes** | `1` | **[NEW — amendment]** Monotonic version of *mutable configuration* (name/url/method/interval/timeout/expectedStatus/isActive). Starts 1; increments by 1 on every successful config-changing write (PUT, activate/deactivate). Check-driven cache updates (last*, currentStatus, counter) do **not** increment it. Serves: engine snapshot identity (§5), deterministic `checkId` (§5.4), optimistic edit concurrency (§7.1). |
| `deletedAt` | date\|null | Yes | `null` | **[DEFAULT per D3 recommendation §9]** Soft-delete marker (distinct from pause). Null = live. All normal reads filter `deletedAt: null`. Amendment to A2 (which had no such field) required by D3 choice. |
| `createdAt` / `updatedAt` | date | Yes | now | `updatedAt` = last *configuration* change (equals configVersion bump time); check updates do not bump it. |

### 4.3 PingLogs collection

| Field | Type | Required | Validation / semantics |
|-------|------|----------|------------------------|
| `_id` | ObjectId | Yes | Generated once per check attempt (stable across persistence retries, §5.5) |
| `monitorId` | ObjectId | Yes | References `monitors._id`; indexed P1 |
| `ownerId` | ObjectId | **Yes** | **[NEW — amendment]** Denormalized from Monitor at write time. Enables owner-scoped global queries (activity, fleet uptime, failures-last-hour) without joins. Immutable. (Resolves QUALITY_AUDIT G-2 schema input under D1.) |
| `checkId` | string | **Yes** | Deterministic identity, §5.4. Unique index P3. Required from day one (no sparse/null era — MVP starts clean). |
| `status` | string | Yes | Enum `success\|failure` (per-check outcome vs `expectedStatus`; distinct from thresholded `currentStatus`) |
| `statusCode` | int\|null | Yes | Final HTTP status when complete response received; else null. (Timeout *after* final headers ⇒ code recorded — supersedes A1 blanket-null, §10.2.) |
| `responseTime` | int | Yes | Measured duration ms, ≥0; present on every outcome incl. failures/timeouts |
| `errorType` | string\|null | Yes | Null iff success. Enum: `timeout`, `dns_failure`, `connection_error`, `tls_error`, `status_mismatch`, `invalid_response`, `policy_rejected`, `other`. (`policy_rejected` added by this blueprint for SSRF/execution-policy rejections — amendment to A2 enum; resolves QUALITY_AUDIT §4.3 mapping gap.) |
| `errorMessage` | string\|null | Yes | Sanitized, ≤500 chars; null on success |
| `checkedAt` | date | Yes | Outcome timestamp (completion/persistence decision time, UTC). Ordering + TTL field. Slot identity lives in `checkId`, not `checkedAt` (§7.1). |
| `metadata` | object\|null | Yes | Optional sanitized extras. **No `finalUrl` query string**: store `finalHost` + `redirectCount` only, or omit finalUrl entirely **[DEFAULT]** (secret-bearing query leakage prevention, QUALITY_AUDIT S-07). Never store bodies, headers with secrets, or credentials. |
| `configVersion` | int | Yes | **[NEW]** Monitor `configVersion` snapshot under which this check executed. Makes history interpretable across edits (§5.2). |

Immutability: PingLogs are insert-only; never updated.

### 4.4 Indexes (frozen launch set)

Monitors:
- M1 `{_id: 1}` (default)
- M2 `{isActive: 1}` partial `partialFilterExpression: {isActive: true, deletedAt: null}` — scheduler load set (owner-scoped at query time)
- M3 `{createdAt: -1}` — legacy list ordering support; owner-scoped lists primarily use M5
- **M4 UNIQUE `{ownerId: 1, url: 1, method: 1}`** partial `deletedAt: null` — duplicate guard **[APPROVED D1+D4]**. (Partial so a soft-deleted monitor's identity may be recreated freshly.)
- **M5 `{ownerId: 1, isActive: 1, createdAt: -1}`** — owner list + sort (required now, no longer conditional, per D1)
- M6 `{ownerId: 1, deletedAt: 1, createdAt: -1}` *(optional if profiler shows M5 gaps with soft-delete filter — **[DEFAULT]** include; cheap)*

PingLogs:
- P1 `{monitorId: 1, checkedAt: -1, _id: -1}` — history/stats/latest. **`_id` added as third key by this blueprint** to make the `(checkedAt,_id)` keyset order index-true (resolves QUALITY_AUDIT §3.2 tie-breaker finding). Confirm third-key write cost at expected volume via `explain()` in Phase 8; if prohibiting, decision reopens explicitly — do not silently drop.
- P2 `{checkedAt: 1}` TTL `expireAfterSeconds: 3024000` (**35 days**)
- **P3 UNIQUE `{checkId: 1}`** — idempotency constraint (§5.4)
- P4 `{ownerId: 1, checkedAt: -1, _id: -1}` — global activity/fleet queries (new; justified by G-1/G-2 contracts §7). *(If write-cost profiling at MVP volume objects, fallback is P2 reverse scan + owner filter — decide with evidence, Phase 8.)*

Users: unique `{email: 1}`.

### 4.5 Retention — 35-day evaluation **[DEFAULT, D2]**

**Decision: 35-day TTL confirmed as the MVP default.** Rationale (carried from A2, verified sound by audit): documented windows are 24h/7d/30d; a 35-day TTL guarantees a full 30-day window at any query moment, whereas a 30-day TTL silently truncates day −30. Growth is bounded by rate × 35 days. **Product contract (must be stated in UI/docs): maximum analytics window = 30 days of recorded checks; raw history retained 35 days; longer history requires rollups (D7) and cannot be backfilled.** Confirming D2 is a one-line index freeze — but irreversible for data, hence P0-closed here as a *recommended default requiring product-owner confirmation before index creation* (§9).

### 4.6 Validation layers **[MANDATORY]**

1. App layer: semantic/cross-field rules (URL normalization, `timeout < interval×1000`, enums, lengths) + scalar whitelisting (reject `$`/dotted operator keys, unknown fields).
2. Database `$jsonSchema` backstop (`validationLevel: strict`, `validationAction: error`, `additionalProperties: false`): types/ranges/enums. Cross-field rule remains app-enforced.
3. Mongoose types must not coerce-mask errors; tests assert DB rejection of invalid documents (A3 Phase 1 criteria).

### 4.7 Duplicate identity (D4) **[APPROVED scope + DEFAULT definition]**

Normalized `(ownerId, url, method)` unique (M4). Duplicate create/update → `409`. Query-string variants of a URL are distinct identities (documented limitation). Name is **not** part of identity.

### 4.8 Concurrency and referential integrity

- Cache updates recency-guarded (`lastCheckedAt` null or ≤ new `checkedAt`) under single-flight-per-monitor (§5.5).
- Soft-delete (D3 default): set `deletedAt`, bump `configVersion`, cancel scheduler work; PingLogs retained to TTL. No transaction required. Hard-delete cascade + transactions are **not** MVP (would require D8 replica-set proof) — orphan sweep retained as future backstop if hard delete ever adopted.
- Edit concurrency: optimistic check via `configVersion` (§7.1).

---

## 5. Monitoring engine contract

### 5.1 Scheduler — single-process fixed-slot **[APPROVED constraint]**

One scheduler-enabled process. Per-monitor registry keyed by monitor ID storing: next intended slot (UTC ms), config snapshot (`configVersion` + target fields), timer handle, in-flight/queued state. Idempotent register/replace/remove; boot reconstruction from active, non-deleted monitors (M2); periodic/startup reconciliation against DB (repair divergence, duplicate-registration proof).

- **Fixed slots:** after a check completes or is coalesced, advance `nextSlot += interval` repeatedly until strictly future. Never schedule from completion time (no drift accumulation). Never replay missed slots: at most one resumed check per monitor after stall/restart, jittered.
- **Initial/recovery jitter:** slot offset uniform in `[0, min(interval, 60s)]` **[DEFAULT]**; jitter changes *execution delay*, never slot identity (§5.4).
- **Interval-change phase rule [DEFAULT — freezes QUALITY_AUDIT §4.1 gap]:** interval-only changes preserve the phase anchor: next slot = smallest `anchor + k×newInterval` strictly after now, where anchor is the current intended slot. In-flight check under old snapshot completes and persists (its `checkId` uses old `configVersion`+slot, §5.4).
- **Administrative changes (url/method/timeout/expectedStatus/isActive/deleted):** abort + discard in-flight attempt (no PingLog recorded for aborted attempt), cancel old schedule, register new schedule with new `configVersion`. Name-only edits do not disturb scheduling or `checkId`s.
- **Lateness:** scheduler logs/measures `executedAt − intendedSlot`; no hard real-time claim. Clock backward-step: timers simply fire late (coalescing bounds damage); forward-step: missed slots coalesce. Monotonic clock used for durations only.

### 5.2 Executor — bounded concurrency

`due slot → bounded queue → concurrency slot → safe HTTP check → persist → release`.

- Per-monitor single-flight (≤1 queued/running per monitor; extra due ticks coalesced + counted).
- Global in-flight cap: server config `EXECUTOR_MAX_CONCURRENT`, **starting point 50 [DEFAULT]** pending scale-envelope confirmation (G-4, §9). Queue bound: `2 × cap` **[DEFAULT — freezes formula]**. Stale queued work older than `min(30s, interval/2)` is dropped/coalesced + metered (dropped counts feed stats honesty, §7.4).
- Administrative cancellation preempts queued checks for that monitor.
- MVP scale envelope assumption to confirm at Phase 0 **[UNRESOLVED G-4]**: recommended statement — ≤500 monitors total (single admin), interval mix per user settings, Atlas tier sized from minimum-interval volume (D8). Tune cap from load test (Phase 8), not folklore.

### 5.3 Failure policy — status state machine **[DEFAULT]**

Per-check outcome `success` iff final HTTP status **equals** `expectedStatus` exactly (§6 for transport failures). Cached `currentStatus` transitions:

| Prior | Outcome | Counter after | New currentStatus |
|-------|---------|---------------|-------------------|
| unknown/up | success | 0 | `up` |
| unknown/up | failure, count<3 | incremented | unchanged |
| unknown/up | failure, count≥3 | incremented | `down` |
| down | success | 0 | `up` |
| down | failure | incremented | `down` |

**N=3 failures → DOWN; M=1 success → UP.** Counter increments on *every* failure incl. `policy_rejected`, DNS, TLS, timeout, mismatch. `last*` fields always reflect latest persisted check even below threshold. **Known limitation (recorded, product-visible):** count-based thresholds are time-blind at long intervals (1h interval ⇒ ~2h to declare Down). MVP mitigation **[DEFAULT]**: UI surfaces consecutive-failure count + latest-check outcome distinctly from badge (§8); time-based condition deferred (P2, §9/D-list). No backoff while Down; checks continue at interval.

Resume after pause: stored `currentStatus` retained; first check staggered; badge shows stored status on resume (may be Down/Unknown — never auto-Up).

### 5.4 checkId — deterministic identity **[MANDATORY; supersedes random UUID]**

> **SUPERSEDED:** Activity 2 §6.5's "engine generates a `checkId` (UUID) per scheduled tick" is **withdrawn**. A random per-executor UUID cannot deduplicate the same scheduled slot executed by two schedulers/workers/retries. Do not implement it. (QUALITY_AUDIT C-07/P0-03.)

**Frozen recipe:**

```text
slotKey   = canonical UTC of intended slot start: ISO-8601, millisecond precision, 'Z' suffix
            (e.g. 2026-12-11T21:40:00.000Z) — derived from intended slot, NEVER execution/completion time
payload   = monitorId + '|' + configVersion + '|' + slotKey
checkId   = lowercase hex SHA-256(payload)        [DEFAULT hash choice; any stable collision-resistant hash is equivalent]
PingLog._id generated once per attempt; stored checkId = above value; UNIQUE index P3 on checkId
```

Properties and rules:

1. **Config changes invalidate old identities:** any `configVersion` bump (PUT/activate/deactivate/delete) changes every future `checkId` for that monitor, even at the same wall-clock slot. An in-flight attempt aborted by an admin change is discarded (no PingLog); a completed attempt persists under its snapshot `configVersion`. Two legitimate PingLogs may therefore share a slot timestamp under different versions — distinct `checkId`s, both valid history, ordered by `checkedAt`.
2. **Slot identity survives jitter/restarts/retries:** same monitor + version + intended slot ⇒ same `checkId` regardless of executor instance, queue redelivery, or process restart. Duplicate insert hitting P3 is treated as *already recorded*: executor fetches/accepts existing PingLog, does **not** re-apply counter/cache effects, does **not** re-broadcast as new evidence (broadcast dedupe, §8.3).
3. **Persistence retry idempotency:** bounded retries (§5.5) reuse both `_id` and `checkId` — exactly one PingLog per (monitor, version, slot).
4. **Scheduler dedupe is now defense-in-depth**, not the sole guard: registry single-flight prevents normal duplicates; P3 makes duplicates harmless if they occur. This is what makes a future second scheduler (D6) safe to *introduce progressively* — but multi-scheduler deployment remains gated on D6 (§9) plus deployment-overlap rule (G-6).

### 5.5 Persistence pipeline and safe shutdown

Per completed attempt, strictly ordered:

1. Classify outcome (§6.5 mapping); measure `responseTime` with monotonic clock from execution start (post-executor-grant, pre-resolution) to outcome; queue wait excluded.
2. **Insert PingLog** (`_id` + `checkId` stable). Bounded retry **[DEFAULT: 3 attempts, exponential backoff 100ms→2s jittered]** on transient errors; ambiguous timeout retries with same IDs. Exhaustion ⇒ drop outcome + metric/log (never fabricate, never broadcast).
3. **Conditional Monitor cache update** (single-document atomic, recency-guarded; counter/status per §5.3 snapshot discipline; `configVersion` unchanged by checks).
4. **Broadcast** `monitor:status` (§8.2) — only after 2 succeeds. Broadcast failure is metric/log-only; never rolls back persistence.

**Graceful shutdown [DEFAULT]:** stop HTTP intake → stop scheduler timers → drain or abort in-flight with grace `min(10s, …)` configurable `SHUTDOWN_GRACE_MS` (default 10000) → close sockets → close Mongo pool → exit. Aborted-by-shutdown attempts record **no** PingLog (not failures). Persistence retry numbers above are launch defaults; tune with Phase 8 evidence.

---

## 6. SSRF and security contract **[MANDATORY]**

SSRF is a **Critical** requirement (A1 line 466; QUALITY_AUDIT S-02). PulseWatch must never become a general-purpose proxy: it may contact only explicitly approved public HTTP(S) destinations, with fixed safe request properties, at configured rates.

### 6.1 Authentication & authorization

- All `/api/*` monitoring routes + Socket.IO handshake require a valid admin session **[APPROVED requirement]**.
- Mechanism **[DEFAULT]**: server-side session with **HttpOnly, Secure (prod), SameSite=Lax** cookie; session expiry 7 days sliding **[DEFAULT]**; `passwordHash` via bcrypt(12) or argon2id **[DEFAULT]**. No tokens in `localStorage`; no tokens in URLs (REST or socket).
- Authorization middleware resolves `{userId, ownerId}` principal once per request/handshake; handlers/services receive ownerId explicitly. Every monitor-scoped query filters `ownerId = principal.ownerId` **and** `deletedAt: null` (reads). Cross-owner IDs ⇒ `404` (existence concealment). `ownerId` in request bodies is rejected/ignored-as-forbidden (never trusted).
- Seed exactly one admin via CLI script reading env-provided credentials (§12); no signup endpoint; password change = authenticated endpoint (§7).

### 6.2 URL validation (create/update **and** every execution)

Central shared validator used at create, update, execution, and each redirect hop:

- Parse with one canonical parser (WHATWG URL); scheme exactly `http`/`https`; reject embedded credentials, whitespace/control chars, fragments for execution target, non-standard IP literal encodings (octal/hex/integer forms rejected unless canonical dotted-quad/IPv6).
- Host required; normalize (lowercase host, default-port elision, trailing-dot handling defined once + tested against parser differentials).
- Length caps; name/url sanitization per §4.2.

### 6.3 Destination IP policy (post-resolution, pre-connect)

Resolve host (A/AAAA), then evaluate **every** returned address; **if any is forbidden ⇒ reject whole destination** (never filter-to-public-subset). Forbidden: loopback, private (RFC1918, ULA `fc00::/7` incl. `fd00:ec2::254`), link-local (`169.254.0.0/16`, `fe80::/10`), CGNAT `100.64.0.0/10`, unspecified/multicast/reserved/documentation/benchmarking ranges, cloud metadata (`169.254.169.254`, `fd00:ec2::254`, `metadata.google.internal` equivalents), IPv4-mapped/compatible/NAT64/Teredo/6to4 embeddings (evaluate embedded IPv4; default-block translation prefixes). Full range table lives in A3 §7.4 — adopted wholesale as the normative list; implementation must encode it as data + tests, not prose.

### 6.4 Connection pinning, DNS rebinding, TLS, redirects, proxy

- **Pin validated IPs:** connect only to the validated address set; send original `Host` header + SNI; verify TLS certificate against **original hostname** (never IP); **never downgrade** TLS failures to plaintext success; ALPN http/1.1 (+h2 only if client stack proven) **[DEFAULT]**.
- **Rebinding:** resolution→validation→pinned-connect is one operation; no second unauthenticated lookup at connect time. Resolver timeouts race the overall deadline; late resolver results after expiry must never open sockets. Bound concurrent unresolved DNS work **[DEFAULT: executor concurrency already bounds attempts; add resolver timeout config + leak test Phase 4]**.
- **Redirects:** follow ≤ **5** hops **[DEFAULT freeze]**, single overall deadline across all hops, **revalidate every hop** (§6.2+§6.3). Method rules while D5=GET/HEAD: preserve HEAD/GET per RFC (307/308 preserve; 301/302/303 for HEAD→GET only if explicitly implemented+tested — **[DEFAULT: do not rewrite HEAD to GET; treat as final response]**). Redirect to forbidden ⇒ `policy_rejected` failure, no connection to forbidden address.
- **Proxy:** ignore ambient `HTTP_PROXY`/`HTTPS_PROXY`/`NO_PROXY` for monitor traffic **[MANDATORY]**. Production egress must be direct-to-validated-IP or via an explicitly designed policy-enforcing egress proxy; host egress firewall denying private/metadata destinations is **[MANDATORY for production]** defense-in-depth (P1-09).
- **Timeouts:** one overall deadline = `Monitor.timeout` spanning DNS+connect+TLS+send+redirects+body-discard. Timeout after final headers ⇒ record received `statusCode` + `errorType: timeout` (§10.2 supersession note).
- **Response size:** stream-discard body; cap discard at **1 MiB** **[DEFAULT carry-forward]** then abort as `invalid_response` (or timeout-classified per §6.5 mapping) without retaining content. No response bodies stored/logged, ever.

### 6.5 Outcome classification (normative)

| Situation | `status` | `statusCode` | `errorType` |
|-----------|----------|--------------|-------------|
| Final status == expectedStatus | success | final | null |
| Final status ≠ expected | failure | final | `status_mismatch` |
| Deadline exceeded | failure | final-if-headers-received else null | `timeout` |
| DNS resolution failure | failure | null | `dns_failure` |
| Connect refused/reset/no route | failure | null | `connection_error` |
| TLS handshake/cert failure | failure | null | `tls_error` |
| Malformed HTTP / redirect limit / loop / body-cap abort | failure | final-if-available else null | `invalid_response` |
| Validator/IP-policy/redirect-policy rejection at execution | failure | null | `policy_rejected` |
| Anything else | failure | best-available | `other` |

### 6.6 Platform protections

- **Rate limiting [MANDATORY]**: global API limiter; stricter create/update limiters; login limiter + lockout (§4.1 fields); `429` + `Retry-After`. Per-owner monitor cap config `MAX_MONITORS_PER_OWNER` **[DEFAULT launch: 500, aligned with G-4 envelope]**.
- **CORS:** exact origin allowlist from server env (`CLIENT_ORIGIN`, comma-list); credentials only with explicit trusted origins; socket handshake same policy. No wildcard-with-credentials ever.
- **CSRF:** cookie auth ⇒ `SameSite=Lax` baseline + origin/`Sec-Fetch-Site` check on mutating requests + CSRF token pattern if cookie design requires **[DEFAULT: require custom header or token on mutations; freeze exact mechanism in Phase 2 review]**. Safe methods never mutate.
- **XSS:** React text rendering only; `dangerouslySetInnerHTML` banned (lint); monitored URLs never rendered as raw `href` without http/https allowlist; CSP header on served frontend **[DEFAULT: restrictive policy aligned to API/WSS origins]**.
- **Error sanitization:** public errors use §7.5 envelope only — no stack traces, resolved IPs, internal hostnames, Mongo details. Create-time SSRF rejections say “destination not allowed” without echoing classification detail **[DEFAULT]**.
- **Secrets:** `MONGODB_URI`, `SESSION_SECRET`, admin seed password, pool/scheduler tuning are server-only env (§12). Frontend env contains only public API/WSS base URLs. `.env.example` placeholders only; CI secret-scan from Phase 0.
- **Socket security:** handshake requires session cookie evaluated server-side; join owner room `owner:<ownerId>` only; no client-supplied room/owner trust; disconnect on logout/expiry; events read-only (no socket mutations).

### 6.7 Pre-deployment security gate **[MANDATORY]**

Before any non-localhost deployment: SSRF corpus (§11 Phase 8) passes **100% with no-connection evidence** (instrumented listeners on forbidden addresses observe zero connects), auth-bypass suite passes (unauthenticated/cross-owner/socket cases), egress-firewall probe from staging host fails closed, secret scan clean, CORS/CSRF checks pass. **No exceptions for previews with real egress.**

---

## 7. REST API contract (authoritative)

Base: `/api`. All routes require authentication except `GET /health` (liveness) and `POST /api/auth/login`. All monitor-scoped routes filter by principal `ownerId` (+`deletedAt: null` except soft-deleted reads noted). JSON everywhere `Content-Type: application/json`.

### 7.1 Cross-cutting rules

- **Envelopes (frozen):**
  - Single resource: the representation object directly (§7.3).
  - List/history/activity/incidents: `{ "data": [...], "nextCursor": string|null, "hasNextPage": boolean }`.
  - Error (frozen, A3 §9): `{ "error": string, "details": [{ "field": string, "message": string }] }` — `details` present on validation (400) responses; omitted otherwise.
- **Pagination:** keyset cursors only (opaque; tamper ⇒ 400). `limit` default 50, max 200 (`logs`, `activity`), monitors max 100. No offset/deep-skip for history.
- **Edit concurrency [DEFAULT — G-5 resolved]:** PUT requires `If-Match: <configVersion>` header (or `configVersion` body field — pick header in Phase 3 freeze review; semantics identical). Sequence: load owned monitor → if `configVersion` ≠ header ⇒ `412 Precondition Failed` with `{error, details}` (frontend refetches + re-prompts). On success version increments atomically with change (conditional update on `{_id, ownerId, configVersion}`). Rationale: prevents lost updates in multi-tab (and future multi-user) editing; cost is one integer field (§4.2). `updatedAt` alone is **not** a version.
- **`checkedAt` semantics:** outcome timestamp; ordering key with `_id` tie-break on P1. Slot identity is `checkId` (§5.4), never derived from `checkedAt`.
- **IDs:** path `:id` must be valid ObjectId format else `404` (concealment-consistent; A3 allowed 400 — this blueprint freezes **404** for malformed-or-missing-or-cross-owner uniformly **[DEFAULT]**). Decide once in Phase 3 tests.
- **Timestamps:** UTC ISO-8601 `...Z`. Durations: `responseTime` ms int; `interval` seconds int.

### 7.2 Endpoint table

| Method & route | Auth | Purpose | Success | Errors |
|----------------|------|---------|---------|--------|
| `GET /health` | none | Liveness/readiness (DB ping + scheduler ready flag) | 200 `{status:"ready"}` / 503 liveness-only distinguishable | 503 degraded |
| `POST /api/auth/login` | none (rate-limited) | Admin login → session cookie | 200 `{user:{id,email,role}}` | 400, 401, 423 locked **[DEFAULT]**, 429 |
| `POST /api/auth/logout` | session | Destroy session | 204 | 401 |
| `GET /api/auth/me` | session | Current principal | 200 `{user:{…}}` | 401 |
| `POST /api/auth/change-password` | session | Change own password | 204 | 400, 401, 429 |
| `POST /api/monitors` | session | Create monitor | 201 Monitor | 400, 401, 409 duplicate, 429 |
| `GET /api/monitors` | session | List (filters `isActive`, `currentStatus`; sort `createdAt` desc; cursor/limit) | 200 list envelope | 400, 401 |
| `GET /api/monitors/:id` | session+owner | Detail | 200 Monitor | 401, 404 |
| `PUT /api/monitors/:id` | session+owner | Full-replacement config update (all mutable fields required; defaults **not** merged except documented create-defaults when explicitly null — **[DEFAULT: strict full replacement]**) + `If-Match` | 200 Monitor (version incremented) | 400, 401, 404, 409, 412, 429 |
| `PATCH /api/monitors/:id/active` | session+owner | `{isActive:boolean}` only; idempotent | 200 Monitor | 400, 401, 404 |
| `DELETE /api/monitors/:id` | session+owner | Soft-delete per D3 default | 200 deleted Monitor (`deletedAt` set) | 401, 404, 409 if already deleted→404 **[DEFAULT: re-delete = 404]** |
| `GET /api/monitors/:id/logs` | session+owner | History newest-first; params `from,to,status,limit,cursor` | 200 envelope of PingLogs | 400, 401, 404 |
| `GET /api/monitors/:id/stats` | session+owner | Window `24h\|7d\|30d` or `from/to` | 200 stats (§7.4) | 400, 401, 404 |
| `GET /api/monitors/:id/incidents` | session+owner | Derived incidents (§7.4) | 200 envelope | 400, 401, 404 |
| `GET /api/dashboard/summary` | session | KPIs (§7.4) | 200 summary | 401, 503 |
| `GET /api/activity` | session | Global recent activity (§7.4) | 200 envelope | 400, 401 |
| `GET /api/dashboard/fleet-uptime` | session | Fleet uptime (§7.4) — separate route so summary polls stay cheap | 200 fleetUptime | 400, 401 |

No manual-check endpoint. No registration endpoint. No `/v1` prefix in MVP.

### 7.3 Representations

**Monitor** (API): `id, ownerId` *(ownerId echoed only because single-admin/single-tenant MVP consumers are the owner themselves — **[DEFAULT: include; harmless now, useful later]**)*`, name, url, method, interval, timeout, expectedStatus, isActive, currentStatus, lastCheckedAt, lastStatusCode, lastResponseTime, lastErrorMessage, consecutiveFailures, configVersion, createdAt, updatedAt`. `deletedAt` exposed only on DELETE response (normal reads exclude deleted).
**PingLog**: `id, monitorId, checkId, configVersion, status, statusCode, responseTime, errorType, errorMessage, checkedAt, metadata{finalHost?, redirectCount?}|null`.
**User**: `id, email, role, createdAt` (never hash).

**Create/update request** (mutable only — `_id/ownerId/currentStatus/last*/consecutiveFailures/configVersion/createdAt/updatedAt/deletedAt` in body ⇒ 400 unknown-field):
`{name, url, method?, interval?, timeout?, expectedStatus?, isActive?}` — create applies defaults (GET/60/10000/200/true); PUT requires complete mutable set per §7.2 (freeze in Phase 3: recommended PUT body = all seven fields), then cross-field validation on final merged config.

### 7.4 Statistics, summary, fleet, activity, incidents (three gaps resolved)

**Monitor stats** `GET …/stats?window=24h|7d|30d` →
```json
{ "windowStart": "…", "windowEnd": "…", "recordedChecks": 0, "successCount": 0,
  "failureCount": 0, "uptimePct": null,
  "avgResponseTime": null, "avgResponseTimeSuccessOnly": null, "maxResponseTime": null,
  "droppedChecksApprox": 0 }
```
Nulls (not 0) when `recordedChecks=0`. Denominator = recorded checks (§5.3 policy does not alter per-check success). `droppedChecksApprox` = executor dropped/coalesced count in-window where counter granularity allows **[DEFAULT: include if metrics pipeline retained per-monitor counters; else omit field rather than fake it — decide Phase 5]**.

**Dashboard summary** (owner-scoped, live monitors only) →
```json
{ "totalMonitors": 0, "activeMonitors": 0, "pausedMonitors": 0,
  "countsByCurrentStatus": { "up": 0, "down": 0, "unknown": 0 },
  "avgLastResponseTime": null, "failuresLastHour": 0, "generatedAt": "…" }
```
`countsByCurrentStatus` over **active** monitors; `avgLastResponseTime` = mean of non-null `lastResponseTime` over active checked monitors, null if none (label in UI: “avg last response time”); `failuresLastHour` counts PingLogs `status=failure, checkedAt≥now−1h` via P4/P2.

**Fleet uptime** `GET /api/dashboard/fleet-uptime?window=24h|7d|30d` (default `7d`) →
```json
{ "window": "7d", "windowStart": "…", "windowEnd": "…",
  "recordedChecks": 0, "successCount": 0, "uptimePct": null, "generatedAt": "…" }
```
**Semantics [DEFAULT]: check-weighted** fleet ratio over recorded checks of the owner's monitors live at query time (paused-monitor history inside window excluded if monitor currently inactive — documented distortion; revisit with D7 rollups). Null on zero checks. Separate route keeps summary polling cheap; UI refreshes fleet KPI on summary cadence or on demand.

**Recent activity** `GET /api/activity?limit=25&status=&cursor=` → envelope of:
```json
{ "pingLogId": "…", "checkId": "…", "monitorId": "…", "monitorName": "…",
  "status": "success", "statusCode": 200, "responseTime": 142,
  "errorType": null, "currentStatus": "up", "checkedAt": "…" }
```
Newest-first `(checkedAt,_id)` keyset on P4 (`ownerId` from PingLog, §4.3). `currentStatus`/`monitorName` joined from current Monitor (name edits apply retroactively to display — acceptable aggregation semantics, documented). Soft-deleted monitors' logs: excluded from feed once deleted **[DEFAULT]** (consistent with live-only dashboards); errors if monitor deleted mid-pagination: item dropped, cursor continues.

**Incidents** `GET /api/monitors/:id/incidents?from=&to=&cursor=&limit=` (default window 30d) → envelope of:
```json
{ "startedAt": "…", "endedAt": null, "durationSeconds": 0,
  "failureCount": 3, "ongoing": true, "firstErrorType": "timeout",
  "lastStatusCode": null, "truncatedAtStart": false }
```
**Semantics [DEFAULT]:** maximal runs of consecutive `failure` PingLogs in recorded order within `[from,to]`; pauses/gaps do not break runs (adjacent-across-gap failures merge — derivation limitation disclosed in response docs + UI footnote); `ongoing` iff run reaches latest recorded check; `truncatedAtStart` iff run's first failure is the first recorded check in window (true start may predate window); minimum run = 1 failure (UI may filter; `failureCount` enables honest filtering). Backend-derived on P1 range scan (cost-bounded by window cap 30d + limit).

### 7.5 Errors and statuses (frozen mapping)

400 validation (field details) · 401 unauthenticated/expired · 403 reserved (not used for cross-owner — 404 concealment) · 404 missing/deleted/cross-owner/malformed id · 409 duplicate identity · 412 version precondition · 423 account locked · 429 rate-limited (+`Retry-After`) · 503 DB/readiness unavailable. Frontend mapping per A4 §5.5 (no blind retries of POST/PUT/DELETE; GET bounded retry; PATCH-active idempotent).

---

## 8. Frontend contract

### 8.1 Structure and routing

Adopt A4 §2 folder architecture (app/config/services/hooks/pages/components/utils/styles) with these frozen amendments: add `pages/LoginPage.jsx`, `services/authApi.js`, `hooks/useAuth.js`, `hooks/useActivity.js`, `hooks/useIncidents.js`, `hooks/useFleetUptime.js`; socket payload includes `pingLogId`+`checkId` (§8.2). Routes:

| Route | Page | Guard |
|-------|------|-------|
| `/login` | Login (email/password; no signup link) | public; authed → redirect `/` |
| `/` | Overview (canonical) | session required |
| `/monitors` | Monitor list/management | session |
| `/monitors/new` | Create form | session |
| `/monitors/:id` | Detail (config, stats, chart, incidents, history) | session |
| `/monitors/:id/edit` | Edit form (sends `If-Match`) | session |
| `/settings` | Non-secret prefs (connection status shown; no secrets ever) | session |
| `*` | Not found in shell | — |

### 8.2 Real-time contract

- Transport **[DEFAULT R1]**: Socket.IO, one app-level connection, `WSS` in prod, handshake auth via session cookie (§6.6), join room `owner:<ownerId>` server-side.
- **Event (frozen payload):** `monitor:status` `{ monitorId, pingLogId, checkId, status, statusCode, responseTime, errorType, checkedAt, currentStatus }` — emitted **only after** PingLog insert + cache update succeed (§5.5). `pingLogId`/`checkId` are the dedupe identifiers (below). No full history streaming; no socket mutations.
- **Dedupe [MANDATORY]:** client tracks last-seen `pingLogId` per monitor (cache-patched representation carries it). Ignore events with `pingLogId` ≤ last-seen (ObjectId ordering within the single-writer MVP) **or** `checkedAt` < cached `lastCheckedAt`. Equal-timestamp/unknown-order cases ⇒ refetch detail instead of patching (resolves QUALITY_AUDIT §6.3 hole). Duplicate-broadcast (P3-hit redelivery) never re-applies effects server-side and is ignored client-side by the same guard.
- **Reconnection:** Socket.IO managed backoff (configure delays/jitter Phase 6; verify no storm — T-08). On every reconnect: refetch summary + visible list/detail + active stats/history first page via REST (events are hints; REST is truth). During disconnect: polling fallback **[DEFAULT R2: 30s]** for visible queries, paused/backed-off when tab hidden/offline/429. Connection indicator distinguishes Live / Polling / Offline-stale; stale data always timestamp-labeled.

### 8.3 Screens and states (summary; A4 §8 normative)

- Overview: KPI cards (total/active/up/down/unknown/paused, avg last response, failures-last-hour, fleet uptime with window label), monitor grid, recent activity ( §7.4 — real contract now), recent incidents **only** when data complete (per-monitor incidents endpoint aggregated? No — Overview incidents panel **[DEFAULT: show monitors currently Down as incident proxies labeled as such; full incident lists live on Detail. Do not fabricate a fleet incidents feed.]**
- Detail: config + badge derivation (`isActive=false ⇒ Paused` else `currentStatus`; sub-threshold failures visible via last* + `consecutiveFailures`), stats windows, response-time chart (chronological, failures marked, text alternative), uptime, incidents (§7.4 semantics footnoted), keyset history.
- Every surface: loading skeleton / empty (distinguish never-checked vs filtered-empty) / error+retry, panel-isolated. Forms mirror server validation (incl. timeout<interval cross-field, GET/HEAD-only until D5 change), field errors from 400 `details`, 412 ⇒ refetch banner, delete confirmation (soft-delete copy: “removed from monitoring; history retained 35 days” per D3 default).
- Responsive 320px→desktop, no page overflow; keyboard/focus/labels; status never color-only; throttled screen-reader announcements (connection + current-page transitions only). Visual theme intentionally provisional (CSS tokens).

### 8.4 State management and API layer

Server state in query cache (React Query or equivalent) keyed including principal id; URL state for filters/windows/cursors; local UI state in components; auth state from `GET /api/auth/me` bootstrap (**no protected query fires before bootstrap resolves**). Single API client (§5.7 A4): base URL from public env, credentials mode per cookie design, abort/timeout, envelope/error normalization, no token logging. Optimistic updates **only** pause/resume toggle (rollback on error, disabled while pending).

---

## 9. Architecture decision register (consolidated)

Legend: **Blocks MVP** = must resolve before the affected implementation starts. **Blocks Prod** = must resolve before production deployment.

| ID | Decision | Status | Recommended choice | Reason | Depends on | Blocks MVP | Blocks Prod |
|----|----------|--------|--------------------|--------|------------|------------|-------------|
| D1 | Authentication & tenancy | **[APPROVED]** | Single seeded admin now; `ownerId` everywhere; multi-user later (§1, §6.1) | Product-owner direction; pre-pays migration (§1.2) | — | No (resolved) | No (resolved) |
| D2 | PingLog retention | **[DEFAULT]** | **35-day TTL**, 30d max window (§4.5) | 30d windows complete; bounded growth | D7 | Index creation only | No |
| D3 | Deletion semantics | **[DEFAULT]** | **Soft-delete distinct via `deletedAt`** (§4.2); DELETE→200; reads filter deleted; logs TTL-out | Reversible, no txn dependency, pause stays distinct | D8 only if hard chosen instead | DELETE slice | No |
| D4 | Duplicate identity | **[APPROVED scope via D1; DEFAULT definition]** | `(ownerId,url,method)` unique M4 (§4.7) | Per-owner correctness, DB-atomic | D1 (done) | Index freeze (satisfied by default) | No |
| D5 | HTTP methods | **[DEFAULT]** | **GET/HEAD execution MVP**; schema enum retained, enablement gated in one place | Mutating probes harm third parties | — | Method scope (satisfied by default) | No |
| D6 | Multi-instance scheduling | **[UNRESOLVED]** | Single scheduler MVP **[APPROVED constraint]**; deterministic `checkId` now (§5.4); queue/leader later | Duplicates corrupt uptime; MVP scale doesn't need it | D8, R1 | No (single-instance) | **Yes for scale-out** |
| D7 | Historical rollups | **[UNRESOLVED — deferred]** | TTL-only MVP; rollups only on proven >30d demand | Cost/complexity without requirement | D2 | No | No |
| D8 | Atlas tier/capabilities | **[UNRESOLVED]** | Pick dev tier Phase 1; prove prod tier (replica set, pool, PITR, IOPS) Phase 8 (§11) | Pool/txn/backup/throughput unknowns | G-4 envelope | Phase 1 needs dev tier | **Yes** |
| D9 | Percentile latency | **[UNRESOLVED — deferred]** | Averages/max MVP; percentiles later with bucketed design | Aggregation cost | D8 | No | No |
| R1 | Real-time transport | **[DEFAULT]** | **Socket.IO MVP** + polling fallback; SSE future option (§8.2) | Persisted-event semantics already designed; mature reconnect | D1 (done), D6 | Realtime phase | No |
| R2 | Refresh interval | **[DEFAULT]** | **30s polling fallback** (hidden/offline/429 backoff) | Balances freshness/load when socket down | R1 | Realtime phase | No |
| G-1 | Fleet uptime contract | **[DEFAULT — resolved herein]** | Check-weighted, separate endpoint (§7.4) | Honest, indexed (P4), cheap summary preserved | D8 (cost proof) | No | No (verify cost P8) |
| G-2 | Recent activity contract | **[DEFAULT — resolved herein]** | Endpoint + PingLog `ownerId` + P4 (§7.4) | Owner-isolated without joins | D1 (done) | No | No |
| G-3 | Incident contract | **[DEFAULT — resolved herein]** | Backend derivation, frozen semantics (§7.4) | Complete-window truth; no partial-page lies | — | No | No |
| G-4 | Scale envelope | **[UNRESOLVED]** | Confirm ≤500 monitors/single-admin envelope Phase 0; derive cap 50/queue/pool from it | Numbers currently underived (audit §4.2) | D1 (done), D8 | Tuning freeze | **Yes (sizing proof)** |
| G-5 | Edit concurrency | **[DEFAULT — resolved herein]** | `configVersion` + `If-Match` → 412 (§7.1) | No lost updates; also feeds `checkId` | — | No | No |
| G-6 | Deploy topology | **[DEFAULT]** | No scheduler overlap during deploys until D6; single-instance cutover | Overlap = duplicate checks (even with `checkId`, avoid needless duplicates) | D6 | No | **Yes (runbook)** |

**Explicitly requiring product-owner approval before implementation:** D2 confirmation (index freeze), D3 soft-delete choice, D5 GET/HEAD-only scope, R1/R2 defaults, G-4 envelope numbers, §7.1 404-uniform + If-Match header choice, §5 executor/retry/shutdown numeric defaults. Everything else above is either **[APPROVED]** (D1, single-scheduler constraint) or a **[DEFAULT]** Antigravity may implement while recording any deviation here.

---

## 10. P0 remediation closure

### 10.1 QUALITY_AUDIT P0-01…P0-10 disposition

| P0 | Finding | Blueprint disposition |
|----|---------|-----------------------|
| P0-01 | D1 unresolved (S-01) | **Resolved [APPROVED]** §1.1/§6.1/§4.1 — seeded admin, cookie session default, ownerId everywhere. |
| P0-02 | Superseded A1 traps | §10.2 list frozen; precedence rule (front matter). |
| P0-03 | `checkId` contradiction | §5.4 deterministic recipe; P3 unique index; A2 text withdrawn. |
| P0-04 | D3 delete semantics | §4.2 `deletedAt` + §7.2 DELETE 200 **[DEFAULT — approval needed]**; pause/delete distinct. |
| P0-05 | D5 method scope | §5/§9 GET/HEAD MVP **[DEFAULT — approval needed]**; single enablement gate. |
| P0-06 | D2 retention | §4.5 35d **[DEFAULT — approval needed before index creation]**. |
| P0-07 | Wire-contract freeze | §7 envelopes/fields/cursors/PUT/checkedAt/ids frozen. |
| P0-08 | SSRF connector freeze | §6.2–§6.5 normative (parser, pinning, TLS, redirects≤5, classification incl. `policy_rejected`). |
| P0-09 | Scale envelope/cap derivation | §5.2 + G-4 **[UNRESOLVED]** — envelope confirmation is Phase 0 exit gate; defaults provided meanwhile. |
| P0-10 | R1/R2 freeze | §8.2 Socket.IO + 30s fallback + `pingLogId` dedupe **[DEFAULT — approval needed]**. |

All QUALITY_AUDIT P1/P2 findings are carried as phase acceptance inputs (§11) or §9 register entries; none silently dropped (§11 acceptance columns cite T-/S-/P1- IDs where relevant).

### 10.2 Superseded recommendations — DO NOT IMPLEMENT

1. **Random UUID `checkId`** (A2 §6.5) → deterministic recipe §5.4.
2. **Naive `setInterval` scheduling** (A1) → fixed-slot scheduler §5.1.
3. **`isActive=false` as delete** (A1 line 102) → pause only; deletion = `deletedAt` soft-delete (§4.2).
4. **Blanket `statusCode: null` on timeout** (A1 line 169) → record final status when headers received (§6.5).
5. **30-day TTL examples** (A1) → 35-day TTL (§4.5).
6. **Activity 1 minimal field tables / optional threshold / name-search promise** → A2 schemas as amended §4; search deferred (no endpoint); threshold mandatory §5.3.
7. **Unspecified statistics/summary field names** (A4 concepts) → frozen §7.4.
8. **Missing config versioning** (A3 invoked undefined "version") → `configVersion` field + semantics §4.2.
9. **Missing event dedupe identifiers** (A1/A3 payloads) → `pingLogId`+`checkId` required fields §8.2.
10. **Conditional/null `ownerId`** (A2 single-user option) → required-from-day-one per **[APPROVED]** D1.

---

## 11. Implementation roadmap (for Antigravity)

**Completion rule [MANDATORY]:** a phase is complete only when its Acceptance criteria pass **and** listed Tests run with recorded evidence (command output/report committed to phase notes — not code claims). "Implemented" without evidence = incomplete. Each phase ends with `git status` clean review (no secrets, no `.env` committed).

### Phase 0 — Repository setup & foundation
- **Objectives:** runnable skeleton, guardrails, decision confirmations (D2/D3/D5/R1/R2/G-4 approvals recorded).
- **Files/components:** root `package.json` (pinned Node), `.gitignore`, `.env.example` (placeholders), lint/format/CI-secret-scan config, `README.md` (setup), server+client workspace dirs (empty shells), `docs/decisions.md` mirroring §9 approvals.
- **Dependencies:** this blueprint; product-owner approvals for §9 items flagged.
- **Requirements:** env strategy §12; scheduler-role flag `SCHEDULER_ENABLED` default documented; no secrets in repo.
- **Acceptance:** fresh clone installs; empty server boots + `/health` liveness 200; secret scan clean; approval checklist signed.
- **Tests:** boot smoke; config-validation failure cases (missing env ⇒ fail-fast, no secret echo).
- **Completion evidence:** CI/boot log excerpt + decisions record.

### Phase 1 — Backend foundation & database
- **Objectives:** pooled Mongo connection, schemas/validators/indexes (M1–M6, P1–P4, users), seed-admin script.
- **Files:** server config, db connection module, Mongoose models + `$jsonSchema` bootstrap/migration, index bootstrap (idempotent), seed script.
- **Dependencies:** Phase 0; dev Atlas tier (D8 dev slice).
- **Requirements:** §4 frozen schemas/indexes; majority write concern for config writes, explicit PingLog concern **[DEFAULT: majority for monitors/users; w:1 with retryWrites for pinglogs — record choice]**; pool sizing config.
- **Acceptance:** invalid docs rejected (enum/range/cross-field/unknown-field); M4 duplicate rejected atomically incl. concurrent-create test; P3 rejects duplicate `checkId`; TTL present 3024000; `explain()` shows P1/P4 usage for §7 queries.
- **Tests:** model/validator unit+integration vs test Atlas/local Mongo; index existence assertions.
- **Evidence:** test run output + `explain` excerpts.

### Phase 2 — Authentication & authorization
- **Objectives:** session login/logout/me/change-password, auth middleware, rate limits, CORS/CSRF.
- **Files:** auth routes/service, session store (in-DB **[DEFAULT]**), middleware (principal, owner parser), CORS/CSRF config, login throttling.
- **Dependencies:** Phase 1 (users).
- **Requirements:** §6.1/§6.6; cookie flags; lockout counters; freeze CSRF mechanism detail here.
- **Acceptance:** unauthenticated protected route/socket ⇒ 401/disconnect; seeded admin logs in/out; lockout after threshold; logout invalidates session + socket; no token in body/URL/storage.
- **Tests:** auth unit/integration incl. expiry, account-switch cache safety (API-level), direct-curl bypass attempts.
- **Evidence:** test output; bypass matrix results.

### Phase 3 — Monitor CRUD APIs
- **Objectives:** §7.2 monitor endpoints + scheduler-registry hooks (stub-safe), `If-Match` concurrency.
- **Files:** monitor routes/service/repository, validation, error middleware, registry interface (in-memory impl landed Phase 4; hooks call it idempotently).
- **Dependencies:** Phases 1–2; approvals P0-04/P0-05/P0-07 details.
- **Requirements:** owner scoping everywhere; soft-delete semantics; scheduler sync after commit (+reconcile repair path); strict PUT.
- **Acceptance:** CRUD happy paths; 400 field details; 409 duplicate; 412 stale-version; 404 cross-owner/malformed; pause idempotent; delete hides from reads, logs retained.
- **Tests:** Supertest-style integration incl. concurrent create/edit races.
- **Evidence:** integration suite output.

### Phase 4 — Scheduler & HTTP engine
- **Objectives:** fixed-slot scheduler, bounded executor, SSRF-safe checker, classification §6.5.
- **Files:** scheduler registry/reconciler, executor, URL validator/IP policy/pinned connector, checker service, admin-abort registry, shutdown coordinator.
- **Dependencies:** Phases 1–3; fake resolver/transport test seams (production-hardened: no env bypass to allow private IPs).
- **Requirements:** §5.1–§5.3, §6.2–§6.5; jitter/slot/`checkId` (§5.4 computed here).
- **Acceptance:** §10.6-equivalent engine criteria: exact-match success, mismatch, timeout tolerance `timeout+max(250ms,10%)` **[DEFAULT tolerance]**, DNS/conn/TLS classification, redirect rules, no catch-up burst, cap/single-flight under load, admin abort discards.
- **Tests:** fake-timer scheduler suite; mock-target classification corpus; SSRF unit corpus (no-connect instrumentation); kill-window fault tests (T-04).
- **Evidence:** suite output + lateness metrics sample.

### Phase 5 — Persistence, uptime & statistics
- **Objectives:** writer pipeline (§5.5), stats/summary/fleet/activity/incidents services (§7.4).
- **Files:** pinglog writer, cache updater, reconciliation job, stats/summary/activity/incidents query services.
- **Dependencies:** Phases 1,4.
- **Requirements:** ordering + bounded retry **[DEFAULT 3×]**; P3 dedupe handling; recency guard; null-metric semantics; dropped-counter wiring decision (§7.4).
- **Acceptance:** insert-failure ⇒ no cache/broadcast; ambiguous-retry ⇒ exactly one PingLog; 7/3 fixture ⇒ 70%; empty ⇒ nulls; fleet/activity/incidents fixtures match §7.4 semantics (incl. gap-merge + truncation flags); reconciliation repairs injected cache drift.
- **Tests:** fault-injection DB suite; aggregation fixture suite; boundary TTL/window tests (T-11).
- **Evidence:** suite output + `explain()` for P4 queries.

### Phase 6 — Real-time communication
- **Objectives:** Socket.IO server (auth handshake, owner rooms), broadcaster, client provider + dedupe + polling fallback hooks (client full UI Phase 7; provider/hooks here).
- **Files:** socket server module, event publisher, client `services/realtime.js`, `useRealtimeStatus`, cache-patch logic.
- **Dependencies:** Phases 2,5; R1/R2 (default-approved).
- **Requirements:** §8.2 payload/dedupe/reconnect-refetch; backoff config; single connection.
- **Acceptance:** event only post-persistence; duplicate/equal-timestamp handling per §8.2; disconnect ⇒ polling; reconnect ⇒ REST convergence; cross-owner room isolation; revoked-session socket dropped.
- **Tests:** socket integration (incl. emit-throws, duplicate delivery, 20-client reconnect sanity; storm drill scaled in Phase 8).
- **Evidence:** test output.

### Phase 7 — React frontend & dashboard
- **Objectives:** §8 screens (login, overview, monitors, detail, settings, 404) simple+functional, provisional theme.
- **Files:** client app per §8.1 (routes/pages/components/hooks/services/styles), API client, query layer.
- **Dependencies:** Phases 2,3,5,6 APIs stable.
- **Requirements:** REST truth; optimistic pause-only; If-Match edit flow (412 re-prompt); loading/empty/error/skeleton; responsive/a11y per A4 §8; no search box (deferred contract); no fabricated KPIs.
- **Acceptance:** golden path create→first check→Down→recover→pause→resume→edit→(soft-delete) in browser; panel-isolated errors; 320px/200% zoom no page overflow; keyboard operable; chart text alternatives.
- **Tests:** component tests (forms/validation/badge/dedupe), hook/API-client tests, Playwright/Cypress E2E golden path vs test target; axe pass (0 critical/serious) + manual keyboard script.
- **Evidence:** test reports + viewport screenshots checklist.

### Phase 8 — Integration & security testing
- **Objectives:** full-system verification: SSRF corpus, chaos/load, auth bypass, consistency invariants.
- **Files:** e2e/security/load test suites (outside app source paths per repo layout §12), staging env.
- **Dependencies:** Phases 0–7; prod-tier candidate (D8).
- **Requirements:** QUALITY_AUDIT T-01…T-15 addressed with numeric thresholds frozen at phase start; scale envelope load profile (G-4).
- **Acceptance:** SSRF 100% no-connect; Mongo-outage/kill drills invariants; soak (envelope, ≥30min): counters reconcile, no FD/memory growth, API latency budget met; reconnect convergence; cache==latest-PingLog invariant post-reconcile; restore drill (Phase 9 evidence may complete here).
- **Tests:** the phase *is* testing; suites above + parser-differential corpus (S-02).
- **Evidence:** signed evidence pack (each gate: environment, date, result). **No production claim without it.**

### Phase 9 — Deployment & operational verification
- **Objectives:** production-like deploy, TLS/WSS, egress firewall, runbook, backup/restore proof.
- **Files:** deploy config (same-origin **[DEFAULT]**), proxy/TLS config, runbook (scheduler health, TTL/storage watch, shutdown/grace, no-overlap deploys G-6), env production template.
- **Dependencies:** Phase 8 gates; D8 prod tier; G-6 runbook.
- **Requirements:** HTTPS/WSS; CORS exact origins; egress deny-private verified *from host*; secret rotation note; alert thresholds (missed-slot spike, persistence failures >0 window, queue drops).
- **Acceptance:** clean deploy serves login/API/socket; golden-path staging E2E green; kill/restart drill; restore-to-scratch timed + verified; `GET /health` readiness semantics observed under DB down.
- **Tests:** deploy smoke + drills listed.
- **Evidence:** runbook + drill reports. Production readiness = Phase 8 pack + this phase evidence + §13 re-assessment.

---

## 12. Implementation standards

| Area | Standard |
|------|----------|
| Project structure | Monorepo-style root: `server/` (Express+Mongoose; `src/{routes,services,scheduler,engine,db,middleware}`), `client/` (React per §8.1), `tests/` (e2e/security/load — never inside shipped server paths), `docs/`. No code in source documents. |
| Naming | API wire: camelCase fields as §7; DB: same names (no `_id`→`id` leak; map at repository boundary). Routes kebab URLs, camelCase JSON. Files: server `*.js` (or TS only if Phase 0 chooses + compiles guards — **[DEFAULT: JavaScript + runtime guards in API client]**), React components PascalCase. |
| Environment | Server-only (§6.6 list) + tuning (`EXECUTOR_MAX_CONCURRENT=50`, `EXECUTOR_QUEUE_MAX=100`, `SHUTDOWN_GRACE_MS=10000`, `MAX_MONITORS_PER_OWNER=500`, `PORT`). Client public only: `VITE_API_BASE_URL`/`VITE_SOCKET_URL` or same-origin defaults. `.env.example` placeholders; fail-fast validation at boot; secrets never logged. |
| Error handling | Single error middleware → §7.5 envelope; domain errors typed server-side; frontend normalizes once in API client; boundaries per A4 §2.12. |
| Logging | Structured JSON logs server-side: checkId/monitorId/ownerId/outcome/errorType/timing/redirectCount/lateness/dropped counters; **never** bodies, credentials, tokens, resolved-private-IP detail, full query-bearing URLs. Audit events (create/update/delete/login) per S-08 minimal schema **[Phase 2/3]**. |
| Validation | §4.6 three layers; zod/joi-class schema at HTTP boundary **[DEFAULT]** mirroring §4 rules; operator-key rejection tested. |
| Testing | Layers per §11 phases; fake timers committed alongside real-timer smoke; SSRF/auth suites are release gates, not optional. |
| Git workflow | Short-lived branches → PR with phase acceptance evidence in description; no direct-to-main feature commits; conventional commit messages **[DEFAULT]**; `.env` gitignored from Phase 0; secret-scan CI gate. (This blueprint itself remains uncommitted until owner directs.) |
| Documentation | `README` setup/runbook grows per phase; §9 register updated on any DEFAULT deviation; API changes update §7 herein first (contract-first). |
| Security | §6 is normative. New dependency ⇒ review (maintained, license, vuln scan `npm audit` in CI). No `eval`/HTML injection sinks; no token storage in web storage. |

---

## 13. Final readiness assessment

| Area | Readiness to begin implementation | Basis / remaining gate |
|------|-----------------------------------|------------------------|
| Local repository setup | **Ready** | Phase 0 needs only approvals checklist (§9 flagged items). |
| Database foundation | **Conditionally ready** | §4 frozen incl. `ownerId`/`configVersion`/`deletedAt`/P3/P4. Gate: D8 dev tier available; D2/D3 default approval. |
| Authentication implementation | **Conditionally ready** | D1 **[APPROVED]**; mechanism defaulted §6.1. Gate: Phase 2 CSRF-detail freeze + approval of cookie-default. |
| Backend implementation | **Conditionally ready** | Engine/scheduler/API contracts frozen (§5–§7). Gates: G-4 envelope confirmation; numeric defaults approval; D8 sizing proof later (Phase 8). |
| Frontend implementation | **Conditionally ready** | §8 frozen against §7 contracts. Gate: §7.4 field freeze already herein — build may start on Phase 7 API stability. |
| Production deployment | **Not ready** (by design — future phases) | Requires Phase 8 evidence pack + Phase 9 drills + D8 prod proof + G-6 runbook. Blueprint completeness does **not** imply production readiness. |

**Hard blockers to starting:** none for Phase 0. **Hard gates elapsed-time-wise:** product-owner approval of §9 **[DEFAULT]** items (D2, D3, D5, R1, R2, G-4 numbers, §7.1 choices) before their implementation slices; D8 tier selection before Phase 1 completion claims and before production.

**Residual risks carried knowingly:** time-blind thresholds at long intervals (§5.3); fleet-uptime paused-exclusion distortion (§7.4); incident gap-merging (§7.4); single-process availability ceiling until D6. Each is documented in-product (UI copy/footnotes) rather than hidden.

---

## 14. Traceability index

| Blueprint section | Primary sources |
|-------------------|-----------------|
| §1 D1 direction | Product-owner decision (this activity); A2 §10.6 D1, A3 §12 D1, A4 §9, A5 C-11/S-01/S-03 |
| §4 Database | A2 §§3–6 as amended (ownerId required, configVersion, deletedAt, PingLog ownerId/checkId/configVersion/policy_rejected, P1/P3/P4) |
| §5 Engine | A3 §§3–6, §8 as amended (checkId §5.4 superseding A2 §6.5; interval-phase + retry/grace numbers frozen) |
| §6 Security | A3 §7 + A4 §10 + A5 §5 (S-01…S-12) |
| §7 API | A3 §9 + A4 §5 + A5 §6.2 gaps G-1…G-3 + P0-07 freezes |
| §8 Frontend | A4 §§2–8 as amended (login, pingLogId dedupe, 30s fallback R2) |
| §9 Register | A3 §12 + A4 §14 + A5 §8 (D1 now **[APPROVED]**) |
| §10 P0 closure | A5 §9 P0-01…P0-10 |
| §11 Roadmap | A1 8-phase + A3 §13 + A4 §13 re-sequenced into Phases 0–9 with D1/auth front-loaded |
| §13 Readiness | A5 §10 re-assessed under approved D1 |

---

*End of blueprint. Analysis and documentation only — no application source code, configuration, dependencies, prior assessment documents, Git history, or commits were created or modified in producing this document. Implementation begins at Phase 0 under §11 verification rules.*
