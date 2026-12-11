# PulseWatch Backend Monitoring Assessment

**Activity:** 3 — Backend Monitoring Engine
**Status:** Proposed architecture and implementation guidance only. **Nothing in this document is implemented yet.**
**Source documents:** `ENGINEERING_ASSESSMENT.md` (Activity 1), `DATABASE_DESIGN.md` (Activity 2)
**Repository state:** Documentation only; no application source code, dependencies, database configuration, scheduler, HTTP client, API, or tests exist yet.

---

## 0. Executive summary

PulseWatch should begin with a **modular, single-process monitoring engine**:

1. A per-monitor scheduler built from self-rescheduling timers and fixed-rate slots.
2. A bounded executor that prevents overlapping checks for one monitor and caps total in-flight checks.
3. A safe HTTP health-check client that validates targets at execution time, pins validated DNS results, follows only validated redirects, enforces one overall deadline, and never stores response bodies.
4. Immutable `PingLog` persistence followed by a recency-guarded update to the cached current state on `Monitor`.
5. A failure policy that records every failed check but marks a monitor `down` only after **3 consecutive failures**; one successful check restores `up`.
6. Express APIs layered over Monitor/PingLog services, with scheduler synchronization after successful database writes.
7. Structured logs, metrics, and a PulseWatch self-health endpoint.

Redis/BullMQ is a credible production evolution, but it is **not assumed or required for MVP**. The scheduler should sit behind a small internal interface so a queue-backed implementation can replace the in-process implementation later without changing the health checker, classifier, persistence writer, or API contracts.

The most important security requirement is that PulseWatch must not become an SSRF proxy. URL validation at creation time is insufficient: every execution—including every redirect hop—must revalidate the destination and connect only to validated public IP addresses.

---

## 1. Scope, sources, and current state

### 1.1 Source hierarchy

Where documents overlap, apply this precedence:

| Topic | Source of truth |
|-------|-----------------|
| Overall product and system architecture | Activity 1, `ENGINEERING_ASSESSMENT.md` |
| Collection fields, types, defaults, indexes, retention, and query patterns | Activity 2, `DATABASE_DESIGN.md` |
| Monitoring lifecycle, scheduling, SSRF execution controls, failure policy, API behavior, observability, and tests | This Activity 3 assessment |
| Unresolved choices | §12 of this document and §10.6 of Activity 2 |

Activity 3 intentionally refines ambiguous Activity 1 wording, but it does not silently change Activity 2’s schema. Proposed schema additions needed for future scale-out are identified as conditional migrations, not assumed to exist.

### 1.2 Verified repository state

| Area | Current state |
|------|---------------|
| Engineering documentation | Present: Activity 1 and Activity 2 assessments |
| Application source code | Missing |
| Node.js/Express/Mongoose/React manifests and dependencies | Missing |
| MongoDB connection, models, validators, and indexes | Missing |
| Environment configuration | Missing |
| Scheduler or health-check engine | Missing |
| REST API or Socket.IO implementation | Missing |
| Automated tests or mock targets | Missing |

Therefore every implementation component in the gap analysis (§11) is **Missing**, even where its design is now specified.

### 1.3 Scope of this assessment

This document covers:

- monitor registration, activation, deactivation, update, and deletion effects on scheduling;
- scheduling and concurrent execution;
- safe HTTP request execution and response classification;
- failure thresholds, recovery, flapping, and state transitions;
- PingLog persistence and Monitor cache updates;
- uptime and response-time calculations;
- SSRF-resistant target validation and execution;
- Express API contracts for monitors, logs, statistics, and dashboard summaries;
- logging, metrics, self-health, testing, acceptance criteria, and implementation sequencing.

### 1.4 Non-goals for the backend MVP

Unless a later decision adds them, the MVP engine does not provide:

- alert notifications by email, SMS, webhook, or chat;
- multi-region probing or corroboration from independent networks;
- request bodies or arbitrary custom headers for monitored endpoints;
- credentials for monitored endpoints;
- body-content assertions beyond the HTTP status code;
- percentile latency statistics;
- uptime history beyond the 35-day raw PingLog TTL;
- Redis, BullMQ, or horizontally scaled schedulers;
- monitoring of non-HTTP protocols such as DNS, TCP, ICMP, gRPC, or database protocols.

### 1.5 Terminology

| Term | Meaning |
|------|---------|
| Check attempt | One execution of a Monitor’s HTTP health check. Every completed attempt produces one PingLog unless it is discarded because of an administrative abort or an unrecoverable persistence failure (§8.2). |
| Scheduled slot | The intended start time for a check. Slots are fixed-rate per monitor and may be coalesced after delays; missed slots are not replayed as a burst. |
| Safe HTTP client | The health-check HTTP layer that performs execution-time destination validation, DNS pinning, TLS verification, redirect controls, deadlines, and bounded body handling. |
| Per-check outcome | `success` or `failure` stored on a PingLog. |
| Current status | Cached `Monitor.currentStatus`: `unknown`, `up`, or `down`. This is a thresholded state, not necessarily the result of the most recent check. |
| Paused display state | Derived by the UI when `isActive` is false. It is not a fourth stored `currentStatus` value. |
| Incident | A user-facing run of consecutive failures derived from PingLog history. Activity 2 does not create an incidents collection. |

---

## 2. Monitoring engine architecture and lifecycle

### 2.1 Component responsibilities

| Component | Responsibility | Explicit non-responsibility |
|-----------|----------------|------------------------------|
| Monitor API/service | Validate monitor requests, persist configuration, translate outcomes to HTTP status codes | Performing health checks inline during ordinary CRUD requests |
| Scheduler registry | Maintain one scheduling entry per active Monitor; calculate slots; register, reschedule, and cancel entries after configuration changes | Executing HTTP requests or deciding health outcomes |
| Executor/concurrency limiter | Accept due checks, enforce per-monitor single-flight behavior and a global in-flight cap, apply bounded queueing/coalescing | Persisting results |
| Safe target validator | Parse and normalize URLs, enforce scheme/host/IP policy, resolve DNS safely, approve every redirect destination | Deciding whether an approved destination is healthy |
| HTTP health checker | Execute the approved request under a deadline, measure elapsed time, observe status and bounded metadata | Trusting a previously validated hostname without execution-time checks |
| Result classifier | Convert transport/TLS/DNS/HTTP outcomes into `success`/`failure` and `errorType` (§4.6) | Changing `currentStatus` directly |
| Failure/recovery policy | Apply consecutive-failure and recovery thresholds to derive the next cached current status | Rewriting PingLog history |
| Persistence writer | Insert the immutable PingLog, then conditionally update Monitor cached fields (§8) | Broadcasting before persistence |
| Scheduler synchronization/reconciler | Compare active database monitors with the in-memory registry and repair missed registrations | Inventing checks for monitors that were inactive or whose slots were missed |
| Real-time broadcaster | Emit the persisted latest outcome to dashboards after database writes succeed | Serving as the source of truth for history |
| Observability | Structured logs, metrics, traces/correlation identifiers, and service self-health | Logging secrets, authorization data, response bodies, or raw stack traces to clients |

### 2.2 Lifecycle sequence

```mermaid
sequenceDiagram
    actor User
    participant API as Express API
    participant VAL as Safe target validator
    participant DB as MongoDB Atlas
    participant SCH as Scheduler registry
    participant EX as Bounded executor
    participant HTTP as Safe HTTP client
    participant TARGET as Monitored endpoint
    participant RT as Socket.IO broadcaster

    User->>API: Create or update Monitor
    API->>VAL: Parse, normalize, and prevalidate target
    VAL-->>API: Approved target or validation failure
    API->>DB: Persist Monitor configuration
    DB-->>API: Committed Monitor
    API->>SCH: Register, replace, or cancel schedule
    SCH-->>API: Registration acknowledged
    API-->>User: HTTP response

    Note over SCH,DB: At process boot, load active Monitors and rebuild registry

    loop Each scheduled slot
        SCH->>EX: Enqueue due check for Monitor snapshot
        EX->>VAL: Revalidate host and obtain pinned public addresses
        VAL-->>EX: Validated connection plan
        EX->>HTTP: Execute method under one overall deadline
        HTTP->>TARGET: HTTP request
        TARGET-->>HTTP: Response, redirect, or transport failure
        HTTP-->>EX: Status, elapsed time, error category, bounded metadata
        EX->>DB: Insert immutable PingLog
        EX->>DB: Recency-guarded Monitor cache update
        EX->>RT: Broadcast persisted outcome
        EX->>SCH: Advance to next fixed-rate slot
    end
```

### 2.3 Complete execution lifecycle

#### Registration

1. The API validates the request shape and Monitor semantics.
2. The URL is normalized according to Activity 2 §3.2.
3. The application performs creation-time SSRF prevalidation:
   - literal IPs are classified immediately;
   - hostnames are resolved best-effort;
   - a hostname resolving to any forbidden address is rejected;
   - a temporarily unresolvable public hostname may still be created, because execution-time validation remains authoritative and the first checks can legitimately record DNS failure if the target does not yet exist.
4. The Monitor is inserted with `currentStatus: "unknown"`, null latest-check fields, and `consecutiveFailures: 0`.
5. Only after the database insert succeeds does the API ask the scheduler to register the Monitor.
6. The first slot is staggered with jitter so creating or restarting many monitors does not create an execution burst.
7. If scheduler registration fails after the database commit, the API does not pretend the Monitor was rolled back. It logs the synchronization failure, and the registry reconciler repairs the discrepancy (§2.5).

#### Boot-time reconstruction

1. Connect to MongoDB before scheduling any checks.
2. Load active Monitors using the Activity 2 partial index on `isActive`.
3. Build the scheduler registry from those documents.
4. For each Monitor:
   - if it has never been checked, schedule its first check with jitter;
   - if `lastCheckedAt + interval` is in the future, schedule at that approximate slot;
   - if it is overdue, schedule one near-term check with staggered jitter and then align subsequent slots; do not replay every missed interval.
5. Start accepting scheduled work only after the registry is built.

#### Activation and deactivation

- Activating a Monitor (`isActive: false → true`) persists the configuration change, bumps `updatedAt`, and registers a fresh staggered slot.
- Deactivating a Monitor persists `isActive: false`, bumps `updatedAt`, cancels future slots, and aborts any in-flight check.
- An administratively aborted in-flight check is discarded rather than recorded as a target failure. It did not produce a fair measurement of the target.
- The stored `currentStatus` is not rewritten merely because the Monitor was paused. The UI derives **Paused** from `isActive: false`. This preserves the last known health state if the Monitor is later reactivated, while making clear that no checks are currently running.

#### Configuration update

The scheduler and any in-flight execution react according to what changed:

| Changed fields | Required engine action |
|----------------|------------------------|
| `name` only | Update the in-memory label if retained; do not abort an in-flight check and do not need to recalculate the next slot |
| `interval` only | Let an in-flight check finish under its original snapshot; recompute subsequent slots using the new interval |
| `url`, `method`, `timeout`, or `expectedStatus` | Abort and discard the in-flight check for that Monitor, cancel the old schedule, and register a new schedule from the updated configuration |
| `isActive: true → false` | Abort/discard in-flight work and cancel future slots |
| Any hard deletion | Abort/discard in-flight work and remove the registry entry before or alongside the database deletion transaction |

Each execution captures an execution snapshot containing the configuration used for that attempt. Results from an older snapshot must not be applied after a relevant configuration change.

#### Health-check execution

1. The scheduler enqueues a due job containing the Monitor ID, execution snapshot, and intended slot time.
2. The executor checks the per-monitor in-flight guard and global concurrency limit.
3. The safe HTTP client starts monotonic timing before DNS/connection work.
4. The destination is validated at execution time and connected through a pinned, validated address (§7).
5. The client sends the Monitor’s configured method with no body and no caller-supplied headers in MVP.
6. Redirects, if followed, are treated as new execution hops and fully revalidated.
7. The client observes the final status, elapsed time, redirect count, bounded response-byte count, and sanitized final URL where applicable.
8. The classifier maps the result to a PingLog outcome (§4.6).
9. The persistence writer inserts the PingLog before updating cached Monitor state (§8).
10. The failure/recovery policy derives the next `currentStatus` and `consecutiveFailures`.
11. The result is broadcast only after persistence succeeds.
12. The scheduler advances to the next fixed-rate slot, coalescing missed slots if execution or queueing fell behind.

### 2.4 Current-status model

`PingLog.status` and `Monitor.currentStatus` answer different questions:

- `PingLog.status` says what happened on one check.
- `Monitor.currentStatus` says what PulseWatch currently believes, after applying the failure threshold.

| Stored `currentStatus` | Meaning |
|------------------------|---------|
| `unknown` | No check has completed yet, or the Monitor has failures but has not reached the down threshold and has never been proven `up`. |
| `up` | The latest completed policy evaluation is healthy: either the most recent check succeeded, or recent failures remain below the threshold after a prior success. |
| `down` | The configured consecutive-failure threshold has been reached and no successful recovery check has occurred since. |

A paused Monitor may retain any stored value. The API may expose `isActive`, and the UI derives the display state **Paused** when `isActive` is false.

### 2.5 Registry reconciliation

In-memory scheduler state is disposable. MongoDB is the durable record of Monitor configuration.

A reconciliation function should periodically—and after startup or administration errors—compare:

- active Monitor IDs and relevant configuration versions in MongoDB;
- registry entries in memory.

It should register missing active monitors, remove entries for inactive or deleted monitors, and replace entries whose target configuration changed. Reconciliation must be idempotent: running it twice must not create two schedulers for one Monitor.

---

## 3. Scheduling and execution

### 3.1 Scheduling constraints

Activity 2 fixes these Monitor constraints:

- `interval`: integer seconds from **10 to 86,400**.
- `timeout`: integer milliseconds from **100 to 300,000**.
- Cross-field rule: `timeout < interval × 1000`.

The final rule is essential. It provides a full interval budget after a worst-case check and prevents an ordinary check from still running when the next slot arrives. The executor nevertheless keeps a per-monitor in-flight guard because queueing, clock adjustments, administrative delays, and bounded persistence retries can consume time outside the HTTP deadline.

### 3.2 Candidate approaches

| Approach | How scheduling works | Accuracy and drift | Missed executions and crashes | Multiple instances | Operational burden | Assessment |
|----------|----------------------|--------------------|-------------------------------|--------------------|--------------------|------------|
| `node-cron` | Cron expressions create time-based tasks | Good for wall-clock schedules such as “every 15 minutes,” but per-monitor relative intervals do not map naturally to cron. Second-level cron tasks for tens/hundreds of monitors add complexity. | In-memory unless paired with persistence. A crash loses pending executions; restart needs reconstruction. | Every instance would run the same cron tasks unless external leadership is added. | Low initially | Poor primary fit for arbitrary 10-second-to-1-day per-monitor intervals. Useful only for fixed operational jobs such as orphan sweeps. |
| Naive `setInterval` per Monitor | One repeating timer per Monitor invokes an async callback | Fixed-rate in intent, but callback overlap, event-loop delay, timer leaks, and bunching after stalls are easy to mishandle. | In-memory; process crash loses all timers. Missed ticks during a stall can bunch. | Duplicates checks and PingLogs across instances. | Very low | Too fragile as the sole design, although its fixed-rate intent is appropriate. |
| Per-monitor `setTimeout` chain with fixed slots (**recommended MVP**) | Scheduler stores `nextSlotAt`; a timer fires at the slot; after completion or coalescing, it advances by `interval` until the next future slot | Good scheduling accuracy without replaying missed slots. Initial and recovery jitter prevents thundering herds. | In-memory; crash loses pending slots, but MongoDB permits reconstruction. Missed periods are visible as gaps, not fabricated checks. | Still single-writer only; requires the D6 scale-out plan before horizontal deployment. | Low; no new infrastructure | Best MVP fit. Replaceable later behind a scheduler interface. |
| BullMQ with Redis | Repeatable or delayed jobs are persisted in Redis and consumed by workers | Delayed jobs support per-monitor schedules well. Repeatable-job lifecycle and job-ID design require care when intervals change. | Jobs survive worker crashes; visibility timeouts and retries need explicit policy. Duplicate execution remains possible unless job IDs/idempotency are designed. | Natural multi-instance fit when Redis and worker deployment are operated correctly. | Medium/high: Redis hosting, backup, monitoring, job cleanup, dead-letter handling | Best evolution path when durability, horizontal scale, or independent workers become requirements. Not justified as an MVP prerequisite. |
| Dedicated worker processes | A scheduler process sends work to child processes or worker threads | Accuracy depends on the scheduler feeding them; isolation improves fault containment but not schedule semantics by itself. | Parent can restart a crashed worker. In-flight work may be lost unless jobs are persisted. | Does not by itself solve duplicate scheduling across application instances. | Medium: IPC, process supervision, per-worker connection pools, shutdown coordination | Useful later for isolation or CPU-heavy work. Health checks are predominantly I/O-bound, so worker processes are not the first scaling step. |

### 3.3 Dimension-by-dimension evaluation

#### Monitoring intervals and accuracy

- Per-monitor intervals are durations, not wall-clock cron times.
- A fixed-rate slot model keeps the intended period stable across variable response times.
- Scheduling after completion (`completion + interval`) would make the effective period `interval + responseTime` and accumulate drift. The scheduler should instead advance from the previous intended slot.
- Small initial jitter is desirable; repeated large jitter on every slot would unnecessarily reduce accuracy.
- Node timers are subject to event-loop delay. PulseWatch should measure and log scheduling lateness rather than claim hard real-time behavior.

#### Missed executions

A missed slot can result from process suspension, event-loop stalls, deployment, executor saturation, or a crash. Recommended behavior:

1. Do not execute a burst of catch-up checks.
2. Execute at most one current check when the scheduler resumes.
3. Advance the slot by whole intervals until it is in the future.
4. Increment a `scheduler.missed_slots` metric and log the Monitor ID and approximate missed count.
5. Do not synthesize PingLogs for checks that never ran. Uptime calculations must acknowledge missing records (§8.5).

#### Concurrent execution

Scheduling and execution are separate concerns:

- The scheduler decides when work is due.
- The executor decides when due work may actually run.
- A due check may wait briefly for a global concurrency slot.
- If a Monitor already has a queued or running check, additional due ticks for that Monitor are coalesced rather than queued without bound.
- If the bounded queue is saturated or aqueued check is too stale to represent its slot, the executor drops/coalesces it and records a metric. It must not accumulate unbounded work.

#### Multiple application instances

Any in-memory scheduler—`node-cron`, `setInterval`, or the recommended timer chain—will duplicate work if more than one application instance loads the same active Monitors.

Duplicate executions are dangerous because they:

- call target endpoints more often than configured;
- create extra PingLogs;
- distort uptime denominators;
- race Monitor cache updates;
- duplicate Socket.IO broadcasts;
- can increment `consecutiveFailures` more than once for one scheduled slot.

Until D6 is resolved and implemented, production deployment must run **exactly one scheduler**. Running multiple stateless API instances is permissible only if scheduling is disabled on all but one or leadership is implemented.

#### Worker crashes

With the MVP in-process executor:

- a crash loses in-flight HTTP attempts because no PingLog was completed;
- timers are reconstructed from MongoDB on restart;
- checks missed during downtime remain gaps;
- no duplicate result is fabricated.

With a future queue:

- persisted jobs can be retried or reassigned;
- the stable check identifier (§6.4) prevents two workers from both persisting results for the same scheduled slot;
- retry policy must distinguish “job crashed before execution” from “HTTP outcome was a failure.” A completed HTTP failure is a result, not a job exception to retry indefinitely.

#### Graceful shutdown

Shutdown should proceed in this order:

1. Mark the service as shutting down and reject new Monitor write requests or return a controlled error.
2. Stop the HTTP listener from accepting new connections.
3. Cancel future scheduler slots.
4. Either allow in-flight checks a short grace period to finish and persist, or abort them after that period and discard their results.
5. Close Socket.IO/HTTP resources.
6. Close the MongoDB pool.
7. Exit.

An administratively aborted check must not be recorded as a target timeout/failure merely because PulseWatch is shutting down. Activity 1’s deployment checklist already requires graceful closure of HTTP, MongoDB, and timers; the backend implementation must preserve that order.

### 3.4 Recommended MVP scheduling design

Use a **single-process Scheduler Registry** with these properties:

- One registry entry per Monitor ID.
- Each entry stores the next intended slot, current execution snapshot/configuration version, timer handle, and in-flight/queued state.
- Timers are self-rescheduling `setTimeout` values computed from absolute slot times.
- At boot, active Monitors are loaded through the Activity 2 partial `isActive` index.
- Initial slots are staggered. A practical default is a random offset between zero and `min(interval, 60 seconds)` for newly registered monitors, with deterministic spreading if the active set is large.
- After a check, advance by `interval` from the intended slot, not from completion time.
- If the next slot is already past, advance by whole intervals until it is future-dated and count the coalesced slots.
- Registration and rescheduling are idempotent by Monitor ID.
- Updates and deletions cancel or replace the existing entry atomically from the registry’s perspective.
- A periodic reconciler repairs divergence between MongoDB and the registry.

This is not “just `setInterval`”: it adds absolute slot calculation, lifecycle replacement, missed-slot coalescing, executor backpressure, administrative abort semantics, and reconstruction from durable configuration.

### 3.5 Evolution beyond MVP

Move to BullMQ/Redis or an equivalent durable queue when any of these become true:

- more than one backend instance must run the scheduler;
- API and monitoring workers need independent scaling;
- check execution must survive processence deployment without gaps becoming operationally unacceptable;
- job visibility, delayed execution, rate limiting, or dead-letter handling becomes a product requirement;
- active monitor volume makes in-process scheduling or executor capacity difficult to operate.

Dedicated worker processes may be added in front of a queue for fault isolation, but a worker process alone does not solve scheduling durability or multi-instance ownership. The queue/leader decision comes first.

---

## 4. HTTP health-check engine

### 4.1 Execution pipeline

Each check should proceed through these stages:

1. **Snapshot configuration.** Capture URL, method, timeout, expected status, and configuration timestamp/version from the execution job.
2. **Revalidate the stored target.** Parse the stored URL afresh; do not assume database content is safe merely because creation-time validation passed.
3. **Resolve and authorize addresses.** Resolve all A/AAAA records for a hostname, classify every returned IP, and reject the attempt if any address is forbidden (§7).
4. **Start the deadline.** Start monotonic elapsed timing and one overall abort deadline covering remaining DNS/connect/TLS/request/response work. Queue wait is excluded from `responseTime`.
5. **Connect to a pinned approved address.** Preserve the original hostname for the `Host` header and TLS SNI/certificate verification.
6. **Send the request.** Use the configured method, no body, and only engine-controlled headers (§4.2, §7.6).
7. **Handle redirects hop by hop.** Revalidate every `Location` destination before following it (§4.4).
8. **Evaluate the final response.** Compare the final HTTP status with `expectedStatus` exactly.
9. **Bound body handling.** Discard the body up to a server-configured cap; do not persist it (§4.5).
10. **Classify and timestamp.** Produce `status`, `statusCode`, `responseTime`, `errorType`, sanitized `errorMessage`, bounded metadata, and UTC `checkedAt`.
11. **Persist before announcing.** Insert the PingLog and update Monitor cache before Socket.IO broadcast (§8).

### 4.2 Supported methods and request shape

Activity 2’s schema enum is `GET`, `HEAD`, `POST`, `PUT`, `PATCH`, and `DELETE`, but D5 remains unresolved. The engine design is:

| Method | MVP execution expectation | Safety/semantic notes |
|--------|---------------------------|------------------------|
| `GET` | Supported; default | May still cause target load or logging side effects, but it is the conventional health-check method. Body is discarded up to the cap. |
| `HEAD` | Supported | Useful when a body download is undesirable. Some servers implement HEAD differently from GET; that is a target-behavior difference the user explicitly chooses. |
| `POST` | Conditional on D5 | No schema field exists for a request body or content type. Sending an empty POST can create resources or trigger actions on some APIs. Do not enable casually. |
| `PUT` / `PATCH` / `DELETE` | Conditional on D5 | Mutating methods can alter target state even with an empty body. Require an explicit product decision and prominent UI warning if ever enabled. |
| `OPTIONS`, `TRACE`, `CONNECT`, others | Not supported | Not in the Activity 2 enum. `TRACE` and `CONNECT` are especially inappropriate for a health-check engine. |

MVP request invariants regardless of method:

- no request body;
- no cookies;
- no `Authorization` header;
- no caller-supplied custom headers;
- no credentials from the URL;
- engine-controlled `User-Agent` identifying PulseWatch;
- `Accept: */*` or an equivalent benign value;
- redirects never cause credentials or cookies to be forwarded, because none are sent initially.

If future monitors need authenticated target requests, that requires a separate secrets design. It must not be approximated by storing header values in the Monitor document under this schema.

### 4.3 Timeout and response-time measurement

#### One overall deadline

`Monitor.timeout` is a single budget for the active execution attempt, including as much DNS, connection, TLS, request-send, redirect, and response-processing work as the client can associate with that attempt.

Implementation requirements:

- Use a monotonic clock for duration; wall-clock changes must not make a check appear instantaneous or negative.
- Use an abort signal/deadline that actually terminates socket activity; merely ignoring a late promise is insufficient.
- DNS operations that cannot be aborted internally must be raced against the deadline and their sockets/connections must never be opened after expiry. Any unavoidable resolver work must not extend `responseTime` beyond the recorded timeout outcome.
- Redirect hops consume the same deadline; each hop does not receive a fresh full timeout.
- Persistence time is not part of `responseTime`.
- Queue wait before execution is not part of `responseTime`.

#### Measurement points

- Start: immediately before safe resolution/connection execution begins, after the executor grants a concurrency slot.
- End: when the final outcome is known—final response evaluation completes within the body cap, a terminal transport/TLS/DNS error occurs, an invalid response is detected, the body cap aborts consumption, or the deadline expires.
- Store elapsed milliseconds as integer `responseTime` on every PingLog.
- For a timeout, record the measured elapsed time, which should be approximately the configured timeout subject to scheduler tolerance. Do not fabricate a response body or status code.
- Set `checkedAt` from the UTC wall clock when the outcome is known.

### 4.4 Redirect handling

Recommended MVP policy:

- Follow redirects for `GET` and `HEAD` up to **5 hops**.
- For other methods, do not automatically perform method-changing redirect behavior until D5 and method semantics are resolved.
- Treat every `Location` as a new target:
  - parse it as a URL;
  - enforce http/https only;
  - reject credentials and forbidden hosts/IPs;
  - resolve and pin its addresses;
  - preserve TLS hostname verification for the new host.
- Count followed redirects in `metadata.redirectCount`.
- Record the sanitized final URL in `metadata.finalUrl` according to Activity 2’s restrictions.
- Exceeding the redirect limit routes through an error interval; the target may receive a 405 response, but that does not mean the target is “down” in the same sense as a 500. 405 is a **method-not-allowed outcome**: the server answered, but not with the expected status. It is still a failed check against `expectedStatus`, but operators should distinguish it from a 500 when interpreting incidents.

### 4.5 Response evaluation and body handling

- The final HTTP status must equal `expectedStatus` exactly for `success`.
- Interim `1xx` responses are protocol intermediates, not a final health result.
- A final `2xx`, `3xx`, `4xx`, or `5xx` status is compared exactly; range matching is not in the schema.
- The engine does not evaluate JSON bodies, response text, or content correctness.
- Read and discard the body only up to a server-configured cap, with a suggested MVP starting point of **1 MiB**. The cap is not a per-Monitor field in Activity 2, so it should be server configuration if adopted.
- If the cap is reached before the body ends, stop consuming and destroy/close the response stream; classify by the already-received final status. Record the bounded byte count only if it can be captured without retaining content.
- If a stream error occurs before the cap and before a usable final evaluation, classify it as a network/protocol failure according to §4.6.
- Never store response bodies, cookies, or sensitive headers in PingLogs or logs.
- Disable or tightly limit connection reuse for check traffic. Distinct targets and changing DNS results make aggressive keep-alive pooling a poor default. If an HTTP agent pool is used, its size must be bounded and integrated with the executor’s global in-flight cap.

### 4.6 Per-check classification

Activity 2 defines PingLog `status` as `success` or `failure`, with `errorType` required on failure. Use this mapping:

| Outcome | PingLog `status` | `statusCode` | `errorType` | Meaning |
|---------|------------------|--------------|-------------|---------|
| Final status equals `expectedStatus` | `success` | Final status | `null` | Endpoint returned the expected HTTP result. |
| Final HTTP response received but status differs | `failure` | Final status | `status_mismatch` | HTTP-level failure: reachable endpoint, unexpected result. Example: expected 200, received 503. |
| Overall deadline expires before a usable final outcome | `failure` | Received status if final headers were obtained; otherwise `null` | `timeout` | Slow connect, TLS, request, redirect chain, or body consumption within the bounded evaluation. |
| DNS name cannot be resolved or no usable address records exist | `failure` | `null` | `dns_failure` | Name-selection/resolution failure before connection. |
| Execution-time policy rejects the resolved/literal destination | `failure` | `null` | `other` | SSRF policy prevented any outbound connection. Message remains generic (§7.8). |
| TCP connection refused/reset/unreachable or socket closes before a valid response | `failure` | `null` unless a complete final status was already obtained | `connection_error` | Network-level failure after address selection. |
| TLS handshake or certificate validation fails | `failure` | `null` | `tls_error` | Secure connection could not be established trustworthily. Never downgrade to HTTP. |
| Malformed HTTP response, unsupported response behavior, or redirect limit exceeded | `failure` | Last received complete HTTP status if available; otherwise `null` | `invalid_response` | A protocol-level failure rather than a clean application status. |
| Redirect chain exceeds 5 hops | `failure` | Last 3xx status, if available | `invalid_response` | Redirect loop or excessive redirection. |
| Unexpected client/runtime error | `failure` | `null` unless a complete final status was already obtained | `other` | Catch-all for failures that cannot be mapped confidently above. |

### 4.7 UP, DOWN, and UNKNOWN classification

Per-check outcomes do not directly equal current status:

- A `success` PingLog proves the endpoint was `up` for that attempt and, under the recommended policy, immediately sets cached `currentStatus` to `up` and resets `consecutiveFailures`.
- A `failure` PingLog increments `consecutiveFailures`. Cached status becomes `down` only when the failure threshold is reached.
- Before any completed check, cached status remains `unknown`.
- If a never-proven Monitor accumulates failures below threshold, it remains `unknown`, even though its recent PingLogs are failures.
- If a previously `up` Monitor accumulates failures below threshold, it remains `up` in cached status while `last*` fields show the latest failure. The UI/API should expose latest-check fields alongside `currentStatus` so this is not misleading.
- If `isActive` is false, no new PingLogs are produced and the UI displays **Paused**, regardless of the retained cached value.

### 4.8 HTTP failures versus network-level failures

| Class | Evidence | Typical `errorType` | Operational interpretation |
|-------|----------|---------------------|----------------------------|
| HTTP/application-level | Complete HTTP response status received | `status_mismatch` | Target or an upstream proxy answered HTTP; inspect status code and target application. |
| DNS-level | No usable address resolution | `dns_failure` | Host may not exist, DNS may be broken, or records may have changed. |
| Transport-level | TCP/TLS/socket failure before usable HTTP response | `connection_error`, `tls_error` | Network path, listener, or TLS configuration problem. |
| Timing-level | Deadline expires | `timeout` | Target or network path is too slow for the configured budget. |
| Protocol-level | Malformed response or redirect abuse | `invalid_response` | Non-HTTP service, broken proxy, redirect loop, or server misconfiguration. |
| PulseWatch-policy-level | Execution-time SSRF rejection | `other` with generic policy message | PulseWatch refused to contact the destination. This is not evidence about a public endpoint. |

---

## 5. Failure detection and recovery

### 5.1 Design principles

1. **Record every completed check.** Thresholds affect cached current status, not the existence of PingLog evidence.
2. **Do not flip state on one transient failure** when the Monitor was previously healthy.
3. **Recover promptly on a genuine success** so dashboards do not remain stale after the endpoint returns.
4. **Keep policy server-side for MVP.** Activity 2 has no per-Monitor threshold fields; adding them is a schema/product decision.
5. **Separate measurement from notification.** MVP has no alerting subsystem. Thresholds determine dashboard state; future notifications can subscribe to transitions without changing PingLog semantics.

### 5.2 Recommended MVP policy

Working policy constants:

- **Failure threshold `N = 3` consecutive failed checks** before cached status becomes `down`.
- **Recovery threshold `M = 1` successful check** before cached status returns to `up`.

| Current cached status | Latest check | `consecutiveFailures` after check | Next cached status |
|-----------------------|--------------|-----------------------------------|--------------------|
| `unknown` | success | 0 | `up` |
| `unknown` | failure, count < 3 | incremented | `unknown` |
| `unknown` | failure, count ≥ 3 | incremented | `down` |
| `up` | success | 0 | `up` |
| `up` | failure, count < 3 | incremented | `up` |
| `up` | failure, count ≥ 3 | incremented | `down` |
| `down` | success | 0 | `up` |
| `down` | failure | incremented | `down` |

Implementation notes:

- Increment on every failure, including `status_mismatch`, DNS, TLS, connection, timeout, protocol, and policy-rejected outcomes.
- Reset to zero on every success.
- A transition event should be generated only when `currentStatus` actually changes.
- `lastStatusCode`, `lastResponseTime`, `lastErrorMessage`, and `lastCheckedAt` always reflect the latest completed persisted check, even when cached status remains `up` below threshold.
- Activity 2’s cache update is recency-guarded. The policy calculation must use the same snapshot/order discipline so a stale completion cannot overwrite a newer state (§8).

### 5.3 Trade-offs and limitations

- At a 10-second interval, three failures take roughly 20–30 seconds to declare `down`, depending on slot alignment and check duration.
- At a 1-hour interval, three consecutive failures could leave a Monitor classified `up` for approximately two additional intervals after the first failure. Count-based thresholds therefore have very different time meanings across intervals.
- A single success immediately recovers a `down` Monitor. This is responsive but can flap if the endpoint alternates `fail, fail, fail, success`.
- The Activity 2 schema stores `consecutiveFailures` but not `consecutiveSuccesses`. A multi-success recovery policy cannot be updated atomically from cache fields alone without either a schema addition or deriving the count from recent PingLogs during the update. That is why `M = 1` is the MVP recommendation.

### 5.4 Flapping endpoints

A flapping endpoint is one whose outcomes alternate often enough to repeatedly cross state boundaries.

MVP behavior:

- PingLogs preserve all transitions in evidence.
- Incident history is derived from consecutive failure runs, as Activity 1 specifies.
- Below-threshold failures do not create a `down` cached state.
- A success after a `down` state creates a recovery transition.

Future improvements, in order of value:

1. Make failure and recovery thresholds configurable per Monitor after a schema decision.
2. Add a time-based down condition, such as “N consecutive failures **or** failures spanning at least X minutes,” to address long-interval monitors.
3. Add `consecutiveSuccesses` to support recovery threshold `M > 1` atomically.
4. Add incident grouping/cooldown before notifications exist; alert suppression must not rewrite PingLog truth.
5. Track flap rate and surface it in the UI rather than hiding it.
6. Consider corroboration from a second probe location before paging, once multi-location probing exists.

### 5.5 Temporary network problems and false positives

Temporary failures include packet loss, resolver hiccups, TLS session failures, target overload, and PulseWatch egress problems.

False-positive controls for MVP:

- three consecutive failures before `down`;
- no state change from a single failure when previously `up`;
- failure classification retained per PingLog for diagnosis;
- structured metrics grouped by `errorType`, making a resolver or egress incident visible as a spike in one category;
- no in-check automatic retry that hides a transient outcome or inflates target load;
- consecutive scheduled checks act as natural re-observation points.

Important limitation: if PulseWatch itself loses DNS or egress connectivity, many unrelated Monitors can fail together and eventually cross the threshold. MVP should detect and label this operationally through logs/metrics and service health, but it should not silently suppress state transitions unless a specific correlated-outage policy is designed. Future work may add an egress-probe guard that marks results “PulseWatch network impaired” without claiming every target is down.

### 5.6 Recovery and backoff

Recommended MVP recovery behavior:

- One successful check sets `up` and resets `consecutiveFailures`.
- No exponential backoff is applied while a Monitor is `down`; checks continue at the configured interval so recovery is detected predictably and history remains evenly sampled.
- No catch-up burst occurs after downtime.

Future optional backoff must be explicit because skipping checks creates missing-record gaps and changes uptime interpretation. If adopted, the scheduler’s effective interval, maximum backoff, and recovery probe policy must be documented and visible in metrics/logs. Backoff should not be introduced merely as an accidental consequence of queue saturation.

---

## 6. Concurrency, scalability, idempotency, D6, and D8

### 6.1 Executor model

The executor is separate from the scheduler:

```text
due slot → bounded queue → concurrency slot → safe HTTP check → persist → release
```

Controls:

| Control | Recommended behavior |
|---------|----------------------|
| Per-Monitor single-flight | At most one queued or running check per Monitor. Additional due ticks for the same Monitor are coalesced. This complements `timeout < interval`. |
| Global in-flight cap | Configurable server-side cap. A starting point of 50 simultaneous HTTP executions is reasonable for MVP sizing, then tune from measured latency, socket use, CPU, and target behavior. It is an operational configuration value, not a Monitor field. |
| Bounded queue | Queue length is finite and derived from the cap/configuration. The scheduler never buffers unbounded due work. |
| Stale-work policy | If a queued check has waited beyond a small operational bound—proposed starting point: the lesser of 30 seconds or half the Monitor interval—it may be dropped/coalesced and counted. Dropping is preferable to executing a stale check late and pretending it represented its original slot. |
| Backpressure | Executor saturation causes due ticks to be coalesced/dropped with metrics, not unlimited timer accumulation. The scheduler also advances slots past missed intervals. |
| Administrative priority | Configuration updates, pauses, and deletes cancel pending work for affected Monitors; they should not wait behind ordinary queued checks. |

### 6.2 Resource consumption

Principal resources are outbound sockets, resolver requests, TLS handshakes, timers, memory for bounded response streaming, and MongoDB writes.

Capacity intuition uses Little’s Law:

```text
average concurrent checks ≈ monitors × average check duration ÷ interval
```

Examples:

- 100 Monitors, 60-second interval, 1-second average check: ~1.7 average concurrent checks.
- 100 Monitors, 10-second interval, 10-second worst-case checks: up to 100 concurrent checks.
- 1,000 Monitors, 60-second interval, 2-second average check: ~33 average concurrent checks, with bursts above average if slots align.

Staggering and caps matter more at restart and at coincident slot boundaries than at steady-state averages.

Resource safeguards:

- one overall deadline per check;
- bounded global concurrency and queue;
- bounded redirects and response-body consumption;
- no retained response bodies;
- close/destroy timed-out or capped streams;
- limit HTTP agent sockets and avoid unbounded keep-alive pools;
- monitor event-loop delay, open sockets/file descriptors, queue depth, and dropped/coalesced ticks.

### 6.3 MongoDB write pressure

Each completed check normally causes:

1. one `pinglogs` insert;
2. one conditional `monitors` cache update.

Activity 2 growth math applies directly:

- 100 Monitors at 60 seconds: ~144,000 PingLogs/day.
- 100 Monitors at 10 seconds: ~864,000 PingLogs/day.
- 1,000 Monitors at 60 seconds: ~1.44 million PingLogs/day.

Individual inserts are the MVP recommendation because they preserve ordering, immediate durability, cache-update semantics, and broadcast-after-persistence behavior. Micro-batching can be considered later only if Atlas metrics show insert pressure and if the design explicitly accepts delayed durability/broadcast and crash-loss windows.

Burst control:

- stagger initial and recovery slots;
- cap concurrent executions;
- rely on the TTL index as the long-term storage ceiling;
- size Atlas using the minimum interval, not only average intervals;
- avoid secondary indexes on `pinglogs` beyond Activity 2’s P1/P2 launch set without profiler evidence.

### 6.4 Duplicate scheduled checks and stable check identifiers

Duplicate sources include:

- two application instances running schedulers;
- a scheduler registry bug registering one Monitor twice;
- a worker retry after an ambiguous database write;
- a queue redelivering a job;
- an operator running a second scheduler-enabled process during deployment.

MVP protections:

- registry keyed by Monitor ID;
- register/replace operations are idempotent;
- per-Monitor single-flight in one process;
- single-instance deployment constraint;
- client-generated PingLog `_id` created once per attempt and reused across bounded persistence retries (§8.2).

#### D6 — future stable identifier

For multi-instance or queue-based execution, Activity 2 §6.5 requires an idempotency design. A random UUID generated independently by each possible executor is **not** sufficient when two schedulers can create the same scheduled tick.

Recommended future design:

- Derive a stable `checkId` deterministically from:
  - Monitor ID;
  - scheduled slot start in a canonical UTC representation;
  - optionally a configuration version if the same slot can legitimately execute under two configurations.
- Store `checkId` on the PingLog.
- Add a unique sparse index on `checkId` when the field is introduced.
- A duplicate insert caused by redelivery or another instance is treated as already recorded, not as a new health outcome.
- The Monitor cache update remains recency-guarded, so a duplicate/late completion cannot overwrite newer state.
- A queue job ID may carry the same stable value, but the database unique constraint is the final protection.

This requires an Activity 2 schema migration. It should be adopted **before** enabling multiple scheduler instances, not after duplicate history has accumulated.

### 6.5 Multiple Node.js instances

Three deployment shapes must not be confused:

| Shape | Scheduler safety |
|-------|------------------|
| One backend process total | Safe under MVP assumptions. |
| Multiple API processes, scheduler enabled on exactly one | Potentially safe if the single scheduler role is guaranteed by deployment/control-plane mechanisms and failover does not create overlap. Manual discipline alone is fragile. |
| Multiple processes each running the scheduler | Unsafe until leader election, a durable queue with stable job IDs, or database-backed work claiming/idempotency is implemented. |

A queue does not automatically make execution idempotent. BullMQ job IDs, worker acknowledgements, retries, and the stable `checkId`/unique index must be designed together.

### 6.6 Worker crashes and durable execution

In-process MVP:

- Process crash loses timers and in-flight attempts.
- On restart, the scheduler reconstructs from MongoDB.
- Missed intervals remain gaps.
- No PingLog is fabricated for an attempt that never completed.

Future queue-based execution:

- Persisted delayed/repeatable jobs survive worker crashes.
- A worker can disappear after HTTP completion but before acknowledgement/persistence; retry with the stable `checkId` and PingLog `_id` prevents duplicate evidence.
- A completed HTTP failure should be persisted as an outcome, not retried as a job exception indefinitely.
- Infrastructure failures before HTTP execution may be retried by the queue under a bounded policy.

### 6.7 D8 — Atlas tier and capabilities

D8 remains unresolved: no Atlas tier, region, connection allowance, storage/IOPS class, backup capability, or feature set has been selected in the repository.

Engine consequences:

- **Connection budget:** `application instances × Mongoose pool maxPoolSize` must remain below the tier’s connection limit. Activity 2 proposes a starting pool of 20 per process; horizontal scaling multiplies it.
- **Write throughput:** expected PingLog insert/cache-update rate must be sized from the minimum interval and burst behavior, not average monitor count alone.
- **Replica-set features:** majority write concern and multi-document transactions for hard-delete cascade depend on the selected cluster topology. Do not design a feature that assumes a tier capability until provisioning confirms it.
- **Retention:** TTL indexes are core to the design and must be verified on the chosen tier.
- **Backup/recovery:** confirm scheduled backups and point-in-time recovery availability and test a restore; do not assume a free/shared tier offers production-grade recovery.
- **Index working set:** at tens of millions of retained PingLogs, tier memory/IOPS and index cache behavior become material. Activity 2’s time-series and deferred-index escalation path applies only on evidence.
- **Region/latency:** choose a region close to the backend egress. Mongo latency adds to persistence time, although it is excluded from HTTP `responseTime`.

Recommended D8 exit criteria before production provisioning:

1. Estimate retained PingLogs using minimum interval and expected Monitor count.
2. Confirm connection limit against planned instances × pool size.
3. Confirm replica-set/write-concern/transaction support needed by the chosen D3 semantics.
4. Confirm TTL index, `$jsonSchema` validation, storage autoscaling, backup, and PITR needs on the selected tier.
5. Load-test insert/query behavior at a representative burst rate in staging.

---

## 7. Security assessment: SSRF and safe request execution

### 7.1 Threat model

Assets requiring protection:

- cloud instance metadata services;
- loopback and private network services;
- internal administration interfaces;
- MongoDB Atlas and other backend infrastructure;
- PulseWatch host credentials and environment;
- target systems that could be disrupted by unwanted requests;
- integrity and confidentiality of stored monitoring metadata.

Adversaries include:

- an unauthenticated caller if D1 leaves APIs exposed;
- an authenticated low-privilege user creating monitors against unauthorized internal targets;
- a malicious or compromised public hostname whose DNS records change;
- a public endpoint that redirects check traffic inward;
- a target that returns extremely slow or large responses;
- an attacker using PulseWatch as a public port scanner or traffic generator.

Security objective: **PulseWatch may contact only explicitly approved public HTTP(S) destinations, only with fixed safe request properties, only at the configured rate, and never as a general-purpose proxy.**

### 7.2 Safe validation and execution architecture

Use one shared target-validation policy for:

- Monitor creation;
- Monitor update;
- every health-check execution;
- every redirect hop.

Creation-time validation is not a substitute for execution-time validation because DNS answers change and stored data may be manually modified.

Required execution architecture:

1. Parse the stored URL with a standards-compliant URL parser.
2. Reject non-http(s), credential-embedded, malformed, overlong, or ambiguous URLs.
3. Classify literal IPs directly.
4. For hostnames, resolve **all** A and AAAA records.
5. Reject the destination if **any** resolved address is forbidden; do not merely filter the list and connect to a public subset. Mixed public/private answers are a strong rebinding/misconfiguration signal.
6. Connect only to validated addresses through a custom lookup/connection path. The operating system resolver must not perform a second, unvalidated lookup for the connection.
7. Preserve original hostname semantics:
   - HTTP `Host` uses the original host and explicit non-default port;
   - TLS SNI uses the original hostname;
   - certificate verification uses the original hostname or literal IP as appropriate.
8. Try only validated addresses if multiple public candidates exist.
9. Revalidate every redirect independently.
10. Ignore ambient proxy environment variables for monitor traffic. Proxy configuration must not silently bypass destination policy.
11. Enforce TLS verification. No `rejectUnauthorized: false`, plaintext downgrade after TLS failure, or custom trust-all certificate behavior.
12. Apply deployment-level egress restrictions as defense in depth where the hosting platform supports them.

In Node.js, the implementation will need an HTTP client/agent integration that supports custom validated-address lookup, SNI, redirects, deadlines, and bounded streaming. A generic high-level request call using default DNS resolution is not sufficient unless its connector is explicitly constrained to the validated addresses. The exact client library remains an implementation choice, but these properties are mandatory.

### 7.3 URL and host validation rules

Validate at the application layer before storage and again before execution:

| Rule | Requirement | Rationale |
|------|-------------|-----------|
| Scheme | Allow only lowercase-normalized `http` and `https` | Prevents `file`, `ftp`, `gopher`, `dict`, WebSocket, and other protocol abuse. |
| Absolute URL | Require scheme and host | Relative references are valid only as redirect `Location` values after resolution against the current hop. |
| Length | Reject URLs over 2,048 characters, consistent with Activity 2 | Bounds parser/log/storage abuse. |
| Userinfo | Reject any username or password | Prevents credential confusion and leaks through logs/metadata. |
| Fragment | Drop during normalization; never send | Fragments are client-side and unnecessary for stored monitors. |
| Whitespace/control characters | Reject, rather than trimming into a different destination | Prevents parser differentials. |
| Backslashes | Reject in stored URLs | Avoids ambiguous host/path parsing across parsers. |
| Host presence | Require a valid hostname or IP literal | Prevents scheme-relative or authority-confused destinations. |
| DNS label syntax | Use IDNA/punycode handling; validate label and total lengths | Prevents malformed or oversized resolver inputs. |
| Trailing dot | Reject or normalize consistently before validation and duplicate detection | Avoids bypasses or duplicate identities for the same host. Preferred MVP: reject non-canonical trailing-dot hostnames in stored Monitor URLs. |
| Alternate IPv4 encodings | Reject integer, octal, hexadecimal, shortened, or otherwise non-canonical IPv4 host forms | Prevents `2130706433` and similar encodings from bypassing literal-IP checks. |
| IPv6 literals | Require canonical bracketed form in URLs; reject zone identifiers such as `%25eth0` | Zone IDs identify local interfaces and are internal-only. |
| Port | Parse as an integer 1–65535; remove scheme-default ports during normalization | Explicit ports are legitimate for public APIs, but private-destination blocking and abuse controls still apply. |
| Query string | Preserve path/query required by the endpoint, but never store copies in logs beyond sanitized operational metadata | Query strings may contain secrets; Activity 2 already requires sanitized `finalUrl`. |

Hostnames such as `localhost` and names ending in `.localhost` must be rejected by policy even before DNS resolution.

### 7.4 IP destination policy

Default production policy: **only globally routable public unicast destinations are allowed**. Use the IANA special-purpose registries as the baseline and block every non-globally-reachable range. Conservative defaults for a public monitoring service are:

| Family | Blocked examples/categories |
|--------|-----------------------------|
| IPv4 | `0.0.0.0/8` software/unspecified; `10.0.0.0/8` private; `100.64.0.0/10` shared/CGNAT; `127.0.0.0/8` loopback; `169.254.0.0/16` link-local, including cloud metadata `169.254.169.254`; `172.16.0.0/12` private; `192.0.0.0/24` special-purpose; `192.0.2.0/24`, `198.51.100.0/24`, and `203.0.113.0/24` documentation; `192.88.99.0/24` deprecated relay special range; `192.168.0.0/16` private; `198.18.0.0/15` benchmarking; `224.0.0.0/4` multicast; `240.0.0.0/4` reserved; `255.255.255.255` broadcast. |
| IPv6 | `::/128` unspecified; `::1/128` loopback; IPv4-mapped and IPv4-compatible forms evaluated by embedded IPv4 and blocked whenever the embedded address is forbidden; NAT64 translation prefixes embedding non-public IPv4 blocked, with translation prefixes conservatively blocked by default; `100::/64` discard; Teredo/6to4 and other embedding mechanisms blocked unless the embedded IPv4 is proven public and the mechanism is explicitly approved; documentation prefixes such as `2001:db8::/32`; benchmarking and ORCHID special ranges; `fc00::/7` unique-local, including cloud metadata forms such as `fd00:ec2::254`; `fe80::/10` link-local; `ff00::/8` multicast. |

Implementation requirements:

- Parse IPs with a vetted parser; do not use subnet string-prefix matching.
- Normalize IPv4-mapped IPv6 (`::ffff:a.b.c.d`) to its embedded IPv4 for classification.
- Treat hostnames resolving to both public and forbidden addresses as forbidden, not partially usable.
- Apply the policy to literal URLs, DNS answers, and each redirect destination.
- Reclassify at execution time on every check because DNS answers can change between checks.
- Do not expose the precise blocked internal address in API errors or stored messages. Use a generic “Target address is not allowed” style message.

A future trusted-deployment feature may allow private targets, but it must be a deliberate server/deployment policy with separate authorization and network isolation. It must not be a per-request user flag in the public MVP.

### 7.5 DNS rebinding and TOCTOU protection

DNS rebinding pattern:

1. A hostname first resolves to a public IP and passes a creation-time check.
2. A later resolution returns a private/metadata IP.
3. A default HTTP client resolving again at connection time may connect to the private address.

Controls:

- Validate at execution time, immediately before connection.
- Validate **all** returned A/AAAA addresses.
- Pin the validated address set into the connection attempt; do not allow the HTTP stack to resolve the hostname a second time.
- If using a custom DNS lookup callback, return only addresses already classified as public.
- Preserve SNI and certificate identity from the original hostname.
- Repeat the full process for every redirect hop.
- Treat mixed public/private DNS answers as policy failures.
- Respect resolver timeouts inside the overall check deadline as far as the platform permits.
- Do not cache DNS answers across checks for security purposes. Connection reuse, if any, must not resurrect an address that would now be forbidden.

Residual risk: a hostile authoritative DNS server can return low-TTL public addresses that are still attacker-controlled public hosts. That is inherent in monitoring arbitrary public URLs. Private-address pinning prevents the check from crossing into PulseWatch’s internal network; authentication, rate limits, and egress policy address public-target abuse.

### 7.6 Request restrictions

| Area | MVP rule |
|------|----------|
| Protocols | `http` and `https` only. No WebSocket upgrade as a health-check shortcut, no `CONNECT`, no protocol smuggling through redirects. |
| Methods | `GET`/`HEAD` by default; other Activity 2 enum methods conditional on D5 (§4.2). |
| Body | No request body. |
| Headers | Engine-generated only: benign `User-Agent`, `Accept`, and transport-required headers. No cookies, authorization, API keys, or user-supplied headers. |
| Redirects | Maximum 5 hops for GET/HEAD; every hop revalidated; no credential forwarding occurs because no credentials are sent. |
| TLS | Verified by default; SNI and hostname/IP certificate identity enforced; TLS failure is `tls_error`, never a plaintext retry. |
| Proxy | Ambient `HTTP_PROXY`/`HTTPS_PROXY` settings must not override monitor destination policy. Production monitor traffic should connect directly through the approved validator or through an explicitly designed egress proxy that enforces the same policy. |
| Request size | Fixed small request with no body; URL length capped. |
| Response size | Stream/discard only; suggested cap 1 MiB; never persist body. |
| Timeout | One overall execution deadline; socket activity must actually stop. |
| Header/response abuse | Rely on parser limits and deadline; classify malformed responses as `invalid_response`. Do not store raw headers by default. |
| Target rate | Enforced by Monitor interval floor, duplicate prevention, global concurrency, and API rate limits. Mutating methods require additional caution under D5. |
| Audit | Log Monitor ID, outcome, error type, timing, redirect count, and sanitized destination metadata. Never log secrets or response content. |

### 7.7 Cloud metadata protection

Block all of the following by destination classification, not hostname string matching alone:

- IPv4 link-local metadata address `169.254.169.254`;
- hostnames that resolve to link-local addresses, including cloud metadata hostnames;
- IPv6 unique-local metadata forms such as `fd00:ec2::254`;
- CGNAT ranges used by some cloud metadata/internal services;
- loopback aliases and unspecified addresses;
- translation mechanisms that embed a forbidden IPv4 address.

String blocklists for names such as `metadata.google.internal` are unnecessary if resolved-address policy is correct, and they are insufficient if used alone.

### 7.8 Abuse prevention and residual risks

SSRF destination blocking does not make an unrestricted monitoring API safe. Additional controls:

- Authentication and ownership before any non-local/public deployment (D1).
- Rate limiting on Monitor creation/update and privileged actions.
- Per-owner Monitor caps if multi-user.
- Minimum 10-second interval from Activity 2.
- Duplicate (normalized URL, method) prevention per owner/single-user scope.
- Global executor concurrency and queue caps.
- Audit logs for Monitor creation/update/deletion and administration actions.
- Deployment egress firewall/proxy policy denying private/metadata destinations as defense in depth.
- Alerting on sudden check-volume, policy-rejection, DNS-failure, or egress anomalies.

Residual risks to acknowledge:

- A user can still ask PulseWatch to probe arbitrary **public** hosts and ports, producing traffic and timing/status oracles. Product policy, authentication, quotas, and possibly port/domain restrictions are required for a public multi-user service.
- A public target can return malicious/slow responses; deadlines, parser limits, and bounded reads contain resource impact but do not make the target trusted.
- DNS resolver compromise or malicious local resolver lies could misclassify destinations; address pinning after validation limits connection-time substitution, but resolver integrity remains an infrastructure dependency.
- HTTP redirects can cause PulseWatch to contact a different approved public host than the one originally registered. Redirect limits, metadata, and eventual product policy should make this visible.

### 7.9 Security testing hooks

Security behavior must be testable without giving production a bypass:

- Unit tests use fake resolver results for private, public, mixed, IPv6, mapped, and rebinding cases.
- Integration tests use a fake/custom connector so no test needs to contact a real internal service.
- Localhost mock targets are used only through dependency-injected test transports or an explicitly test-only destination policy. Any loopback allowance must be impossible to enable through ordinary production environment/Monitor data.
- Tests must prove redirect-to-private, DNS-rebinding, TLS-failure-no-downgrade, proxy-env bypass attempts, and mixed-answer rejection.

---

## 8. Data persistence and metrics

Activity 2 is the schema source of truth. This section defines engine write behavior against its `monitors` and `pinglogs` collections.

### 8.1 Write ordering

For each completed check:

1. Build the complete PingLog outcome.
2. Insert the PingLog.
3. Apply the failure/recovery policy to the execution snapshot and latest Monitor cache.
4. Conditionally update Monitor cached fields.
5. Broadcast the persisted outcome/state.
6. Advance the scheduler slot and release executor resources.

Rationale:

- PingLog is the evidence/source of truth.
- If the process crashes after step 2 but before step 4, history remains correct and the cache is stale by at most one check; reconciliation can repair it (§8.6).
- Broadcasting before persistence could show a result that disappears after restart.
- Updating the Monitor cache before inserting history could display an outcome with no auditable PingLog.

### 8.2 PingLog insertion and retries

- Insert each completed outcome exactly once under normal single-instance execution.
- Generate the PingLog `_id` once when the attempt outcome is ready to persist; reuse that same `_id` for any bounded persistence retry.
- If a retry receives a duplicate-key response for that `_id`, treat the document as already persisted rather than creating a second outcome.
- Do not blindly retry an insert with a newly generated ID after an ambiguous network timeout; that can duplicate history.
- If persistence ultimately fails:
  - do not update the Monitor cache;
  - do not broadcast;
  - increment a persistence-failure metric and emit a structured error log;
  - discard the outcome rather than fabricating it later;
  - include the dropped outcome in service-health/degraded reporting if failures persist.
- Activity 2 write-concern guidance applies: Monitor configuration writes use majority durability; PingLog durability/latency choice must be explicit at implementation time and consistent with retry behavior.

### 8.3 Monitor cache updates and concurrency

The cache update must be a single-document conditional update with a recency guard:

- Apply only if `lastCheckedAt` is null or <= the new PingLog `checkedAt`.
- Set `lastCheckedAt`, `lastStatusCode`, `lastResponseTime`, `lastErrorMessage`, `consecutiveFailures`, and derived `currentStatus`.
- Do not bump `Monitor.updatedAt` for telemetry updates; `updatedAt` remains a configuration timestamp.
- Use the execution snapshot and policy result; do not let a stale in-flight completion overwrite a newer configuration’s state.
- Per-Monitor single-flight execution prevents normal concurrent completions from the same process.
- Administrative changes abort relevant in-flight work (§2.3), reducing stale-result application.
- A matched-count of zero because a newer `lastCheckedAt` exists means the PingLog remains history, but the stale cache transition/broadcast should be suppressed or reconciled.

Consistency invariant:

```text
latest PingLog by (checkedAt, _id)
    ⇒ explains Monitor.lastCheckedAt/lastStatusCode/lastResponseTime/lastErrorMessage
currentStatus/consecutiveFailures
    ⇒ derived from latest PingLog plus immediately preceding consecutive outcomes
```

### 8.4 Error classification and sanitized metadata

Store only Activity 2 PingLog fields:

- `monitorId`
- `status`
- `statusCode`
- `responseTime`
- `errorType`
- `errorMessage`
- `checkedAt`
- optional sanitized `metadata`

Sanitization rules:

- `errorMessage` uses controlled templates and error categories; do not store raw stack traces.
- Do not store internal resolver addresses, proxy details, credentials, cookies, authorization headers, or response bodies.
- Cap `errorMessage` at 500 characters per Activity 2.
- `metadata.finalUrl`, when present, must have credentials removed and secret-bearing query parameters removed or omitted.
- `metadata.redirectCount` records followed hops.
- `metadata.responseBytes`, when present, is a bounded count only.
- Successful checks have `errorType: null` and `errorMessage: null` unless a future schema explicitly changes that contract.

### 8.5 Uptime and response-time metrics

Activity 2 query patterns remain authoritative:

- Uptime percentage over a window = successful recorded checks ÷ total recorded checks × 100.
- Average response time uses `$avg(responseTime)` over the selected window.
- A success-only average is usually the more meaningful latency statistic; APIs may expose both all-check and success-only averages to avoid ambiguity (§9.5).
- Supported dashboard windows are 24 hours, 7 days, and 30 days inside the 35-day TTL retention period.

Missing-record caveats:

- Denominator is **recorded checks**, not mathematically expected checks.
- Scheduler downtime, executor drops, paused periods, and persistence failures can create gaps.
- Paused periods should not be interpreted as endpoint downtime.
- PulseWatch downtime can flatter uptime because no failure checks were recorded while the service was down.
- Configuration changes can change what was being measured during a window; Monitor history does not include a full configuration-version history in Activity 2.
- If a window contains zero recorded checks, return `null`/“no data,” never 0% or 100%.

Percentile latency is deferred by Activity 2 D9. The engine should not pretend an average is a p95.

### 8.6 Reconciliation and integrity jobs

Recommended background integrity functions:

| Job | Purpose |
|-----|---------|
| Scheduler registry reconciliation | Ensure active Monitors are scheduled, inactive/deleted Monitors are not, and changed configurations replace old entries. |
| Monitor cache reconciliation | Find Monitors whose latest PingLog is newer than `lastCheckedAt`, recompute latest fields and consecutive-failure state from recent PingLogs, and repair the cache. |
| Orphan PingLog sweep | Delete or report `pinglogs` whose `monitorId` no longer exists after a hard deletion. Frequency can be low; correctness matters more than immediacy. |
| TTL verification | Confirm the 35-day TTL index exists and storage/count trends remain bounded. This is an operational check, not a product API. |

Cache reconciliation should derive `consecutiveFailures` by walking newest-to-oldest PingLogs until the first success or a bounded scan limit; failures beyond the policy threshold do not need unlimited history to repair normal state.

### 8.7 Preventing inconsistent results

| Inconsistency risk | Preventive mechanism |
|--------------------|----------------------|
| Broadcast before DB commit | Persist PingLog, then Monitor cache, then broadcast. |
| Crash between insert and cache update | Recency-guarded cache update on next check plus cache reconciliation. |
| Out-of-order completion overwrites newer state | Per-Monitor single-flight plus `lastCheckedAt` recency predicate. |
| Old configuration result applied after update | Execution snapshot and administrative abort/discard behavior. |
| Duplicate persistence retry creates two logs | Reuse client-generated PingLog `_id` across attempts for the same outcome. |
| Deleted Monitor receives a late PingLog | Abort in-flight work on delete; verify Monitor existence/configuration before persistence; orphan sweep as backstop. |
| Two schedulers write history | Single-instance MVP; stable `checkId` before scale-out (§6.4). |
| Malformed document from a buggy writer | Application validation plus MongoDB `$jsonSchema` backstop from Activity 2. |

---

## 9. Backend API integration

### 9.1 Proposed Express architecture and request pipeline

Module boundaries are proposed only; no implementation is assumed:

| Layer | Responsibility |
|-------|----------------|
| HTTP routes | Define method/path mappings only. |
| Request validation | ObjectId syntax, JSON shape, scalar whitelisting, field ranges, cross-field rules. |
| Authentication/authorization | Conditional on D1; deny public exposure until resolved. |
| Rate limiting | Protect creation/update and expensive statistics endpoints. |
| Monitor service | CRUD semantics, duplicate handling, scheduler synchronization after commits. |
| Safe target validator | URL normalization and creation/update SSRF prevalidation. |
| Health-check executor | Scheduled execution independent of request handlers. |
| Persistence writer/repositories | PingLog insert, Monitor cache update, history and aggregation queries. |
| Scheduler registry/reconciler | Register, reschedule, cancel, abort, and repair schedules. |
| Statistics service | Uptime/average/dashboard aggregations from Activity 2 patterns. |
| Real-time broadcaster | Emit persisted check outcomes after database success. |
| Error middleware | Convert validation, duplicate, not-found, persistence, and unexpected errors into sanitized HTTP responses. |
| Observability middleware/hooks | Request logs, metrics, correlation IDs; never log secrets or bodies by default. |

Request pipeline for writes:

```text
JSON parse → size limit → auth (if enabled) → rate limit →
ObjectId/body validation → semantic + SSRF prevalidation →
database commit → scheduler synchronization → sanitized response
```

Scheduler synchronization failure after a committed write should be logged/reconciled. The API should not claim a rollback that did not occur. If scheduler health is part of readiness, repeated synchronization failures degrade service health.

### 9.2 Endpoint contract summary

| Method and route | Purpose | Success status | Primary errors |
|------------------|---------|----------------|----------------|
| `POST /api/monitors` | Create a Monitor | `201` | `400` validation/URL policy, `401/403` auth, `409` duplicate, `429` rate limit, `500` unexpected |
| `GET /api/monitors` | List Monitors with cached latest state | `200` | `400` invalid query, `401` auth, `429` |
| `GET /api/monitors/:id` | Retrieve one Monitor detail | `200` | `400` invalid ID, `401`, `404` not found/not owned, `503` DB unavailable where detectable |
| `PUT /api/monitors/:id` | Replace mutable Monitor configuration | `200` | `400`, `401/403`, `404`, `409` duplicate after update, `429` |
| `PATCH /api/monitors/:id/active` | Activate or deactivate only | `200` | `400` invalid body, `401/403`, `404` |
| `DELETE /api/monitors/:id` | Soft-delete or hard-delete according to unresolved D3 | `200` for soft-delete response or `204` for hard delete | `401/403`, `404`, `409` if deletion state conflicts appear in implementation |
| `GET /api/monitors/:id/logs` | Paginated PingLog history | `200` | `400` invalid cursor/time/status/limit, `401`, `404` |
| `GET /api/monitors/:id/stats` | Uptime and response-time statistics | `200` | `400` invalid window, `401`, `404` |
| `GET /api/dashboard/summary` | Dashboard counts and recent activity | `200` | `401`, `429`, `503` |
| `GET /health` | PulseWatch readiness/self-health | `200` or `503` | Database/scheduler failure reported without internal detail |

No manual “run check now” endpoint is recommended for MVP. It introduces a synchronous SSRF/probing action, bypasses normal scheduling/backpressure expectations, and is not required by Activity 1/2. It can be reconsidered with explicit authorization, rate limits, and stable check IDs.

### 9.3 Validation requirements

Shared Monitor validation should mirror Activity 2 exactly:

| Field | API rule |
|-------|----------|
| `name` | Required string, trimmed, 1–120 characters. |
| `url` | Required normalized absolute `http`/`https` URL ≤2,048 chars; no embedded credentials; host required; pass creation-time SSRF prevalidation. |
| `method` | Required or default `GET`; uppercase enum from Activity 2, subject to D5 enablement policy. |
| `interval` | Required or default 60; integer seconds 10–86400. |
| `timeout` | Required or default 10000; integer ms 100–300000 and `< interval × 1000` after merging defaults/existing values for partial updates. |
| `expectedStatus` | Required or default 200; integer 100–599. |
| `isActive` | Boolean; default true on create; activation endpoint is the preferred toggle path. |
| Unknown fields | Reject rather than silently ignore for write payloads. |
| Operator-shaped input | Reject `$`-prefixed/dotted keys and non-scalar values where scalars are expected. |
| `ownerId` | Never accepted from the client body. Set from authenticated identity only if D1 chooses multi-user. |

Additional rules:

- `PUT` validates a full replacement configuration after applying documented defaults only where the contract says defaults apply.
- `PATCH /active` accepts only `{ "isActive": boolean }`.
- Query parameters are whitelisted and type-checked; unknown query parameters should either be rejected or explicitly ignored by documented contract—choose one consistently at implementation.
- ObjectId path parameters are validated before database queries.
- JSON body size is capped by Express configuration.
- If multi-user (D1), every read/write query is owner-scoped; a Monitor owned by another user returns `404`, not `403`, to avoid existence disclosure unless product policy says otherwise.

### 9.4 Response and error envelopes

Successful resource responses should expose the Monitor’s configuration and cached telemetry fields:

- identity: `id`;
- configuration: `name`, `url`, `method`, `interval`, `timeout`, `expectedStatus`, `isActive`;
- telemetry cache: `currentStatus`, `lastCheckedAt`, `lastStatusCode`, `lastResponseTime`, `lastErrorMessage`, `consecutiveFailures`;
- timestamps: `createdAt`, `updatedAt`;
- conditional `ownerId` only in multi-user mode and only where authorization policy permits.

Dates serialize as UTC ISO strings. Internal MongoDB fields beginning with `_` should not leak as the public contract.

Error envelope, consistent with Activity 1’s sanitized style:

```json
{
  "error": "Validation failed",
  "details": [
    { "field": "timeout", "message": "timeout must be less than interval" }
  ]
}
```

Rules:

- `error` is always a safe human-readable string.
- `details` is optional and contains field-level validation messages.
- Stack traces, Mongoose internals, Mongo error codes, DNS resolver details, and internal IP addresses are not returned.
- Duplicate normalized URL/method returns `409` with a safe message.
- Unauthenticated returns `401`; authenticated but forbidden returns `403` only where existence disclosure is acceptable; cross-owner resources normally return `404`.
- Rate limiting returns `429` and, where supported by the limiter, a `Retry-After` header.

### 9.5 Endpoint semantics

#### Create Monitor — `POST /api/monitors`

- validate and normalize;
- run SSRF prevalidation;
- insert with `currentStatus: "unknown"` and null latest-check fields;
- register schedule after commit;
- return `201` with the created representation and a location-style identifier in the body/headers according to framework convention.

#### List Monitors — `GET /api/monitors`

- default sort `createdAt` descending per Activity 2;
- support validated filters such as `isActive` and `currentStatus` when multi-user/scope allows;
- use keyset pagination for consistency with large lists;
- include cached telemetry so dashboard cards do not need one history query per Monitor;
- name search remains optional/deferred unless a text index is later justified.

#### Retrieve Monitor — `GET /api/monitors/:id`

- return configuration plus cached latest state;
- do not use this endpoint to trigger a synchronous check.

#### Update Monitor — `PUT /api/monitors/:id`

- replace mutable configuration fields;
- validate the merged/final configuration, including cross-field timeout/interval;
- check duplicate identity after URL/method changes;
- bump `updatedAt` only for configuration changes;
- synchronize scheduler after commit and abort in-flight work when relevant target fields changed;
- return the updated representation.

#### Activate/deactivate — `PATCH /api/monitors/:id/active`

Expected request: `{ "isActive": true|false }`.

- Validate boolean strictly.
- Persist change and bump configuration `updatedAt`.
- Activate: register a staggered schedule.
- Deactivate: cancel future work and abort/discard in-flight work.
- Return updated Monitor representation.
- Idempotent repeated requests with the same value should succeed without creating duplicate registry entries.

#### Delete Monitor — `DELETE /api/monitors/:id` (D3 unresolved)

Do not implement until D3 is decided:

| D3 outcome | API behavior | Engine/database behavior |
|------------|--------------|--------------------------|
| Soft-delete distinct from pause | Return `200` with deleted representation; normal reads may need to exclude or mark it deleted | Requires a schema decision because Activity 2 has no `deletedAt`; scheduler cancels; history retained until TTL or explicit purge. |
| Soft-delete as pause (current Activity 1/2 wording) | Return `200` with `isActive: false` | Ambiguous with ordinary pause; UI cannot distinguish “deleted” from “paused” without another field. This ambiguity is a gap to resolve. |
| Hard delete | Return `204` | Cancel/abort scheduler work; transactionally delete PingLogs and Monitor; orphan sweep remains a backstop. |

Working recommendation: decide D3 before API implementation. If soft deletion must be distinct from pause, amend Activity 2 with a nullable `deletedAt` and adjust list/filter semantics. If hard deletion is chosen, implement transactional cascade and document retention loss.

#### Ping history — `GET /api/monitors/:id/logs`

Query contract:

- optional `from`/`to` UTC timestamps;
- optional exact `status=success|failure` filter if product needs it;
- keyset cursor from Activity 2 §8.4;
- `limit` default 50, maximum 200;
- sorted newest first by `checkedAt`, then `_id` tie-breaker;
- response includes `data`, `nextCursor`, and `hasNextPage` concepts.

Do not implement deep `skip` pagination for history.

#### Statistics — `GET /api/monitors/:id/stats`

Query contract:

- either `window=24h|7d|30d` or explicit `from`/`to`;
- reject windows extending beyond retained history or clearly report the retained range;
- return recorded check count, success count, failure count, `uptimePct` or `null`, all-check average response time, success-only average response time, maximum response time, `windowStart`, and `windowEnd`.

Uptime caveat must be available to API consumers/docs: denominator is recorded checks.

#### Dashboard summary — `GET /api/dashboard/summary`

Return Activity 2 §8.7 concepts:

- total monitors;
- active monitors;
- counts by `currentStatus` among active monitors;
- paused/inactive count derived from `isActive`;
- average of latest response times where available;
- failures in the last hour;
- generation timestamp.

All current-state counts come from the small `monitors` collection/cache; recent-failure count uses the bounded `pinglogs` TTL index range.

#### Service health — `GET /health`

- Liveness: process responds.
- Readiness: MongoDB ping succeeds within a short timeout and scheduler is initialized.
- Return `200` only when ready; `503` when dependencies are unavailable.
- Return minimal status only, without connection strings or internal topology.
- A separate `/health/live` may be added if the deployment platform needs to distinguish restart-worthy process failure from dependency outage.

#### Real-time event

After persistence, Socket.IO emits `monitor:status` with the Activity 1 payload concept:

- `monitorId`
- per-check `status`
- `statusCode`
- `responseTime`
- `checkedAt`
- derived `currentStatus`

Socket payloads must respect the same owner scoping as REST if D1 becomes multi-user.

---

## 10. Observability and testing

### 10.1 Structured logging

Emit structured JSON logs with an application logger. Recommended common fields:

| Field | Purpose |
|-------|---------|
| `timestamp` | UTC log time. |
| `level` | `info`, `warn`, `error`, as appropriate. |
| `service` | Backend service identity/version where available. |
| `event` | Machine-readable event name such as `check.completed`, `scheduler.registered`, `persistence.failed`. |
| `monitorId` | Correlates logs to a Monitor without logging its full query string. |
| `checkId` | Internal correlation ID for an attempt; becomes the stable persisted ID only under the future D6 design. |
| `scheduledFor` | Intended slot for scheduler diagnostics. |
| `outcome` / `errorType` | Per-check result/category. |
| `durationMs` | HTTP duration or operation duration, labeled by context. |
| `queueDepth` / `inFlight` | Executor saturation diagnostics. |
| `currentStatus` | Transition diagnostics after persistence. |

Log these events:

- service startup/shutdown and scheduler reconstruction;
- Monitor registration, schedule replacement, cancellation, activation, deactivation;
- check completion by outcome/error type;
- state transitions `unknown→down`, `up→down`, `down→up`;
- queue saturation, coalesced slots, dropped stale checks;
- PingLog persistence failures and cache reconciliation repairs;
- SSRF policy rejections at execution/redirect time;
- MongoDB disconnect/reconnect and health-state changes;
- orphan-sweep and registry-reconciliation outcomes.

Never log MongoDB URI/password, authorization headers, cookies, response bodies, full secret-bearing URLs, or raw stack traces in ordinary operational logs. Query strings should be omitted or redacted in destination logs.

### 10.2 Metrics and operational signals

Minimum metric set:

| Metric | Type | Labels/dimensions | Alert/use |
|--------|------|-------------------|-----------|
| `pulsewatch_checks_total` | Counter | `status`, `errorType` | Failure spikes, DNS/TLS incident detection. |
| `pulsewatch_check_duration_ms` | Histogram/summary | `errorType` maybe | Latency distribution observation; not a substitute for stored averages. |
| `pulsewatch_monitor_transitions_total` | Counter | `from`, `to`, `errorType` | Down/recovery activity. |
| `pulsewatch_scheduler_missed_slots_total` | Counter | none or reason | Scheduler stalls/downtime. |
| `pulsewatch_executor_queue_depth` | Gauge | none | Saturation/backpressure. |
| `pulsewatch_executor_in_flight` | Gauge | none | Concurrency-cap validation. |
| `pulsewatch_executor_dropped_total` | Counter | reason | Dropped/coalesced stale checks. |
| `pulsewatch_db_write_failures_total` | Counter | operation | Persistence loss risk. |
| `pulsewatch_ssrf_rejections_total` | Counter | surface: create/execute/redirect | Abuse or DNS-rebinding signal. |
| `pulsewatch_service_health` | Gauge | component | Readiness and dashboarding. |

Operational alerts should be defined before production for:

- MongoDB disconnected or readiness failing;
- persistence failures above zero or above a short-window threshold;
- queue saturation/in-flight cap pinned at maximum;
- sudden DNS/TLS/connection error spike across many Monitors;
- scheduler missed-slot spike;
- SSRF rejection spike;
- process restarts or repeated failed startup.

Error-monitoring integration is an implementation/hosting decision. Regardless of vendor, unexpected exceptions must be captured without forwarding request bodies or secrets.

### 10.3 Health checks for PulseWatch itself

PulseWatch’s own health is distinct from monitored endpoint health:

- `GET /health` readiness checks MongoDB with a bounded ping and confirms scheduler initialization.
- Liveness should not fail merely because MongoDB is temporarily unavailable; otherwise orchestration may restart-loop a process whose dependency is down.
- The health response should be cheap and must not execute a monitored-endpoint check.
- Dashboards/runbooks should distinguish:
  - PulseWatch process down;
  - PulseWatch up but MongoDB down;
  - PulseWatch up but scheduler impaired;
  - monitored targets down.

### 10.4 Test architecture

Testing requires controllable targets and resolver/transport seams. Production SSRF policy must remain strict.

| Technique | Design rule |
|-----------|-------------|
| Fake transport | Unit-test classification and timing without network calls. |
| Local mock HTTP server | Integration-test status codes, delays, redirects, malformed responses, and body caps. Loopback is allowed only through test injection/explicit test configuration, never through a production Monitor URL. |
| Fake resolver | Return controlled public/private/mixed/rebinding DNS answers. |
| Fake clock/timers | Test slot advancement, missed slots, jitter bounds, update/delete cancellation, and shutdown without waiting real intervals. |
| In-memory/test MongoDB | Test models, validators, indexes, CRUD, aggregations, and persistence ordering. |
| Fault injection | Fail PingLog insert, cache update, Redis/queue in future designs, DNS, TLS, and target sockets at controlled points. |
| Concurrency harness | Create many due Monitors against controllable delayed mock targets and observe caps/queue behavior. |

Suggested tooling remains consistent with Activity 1: Jest/Vitest, Supertest-style HTTP integration tests, React Testing Library for frontend later, and Playwright/Cypress for end-to-end smoke tests. Backend engine acceptance does not depend on the frontend suite.

### 10.5 Required test coverage

#### Unit tests

- URL parsing/normalization: scheme, credentials, fragments, ports, trailing dot, alternate IPv4 encodings.
- IP policy: IPv4 private/loopback/link-local/CGNAT/reserved; IPv6 loopback/ULA/link-local/multicast; mapped IPv6; unspecified; documentation and benchmarking ranges.
- Mixed DNS answers: one public + one private record must reject.
- Redirect validation: each hop goes through the same policy; redirect limit enforced.
- Classification: exact status match, mismatch, timeout, DNS failure, connection refused/reset, TLS failure, malformed response, redirect loop, body-cap behavior.
- Timing: monotonic measurement excludes queue wait and persistence; timeout outcome records approximately the configured budget.
- Failure policy: `unknown/up/down` transitions for counts 1, 2, 3+; recovery on first success; counter reset.
- Scheduler: register/replace/cancel idempotency, fixed-rate slot advancement, missed-slot coalescing, initial stagger bounds, update/deletion lifecycle.
- Executor: per-Monitor single-flight, global cap, bounded queue, stale-drop/coalesce behavior.
- Sanitization: error messages, final URL metadata, logs do not contain secrets/bodies/credentials.

#### Integration tests

- Monitor CRUD and activation/deactivation with scheduler synchronization.
- Duplicate normalized URL/method returns `409`.
- Invalid ObjectId, validation, cross-field `timeout < interval`, and unknown-field handling.
- PingLog insert precedes Monitor cache update and broadcast.
- Cache recency guard ignores stale completion.
- Update/deactivate/delete aborts relevant in-flight work and discards it.
- History pagination with keyset cursor and time/status filters.
- Uptime and average-response-time fixtures, including zero-check windows returning `null`.
- Dashboard summary counts from cached Monitor state.
- Duplicate persistence retry with same PingLog `_id` does not create duplicate evidence.
- Hard-delete cascade or chosen soft-delete behavior after D3 is decided.
- MongoDB validators reject malformed documents even if service validation is bypassed in a test-only writer.

#### Mock HTTP endpoint scenarios

A controllable test target should support:

- configurable status code;
- configurable delay;
- connection drop/reset;
- slow-drip body;
- body larger than cap;
- malformed response;
- redirect chains and loops;
- redirect to a forbidden destination;
- TLS with valid test certificate, wrong-host certificate, expired/self-signed/untrusted certificate;
- method-specific behavior for GET/HEAD and any D5-enabled methods.

#### Timeout, DNS, and TLS simulation

- Delay greater than Monitor `timeout`: request is aborted, PingLog is `failure/timeout`, duration is within test tolerance of the timeout, sockets are released, and next slot still occurs.
- Resolver returns `ENOTFOUND`/SERVFAIL or no records: `dns_failure`, `statusCode: null`.
- Resolver returns private then public answers across checks: execution-time policy rejects the private answer; pinned connections never use it.
- TLS wrong-host/untrusted certificate: `tls_error`; client does not retry over plaintext.
- Connection refused/reset: `connection_error`, `statusCode: null`.

#### Recovery and flapping tests

- Sequence `success, failure, failure` from `up`: remains `up` with `consecutiveFailures: 2`.
- Third consecutive failure: transitions to `down`.
- One success from `down`: transitions to `up`, counter reset.
- Alternating outcomes below threshold do not flap cached status.
- Failure run lengths in PingLogs can be derived into incidents without extra writes.

#### Concurrency and scheduler tests

- Many Monitors due simultaneously never exceed configured in-flight cap.
- Same Monitor never overlaps itself.
- Queue length never exceeds its bound.
- Stale queued checks are dropped/coalesced and counted.
- Simulated process stall spanning multiple intervals causes at most one resumed check per Monitor, not a catch-up burst.
- Restart reconstruction schedules each active Monitor once.
- Interval update replaces future slots without duplicate timers.
- Pause/delete during a delayed check discards the result and produces no PingLog for that aborted attempt.
- Graceful shutdown stops future work, bounds in-flight completion/abort, and closes resources without recording shutdown aborts as target failures.

#### Database failure tests

- PingLog insert failure: no cache update, no broadcast, metric/log emitted, outcome dropped after bounded same-ID retry policy.
- Cache update failure after insert: PingLog remains; next check or reconciliation repairs cache.
- MongoDB unavailable at startup: process fails readiness and does not schedule checks.
- MongoDB disconnect during operation: health degrades, errors are sanitized, engine does not fabricate results.
- Ambiguous insert timeout followed by retry with same `_id`: exactly one PingLog.

### 10.6 Measurable acceptance criteria

The backend monitoring engine is acceptable for implementation sign-off when these are demonstrated in automated tests or a recorded staging run:

1. **Correct success:** Mock target returns expected status; exactly one `success` PingLog is inserted, Monitor cache reflects it, and broadcast occurs after persistence.
2. **HTTP mismatch:** Mock target returns a different status; PingLog is `failure/status_mismatch` with the received status code.
3. **Timeout:** Delayed mock target exceeds a short test timeout; attempt aborts within tolerance, PingLog is `failure/timeout`, and no socket/timer leak prevents the next slot.
4. **Network classification:** DNS failure, connection failure, and TLS failure produce `dns_failure`, `connection_error`, and `tls_error` respectively, with `statusCode: null` where no complete HTTP status exists.
5. **SSRF corpus:** 100% of private, loopback, link-local, metadata, CGNAT, reserved, mapped-IPv6, mixed-DNS, alternate-encoding, and redirect-to-private test cases are rejected without an outbound connection to the forbidden address.
6. **Threshold policy:** From `up`, failures 1–2 do not set `down`; failure 3 does. From `down`, one success sets `up` and resets the counter.
7. **Concurrency:** Under a many-Monitor delayed-target load test, observed in-flight executions never exceed the configured cap and the same Monitor never overlaps itself.
8. **Scheduler recovery:** After a simulated stall/restart, each active Monitor resumes once with staggered slots and no catch-up burst or duplicate registry entry.
9. **Administrative lifecycle:** Pause, relevant update, and delete during an in-flight delayed check discard that attempt and prevent stale state/history updates.
10. **Persistence ordering:** Fault injection proves no Socket.IO broadcast occurs when PingLog insertion fails, and cache reconciliation can repair a failed cache update after a successful insert.
11. **Metrics fixture:** A known 7-success/3-failure window yields 70% uptime; an empty window yields `null` uptime and zero recorded checks.
12. **Self-health:** With MongoDB available `/health` is ready; with MongoDB unavailable readiness is `503` while liveness remains distinguishable.

---

## 11. Engineering gap analysis

Current-state column reflects the verified repository: documentation exists, implementation does not.

| Component | Required capability | Current state | Gap | Recommended approach | Priority |
|-----------|---------------------|---------------|-----|----------------------|----------|
| Backend scaffolding/configuration | Express/Mongoose app structure, env validation, `.env.example`, lint/test scripts | Missing | No runnable backend skeleton | Phase 0/1 in §13; server-side env only | P0 |
| MongoDB connection/models/indexes | Activity 2 schemas, `$jsonSchema`, M/P indexes, TTL | Missing | No persistence layer exists | Implement Activity 2 exactly; explicit pool/index bootstrap | P0 |
| Safe URL validator | Central create/execute/redirect validation with DNS/IP policy | Missing | No SSRF controls | Shared validator + pinned connector per §7 | P0 |
| HTTP health checker | Safe methods, deadline, redirects, TLS, timing, bounded body, classification | Missing | No execution engine | Implement §4 pipeline with fake-transport unit seams | P0 |
| Failure/recovery policy | Thresholded `currentStatus`, counter updates, transitions | Missing | No state machine | N=3/M=1 MVP policy in §5 | P0 |
| Scheduler registry | Per-Monitor slots, jitter, lifecycle sync, missed-slot coalescing | Missing | No scheduling exists | In-process fixed-slot scheduler behind interface (§3.4) | P0 |
| Executor/backpressure | Global cap, per-Monitor single-flight, bounded queue | Missing | Unbounded concurrency risk | Bounded executor with drop/coalesce metrics (§6.1) | P0 |
| Persistence writer | Ordered PingLog insert → cache update → broadcast; safe retry | Missing | No write path | §8.1 ordering and same-`_id` retry | P0 |
| Express Monitor API | CRUD, activation, logs, stats, dashboard summary, sanitized errors | Missing | No API exists | §9 contracts after D1/D3/D5 decisions | P0 |
| Authentication/ownership | Safe multi-user or trusted single-user boundary | Missing; D1 unresolved | Public exposure risk and query-scope uncertainty | Decide D1 before schema/API freeze; auth before non-local deployment | P0 decision; P0 before public |
| Rate limiting/abuse controls | Create/update limits, caps, audit | Missing | API could be used as an open prober | Limiters + quotas + audit logs (§7.8, §9.3) | P0 before public; P1 for trusted local MVP |
| Socket.IO broadcasting | Persisted outcome events to scoped clients | Missing | Dashboard cannot receive live state | Emit after DB success; owner-scope if D1 multi-user | P1 |
| Statistics services | Uptime/avg/dashboard aggregations | Missing | No metrics API | Activity 2 §8 patterns; null for empty windows | P1 |
| Cache/registry reconciliation | Repair stale cache and scheduler divergence | Missing | Crash/partial failures leave stale state | Periodic/startup reconcilers (§8.6) | P1 |
| Orphan sweep | Remove/report logs lacking a Monitor after hard delete | Missing | Orphan growth after cascade failures | Low-frequency sweep (§8.6) | P1 |
| Observability | Structured logs, metrics, error reporting, self-health | Missing | Failures would be invisible/undebuggable | §10.1–§10.3 minimum set | P0/P1 |
| Automated tests | Unit/integration/mock-target/concurrency/failure tests | Missing | No safety or regression evidence | §10.4–§10.6 test architecture and acceptance criteria | P0 for engine core; P1 full suite |
| Graceful shutdown | Ordered stop of HTTP, scheduler, in-flight work, sockets, Mongo | Missing | Lost/duplicated work and misleading failures | §3.3 shutdown sequence | P0 |
| Durable queue/scale-out | Redis/BullMQ or leader election plus stable `checkId` | Missing; Redis not configured | Cannot safely run multiple schedulers | Defer until D6 triggers; migrate before horizontal scale (§6.4) | P1/P2 |
| Atlas production readiness | Chosen tier/region, connection and throughput sizing, backup restore proof | Missing; D8 unresolved | Tier features/limits unknown | Complete D8 exit criteria (§6.7) | P0 to decide; P1 to prove |

---

## 12. Architecture decisions

The following decisions remain **unresolved**. Recommendations are working assumptions for implementation planning, not silent resolutions.

| ID | Decision | Options / current recommendation | Impact on backend engine | Status |
|----|----------|-----------------------------------|--------------------------|--------|
| D1 | Single-user vs multi-user authentication | Single-user trusted deployment vs multi-user with `ownerId`, authN/authZ, quotas. **Recommendation:** decide before schema/API freeze; if internet-facing, treat auth + abuse controls as P0. | Determines `ownerId`, M4/M5 indexes, every API query scope, Socket.IO rooms/auth, rate limits, per-user caps, and SSRF abuse policy. | **Unresolved — blocks schema/API freeze** |
| D2 | PingLog retention | Activity 2 recommends **35-day TTL** rather than Activity 1’s example 30 days so 30-day windows remain complete. | Caps uptime windows; engine writes are bounded by TTL; rollups needed for longer history. | **Working assumption 35 days; confirm before index creation** |
| D3 | Monitor deletion semantics | Soft-delete distinct from pause, soft-delete-as-pause, or hard-delete cascade. **Recommendation:** choose explicitly; if soft distinct from pause, amend schema with `deletedAt`. | Determines DELETE contract, scheduler cancellation, PingLog cascade/retention, list semantics, transaction needs. | **Unresolved — blocks DELETE implementation** |
| D5 | Allowed HTTP methods | Activity 2 enum includes GET/HEAD/POST/PUT/PATCH/DELETE. **Recommendation:** MVP execute GET/HEAD only; enable mutating methods only after body/header/idempotency/side-effect policy is designed. | Determines validator enum enablement, redirect behavior, UI warnings, target side effects, acceptance tests. | **Unresolved — recommend GET/HEAD MVP** |
| D6 | Multi-instance scheduling and `checkId` idempotency | Single scheduler instance vs leader election vs BullMQ/Redis with deterministic stable `checkId` + unique sparse index. **Recommendation:** single instance MVP; adopt stable `checkId` before any multi-scheduler deployment. | Determines scheduler durability, duplicate PingLogs, uptime integrity, worker retry semantics, schema migration. | **Unresolved for scale-out; MVP constraint is single scheduler** |
| D8 | MongoDB Atlas tier and capabilities | Tier/region/features unknown. **Recommendation:** select and verify replica-set features, connection limit, TTL/validation, backup/PITR, storage/IOPS against minimum-interval volume before production. | Determines pool budget, transaction availability for hard delete, write throughput, recovery options, cost. | **Unresolved — blocks production provisioning** |
| D4 | Duplicate Monitor identity | Normalized `(url, method)` per owner/single-user scope per Activity 2. | Unique index M4 variant; 409 behavior. | Working assumption; confirm with D1 |
| D7 | Long-term analytics | TTL-only vs daily rollups/archival. | Whether engine needs future rollup writes or only raw PingLogs. | Deferred; TTL-only MVP |
| D9 | Percentile latency | `$avg`/`$max` MVP vs p50/p95. | Statistics API design and aggregation cost. | Deferred; averages MVP |

Decision dependencies:

- D1 must be settled before creating the final M4/M5 indexes and scoping APIs/sockets.
- D3 must be settled before implementing DELETE and any cascade transaction.
- D5 must be settled before exposing non-GET/HEAD methods in API/UI.
- D6 must be settled before running more than one scheduler.
- D8 must be settled before production Atlas provisioning and pool sizing.
- D2 should be confirmed when creating the TTL index; changing it later is a one-index update but changes product guarantees.

---

## 13. Development roadmap for the backend monitoring engine

### Phase 0 — Decisions, configuration contract, and backend skeleton

- **Objective:** Remove decision blockers that would force schema rewrites and establish a runnable project skeleton.
- **Likely components/files:** root/server manifests, environment template, configuration module, application entrypoint, lint/test configuration, architecture decision notes for D1/D2/D3/D5/D8.
- **Dependencies:** Activities 1–3 approved as planning bases; Atlas environment identified enough to supply a development URI.
- **Deliverables:** pinned Node.js tooling, `.env.example` with placeholders, fail-fast config validation, health/liveness route skeletons, documented single-scheduler constraint.
- **Verification criteria:** fresh setup installs dependencies, server boots without monitors, missing required env vars fail clearly without leaking secrets, `/health` distinguishes liveness/readiness.
- **Potential failure scenarios:** production secrets committed; Atlas unreachable at startup; wrong D1/D3 choice baked into schemas. Mitigations are placeholders-only env templates, secret scanning habits, and recording decisions before model/API freeze.

### Phase 1 — MongoDB integration (Activity 2 contract)

- **Objective:** Provide durable Monitor/PingLog persistence exactly as designed.
- **Likely components/files:** database connection module, Mongoose models, collection-validator/bootstrap migration, index definitions, repository/query helpers.
- **Dependencies:** Phase 0; Atlas cluster/user/IP allowlist; D1 for `ownerId`/M4/M5; D2 for TTL value.
- **Deliverables:** pooled connection per §6.8 of Activity 2, both schemas, indexes M1–M4 (+M5 if multi-user), P1/P2, duplicate-key translation, validated sample inserts.
- **Verification criteria:** invalid enum/range/cross-field documents rejected; duplicate normalized target rejected atomically; TTL and compound indexes visible; `explain()` confirms Activity 2 hot queries use intended indexes.
- **Potential failure scenarios:** Mongoose coercion masks a type error; unique index variant conflicts; TTL index omitted. Database `$jsonSchema` backstop and bootstrap verification catch these.

### Phase 2 — Safe target validation and HTTP health checker

- **Objective:** Execute one health check safely and classify its outcome without persistence side effects.
- **Likely components/files:** URL validator, IP classifier, safe resolver/connector, HTTP health-check service, timing/deadline handling, redirect handler, result classifier, bounded body reader.
- **Dependencies:** Phase 1 types/contracts; D5 method enablement; test resolver/transport seams.
- **Deliverables:** execution-time validation and pinned connections, GET/HEAD execution, overall deadline, redirect policy, sanitized metadata, complete §4.6 classification mapping.
- **Verification criteria:** §10.5 network/TLS/DNS/timeout/redirect tests pass; SSRF corpus rejects forbidden destinations without connecting; TLS failures never downgrade.
- **Potential failure scenarios:** DNS rebinding between validation and connect; redirect to metadata; slow-loris body; malicious large response. Pinned validated addresses, per-hop validation, one deadline, and capped streaming are the controls.

### Phase 3 — Persistence writer and failure/recovery policy

- **Objective:** Turn classified outcomes into durable evidence and correct cached current state.
- **Likely components/files:** PingLog writer, Monitor cache updater, state-policy service, persistence retry handling, structured outcome logging.
- **Dependencies:** Phases 1–2; D3 for deletion interactions.
- **Deliverables:** insert→conditional cache update ordering, N=3/M=1 policy, client-generated PingLog `_id` retry behavior, no-broadcast-before-persistence rule, sanitized error fields.
- **Verification criteria:** threshold/recovery sequences pass; fault injection proves insert failure suppresses cache/broadcast; stale completions do not overwrite newer state.
- **Potential failure scenarios:** crash between insert and cache update; ambiguous insert retry duplicates history; stale snapshot after update. Same-ID retry, recency guard, snapshot checks, and reconciliation mitigate.

### Phase 4 — Scheduler, executor, and lifecycle synchronization

- **Objective:** Run checks at configured intervals with bounded concurrency and correct administrative behavior.
- **Likely components/files:** scheduler registry/reconciler, bounded executor/queue, per-Monitor single-flight guard, administrative abort registry, shutdown coordinator.
- **Dependencies:** Phase 3 writer; Monitor service hooks from Phase 5 or a minimal internal registration interface for engine-only tests.
- **Deliverables:** boot reconstruction, fixed-slot advancement, missed-slot coalescing, initial jitter, global cap, stale-drop metrics, pause/update/delete cancellation.
- **Verification criteria:** fake-timer and delayed-target tests prove no overlap, cap enforcement, no catch-up burst, single registry entry per Monitor, and correct restart behavior.
- **Potential failure scenarios:** timer leaks after update; restart thundering herd; queue grows unbounded during target outage. Idempotent registry operations, staggering, bounded queue, and coalescing are required.

### Phase 5 — Express Monitor API and statistics

- **Objective:** Expose management and read APIs without coupling HTTP handlers to execution internals.
- **Likely components/files:** routes, validation middleware, Monitor service/controller, statistics service, dashboard-summary service, error middleware, rate-limit/auth hooks per D1.
- **Dependencies:** Phases 1, 3, 4; D1/D3/D5 decisions.
- **Deliverables:** §9 endpoints, owner scoping if applicable, scheduler sync after commits, sanitized error envelope, keyset history, uptime/average calculations, dashboard summary.
- **Verification criteria:** Supertest-style integration tests cover CRUD, activation, duplicate 409, validation 400, not-found 404, pagination, stats fixtures including empty windows, and scheduler sync side effects.
- **Potential failure scenarios:** database commit succeeds but scheduler sync fails; cross-owner data leaks; update creates duplicate schedule. Registry reconciliation, owner-scoped queries, and idempotent registration mitigate.

### Phase 6 — Real-time delivery, observability, and self-health

- **Objective:** Deliver persisted outcomes to dashboards and make engine behavior operable.
- **Likely components/files:** Socket.IO broadcaster, outcome event publisher, structured logger configuration, metrics, error reporting integration, live/ready health endpoints.
- **Dependencies:** Phases 3–5; D1 for socket authorization/scoping.
- **Deliverables:** `monitor:status` only after persistence, scoped rooms or broadcast policy, check/transition/queue/DB metrics, safe structured logs, readiness reporting.
- **Verification criteria:** socket client receives events only for persisted checks; disconnect/reconnect falls back to REST truth; `/health` ready/degraded behavior verified with MongoDB up/down.
- **Potential failure scenarios:** phantom dashboard updates from pre-persistence broadcast; log leakage of URLs/secrets; health endpoint triggers expensive work. Enforce ordering, redaction, and a bounded DB ping.

### Phase 7 — Hardening, reconciliation, and failure drills

- **Objective:** Prove recovery from partial failures and operational edge cases before production.
- **Likely components/files:** cache reconciler, orphan sweep, registry reconciler schedule, load/fault test suites, runbook updates, Atlas performance review.
- **Dependencies:** Phases 1–6; D8 tier selected for staging.
- **Deliverables:** automated concurrency/scheduler/DB-failure suites, reconciliation jobs, backup/restore drill evidence, TTL verification, updated operational thresholds.
- **Verification criteria:** §10.6 acceptance criteria pass; crash-between-writes is repaired; DB outage degrades cleanly; load test stays within Atlas/connection budgets.
- **Potential failure scenarios:** orphan PingLogs after hard delete; stale Monitor cache; clock jumps; Atlas connection exhaustion. Sweep, recency guard, monotonic timing, and pool budgeting mitigate.

### Phase 8 — Scale-out readiness (D6/D8 evolution)

- **Objective:** Remove the single-scheduler limitation without corrupting check history.
- **Likely components/files:** schema migration for stable `checkId`, unique sparse index, BullMQ/Redis or leader-election adapter, worker deployment, Socket.IO Redis adapter if multiple API instances are introduced.
- **Dependencies:** D6 chosen; Redis provisioned if queue-based; D8 tier validated for instance count × pool size and write throughput.
- **Deliverables:** durable delayed/repeatable jobs or equivalent ownership, deterministic job/check IDs, worker retry/acknowledgement policy, duplicate-safe persistence, multi-instance runbook.
- **Verification criteria:** kill the scheduler/worker mid-cycle and prove exactly one PingLog per scheduled slot; run two instances in staging without duplicate target calls or distorted uptime.
- **Potential failure scenarios:** random job IDs do not dedupe across schedulers; Redis data loss or eviction; queue redelivery duplicates outcomes. Deterministic `checkId`, database unique constraint, bounded retries, and Redis durability settings are mandatory.

---

## 14. Consistency notes and implementation guardrails

1. **Schema remains Activity 2’s.** Monitor/PingLog field names, enums, index set, 35-day TTL working assumption, and query patterns in this document are taken from `DATABASE_DESIGN.md`.
2. **Activity 1 behavior is preserved.** Exact `expectedStatus` matching, timeout recording, response-time measurement, history APIs, Socket.IO after checks, interval floor, and `timeout < interval` remain intact.
3. **Current-status caching is intentional.** Activity 2 refined Activity 1 by caching latest state on Monitor; §5 defines how that cache is thresholded without rewriting PingLog truth.
4. **No Redis assumption.** BullMQ is discussed only as a future option; MVP works without Redis.
5. **No silent D1/D2/D3/D5/D6/D8 resolution.** §12 gives recommendations and working assumptions while preserving the decisions as open.
6. **No target secrets in MVP.** There are no Monitor fields for target credentials, custom headers, or request bodies. Safe execution therefore sends none.
7. **Mongoose is not the only validator.** Mongoose models implement Activity 2’s application/data contracts, while MongoDB `$jsonSchema` remains the database backstop for strict types/ranges.
8. **Execution-time SSRF validation is non-negotiable.** Creation-time checks improve UX and early rejection; they never replace per-check and per-redirect validation.

---

*End of Activity 3 deliverable. Analysis only — no application code, configuration, dependencies, prior documents, Git configuration, or commits were created or modified by this assessment.*
