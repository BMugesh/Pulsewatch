# PulseWatch Database Design

**Activity:** 2 — Database Architecture & Schema Validation
**Status:** Proposed design only. **Nothing in this document is implemented yet.**
**Companion document:** `ENGINEERING_ASSESSMENT.md` (Activity 1)

---

## 0. Current repository state (verified)

At the time of this assessment the PulseWatch repository contains documentation
only (`ENGINEERING_ASSESSMENT.md` and a placeholder `README.md`). There is:

- no application source code,
- no `package.json` / dependency manifests,
- no MongoDB connection code or configuration,
- no `.env` / `.env.example` with a database URI,
- no collections, schemas, validators, or indexes.

Everything below is therefore a **proposed** architecture for guiding the
implementation in Phase 2 ("MongoDB database integration") of the Activity 1
roadmap. Where this document refines Activity 1 (e.g., adding a cached current
health status on `Monitor`), the refinement is called out explicitly.

---

## 1. Is MongoDB the right fit? Architecture validation

### 1.1 Requirements the database must serve

| Requirement | Data shape | Access pattern |
|-------------|------------|----------------|
| Store monitor definitions (user-managed configuration) | Small, low-write documents with a fixed-ish schema | CRUD by ID; list/filter by owner/active state |
| Append one result per health check | High-volume, append-mostly records | Insert-only; never updated |
| Serve per-monitor history | Time-ordered records per monitor | Range query by time, newest first, paginated |
| Compute uptime % and average response time | Aggregates over history windows | `$match` on `(monitorId, checkedAt)` + `$group` by status / `$avg` |
| Serve dashboard summaries | Counts of monitors by current state + latest check per monitor | Small `Monitor` reads (cached latest state) + recent-failure counts |
| Expire old history automatically | Time-based lifecycle per record | TTL index on `checkedAt` |

### 1.2 Why MongoDB fits

- **Append-mostly PingLog workload.** Health checks produce a steady stream of
  immutable documents. MongoDB's document model and B-tree indexes handle
  insert-heavy, time-ordered log data well, and a TTL index gives retention
  with no application cron job.
- **Flexible metadata.** Check results naturally accumulate optional detail
  (error category, redirect count, TLS info). Documents tolerate optional
  fields without migration churn, which suits a monitoring record.
- **Aggregation pipeline** covers uptime % and average-response-time
  calculations server-side without loading history into the application.
- **Managed operations (Atlas):** TLS, backups/point-in-time recovery,
  storage autoscaling, and replica sets are platform features, reducing
  operational load for a small team.
- **One-hop relationship.** The only relationship is one monitor → many logs.
  The dashboard's hot paths can be served without multi-collection joins if
  the latest check state is cached on the `Monitor` document (§3.3).

### 1.3 MongoDB limitations to design around

| Limitation | Consequence | Design response |
|------------|-------------|-----------------|
| No foreign keys / referential enforcement | `PingLog` can reference a deleted `Monitor` | Application-level cascade + periodic orphan sweep (§6.3) |
| No joins (only `$lookup`) | Cross-collection queries are awkward | Denormalize latest state onto `Monitor`; keep queries single-collection (§8) |
| Schema validation is weaker than SQL CHECK constraints (cross-field rules are limited) | `timeout < interval` cannot be expressed cleanly in `$jsonSchema` | Two validation layers: app-level rules + `$jsonSchema` for types/ranges (§6.1) |
| Transactions exist but carry cost/limits | Multi-document flows (delete monitor + its logs) need care | Prefer single-document atomic updates; reserve sessions/transactions for delete (§6.3) |
| Index maintenance on every insert | Each index adds write cost and storage | Keep the `PingLog` index set minimal (2 indexes at launch) (§5.4) |

### 1.4 Collections required

Exactly **two** collections at launch:

| Collection | Purpose | Cardinality |
|------------|---------|-------------|
| `monitors` | Monitor definitions + cached latest health state | One document per monitored endpoint |
| `pinglogs` | Immutable history of every health-check outcome | Many documents per monitor (grows continuously) |

Deliberately **not** created now: a `users` collection and a `rollups`
(daily-aggregate) collection. Both are conditional on unresolved decisions
(auth scope and long-term analytics — see §10.3) and would be added by
migration if adopted. Creating them speculatively would add indexes and
integrity obligations with no current consumer.

### 1.5 Relationships

```
monitors (1) ──────────────< (many) pinglogs
   _id  ◀──────────────────── monitorId   (ObjectId → monitors._id)
```

- The relationship is one-to-many, **unidirectional by reference**:
  `pinglogs.monitorId` points at `monitors._id`; `monitors` holds no array of
  log IDs (arrays would grow unboundedly and hit the 16 MB document limit).
- `monitorId` is immutable for the life of a PingLog.
- Deleting a monitor must dispose of its logs per the retention choice in
  §6.3 (cascade delete, or soft-delete and let TTL expire the logs).

### 1.6 Scalability concerns (summary; detail in §6)

1. **History growth is linear in monitors ÷ interval.** At 100 monitors
   checked every 60 s, `pinglogs` gains ~144,000 documents/day (~5.0 M per
   35-day retention window). This is comfortable for MongoDB, but the
   *index working set* — not raw storage — becomes the constraint first.
2. **Insert cost scales with index count.** Every additional index on
   `pinglogs` is paid on every check, forever. Index additions must be
   justified by `explain()`/profiler evidence (§5.4).
3. **Multi-instance schedulers duplicate checks** if the backend is ever
   scaled horizontally without leader election or a job queue — duplicate
   PingLogs corrupt uptime denominators. This is an Activity 1 risk carried
   into the schema as an optional idempotency key (§6.5).
4. **One very frequent monitor** (e.g., 10 s interval) produces 6× the rows
   of a 60 s monitor; volume planning must use the *minimum* interval, not
   the average (§6.4).

---

## 2. Design principles

1. **`pinglogs` is the source of truth; `monitors` carries a cache.** Every
   check outcome is a PingLog. The `Monitor` document additionally stores the
   latest outcome (`currentStatus`, `lastCheckedAt`, …) so dashboard reads are
   single-document and O(monitors), not O(history).
2. **History is immutable.** PingLogs are inserted once and deleted once (by
   TTL or cascade). They are never updated — this keeps the compound index
   stable and makes uptime calculations reproducible.
3. **Validate twice:** application rules (semantics, cross-field, SSRF-aware
   URL checks) *and* MongoDB `$jsonSchema` (types, enums, ranges) so a buggy
   writer cannot persist malformed documents (§6.1).
4. **Times are UTC BSON dates.** `checkedAt` is the TTL and ordering field;
   it must be a real `Date`, never a string or epoch number.
5. **Minimal index set at launch**, each index tied to a named query in §8.
6. **Config vs. telemetry timestamps are distinct.** `Monitor.updatedAt`
   changes when the *configuration* changes; per-check state updates touch
   only the cached-status fields and `lastCheckedAt` (§3.3).

---

## 3. `monitors` collection (proposed)

### 3.1 Fields

| Field | MongoDB type | Required | Default | Validation rule | Notes |
|-------|--------------|----------|---------|-----------------|-------|
| `_id` | ObjectId | Yes (generated) | — | — | Primary key; referenced by `pinglogs.monitorId` |
| `name` | string | Yes | — | Trimmed; length 1–120 | Human-readable label shown in UI |
| `url` | string | Yes | — | Valid absolute URL ≤ 2048 chars; scheme `http`/`https` only; **no embedded credentials**; host required | Stored normalized (§3.2). Target of every check |
| `method` | string | Yes | `"GET"` | Enum: `GET`, `HEAD`, `POST`, `PUT`, `PATCH`, `DELETE` | Stored uppercase. Mutating methods have side effects on targets — see Activity 1 security assessment |
| `interval` | int | Yes | `60` | Integer seconds, **10–86400** | Minimum 10 s floor (Activity 1) prevents runaway polling |
| `timeout` | int | Yes | `10000` | Integer ms, 100–300000 **and** `< interval × 1000` | Cross-field rule, app-enforced (§6.1). 10 s default |
| `expectedStatus` | int | Yes | `200` | Integer 100–599 | Check succeeds iff response status equals this value |
| `isActive` | boolean | Yes | `true` | — | `false` = paused: scheduler skips it; UI shows "paused" |
| `currentStatus` | string | Yes | `"unknown"` | Enum: `unknown`, `up`, `down` | Cached result of the **latest** check. Refinement over Activity 1 (§3.3) |
| `lastCheckedAt` | date \| null | No | `null` | — | UTC time of latest check; `null` until first check |
| `lastStatusCode` | int \| null | No | `null` | 100–599 when present | HTTP status of latest check; `null` if no response (timeout/DNS/…) |
| `lastResponseTime` | int \| null | No | `null` | ≥ 0 when present | Milliseconds for latest check |
| `lastErrorMessage` | string \| null | No | `null` | ≤ 500 chars, sanitized | Latest failure's message; reset to `null` on success |
| `consecutiveFailures` | int | Yes | `0` | ≥ 0 | Drives the flapping threshold (Activity 1): `currentStatus` flips to `down` only after N consecutive failures |
| `ownerId` | ObjectId \| null | **Conditional** | `null` | References a user when auth exists | **Unresolved decision** (§10.3). Omit/`null` for single-user v1; required + indexed if multi-user |
| `createdAt` | date | Yes | now (UTC) | — | Set once at creation |
| `updatedAt` | date | Yes | now (UTC) | — | Bumped on *configuration* changes only (§3.3) |

Notes on types: numeric fields that must be integers are stored as BSON
`int`; validators reject non-integer numbers, numeric strings, and booleans
coerced into numbers. All date fields are BSON `Date` (UTC).

### 3.2 URL normalization (storage rule)

Store one canonical form so duplicate detection (§6.2) is reliable:
lowercase scheme and host, remove default ports (`:80`/`:443`), drop the
fragment (never sent to a server), preserve path/query, reject
credential-embedded URLs outright. Full SSRF validation (DNS resolution →
private/reserved IP blocking) happens **in the application before save**;
the database layer only guarantees shape (§7).

### 3.3 Current-status cache semantics (refinement over Activity 1)

Activity 1's `Monitor` had no latest-state fields; the dashboard would have
needed a history query per monitor. The fields `currentStatus`,
`lastCheckedAt`, `lastStatusCode`, `lastResponseTime`, `lastErrorMessage`,
and `consecutiveFailures` fix that. Rules:

- After each check: **insert the PingLog first, then** update the cached
  fields on `Monitor` in one atomic update. If the process dies between the
  two, the log is correct and the cache is merely stale by one check —
  acceptable, and self-healing on the next check.
- The cache update must be **conditional on recency**
  (`lastCheckedAt` is null or ≤ the new `checkedAt`) so an out-of-order or
  duplicated check can never overwrite a newer status.
- `currentStatus` derivation: latest check `success` → `up`,
  `consecutiveFailures` reaching the configured threshold → `down`,
  otherwise unchanged. A monitor with `isActive: false` displays as
  **paused** (derived in the UI from `isActive`, not stored) — matching the
  Activity 1 status-indicator spec (up / down / paused / unknown).
- `updatedAt` is **not** bumped by per-check cache updates; it records
  configuration edits (name/url/method/interval/timeout/expectedStatus/
  isActive). This keeps "last edited" meaningful and avoids a timestamp
  write on every check beyond the cache fields themselves.
- `consecutiveFailures` increments on failure, resets to `0` on success.

### 3.4 Example document (illustrative data, not code)

```jsonc
{
  "_id": "ObjectId('…')",
  "name": "Payments API health",
  "url": "https://api.example.com/health",
  "method": "GET",
  "interval": 60,
  "timeout": 10000,
  "expectedStatus": 200,
  "isActive": true,
  "currentStatus": "up",
  "lastCheckedAt": "2026-12-11T21:40:00Z",
  "lastStatusCode": 200,
  "lastResponseTime": 142,
  "lastErrorMessage": null,
  "consecutiveFailures": 0,
  "createdAt": "2026-12-11T20:00:00Z",
  "updatedAt": "2026-12-11T20:00:00Z"
}
```

---

## 4. `pinglogs` collection (proposed)

### 4.1 Fields

| Field | MongoDB type | Required | Default | Validation rule | Notes |
|-------|--------------|----------|---------|-----------------|-------|
| `_id` | ObjectId | Yes (generated) | — | — | Also the tie-breaker for cursor pagination (§6.6) |
| `monitorId` | ObjectId | Yes | — | Must reference an existing `monitors._id` (app-enforced) | Immutable after insert |
| `status` | string | Yes | — | Enum: `success`, `failure` | `success` iff status code === `expectedStatus` (Activity 1) |
| `statusCode` | int \| null | No | `null` | 100–599 when present | `null` when no response was received (timeout, DNS, connection) |
| `responseTime` | int | Yes | — | ≥ 0 (ms) | Measured on **every** check, failures included; timeouts record ≈ `timeout` |
| `errorType` | string \| null | **Yes on failure** | `null` | Enum: `timeout`, `dns_failure`, `connection_error`, `tls_error`, `status_mismatch`, `invalid_response`, `other` | Refinement over Activity 1: enables filtering/grouping failures by cause. `null` iff `status = success` |
| `errorMessage` | string \| null | No | `null` | ≤ 500 chars, sanitized (no stack traces, no internal hostnames/credentials) | Human-readable detail; `null` on success |
| `checkedAt` | date | Yes | now (UTC) | — | When the check ran. **TTL field** and primary sort field |
| `metadata` | object \| null | No | `null` | See §4.2 | Optional, sparse; never store bodies/cookies/auth headers |

### 4.2 Response metadata (`metadata`, optional subdocument)

Store only small, non-sensitive facts the check engine already observes:

| Sub-field | Type | Rule | Purpose |
|-----------|------|------|---------|
| `redirectCount` | int | ≥ 0 | Detects redirect loops / unexpected redirect behaviour |
| `responseBytes` | int \| null | ≥ 0 | Bytes read-and-discarded (engine caps body reads; Activity 1) — useful for spotting endpoint bloat |
| `finalUrl` | string \| null | ≤ 2048 chars, sanitized (credentials/query secrets stripped) | Debugging aid when redirects change the effective target |

Explicitly **excluded**: response bodies, `Set-Cookie`/auth headers, and raw
error stacks. If a future requirement needs headers, add named fields
individually — do not store an opaque headers object.

### 4.3 Semantics and invariants

- **One document per completed check attempt**, success or failure. Gaps in
  history therefore mean "no check ran" (scheduler down, monitor paused) —
  uptime math must acknowledge this (§8.5).
- `status = failure` with a `statusCode` present ⇒ `errorType` should be
  `status_mismatch` (the endpoint answered, but not with `expectedStatus`).
- `statusCode = null` ⇒ `errorType` ∈ {`timeout`, `dns_failure`,
  `connection_error`, `tls_error`, `other`} and `errorMessage` present.
- `responseTime` is recorded even on timeout (≈ the `timeout` budget) so
  latency charts show the full picture (Activity 1).
- Documents are **never updated**; corrections are not supported. Retention
  is handled solely by TTL (§4.4) or cascade delete (§6.3).

### 4.4 Retention requirements

- **TTL:** 35 days via a TTL index on `checkedAt` (§5.2, §6.4). Rationale:
  Activity 1 specifies 24 h / 7 d / 30 d dashboard windows; a 30-day TTL
  would make the oldest day of a "30 d" view silently incomplete, so the
  TTL carries a 5-day buffer beyond the longest window.
- Deletion by TTL is **eventual** (the TTL monitor sweeps roughly every
  60 s) — a log may live slightly past 35 days. Fine for retention purposes;
  never rely on exact deletion timing.
- Longer-term trend analysis (e.g., 90-day uptime) is **out of scope for v1**
  and would require either a longer TTL or a rollup collection (§10.3).

### 4.5 Example document (illustrative data, not code)

```jsonc
{
  "_id": "ObjectId('…')",
  "monitorId": "ObjectId('…')",          // → monitors._id
  "status": "failure",
  "statusCode": null,
  "responseTime": 10000,
  "errorType": "timeout",
  "errorMessage": "Request timed out after 10000 ms",
  "checkedAt": "2026-12-11T21:41:00Z",
  "metadata": null
}
```

---

## 5. Indexes

An index is created only because a named query in §8 needs it. Each entry
states its purpose and its write cost.

### 5.1 `monitors` indexes

| # | Index (fields, order, options) | Serves query (§8) | Purpose | Write cost |
|---|--------------------------------|-------------------|---------|------------|
| M1 | `_id` (default) | one monitor by ID | Primary key; also how PingLog references resolve | Negligible (auto) |
| M2 | `{ isActive: 1 }`, **partial** (`partialFilterExpression: { isActive: true }`) | Scheduler loads all active monitors at boot (§8.2) | Partial index keeps only active monitors in the tree — tiny, and exactly the scheduler's working set | Low: one entry per active monitor; updated only when `isActive` flips |
| M3 | `{ createdAt: -1 }` | Monitor list, newest first (§8.2) | Default list ordering without a sort step | Low: monitors are low-write |
| M4 | Unique duplicate-guard — **choose one at implementation time** (§6.2): multi-user `{ ownerId: 1, url: 1, method: 1 }` unique, or single-user `{ url: 1, method: 1 }` unique | Create monitor (§8.1) | Database-level guarantee against duplicate monitors; conflicts fail the insert atomically | Low |
| M5 (conditional) | `{ ownerId: 1, isActive: 1, createdAt: -1 }` — **only if multi-user** | Per-user monitor list (§8.2) | Equality on owner/active, then sort — ESR rule (Equality, Sort, Range) | Low |

Deliberately **no** index on `currentStatus`, `lastCheckedAt`, or
`lastResponseTime`: the `monitors` collection is small (one document per
endpoint), dashboard counts are cheap scans/aggregations over it, and
indexing fields that change on **every check** would add index churn to the
hottest write path for no measurable gain. Revisit only if monitor counts
reach the thousands *per owner*.

### 5.2 `pinglogs` indexes

| # | Index | Serves query (§8) | Purpose | Write cost |
|---|-------|-------------------|---------|------------|
| P1 | `{ monitorId: 1, checkedAt: -1 }` | Latest status fallback (§8.3), history (§8.4), uptime (§8.5), avg response time (§8.6) | The workhorse index: equality on `monitorId`, then time-ordered within the monitor. Serves range scans, newest-first sorts, and "latest one" (`limit 1`) with no extra sort | **Primary write cost**: one B-tree entry per check; keys are effectively random across monitors (cache pressure at volume — §6.4) |
| P2 | `{ checkedAt: 1 }`, **TTL** `expireAfterSeconds: 3024000` (35 days) | Retention (§4.4) | Automatic expiry of history; also usable in reverse for global recent-activity scans | Insert entry + background deletes by the TTL monitor (~60 s sweep cadence). Delete load is spread, not spiky |

P1 + P2 are the **complete launch set**. Two indexes per insert is the right
starting budget for an append-mostly collection.

### 5.3 Index naming and lifecycle

- Rely on auto-generated names (`monitorId_1_checkedAt_-1`) or set explicit
  names; either is fine, but be consistent.
- Create indexes **before** traffic (at startup/migration), not lazily under
  load. Index builds on a large existing collection should use background/
  rolling builds (Atlas supports this) — never block writes during a build
  on a populated collection.
- Index definitions belong in a versioned migration/bootstrap step, not
  scattered `ensureIndex` calls, so every environment converges identically.

### 5.4 Deferred indexes (add only on evidence)

| Candidate | Would serve | Why deferred |
|-----------|-------------|--------------|
| `{ monitorId: 1, status: 1, checkedAt: -1 }` | Uptime/failure counts filtered by status | P1 already locates the monitor's slice; the status filter applies in-memory over a window. Add only if `explain()` shows aggregation scans dominating |
| `{ status: 1, checkedAt: -1 }` | Cross-monitor "recent failures" feed | No v1 screen needs it (incident history is per-monitor). Write cost on *every* log for an unbuilt feature is unjustified |
| Text index on `monitors.name` | Name search | v1 list is small; substring regex over ≤ thousands of docs is fine. Add a `$text` index only if search becomes a bottleneck |

Rule: **profiler/`explain()` first, index second.** Every index on
`pinglogs` taxes every health check forever.

---

## 6. Data integrity and scalability

### 6.1 Schema validation (two layers)

| Layer | Enforces | Examples |
|-------|----------|----------|
| **Application** (before every write) | Semantics and cross-field rules a `$jsonSchema` cannot express cleanly | `timeout < interval × 1000`; URL parse + scheme/credential rules + SSRF DNS checks; `errorType` present iff failure; error-message sanitization; ObjectId validity of path params |
| **MongoDB `$jsonSchema`** (`validationLevel: "strict"`, `validationAction: "error"`) | Types, required fields, enums, ranges, no unexpected fields (`additionalProperties: false`) | `interval` is int 10–86400; `method` ∈ enum; `statusCode` int 100–599 or null; `checkedAt` is a date |

Rationale: the application layer gives good errors and SSRF-aware checks;
the database layer guarantees that even a buggy writer (script, migration,
future service) cannot persist a malformed document silently. Cross-field
rules live in the application because `$jsonSchema` expressions for them are
awkward and error messages would be opaque.

Field-shape rules common to both layers: reject arrays/objects where scalars
are expected; reject `$`-prefixed or dotted keys in user-supplied payloads
(NoSQL-injection hygiene, §7); trim strings; cap lengths as in §3.1/§4.1.

### 6.2 Duplicate monitor prevention

- **Definition of duplicate:** same normalized `url` + `method` (per owner,
  if multi-user). Two monitors may share a name or an interval — only the
  target identity is unique.
- **Mechanism:** the unique index M4 (§5.1). The database rejects the second
  insert atomically — no check-then-insert race. The application translates
  the duplicate-key error into a friendly "already monitoring this endpoint"
  response.
- **Caveat:** URLs differing only in query string (`?v=1` vs `?v=2`) are
  distinct monitors by this definition. That is intentional: they are
  different checks. If product later wants URL-only uniqueness, it is an
  index change plus a data cleanup — call it out then, not now.
- Choosing between the two M4 variants depends on the unresolved auth-scope
  decision (§10.3). Do not create both.

### 6.3 Referential consistency

MongoDB enforces no foreign keys; integrity is application-owned:

| Operation | Required steps (conceptual) |
|-----------|------------------------------|
| Insert PingLog | Engine only ever writes logs for monitors it loaded from `monitors`; re-verify existence if the monitor could have been deleted mid-check (cheap `exists` check or tolerate-and-sweep) |
| Hard-delete a monitor | Delete its PingLogs **and** the monitor as one logical operation — ideally a multi-document transaction (session) so a crash cannot leave one behind; on failure, retry/idempotent cleanup |
| Soft-delete (pause) | Set `isActive: false` only (Activity 1 recommendation). Logs remain queryable; TTL still expires them. No cascade needed |
| Orphan sweep | Periodic job: find `pinglogs` whose `monitorId` has no `monitors` document and delete (or quarantine-report) them. Cheap insurance even with correct code paths |

Soft-delete is the recommended default delete UX (matches Activity 1):
pausing is reversible and history is preserved until TTL. Hard delete is
reserved for "remove permanently" and must cascade.

### 6.4 Growth math and retention

Documents per day = monitors × (86400 ÷ interval_seconds).

| Monitors | Interval | Logs/day | Logs in 35-day TTL window |
|----------|----------|----------|---------------------------|
| 10 | 60 s | 14,400 | ~0.50 M |
| 100 | 60 s | 144,000 | ~5.0 M |
| 100 | 10 s (floor) | 864,000 | ~30 M |
| 1,000 | 60 s | 1,440,000 | ~50 M |

Planning implications:

- **Size on the minimum interval, not the average.** A handful of 10 s
  monitors dominate volume.
- At ~200 B/document plus two index entries, 5 M logs ≈ low-single-digit GB
  including indexes — comfortable on modest Atlas tiers. 30–50 M logs is
  where tier sizing, index RAM, and possibly a **time-series collection**
  (§6.7) enter the conversation.
- **TTL is the growth ceiling.** With expire-after-35-days always on, storage
  is bounded by (rate × 35 days) regardless of uptime of the service.
- If long-term uptime must exceed retention, add a **rollup** (e.g., daily
  per-monitor aggregates) rather than extending raw-log TTL — rollups are
  ~1000× smaller. This is a v2 decision (§10.3), not v1 scope.

### 6.5 Scheduler duplication and idempotency

Activity 1 establishes a **single-instance scheduler assumption** for v1.
The database consequence: two instances polling the same monitors would
double-write PingLogs and corrupt uptime denominators.

- **v1 mitigation:** run one backend instance (documented constraint).
- **When scaling out:** either leader election / a job queue (BullMQ/Redis —
  Activity 1) ensures one writer, *or* make writes idempotent with a
  per-check unique key: the engine generates a `checkId` (UUID) per
  scheduled tick, stored on the PingLog with a unique sparse index;
  duplicate delivery fails the insert harmlessly. This is a schema change
  to adopt **before** horizontal scaling, not after.

### 6.6 Pagination strategy

- **History endpoints: keyset (cursor) pagination**, never `skip/limit`.
  Cursor = `(checkedAt, _id)` of the last returned row; next page filters
  `checkedAt < cursorTime OR (checkedAt = cursorTime AND _id < cursorId)`,
  sorts by P1 (`monitorId, checkedAt desc, _id desc`), limits N+1.
  `skip` is O(n) per page and degrades exactly where history is large;
  keyset on the P1 index is O(log n + page).
- Cap page size (e.g., 100, hard max 200). History reads are bounded by
  design; "export everything" is a separate, explicit operation if ever
  needed.
- Monitor lists are small — `skip/limit` or keyset both fine; prefer the
  same keyset pattern for consistency if a UI scrolls infinitely.

### 6.7 Query optimization and scaling paths

Standing rules:

- Every `pinglogs` query starts with `monitorId` equality (P1 prefix) or a
  `checkedAt` range (P2) — never scan unfiltered.
- Project only needed fields on list/history endpoints.
- Aggregations: `$match` first (index-assisted), then `$group`; avoid
  `$regex` with leading wildcards on unindexed fields.
- Verify with `explain("executionStats")` in staging at production-like
  volume before launch and after any index change.

Escalation path as volume grows (in order — adopt only when measurements
demand): (1) raise Atlas tier / enable storage autoscaling; (2) add a
deferred index from §5.4 on profiler evidence; (3) move history reads to a
secondary read preference (slight staleness acceptable; latest-status reads
stay primary via the Monitor cache); (4) convert `pinglogs` to a MongoDB
**time-series collection** (`timeField: checkedAt`, `metaField: monitorId`,
`granularity: "minutes"`, native expiry) — better compression and
time-partitioned storage, at the cost of no per-document updates (we never
update anyway) and different index semantics; (5) sharding by `monitorId`
— last resort, premature for any plausible v1/v2 scale, and shard-key choice
needs care to avoid hotspots.

### 6.8 Connection pooling (application-side contract)

The database design assumes the Node driver/Mongoose layer behaves as
follows (implementation detail owned by Phase 2, stated here because pool
size interacts with Atlas tier limits):

| Setting | Recommended starting point | Rationale |
|---------|----------------------------|-----------|
| `maxPoolSize` | 20 per process (tune to Atlas tier) | Driver default (100) can exhaust Atlas per-tier connection limits when instances × pool > allowance |
| `minPoolSize` | 2 | Keeps warm sockets for dashboard bursts |
| `serverSelectionTimeoutMS` | 5000 | Fail fast at boot if Atlas is unreachable; surface a clear startup error |
| `connectTimeoutMS` / `socketTimeoutMS` | 10000 / 30000 | Bounded waits; no hung requests on dead sockets |
| `retryWrites` | `true` | Transient replica-set failovers retry automatically |
| Write concern | `majority` for monitor config writes; majority or `w:1` for PingLogs per durability/latency choice at implementation time | Monitor definitions must not vanish on failover; logs trade latency vs. durability explicitly |
| Read preference | `primary` default; `secondaryPreferred` acceptable for history reads only | Latest status (cache + newest log) must never be stale reads |
| Lifecycle | **One shared client/pool per process**, created at boot, closed on graceful shutdown (after HTTP server stops accepting) | Per-request connections destroy pooling benefits and leak sockets; matches Activity 1's graceful-shutdown checklist |

Atlas-side: total connections = instances × `maxPoolSize` must stay within
the tier's limit; a connection **allowlist by source IP** (§7) bounds who
can connect at all.

---

## 7. Security

| Area | Threat / exposure | Database-layer controls | Application-layer controls (dependency) |
|------|-------------------|-------------------------|------------------------------------------|
| Credentials | Connection string with password committed to repo or shipped to browser | Atlas database users scoped per environment (dev/stage/prod separate); least-privilege role (`readWrite` on the app database only — no `atlasAdmin`, no cross-DB access) | `MONGODB_URI` from environment/secret manager only, server-side only; `.env` git-ignored; `.env.example` placeholders only; rotate on any suspected exposure |
| Transport | Password/data in cleartext on the wire | Atlas TLS: `mongodb+srv://` connections are TLS-encrypted; require TLS (no `ssl=false` downgrade) | — |
| Network access | Anyone on the internet can attempt connections | Atlas **IP access list** restricted to the app's egress IPs (office/VPN/hosting NAT range); **never `0.0.0.0/0` in production** (temporary local-dev exception only, removed after); consider VPC peering/private endpoint at scale | — |
| Unauthorized data access | API caller reads/writes other users' monitors | (Conditional) `ownerId` on every query + M5 index; queries always scoped by authenticated owner | Authentication + authorization before any non-local deployment (Activity 1, High/Critical). Unresolved scope = §10.3 |
| NoSQL injection | Operator objects (`{"$gt": …}`) smuggled through JSON bodies | `$jsonSchema` rejects non-scalar types in scalar fields; `additionalProperties: false` | Whitelist-extract scalar fields from request bodies; reject `$`/`.` keys; validate ObjectIds before queries |
| Input validation | Malformed intervals/timeouts/URLs persisted, scheduler driven into abuse | `$jsonSchema` ranges/enums (§6.1) | Full semantic validation incl. `timeout < interval`, URL normalization, SSRF DNS/IP blocking (Activity 1, Critical) — database cannot do DNS checks |
| Data exposure in records | Stored `errorMessage`/metadata leaking internals (hostnames, credentials in URLs) | Length caps in validators | Sanitize before write (§4.1/§4.2); no stack traces; strip credentials/secrets from any stored URL |
| At rest / recovery | Disk theft, accidental deletion, region loss | Atlas encryption at rest (default); scheduled backups + point-in-time restore; test a restore before launch | Document restore runbook (Activity 1 deployment checklist) |

Budget note: Atlas auditing and advanced backup features vary by tier —
confirm tier capabilities when provisioning; do not assume a feature exists
on the chosen tier.

---

## 8. Query patterns (conceptual pseudocode)

Notation: `find/filter/sort/limit/project` brushstrokes, not application
code. Index references (M1–M5, P1–P2) tie each pattern to §5.

### 8.1 Create a monitor

```
validate + normalize input           // §6.1 app layer: URL rules, timeout < interval×1000, enums
doc = { name, url(normalized), method, interval, timeout, expectedStatus,
        isActive (default true), currentStatus: "unknown",
        lastCheckedAt: null, lastStatusCode: null, lastResponseTime: null,
        lastErrorMessage: null, consecutiveFailures: 0,
        ownerId (if multi-user), createdAt: now, updatedAt: now }
insertOne(doc)                        // unique index M4 rejects duplicates atomically
→ duplicate-key error ⇒ 409 "already monitoring this endpoint"
  validation error ⇒ 400 with field messages
```

### 8.2 Retrieve all monitors (list / scheduler load)

```
dashboard list:
  find  filter: { ownerId? , isActive? }         // M5 if multi-user, else full scan of small collection
  sort  createdAt desc                            // M3
  project _id, name, url, method, isActive, currentStatus,
          lastCheckedAt, lastStatusCode, lastResponseTime, interval, expectedStatus
  paginate (keyset preferred, §6.6)

scheduler boot load:
  find  filter: { isActive: true }                // M2 partial index
  project _id, url, method, interval, timeout, expectedStatus
```

### 8.3 Retrieve a monitor's latest health status

```
primary (O(1), no history scan):
  findOne monitors by _id                         // M1
  project currentStatus, lastCheckedAt, lastStatusCode,
          lastResponseTime, lastErrorMessage, consecutiveFailures, isActive

fallback / verification (latest PingLog):
  find pinglogs filter: { monitorId }
  sort  checkedAt desc, _id desc                  // P1
  limit 1
```

The cache and the fallback must agree after each check (§3.3); §8.3's
fallback exists for debugging and for pre-cache legacy data, not as the hot
path.

### 8.4 Fetch ping history (paginated, time-ranged)

```
find    filter: { monitorId,
                  checkedAt: { $gte: from, $lte: to }? ,   // optional window
                  checkedAt < cursorTime                 // keyset cursor (§6.6)
                            OR (= cursorTime AND _id < cursorId) }
sort    checkedAt desc, _id desc                          // P1
limit   pageSize + 1                                      // +1 ⇒ hasNextPage
project _id, status, statusCode, responseTime, errorType, errorMessage, checkedAt
```

### 8.5 Calculate uptime percentage

```
aggregate pinglogs:
  match  { monitorId, checkedAt: { $gte: windowStart, $lte: now } }   // P1 range
  group  { _id: null,
           total:    { $sum: 1 },
           successes: { $sum: { $cond: [ status == "success", 1, 0 ] } } }
  project uptimePct = successes / total × 100      // guard total = 0 ⇒ "no data"
```

Caveats (must surface in UI/docs): the denominator is **checks recorded**,
not checks expected — scheduler downtime or paused periods do not count as
either up or down, which can flatter uptime after an outage of PulseWatch
itself. Windows longer than the 35-day TTL are impossible (§4.4); Activity 1
windows (24 h / 7 d / 30 d) are all satisfiable by design.

### 8.6 Calculate average response time

```
aggregate pinglogs:
  match  { monitorId, checkedAt in window }
  group  { _id: null,
           avgResponseTime: { $avg: "$responseTime" },
           maxResponseTime: { $max: "$responseTime" } }
project avg/max

variant (success-only latency, usually the more meaningful number):
  match  { monitorId, status: "success", checkedAt in window }   // P1 locates slice; status filters in-group

note: percentiles (p50/p95) are not a plain $avg — compute via a percentile
accumulator where the MongoDB version supports it, or from a bounded
sample/bucketed aggregation. Defer until the UI chart actually needs it.
```

### 8.7 Dashboard summary statistics

```
from monitors (small collection; cached state, §3.3):
  totalMonitors   = count(monitor filter)
  activeMonitors  = count({ isActive: true, ownerId? })
  downNow         = count({ isActive: true, currentStatus: "down", ownerId? })
  upNow           = count({ isActive: true, currentStatus: "up", ownerId? })
  avgLastResponse = $avg of lastResponseTime over active monitors with lastCheckedAt != null

from pinglogs (recent activity):
  failuresLastHour = count({ status: "failure",
                             checkedAt >= now - 1h })          // P2 range; ≤1h slice is small
```

All counts are single-collection queries — no joins, no `$lookup`.

### 8.8 Record a check outcome (write path tying it together)

```
insertOne pinglog { monitorId, status, statusCode, responseTime,
                    errorType, errorMessage, checkedAt: now, metadata? }   // P1+P2 maintained
updateOne monitors
  filter: { _id: monitorId,
            $or: [ { lastCheckedAt: null }, { lastCheckedAt <= checkedAt } ] }  // recency guard (§3.3)
  set:    { currentStatus (per threshold rule), lastCheckedAt, lastStatusCode,
            lastResponseTime, lastErrorMessage, consecutiveFailures }
  // deliberately does NOT touch updatedAt
→ then broadcast over Socket.IO (Activity 1) — persistence strictly before broadcast
```

---

## 9. Gap analysis

Verified repository status for every row: **not implemented** — no database
code, configuration, or collections exist in the repository today.

| Component | Required capability | Current repository status | Identified gap | Recommended solution | Priority |
|-----------|---------------------|---------------------------|----------------|----------------------|----------|
| Atlas provisioning | Managed MongoDB cluster(s) with backups + TLS | Missing — nothing provisioned in-repo (cannot be verified from repo) | No cluster, users, IP allowlist, or backup config | Provision dev (and later prod) clusters; least-privilege users; IP allowlist of app egress only; confirm tier features (PITR/auditing) | P0 |
| Environment configuration | `MONGODB_URI` + pool/TTL settings via env | Missing — no `.env` handling or `.env.example` | No secure way to supply credentials | Server-side env only; `.env.example` with placeholders; `.gitignore` covers `.env` | P0 |
| Connection layer | Single pooled client, timeouts, retryWrites, graceful close | Missing | N/A (nothing connects) | Implement per §6.8 contract at Phase 2; one pool/process | P0 |
| `monitors` schema | Fields/types/defaults per §3.1 with validation | Missing | Activity 1 sketch lacks latest-state cache fields — refined here | Implement §3.1 incl. `currentStatus` cache + recency-guarded updates (§3.3) | P0 |
| `pinglogs` schema | Fields/types per §4.1, immutable append-only | Missing | Activity 1 sketch lacks `errorType`/`metadata` — refined here | Implement §4.1; never update documents | P0 |
| Schema validation | App rules + `$jsonSchema` backstop | Missing | Cross-field rule (`timeout < interval`) needs app layer | Two-layer validation per §6.1 | P0 |
| Indexes | M1–M4 (+M5 conditional), P1, TTL P2 | Missing | No indexes exist; TTL retention unrealized | Create at bootstrap per §5; verify with `explain()` | P0 |
| Duplicate prevention | Atomic unique guard on (owner?, url, method) | Missing | App-only checks would race | Unique index M4 variant chosen with auth decision (§6.2) | P0 |
| Retention | Automatic 35-day expiry | Missing | History would grow unbounded once engine runs | TTL index P2 (35 d buffer over 30 d windows, §4.4) | P0 |
| Referential integrity | Cascade on hard delete; orphan sweep | Missing | No FK enforcement in MongoDB | Transactional cascade or soft-delete default + periodic orphan sweep (§6.3) | P1 |
| Query layer | §8 patterns: history pagination, uptime/avg aggregations, dashboard counts | Missing | No data-access code exists | Implement patterns as repository functions; keyset pagination (§6.6); cache-first latest status (§8.3) | P1 |
| Scheduler write safety | No duplicate checks across instances | Missing (single-instance v1 per Activity 1) | Horizontal scaling would corrupt history | Document single-instance constraint; add `checkId` idempotency before scaling (§6.5) | P1 (P0 before multi-instance) |
| Auth scoping | `ownerId`-scoped queries if multi-user | Missing; scope undecided | Schema/index/query shape all depend on it | Decide in §10.3 **before** creating M4/M5; single-user v1 omits `ownerId` | P1 (decision P0) |
| Backup/restore verification | Tested restore path | Missing | Backups unproven = no backups | Atlas PITR/backup + one documented test restore pre-launch | P1 |
| DB monitoring | Slow-query/index/size visibility | Missing | Growth or bad plans discovered late | Atlas performance advisor/profiler review habit; periodic `explain()` checks (§6.7) | P2 |
| Rollups / long-term analytics | Uptime beyond 35 days | Missing — and out of v1 scope | TTL caps history at 35 days by design | Add daily rollup collection later only if required (§6.4) | P2 |

---

## 10. Recommendations

### 10.1 Final collection structures (summary)

**`monitors`** — configuration + cached latest state:
`_id`, `name`, `url` (normalized), `method`, `interval` (s, 10–86400),
`timeout` (ms, `< interval×1000`), `expectedStatus` (100–599), `isActive`,
`currentStatus` (`unknown|up|down`), `lastCheckedAt`, `lastStatusCode`,
`lastResponseTime`, `lastErrorMessage`, `consecutiveFailures`,
`ownerId` (conditional), `createdAt`, `updatedAt` (config edits only).

**`pinglogs`** — immutable check history:
`_id`, `monitorId`, `status` (`success|failure`), `statusCode` (nullable),
`responseTime` (ms, always), `errorType` (nullable; required on failure),
`errorMessage` (nullable, ≤500, sanitized), `checkedAt` (UTC, TTL field),
`metadata{redirectCount, responseBytes, finalUrl}` (optional, sanitized).

### 10.2 Index strategy (final)

- `monitors`: `_id`; partial `{isActive:1}`; `{createdAt:-1}`; **one** unique
  duplicate-guard (M4 variant per auth decision); conditional
  `{ownerId:1, isActive:1, createdAt:-1}` if multi-user.
- `pinglogs`: `{monitorId:1, checkedAt:-1}` and TTL `{checkedAt:1}` @ 35 days.
  Nothing else until profiler evidence demands it (§5.4).

### 10.3 Retention strategy

- Raw PingLogs: **35-day TTL**, bounded storage by construction (§6.4).
- Deletes: soft-delete (pause) by default; hard delete cascades (§6.3).
- Archival/rollups: **deferred decision** — adopt only if >35-day uptime
  reporting becomes a requirement.

### 10.4 Scalability considerations (ordered)

1. Bound growth first (TTL on from day one — retrofitting retention onto a
   huge collection is painful).
2. Size tiers on minimum-interval volume, watch index working set, not just
   document count.
3. Keep writes single-document and atomic; transactions only for cascade
   delete.
4. Cache-first reads: dashboards hit `monitors` + bounded `pinglogs` slices;
   history scales via P1, never full scans.
5. Escalate Atlas tier → evidence-based indexes → secondary reads →
   time-series collection → (last resort) sharding (§6.7).
6. Horizontal app scaling is a *scheduler* problem before it is a database
   problem: solve single-writer election or `checkId` idempotency first
   (§6.5).

### 10.5 Database implementation sequence (Phase 2, ordered)

1. **Decide** the §10.3-blocking items: auth scope/`ownerId`, duplicate-key
   definition (M4 variant), hard- vs soft-delete default. (Cheap now,
   expensive migrations later.)
2. **Provision** Atlas dev cluster: database user (least privilege), IP
   allowlist, TLS `mongodb+srv://` URI, backup/PITR settings; store URI in
   env/secret manager; commit only `.env.example`.
3. **Connect**: single pooled client with the §6.8 settings; fail-fast
   startup logging (no secrets in logs); graceful close on shutdown.
4. **Define schemas** for both collections with two-layer validation (§6.1).
5. **Create indexes** (§10.2) via a versioned bootstrap/migration step;
   record index definitions in the repo.
6. **Verify shapes**: insert sample monitors/logs in staging; confirm
   validators reject: bad enum, `timeout ≥ interval`, missing `errorType`
   on failure, duplicate (url, method); confirm TTL index registered.
7. **Implement write path** (§8.8) with recency-guarded cache updates and
   **read paths** (§8.2–§8.7) with keyset pagination; `explain()` the hot
   queries at expected volume.
8. **Integrity jobs**: cascade-delete path + orphan sweep (§6.3).
9. **Prove operations**: backup → test restore; TTL expiry observed;
   pool behavior under load smoke test.
10. **Hand off** to Phase 3/4 (API + engine) with this document as the
    contract; revisit deferred indexes/decisions only on evidence.

### 10.6 Unresolved architectural decisions

| # | Decision | Options | Recommendation | Blocks |
|---|----------|---------|----------------|--------|
| D1 | Auth scope / tenancy | Single-user (no `ownerId`) vs multi-user (`ownerId` required) | Decide before schema freeze; design supports both (conditional field + indexes) | M4/M5 index choice, all query filters |
| D2 | Retention length | 30 d TTL (Activity 1 example) vs 35 d TTL (this doc) | **35 d** — buffer so 30-day windows are always complete (§4.4) | TTL value only (one-line config) |
| D3 | Delete semantics | Soft-delete default vs hard-delete default | Soft (pause) default; hard delete cascades (§6.3) | Cascade implementation |
| D4 | Duplicate identity | (url, method) vs name-based vs URL-only | (url, method) per normalized URL (§6.2) | M4 unique index |
| D5 | Allowed methods | Full enum vs read-only (GET/HEAD) | Allow full enum with UI warning on mutating methods (Activity 1) | Validator enum only |
| D6 | Multi-instance scheduling | Single instance forever vs queue/leader election vs `checkId` idempotency | Single instance v1; `checkId` unique key before scaling (§6.5) | Schema addition later |
| D7 | Long-term analytics | TTL-only vs rollups/archival | TTL-only v1; rollups if >35 d uptime required | New collection later |
| D8 | Atlas tier/region/backup features | Tier + region per cost/latency; PITR/auditing availability | Confirm features on chosen tier before provisioning (§7) | Provisioning step |
| D9 | Percentile latency stats | `$avg` only vs p50/p95 | `$avg`/`$max` v1; percentiles only if UI needs them (§8.6) | Aggregation design later |

---

*End of Activity 2 deliverable. Analysis only — no code, configuration, or
data has been created or modified by this document.*
