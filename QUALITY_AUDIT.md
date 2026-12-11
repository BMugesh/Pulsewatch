# PulseWatch Quality Audit

**Activity:** 5 — Independent critical engineering review
**Role:** Senior Software Architect / Backend Engineer / Security Reviewer / Database Engineer / QA Engineer
**Documents audited:** `ENGINEERING_ASSESSMENT.md` (Activity 1), `DATABASE_DESIGN.md` (Activity 2), `BACKEND_MONITORING_ASSESSMENT.md` (Activity 3), `INTEGRATION_ASSESSMENT.md` (Activity 4)
**Status:** Analysis only. **No application code exists and no proposed control is implemented.** This audit does not approve the prior assessments; it challenges them.

---

## 0. Auditor’s verdict

The four documents together describe a plausible MVP architecture: React + Express + MongoDB Atlas (Mongoose) + Socket.IO, REST as source of truth, backend-calculated metrics, execution-time SSRF controls, a fixed-slot scheduler, thresholded status, and keyset history. The later documents (2–4) are substantially more rigorous than Activity 1 and correctly supersede several Activity 1 sketches.

They do **not** yet constitute an implementation-ready specification. The blockers are not cosmetic:

1. **Identity/authorization (D1) is unresolved**, yet it determines the schema (`ownerId`), the unique-index variant (M4), list index (M5), every API/socket scope, quotas, CORS credentials, and CSRF posture. Building before D1 risks a schema/index rewrite or, worse, an inadvertently public unauthenticated prober.
2. **Delete semantics (D3) are unresolved**, yet Activity 1 recommends “soft-delete by `isActive=false`,” which conflates deletion with pause and contradicts the later pause/delete distinction. The DELETE contract (200 vs 204), `deletedAt`, cascade/transaction needs, and UI copy cannot be finalized.
3. **Three dashboard capabilities are promised by the UX narrative but have no API contract:** fleet-wide overall uptime, a global recent-activity feed, and backend incident derivation. Activity 4 correctly flags them; they remain gaps, not features.
4. **Idempotency is described at two different levels of rigor.** Activity 2 proposes a random UUID `checkId` per tick; Activity 3 correctly requires a *deterministic* `checkId` derived from monitor + slot. Only the deterministic form protects against multi-scheduler duplication. The random-UUID text must be treated as superseded.
5. **Several operational numbers are proposals presented with false precision** (executor cap 50, stale-work bound `min(30s, interval/2)`, polling fallback 30s). None is derived from a stated scale target, Atlas tier, or load test.
6. **Retention (35-day TTL) genuinely supports the documented 24h/7d/30d windows** — that part is sound — but it does **not** support any longer trend/uptime claim, and several documents flirt with “long-term” language. The product contract must say “up to 30 days of recorded-check history” explicitly.
7. **Security design is strong on paper for SSRF** (execution-time validation, IP pinning, per-hop redirect revalidation, proxy-env bypass rejection) **but entirely unimplemented and untested.** D1 absence means the API, as specified, is an unauthenticated server-side prober if deployed reachable. That is a Critical deployment blocker, correctly identified in the documents, but it means “security” readiness is *not ready* until D1 + controls exist and are tested.

**Bottom line:** Database and backend *designs* are conditionally ready to implement behind a decision gate; frontend *design* is conditionally ready; API integration, security, testing, MVP delivery, and production deployment are **not ready** until the P0 items in §9–§10 are resolved and evidenced.

### Evidence discipline used in this audit

- **Verified fact:** observed in the repository working tree at audit time (files, sizes, absence of code).
- **Proposal:** stated in Activities 1–4 as a design/recommendation/working assumption.
- **Reviewer recommendation:** this audit’s own correction or decision recommendation.

Line references below cite the source documents so claims can be re-checked without trusting the auditor.

---

## 1. Verified current state

| Fact | Evidence |
|------|----------|
| Repository contains documentation only: four assessment Markdown files plus a placeholder `README.md` (and tooling metadata). | Directory listing at audit start; Activities 2–4 state the same. |
| `ENGINEERING_ASSESSMENT.md` — 32,938 bytes / 618 lines (unchanged through Activities 2–5). | File metadata; read lines 35–204, 459–618. |
| `DATABASE_DESIGN.md` — 47,130 bytes / 772 lines. | File metadata; Activities 3–4 cite its fields/indexes verbatim. |
| `BACKEND_MONITORING_ASSESSMENT.md` — 117,990 bytes / 1,642 lines. | File metadata; read §5–§6, §10.6, §11–§13. |
| `INTEGRATION_ASSESSMENT.md` — 111,480 bytes / 1,674 lines. | File metadata; read §12–§15 and decision tables. |
| No `package.json`, React source, Express server, Mongoose models, `.env*`, migrations, or tests exist. | Absence in working tree; every gap table row in Activities 3–4 says “Missing.” |
| Working tree clean except this audit file (to be added untracked, uncommitted). | `git status` at audit start: clean on `main...origin/main`. |

Therefore every “current state” below is **Missing/Not implemented**. Any sentence in Activities 1–4 using present tense for a feature (“emits,” “stores,” “validates”) describes the *proposal*, not the repository.

A documentation-hygiene note: Activity 1 ends with a “Next Steps” checklist marking implementation items `[x]` (lines 609–616: schema design, API design, WebSocket implementation, test plan, deployment scripts) while the same document’s gap analysis says everything is Missing. Those checkmarks refer to *documentation activities*, but a careless reader will misread them as implemented features. This audit treats them as documentation-complete only. **Recommendation:** annotate that checklist as “documentation tasks,” not delivery evidence. (P2, §10.)

---

## 2. Cross-document consistency audit

Verdict per topic: **Consistent** (later docs align), **Superseded** (Activity 1 sketch refined by later docs — later wins, but the old text remains a trap), or **Contradiction/Gap** (must be resolved before implementation).

| # | Topic | Finding | Classification |
|---|-------|---------|----------------|
| C-01 | Technology stack | React + Node/Express + MongoDB Atlas + Mongoose + Socket.IO is consistent across all four documents. No document proposes a different stack. SSE is discussed only as a future alternative (Activity 4 §6). | Consistent |
| C-02 | Monitor/PingLog fields | Activity 1 sketches minimal fields (Monitor: name/url/method/interval/timeout/expectedStatus/isActive/createdAt/updatedAt-optional; PingLog: monitorId/status/statusCode/responseTime/errorMessage/checkedAt). Activity 2 adds cached telemetry (`currentStatus`, `lastCheckedAt`, `lastStatusCode`, `lastResponseTime`, `lastErrorMessage`, `consecutiveFailures`, conditional `ownerId`) and PingLog `errorType`/`metadata`, and makes `updatedAt` required-for-config-edits semantics explicit. Activity 3 consumes Activity 2 fields; Activity 4 maps them. Activity 1’s field table must not be implemented literally. | Superseded (A2 wins) |
| C-03 | Intervals/timeouts | Floor 10s, max 86,400s; timeout 100–300,000ms and `< interval×1000`; defaults 60s/10,000ms/200. Consistent in A2 §3.1, A3 §2.5/§9, A4 §5. Activity 1 states the floor and `timeout<interval` (“recommended”) — A2/A3 correctly harden to enforced rules. | Consistent (A1 softened, later hardens) |
| C-04 | Health status definitions | Stored `currentStatus ∈ {unknown, up, down}`; display adds **Paused** from `isActive=false`. Consistent A2 §3.3, A3 §5, A4 §2.10/§8.4. Activity 1’s badge list (up/down/paused/unknown) is compatible as *display* states. | Consistent |
| C-05 | Failure/recovery thresholds | A3 defines N=3 failures to `down`, M=1 success to `up`, counter reset on success (A3 lines 530–545). A1 mentions an *optional* threshold; A4 repeats N=3/M=1. **Risk:** count-based thresholds have wildly different time meanings (10s interval → ~30s to Down; 1h interval → ~2h still “Up” after first failure, A3 line 550). The documents acknowledge this but ship the count-only policy without a time-based guard. That is a product-correctness risk, not a typo. | Consistent, but policy risk (see §4.3) |
| C-06 | Scheduler | A1: per-monitor `setInterval` or single `nextCheckAt` tracker (lines 154–163). A3 replaces this with a fixed-slot `setTimeout` chain + executor + reconciler and explicitly rejects naive `setInterval` (A3 line 266). A4 assumes A3. A1 text must be treated as superseded; implementing A1 literally reintroduces drift/bunching the A3 design exists to avoid. | Superseded (A3 wins) |
| C-07 | `checkId` generation | **Material disagreement.** A2 §6.5 (lines 438–441): “engine generates a `checkId` (UUID) per scheduled tick.” A3 §6.4 (lines 693–707): a random UUID “is not sufficient when two schedulers can create the same scheduled tick”; `checkId` must be *deterministic* from monitor ID + canonical slot (+ optional config version), with unique sparse index. **A3 is correct; A2’s random-UUID sentence is wrong for the multi-instance purpose and must be struck/superseded in the implementation contract.** Under single-instance MVP either works for retry dedupe, but only deterministic protects scale-out. | Contradiction — A3 wins, A2 text dangerous if implemented literally |
| C-08 | Indexes | A2 launch set: monitors M1 `_id`, M2 partial `{isActive:1}`, M3 `{createdAt:-1}`, M4 unique (variant by D1), conditional M5 `{ownerId:1,isActive:1,createdAt:-1}`; pinglogs P1 `{monitorId:1,checkedAt:-1}`, P2 TTL `{checkedAt:1}` 35d. A3 adopts exactly this; A4 references it. A1 lists only `{isActive}`, `{monitorId}`, compound, TTL (30d example) — superseded. **Open:** M4/M5 variant blocked by D1; P1 lacks `_id` tie-breaker in index key (sort is `checkedAt desc, _id desc` — Mongo will sort by `_id` within equal `checkedAt` only if the index order supports it; see §3.3). | Consistent A2→A4; D1-blocked variant |
| C-09 | TTL retention | A1: “e.g., 30 days” (lines 74, 90, 475, 604). A2: 35 days / `3024000`s with explicit rationale (30d windows complete). A3/A4 adopt 35d as working assumption D2. **Material:** a 30-day TTL makes day −30 of a “30d” window silently incomplete. A2’s correction is right; A1’s 30d must be read as superseded. D2 still needs confirmation before index creation because changing it later changes product guarantees (A3 line 1539). | Superseded (35d wins); D2 confirm P0 |
| C-10 | API endpoints | A3 §9 is the contract: POST/GET list/GET one/PUT/PATCH-active/DELETE/logs/stats/dashboard summary/`/health`. A4 §5.1 mirrors it exactly, including conditional `200` soft-delete vs `204` hard-delete. A1’s CRUD list matches names but predates stats/summary/active sub-resource and error-envelope detail. **No endpoint name conflicts.** Manual “run check now” correctly absent everywhere. | Consistent (A3 wins) |
| C-11 | Authentication/`ownerId` | All documents agree D1 is unresolved and list identical consequences. No document silently picks single- vs multi-user. **Consistency is good; completeness is the problem** — see §5.1. | Consistent (unresolved) |
| C-12 | Monitor lifecycle | Create→Unknown→(checks)→Up/Down; pause via `isActive=false`; resume; edit replaces config; delete TBD (D3). Consistent A2→A4. **A1 line 102 (“soft-delete by setting isActive=false”) contradicts the later model** where pause and delete are distinct operations with distinct UI/retention semantics. If implemented literally, “deleted” monitors remain resumable and visible in history queries — a data-model bug. Treat A1 line 102 as superseded. | Contradiction A1 vs A2–A4 — later wins |
| C-13 | Real-time events | Activities 1–4 converge on `monitor:status` after persistence. Payload grows legitimately: A1 `{monitorId,status,statusCode,responseTime,checkedAt}` → A3/A4 add derived `currentStatus` (required for transition detection). A4 adds recency guard (`event.checkedAt >= cached lastCheckedAt`) and “no replay; reconnect refetches REST.” **Gap:** no event sequence/id field is specified, so duplicate/redelivered events can only be filtered by timestamp comparison, which is lossy at equal timestamps (see §6.3). | Mostly consistent; dedupe gap |
| C-14 | Frontend state | A1: React Query for server state, hooks per concern. A4 formalizes cache ownership, URL state, optimistic-pause-only rule, owner-scoped keys. Consistent. A4 §14 correctly keeps transport (R1) and refresh interval (R2) unapproved. | Consistent |
| C-15 | Error handling | A3 envelope `{error, details[{field,message}]}` + status mapping (400/401/403/404/409/429/503). A4 §5.5 mirrors it, adds no-blind-retry rules for POST/PUT/DELETE. A1’s `{error:"message"}` sketch is superseded by the detailed envelope. **Residual:** exact stats/summary field names are still “concepts” in A4 §5.3 — the wire contract is not byte-freeze ready (see §6.1). | Consistent direction; field-name freeze pending |
| C-16 | Timeout PingLog shape | A1 line 169: timeout ⇒ `statusCode: null`. A3 §4.6 (line 478): timeout ⇒ status code “if final headers were obtained; otherwise null.” A3 is more precise; A1’s blanket null is superseded. Implementers following A1 would drop diagnostic status codes. | Superseded (A3 wins) |
| C-17 | Method enum | A2 schema enum includes POST/PUT/PATCH/DELETE. A3/A4 recommend GET/HEAD-only MVP execution (D5) while retaining the enum. **Trap:** if the enum ships enabled, the UI/API will offer mutating probes against third-party targets with empty bodies — side-effect abuse. Enum presence ≠ MVP enablement must be explicit in code/config, not just prose. | Consistent recommendation; implementation trap |
| C-18 | “Overall uptime” / recent activity / incidents | A1 dashboard fiction (KPIs, grids, incident lists) implies these exist. A3 summary contract includes counts/avg-last/failures-last-hour but **no fleet uptime field and no global feed**; A2 explicitly defers the cross-monitor `{status,checkedAt}` index (“no v1 screen needs it,” line 346) while §8.7 still sketches `failuresLastHour` via P2. A4 honestly flags all three as gaps. **Any implementation that fabricates them client-side from partial pages will be wrong.** Explicit contracts required (§6.2). | Gap (correctly flagged in A4) |
| C-19 | Configuration versioning | A3 repeatedly invokes “configuration version/snapshot” (lines 242, 350, 382, 700) for admin-abort and future `checkId`, but **no such field exists in the A2 schema** (only `updatedAt`, which per-check updates must not bump and config edits bump — too coarse and clock-dependent to serve as a version). Snapshot identity is therefore underspecified: in-process object identity may suffice for single-instance MVP, but the documents never say so, and the D6 deterministic `checkId` recipe includes “optionally a configuration version” without defining its source. | Gap / underspecification |
| C-20 | PUT semantics | A3: PUT = full replacement (defaults only where contract says); A4 form submits complete mutable config. A3 line 1132 also mentions “merging defaults/existing values for partial updates” for timeout validation — in tension with strict full-replacement. If PUT requires all fields, merge language is dead; if partial fields merge, it is PATCH semantics under a PUT name. Must pick one and freeze validation rules. | Minor contradiction — clarify P0 |
| C-21 | List pagination/filter/search | A2 §6.6: keyset preferred, `skip/limit` tolerable for small monitor lists. A3 §9: keyset for consistency, `createdAt` desc default, `isActive`/`currentStatus` filters, **name search deferred**. A1 promises name filter/search (lines 100, 268) and A4 UI narrative mentions search/filter — implementing search by filtering a partial page is explicitly wrong (A4 line 762). Search needs its own backend contract or explicit omission. | Gap (search) |
| C-22 | Dashboard “average response time” | A2 §8.7/A3 §9.5/A4 §4.2 agree: summary average = mean of *latest* cached `lastResponseTime` over checked active monitors. This is **not** a windowed average and will be dominated by slow 1h-interval monitors’ stale values. A4 correctly requires labeling “avg last response time.” Any UI calling it “average response time” unqualified misleads. Null (no checked monitors) must render “No data,” never 0. | Consistent; labeling risk |

**Net consistency judgment:** Activities 2→3→4 form a coherent chain with deliberate refinements. Activity 1 is a superseded sketch in at least six load-bearing places (fields, scheduler, TTL value, delete-as-pause, timeout shape, search promise). The danger is not that the documents disagree maliciously — it is that an implementer (or a code generator) reading Activity 1 first will build the wrong thing. **The implementation contract must explicitly state the precedence rule A4 §1.1 already asserts (later refinement governs) and list the superseded A1 items.** P0 documentation fix, zero code cost.

---

## 3. Database audit

### 3.1 Schemas

**Monitor (A2 §3.1).** Sound core: normalized URL, bounded numerics, cached telemetry, `consecutiveFailures`. Auditor concerns:

- **`ownerId` required-vs-nullable is D1-dependent.** A2 says “omit/null for single-user; required+indexed if multi-user.” MongoDB schema validation + unique index M4 behave differently across those choices (a unique index over a mostly-null field needs `partialFilterExpression` care or it will collide nulls). This cannot be “designed to support both” for free: the M4 variant and `$jsonSchema` `required` list differ. D1 must precede index/validator freeze (already stated; still P0-blocking).
- **No `deletedAt`** — correct only if D3 chooses hard-delete or pause-as-delete. If D3 chooses soft-delete-distinct, schema migration is required. The documents know this; the audit reiterates that D3 is therefore a *schema* decision, not merely an API decision.
- **No configuration version field** (see C-19). `updatedAt` cannot double as an optimistic-concurrency token: it is a wall-clock timestamp with millisecond ties, bumped only on config edits, and absent from the API representation semantics for concurrency. If concurrent edits matter (two tabs/users editing one Monitor), neither A3 PUT nor A4 form defines a precondition (`If-Match`/version check). Last-writer-wins is the implicit policy — acceptable for single-user MVP if stated, unacceptable if unstated under multi-user. **State the concurrency policy explicitly (P1, P0 if multi-user).**
- **`lastErrorMessage` ≤500 sanitized** is good; enforcement point (writer-side scrubbing + DB cap) must survive the Mongoose-coercion risk A3 already names.

**PingLog (A2 §4.1).** Immutable append-only, `errorType` required-on-failure, `responseTime` always present, sanitized `metadata` — sound. Concerns:

- `finalUrl` in metadata (≤2048, “credentials/query secrets stripped”) is a leakage liability: query strings routinely carry tokens (`?token=`, `?key=`, signed URLs). “Strip secrets” needs a concrete rule (drop query entirely? allowlist params?) or the field should be dropped for MVP. **Recommendation: drop `finalUrl` query component by default; store scheme/host/path only, or omit the field. (P1 security/data-minimization.)**
- No `checkId` field in launch schema — correct for single-instance MVP, but the D6 migration (field + unique sparse index + backfill semantics for historical logs) should be sketched now so the migration is not designed under incident pressure later. P2.

### 3.2 Indexes

Launch set (P1 `{monitorId:1,checkedAt:-1}`, P2 TTL) is appropriately minimal. Findings:

- **Keyset tie-breaker mismatch (real bug risk).** History sort is `checkedAt desc, _id desc` (A2 §8.4, A3 §9), cursor predicate uses `(checkedAt,_id)`. P1 is only `{monitorId:1, checkedAt:-1}` — no `_id` in the key. MongoDB can still return `_id`-ordered results for equal `checkedAt` only by sorting/falling back; the claimed O(log n + page) keyset efficiency (A2 line 450) is not guaranteed by P1 alone when timestamps collide (common at 10s intervals with ms resolution? collisions are rare but non-zero, and clock granularity/`checkedAt` set at completion batching increases ties). **Correction: either extend P1 to `{monitorId:1, checkedAt:-1, _id:-1}` (third key cost per insert — justify by `explain()`), or define cursor ordering strictly by index order and accept a blocking sort for tie groups. Decide with `explain("executionStats")` evidence at expected volume (P1).**
- **M3 `{createdAt:-1}` vs filtered lists.** With `isActive`/`currentStatus`/owner filters, M3 alone does not serve equality+sort; M5 covers the multi-user owner+active case but not `currentStatus` filters or single-user filtered sorts. Monitor counts are small, so scans are tolerable — but the documents should stop implying index-served filtered pagination. State the expected monitor-count ceiling where scans remain acceptable (P2).
- **Global queries have no index.** `failuresLastHour` (A2 §8.7) scans P2 range `checkedAt >= now-1h` then filters `status` in memory — fine at 1h slice sizes A2 assumes, but the recent-activity feed (if built) over all statuses/monitors needs its own access-path decision (P2 reverse scan with owner join problem: PingLogs carry no `ownerId`; scoping a global feed by owner requires either denormalizing `ownerId` onto PingLog or joining through Monitors — **neither is designed**. This is why the feed is a contract+schema decision, not a frontend task. See §6.2.)
- **TTL index `expireAfterSeconds: 3024000`** is arithmetically correct for 35 days.

### 3.3 Pagination and query performance

Keyset for history: correct choice; `skip` correctly rejected (A2 §6.6, A3 line 1246). Remaining risks: (a) tie-breaker index issue above; (b) stats aggregations over 30d at 10s interval = 259,200 documents per monitor per query — P1 range scan + `$group` is fine, but *fleet* aggregations (if overall uptime is adopted) multiply by monitor count and need `explain()` proof on the chosen Atlas tier (D8); (c) dashboard summary is multiple count queries + a PingLog range count — acceptable, but `generatedAt` does not make them atomic (A4 §4.1 acknowledges). Fine for MVP if freshness is labeled.

### 3.4 Growth, retention, and whether 35 days “genuinely supports” requirements

Growth math (A2 §6.4) is honest: 100 monitors @60s ≈144k/day ≈5.0M/35d; 100 @10s ≈864k/day ≈30M/35d; 1,000 @60s ≈50M/35d. TTL bounds storage by rate×35d regardless of service uptime. **Audit corrections:**

- The binding constraint at 30–50M docs is not raw GB but **index working set + TTL delete churn + insert IOPS**. A2 §6.4 says this (“index working set first”) — good — but no Atlas tier (D8) exists to validate it against. Retention is therefore *arithmetically* sufficient and *operationally* unproven. (P1: tier sizing proof before production.)
- **35d supports exactly the documented windows (24h/7d/30d) with 5d buffer — genuinely sufficient for those, and nothing longer.** Any copy promising 90-day uptime, year-over-year trends, or “all-time” stats would be false. A1 line 91 (“consider archiving… if long-term trend analysis is needed”) and A2 §4.4 correctly scope this out. The product requirement to freeze is: *maximum analytics window = 30 days; raw history = 35 days; longer requires rollups (D7).* If stakeholders expect more, retention must change *before* launch (retroactive backfill is impossible). **D2/D7 confirmation is P0 because it is irreversible for data not yet collected.**
- Uptime denominator = *recorded* checks (A2 §8.5). Paused periods, scheduler downtime, dropped stale work (A3 §6.1), and executor saturation all create gaps that flatter uptime. The documents disclose this; the UI must label it (A4 does). Auditor addition: **dropped/coalesced counts (A3 metrics) should bound/reconcile the denominator** — e.g., stats response could include `droppedChecks` in-window so “70% of recorded” is auditable. Without it, an overloaded executor silently inflates uptime. (P1.)

### 3.5 Concurrent updates and referential integrity

- Cache update recency guard (`lastCheckedAt` null or ≤ new `checkedAt`) prevents stale overwrites within one process (A2 §8.8, A3 §8.3). Under multi-instance scheduling (unsafe until D6) the guard still allows *duplicate* PingLogs — guard protects cache, not history integrity. Correctly scoped in A3; keep deployment constraint explicit.
- **Counter atomicity gap:** `consecutiveFailures` threshold policy requires read-modify-write of `currentStatus`+counter based on prior state. A3 §8.3 leans on single-flight-per-monitor + recency guard. Within one process that holds; across a registry bug (double registration) or future workers it races. The deterministic-`checkId` + unique-index design (D6) plus conditional-update-on-snapshot is the eventual fix; for MVP the single-process invariant must be *tested* (no-overlap acceptance criterion A3 §10.6.7 exists — good).
- Hard-delete cascade via transaction assumes replica set (D8). On a tier without transactions (e.g., standalone/dev), the design needs the fallback A2 §6.3 mentions (idempotent cleanup + orphan sweep). **Do not let “transactional cascade” become an implicit tier requirement discovered at implementation.** (P1, ties to D8.)
- Orphan sweep is correctly specified as backstop, not primary mechanism.

---

## 4. Backend audit

### 4.1 Scheduler correctness

A3’s fixed-slot design (advance by whole intervals from intended slot, coalesce missed slots, jitter `min(interval,60s)`, startup reconstruction from `lastCheckedAt`) is the right replacement for `setInterval`. Residual races/risks the documents under-specify:

- **Slot identity after interval change.** A3 line 199: interval-only change lets in-flight finish, recomputes subsequent slots. But the in-flight check’s slot vs new interval phase alignment is undefined (phase reset? preserve anchor?). Two reasonable implementations produce different next-slot times and different deterministic `checkId`s later. **Freeze the phase rule (P1).**
- **Jitter vs deterministic `checkId`.** Initial/recovery jitter randomizes actual execution delay; D6 `checkId` derives from *intended slot*, not execution time — correct — but A3 never states that jitter must not change slot identity. One sentence in the implementation contract prevents a future dedupe bug. (P1.)
- **Clock jumps.** NTP steps backward/forward can stall or burst timers. A3 mentions monotonic timing for `responseTime` but scheduler uses wall-clock slots (`nextSlotAt`). Backward jump → long stall; forward jump → coalescing handles it. Add explicit clock-jump behavior + lateness metrics (A3 line 279 “measure lateness” is necessary but no threshold/alert is defined). (P1/P2.)
- **Restart thundering herd sizing.** Jitter cap 60s helps, but 1,000 monitors overdue after an outage all become “near-term” — executor cap + stale-drop policy (30s/`interval/2`) then silently drops most first checks. Acceptable if counted/monitored; the documents count drops but define no operator alarm threshold. (P1.)

### 4.2 Executor and backpressure

Bounds exist (global cap starting-point 50, bounded queue, per-monitor single-flight, stale-drop). Auditor challenges:

- **Cap 50 is un-derived.** No target scale (monitors? owners? interval mix?) justifies 50. At A3’s own worst case (100 monitors @10s with 10s checks → 100 concurrent needed), cap 50 guarantees systematic dropping — by design, but then uptime denominators lie (see §3.4). The cap must be tied to a stated MVP scale envelope (e.g., “≤N monitors, ≤M owners, min interval mix”) and tuned by load test, not shipped as a magic number. (P0→P1: define envelope pre-implementation; tune pre-production.)
- **Queue bound formula unspecified** (“derived from cap/configuration”). An implementer needs the actual rule (e.g., `2×cap`) or a config contract. Minor but freeze-worthy. (P1.)
- **Admin priority** (pause/update/delete preempt queue) is specified directionally; interaction with fairness/starvation (constant edits starving checks) is unaddressed. Low risk for MVP. (P2.)

### 4.3 Failure detection, recovery, flapping

N=3/M=1 is simple and testable. Auditor objections:

- **Time-blindness at long intervals** (C-05): a monitor on a 1h interval stays “Up” for ~2h of total failure, and “Unknown” for ~2h before first Down. For an uptime product this is arguably the most user-visible correctness issue in the design. A3 §5.4 lists a time-based condition as future work. **Recommendation: decide before MVP freeze whether Down requires `count≥3 AND/OR span≥T` (e.g., first failure + elapsed). If deferred, the UI must show “failing checks: k” prominently so users are not misled by a green badge over 2 red latest checks. (P1 product decision; arguably P0 if hourly monitors are core.)**
- **M=1 recovery flaps:** fail×3 → down, success → up, fail → (count 1, stays up) — badge oscillation is bounded, but incident derivation (failure *runs*) will emit many micro-incidents for flapping endpoints. Incident contract (§6.2) must define minimum run length / merging, or the incidents UI becomes noise. (P1.)
- **Correlated egress failure:** A3 §5.5 honestly notes PulseWatch’s own DNS/egress loss can mark everything Down. Without an egress self-probe/guard, a PulseWatch outage manufactures customer-visible “all down” incidents and corrupts stats. At minimum, metrics + health must distinguish “probe infrastructure impaired.” A full guard is P2; *labeling* is P1.
- **Policy-rejected outcomes increment the counter** (A3 line 541): SSRF-blocked executions count as failures toward Down. Correct anti-gaming choice, but note the interaction: a monitor whose DNS rebinding flips to private will march to Down with `errorType`… which value? Execution-time policy rejection classification (timeout? `other`? `invalid_response`?) is not explicitly mapped in §4.6 table excerpts — **freeze the `errorType` for policy-rejected checks** (recommend a distinct value only via schema enum change; otherwise `other` with sanitized message — but decide). (P1.)

### 4.4 HTTP execution: timeout, DNS, TLS, redirects

A3 §4/§7 is the strongest section in the corpus. Remaining gaps:

- **DNS non-abortability.** A3 acknowledges resolvers may ignore abort and requires racing the deadline + never connecting after expiry. Implementation must also bound *resolver goroutine/task leakage* under repeated timeouts (a slow resolver + 10s-interval monitor = accumulating pending DNS). No bound is specified. (P1: resolver concurrency/timeout config + leak test.)
- **TLS specifics underspecified:** SNI with pinned IP, certificate verification against hostname (not IP), ALPN, and session-resumption behavior are implied by “pinned validated addresses” but not spelled out. HTTP-client defaults differ dangerously here (e.g., connecting to IP literal with wrong `Host`/cert name). **Freeze: connect to validated IP, send original `Host`/SNI, verify cert for original hostname, never downgrade (A3 states downgrade ban — good). (P0 implementation contract detail.)**
- **Redirect semantics:** per-hop revalidation + single overall deadline + limit (limit value not numerically frozen in audited excerpts — freeze it, e.g., 5, with loop detection) + method rewriting rules (307/308 preserve, 301/302 POST→GET — moot while D5=GET/HEAD, but HEAD→GET fallback by some clients must be forbidden or documented). Also: should a redirect to a *different public host* count as success if final status matches? A1/A3 imply final-status comparison; that means monitors can silently drift to a different origin. Acceptable if documented; `finalUrl` host change should at least be metrically visible. (P1.)
- **Body handling:** cap-and-discard is right; HEAD responses with `Content-Length` but no body, and 204/304 edge cases, need classification tests (A3 §10.5 lists slow-drip/oversize — good).
- **Response-time definition variance:** start “after executor grants slot, immediately before safe resolution” (A3 line 436) excludes queue wait — correct — but includes DNS/TLS/redirects. UI copy calling it “response time” overstates server time. Label as “check duration” in tooltips/methods docs. (P2.)

### 4.5 Persistence ordering and write failures

Insert→cache-update→broadcast ordering with same-`_id` bounded retry is correct and well-tested on paper (A3 §10.6.10). Residuals:

- **Ambiguous retry budget:** “bounded” retries with no number/backoff/jitter specified. Freeze: attempts, backoff, and drop behavior + metric. (P1.)
- **Cache-update failure repair:** “next check or reconciliation repairs” — reconciliation cadence/trigger unspecified (startup only? periodic?). A failed cache update after final pre-shutdown check leaves stale badge until next check (up to interval later, max 24h). Acceptable if bounded and monitored; state the bound. (P1/P2.)
- **Broadcast failure:** Socket.IO emit after persistence can still fail (no clients, adapter error). That is *fine* (REST truth + reconnect refetch) but A3 should state emit failure never rolls back persistence and is only metric-logged. Implied; make explicit. (P2.)

### 4.6 Graceful shutdown and worker failure

Ordered shutdown (stop intake → scheduler → bounded in-flight drain/abort → sockets → Mongo) is specified (A3 §3.3). Gaps:

- **Drain bound unspecified:** “bounded” completion/abort needs a number related to max `timeout` (300s worst case!) — waiting out a 300s check on every deploy is untenable; aborting at grace-period end discards work (correctly not recorded as failure). Freeze grace period + deploy expectation. (P1.)
- **Process kill -9 / OOM mid-check:** outcome lost (no PingLog) — acceptable gap, but `checkedAt` gaps then affect uptime denominators silently (see §3.4 dropped-count recommendation).
- **Worker failure == process failure** in MVP (single process). True worker isolation arrives only with D6 queue. Documents should not imply executor recoverability beyond process restart. They mostly don’t. OK.

### 4.7 Multi-instance behavior

Correctly fenced: single scheduler MVP; multi-scheduler unsafe until deterministic `checkId` + unique index (+ queue/leader election semantics designed together). **Auditor hardening:** deployment guardrails must make the unsafe topology hard to reach accidentally — e.g., scheduler-role env flag defaulting off/on explicitly, startup warning when replicas >1 detected via platform metadata where available, runbook prohibition. “Manual discipline alone is fragile” (A3 line 716) deserves an engineering control, not just prose. (P1 pre-production.)

---

## 5. Security audit

Severity reflects *impact if implemented exactly as proposed and deployed reachable*, given **nothing is implemented today**. “Proposed” controls earn no credit until coded + tested.

### 5.1 Findings

| ID | Severity | Finding | Evidence | Required correction |
|----|----------|---------|----------|---------------------|
| S-01 | **Critical** | **Unauthenticated API = open server-side prober if D1 unresolved at deployment.** Anyone reaching the API can create monitors that make the server fetch arbitrary public URLs on schedule (and probe timing/status oracles), read all history, pause/delete others’ monitors. | A1 line 470 (High, “Critical if public”); A3 D1 row; A4 §9. | **P0:** Decide D1 before any non-local deployment. If single-user: bind/trust boundary must be technical (localhost/VPN/mTLS/basic-auth gateway), not “trusted network” prose. If multi-user: authN/Z + owner scoping + quotas before exposure. No exceptions for previews with real egress. |
| S-02 | **Critical** | **SSRF is mitigated by design, not by code.** The A3 design (execution-time validation, any-forbidden⇒reject, IP pinning, per-hop redirect revalidation, proxy-env ignore, metadata/CGNAT/IPv6 coverage) is thorough — and entirely absent from the repo. Classic bypasses (DNS rebinding TOCTOU, redirect-to-private, 0.0.0.0/192.31.196.0-style special ranges, alternate URL encodings, `@` credential confusion, URL parser differentials between validator and HTTP client) live in implementation details the documents cannot fully pin down. | A3 §7 (lines 784–941); A1 line 466 Critical. | **P0 gate:** implement validator+connector as one reviewed unit; SSRF corpus (§7) must pass 100% with “no outbound connection observed” assertions (not just error-shape assertions) before any network-exposed run. Add URL **parser-differential tests** (validator vs client must agree on host). Defense-in-depth egress firewall (A3 line 924) is P0 for production, P1 for private MVP. |
| S-03 | High | **ownerId isolation is conditional prose.** Cross-owner `404` concealment, owner-scoped queries/sockets, cache-key scoping are specified *iff* multi-user — but if the team ships single-user schema then “adds users later,” historical monitors have null owners and every query must be backfilled/rescoped. | A2 §3.1/§7; A3 §9; A4 §9.2. | **P0 (with D1):** record the tenancy decision *and* the migration path if deferred. If deferring multi-user, state explicitly that MVP is single-tenant forever-or-migrate, with data-migration cost accepted. |
| S-04 | High | **Socket authorization undefined until D1/R1.** Broadcast-to-all is acceptable single-user; under multi-user, global `io.emit` leaks every tenant’s monitor IDs/statuses/timing to every socket. Room-join authorization, handshake expiry mid-connection (revoked session socket keeps receiving?), and per-socket rate limits are sketched (A4 §10.9) but unimplemented and partly undecided. | A1 lines 336–340 (broadcast ok single-user); A3 §9.3/Phase 6; A4 §9–§10. | **P0 with D1:** handshake auth + server-side room authorization + disconnect-on-logout/session-expiry + authz re-check policy for long-lived sockets. Default-deny: no room join without proven ownership. |
| S-05 | High | **CSRF posture depends on undecided auth mechanism.** Cookie auth without anti-CSRF tokens + `SameSite` analysis = state-changing GET-adjacent risk (PATCH/PUT/DELETE are not simple requests, which helps, but form/login CSRF and socket-handshake CSRF remain). Bearer-token auth shifts risk to token storage (XSS ⇒ theft). Neither is chosen. | A4 §9.4/§10.3. | **P0 with D1:** freeze mechanism + storage + CSRF defense together. Auditor preference if multi-user: HttpOnly/Secure/SameSite session cookie + origin check + CSRF token for mutations; never `localStorage` tokens. |
| S-06 | Medium | **Abuse controls (rate limits, per-owner caps, create/update throttles) are specified as P0-before-public/P1-local — i.e., optional for the likely first deployment.** Interval floor (10s) + duplicate guard limit per-monitor abuse, but monitor *count* is uncapped in single-user design; a compromised/abusive account (or XSS-driven session) can still saturate executor/Atlas (see §4.2) or hammer one target via many distinct URLs/query-variants (duplicate guard is exact normalized URL+method; `?v=n` variants bypass). | A3 §7.8/§9.3, line 1503; A2 §6.2 caveat. | **P1:** global + per-owner monitor caps and create-rate limits even single-user (protect the host, not just tenants). Consider near-duplicate URL guidance in UI. |
| S-07 | Medium | **Information disclosure oracles.** Create-time prevalidation error detail + scheduled-check `errorType`/timing let an attacker distinguish DNS-failure vs timeout vs TLS vs status-mismatch for arbitrary *public* hosts, and (if private ranges were ever reachable) internal topology. Public-host probing is the product’s purpose; the risk is *rate/volume* (S-06) and any future private-range loosening. Also `finalUrl` query leakage (§3.1) and verbose timing (`responseTime` precise ms) aid fingerprinting. | A3 §7–§8; A2 §4.2. | **P1:** keep create-time errors generic (don’t echo resolved IPs/classes beyond “destination not allowed”); drop/sanitize `finalUrl` query; accept timing precision as product-inherent under authenticated use. |
| S-08 | Medium | **Audit logging is required but undesigned.** A3 requires creation/update/deletion admin audit logs (line 923) yet no schema, retention, tamper-resistance, or owner-visibility contract exists. Without it, cross-owner disputes and abuse investigation are impossible; with naive logging, logs themselves leak URLs/timing. | A3 lines 898, 923, 1503. | **P1:** define audit events, fields (actor, action, monitorId, timestamp, outcome — no URLs beyond host maybe), retention, access control. Minimal for MVP; required before multi-user. |
| S-09 | Medium | **CORS/socket-origin and deployment env are P0-before-exposure but unenforced today.** Wildcard-with-credentials mistakes are the classic failure; A4 §10.2 correctly forbids it. Same-origin-first deployment reduces the surface. | A4 §10.2/§10.10. | **P0 at deployment freeze:** exact-origin2026 allowlist from env, no dev origins in prod config, socket CORS parity test. |
| S-10 | Low | **XSS surface is small and well-handled by React defaults** provided `dangerouslySetInnerHTML` stays banned and API strings render as text. Residual: `javascript:` hrefs if monitored URLs become links; CSP absent. | A4 §10.4. | **P1/P2:** CSP (report-only → enforce), banned-innerHTML lint rule, link-scheme allowlist test. |
| S-11 | Low | **Secrets management is process-correct on paper** (server-only `MONGODB_URI`, placeholders in `.env.example`, IP allowlist, least-privilege Atlas user). No repo evidence; rotation/runbook absent. | A2 §7; A4 §10.10. | **P1:** secret-scan in CI once code exists; documented rotation; Atlas allowlist proof in staging runbook. |
| S-12 | Info | **NoSQL injection** via `$`/dotted keys and operator objects is addressed (scalar whitelisting + `$jsonSchema additionalProperties:false`). Socket/query params need the same treatment (A4 §10.6 notes IDs/cursors opaque). | A2 §6.1/§7; A4 §10.6. | Keep as P0 implementation requirement; add operator-object payload tests for *every* endpoint incl. query strings (`?isActive[$gt]=` style) once parsing is chosen. |

### 5.2 SSRF deep-dive (residual bypass thinking)

The A3 policy direction is right; the auditor stresses the places implementations actually fail:

1. **Validator/client parser mismatch.** WHATWG `URL` vs Node `http` request options vs redirect `Location` resolution can disagree on host for inputs like `http://expected@evil`, backslashes, `#` fragments, 0x/octal IP literals, trailing-dot hosts, IDNA/punycode. **One canonical parser** must feed both validation and connection; add differential fuzz cases.
2. **Pinned-IP correctness.** Connecting to a validated IP still needs correct `Host` header + SNI + cert hostname verification (§4.4). Getting this wrong either breaks TLS for virtual-hosted targets (pressure to “fix” by disabling verification — fatal) or silently connects to the wrong vhost. Test with multi-vhost + wrong-host-cert fixtures (A3 lists TLS cases — good).
3. **Redirect method/host drift** (§4.4) and **redirect limit value** freeze.
4. **DNS answer handling:** A3 “any forbidden ⇒ reject all” is strictly safer than filter-to-public. Keep. Also: CNAME-to-private is covered by resolved-address evaluation — keep evaluation on *final addresses*, not names.
5. **Port policy:** documents focus on IP ranges; the product inherently probes arbitrary ports on public hosts (that is monitoring port 443/80/8443…). State explicitly that port reachability to approved public IPs is intended functionality bounded by auth/rate limits — otherwise reviewers will relitigate it per-port. (P2 documentation.)
6. **Egress defense-in-depth:** host firewall denying private/metadata egress (A3 line 924) converts validator bugs from Critical to contained. Strongly recommended as a production P0; it is the only control that survives application bugs.

### 5.3 Security readiness

**Not ready.** Design maturity is high; implemented/tested maturity is zero; D1 (the keystone) is open. No deployment beyond isolated localhost development with a throwaway database is defensible until S-01/S-02 gates pass.

---

## 6. Frontend and API audit

### 6.1 Contract completeness

A3 §9 + A4 §5 give route/method/status/error-envelope completeness rare in assessment corpora. Still missing for a freeze:

- **Exact field names** for stats (A4 §5.3 lists concepts: `uptimePct`, counts, averages, max — names not frozen), dashboard summary (`countsByCurrentStatus`?, `pausedMonitors`?, `failuresLastHour`?, `generatedAt`?), and list envelope (`data`/`nextCursor`/`hasNextPage` assumed for logs; monitors-list envelope less explicit). Frontend model mapping (A4 §2.11/§5.7) isolates this, but integration tests cannot be written against “concepts.” **Freeze a JSON schema/example pack (P0).**
- **Cursor format/opacity:** keyset cursor encoding (base64 JSON? signed?) unspecified. Clients must treat it opaque (A4 does). Server must handle tampered cursors safely (400, no operator injection, no timing oracle). Freeze rules + tests. (P1.)
- **Clock semantics:** `checkedAt` = completion or slot time? A3 measures duration separately; `checkedAt` “when the check ran” (A2) vs slot identity (D6) interaction needs one sentence: `checkedAt` is the persisted outcome timestamp used for ordering/TTL; slot identity is separate. Otherwise DST/clock-skew debates leak into pagination. (P1.)
- **API versioning:** unversioned `/api` for MVP is fine; A4 §5.6 migration note is sufficient. No action beyond “don’t add `/v1` speculatively.”

### 6.2 The three gaps — explicit contract recommendations

**Gap 1 — Fleet-wide overall uptime.**
*Semantics decision first:* check-weighted (all successes ÷ all recorded checks) vs monitor-weighted (mean of per-monitor %). Auditor recommends **check-weighted over an explicit window**, labeled “checks succeeded,” because it matches A2’s denominator discipline and reuses one aggregation. Monitor-weighted can be added later under a distinct field name.
Proposed contract (additive to `GET /api/dashboard/summary` or query param `?uptimeWindow=24h|7d|30d` — prefer explicit fields to avoid recomputing on every summary poll):
```json
"fleetUptime": {
  "window": "7d",
  "windowStart": "…", "windowEnd": "…",
  "recordedChecks": 0, "successCount": 0,
  "uptimePct": null,
  "generatedAt": "…"
}
```
Inclusion rules to freeze with it: active-only vs all monitors (recommend: monitors active at query time, documented — history of since-paused monitors excluded is a known distortion; including them requires owner-history join), owner scope, null-on-zero. **Index/cost:** cross-monitor range aggregation needs `explain()` on P2 (+ monitor filter join); at 10s×many monitors this is the heaviest dashboard query — consider caching/rollup if profiler demands (D7). **Priority: P1 decision; implement only if product requires the KPI. Omitting the KPI (A4’s interim advice) remains acceptable.**

**Gap 2 — Global recent-activity feed.**
Proposed contract (new endpoint, owner-scoped):
```json
GET /api/activity?limit=25&cursor=…&status=success|failure
→ { "data": [ { "pingLogId","monitorId","monitorName","urlHost","status","statusCode","responseTime","errorType","checkedAt","currentStatus" } ],
    "nextCursor": "…", "hasNextPage": false }
```
Critical design points: (a) **owner scoping requires `ownerId` on PingLog or a join** — recommend denormalizing `ownerId` onto PingLog at write time if multi-user (small, immutable, index-friendly; decide with D1 — P0 schema input); single-user can omit. (b) Access path: `{ownerId:1, checkedAt:-1, _id:-1}` compound (new index — justify vs P2 reverse scan + filter; at MVP scale P2 scan with limit pushdown may suffice, but owner filtering without ownerId on PingLog forces post-filter scans of unbounded depth). (c) Never expose full URLs with query secrets — host + monitor name only. **Priority: P1 decision; if omitted, Overview must not label anything “recent activity.”**

**Gap 3 — Incident derivation.**
Proposed contract (backend-derived, per-monitor first; fleet view reuses Gap 2 + monitor grouping):
```json
GET /api/monitors/:id/incidents?from=&to=&cursor=&limit=
→ { "data": [ { "startedAt","endedAt": null|"…","durationSeconds","failureCount","ongoing": bool,"firstErrorType","lastStatusCode" } ], … }
```
Freeze semantics: incident = maximal run of consecutive failures in *recorded* order within window (gaps from pause/downtime do not break or heal a run — adjacent-across-gap failures merge; document this distortion); minimum run length = 1 recorded failure **or** threshold-aligned (recommend: all runs, UI filters micro-incidents; backend returns `failureCount` so frontend can filter honestly); ongoing = run extends to latest recorded check; window truncation flags (`truncatedAtStart`) when a run began before `from`. Derivation cost: bounded window scan on P1 — fine. **Priority: P1; frontend derivation from complete windows acceptable only as interim with identical semantics.**

All three contracts must land in A3 §9-style tables (request/response/errors/auth) before frontend work estimates treat them as included scope.

### 6.3 Real-time correctness (REST vs Socket.IO, stale/duplicate events)

A4’s model (persist→emit→recency-guarded patch→transition refetch→reconnect refetch) is correct in shape. Auditor findings:

- **Equal-timestamp dedupe hole.** Guard `event.checkedAt >= cached.lastCheckedAt` admits duplicates with identical `checkedAt` (redelivery, retry broadcast) and admits an older-id event with same timestamp arriving after newer-id. Without a per-monitor monotonic **sequence or PingLog `_id` in the event**, the client cannot order ties. **Correction: include `pingLogId` (the PingLog `_id`) in every `monitor:status` payload; client ignores `pingLogId <= lastSeenPingLogId` for that monitor (ObjectId monotonicity within process generation is *mostly* time-ordered but must not be over-relied upon across processes — safer: include server `sequence` per monitor or accept REST refetch on tie). Minimum: add `pingLogId` + treat equal-`checkedAt` events as “refetch detail” rather than patch. (P1.)**
- **Summary convergence:** transition-triggered refetch is right; non-transition failures changing `failuresLastHour` will drift the KPI until next refetch/poll — acceptable if KPI timestamp shown (A4 requires freshness labels — good).
- **Reconnect storms:** many tabs/clients reconnecting simultaneously after an outage → refetch thundering herd against summary/list. Add jittered reconnect already in Socket.IO defaults? Verify config; server must rate-limit refetch paths (429 handling exists). (P2.)
- **Polling fallback correctness:** 30s proposal (R2) vs 10s-interval monitors: fallback dashboard can lag 3 missed checks — fine if labeled “polling.” Hidden-tab pause is right. Freeze R2 with the transport decision.
- **Optimistic pause/resume** (A4 §7.9) is the only optimistic mutation — correct scoping. Rollback on error + disabled-while-pending specified. Keep. Note interaction: live event arriving during optimistic pause patch must not resurrect wrong badge — patch logic must respect pending-activation state or simply let server response win. One-line rule needed. (P2.)

### 6.4 Frontend states, responsiveness, accessibility, authorization

A4 §8/§11 requirements are thorough (skeletons, empty≠error, text+color status, keyboard/focus, chart alternatives, 320px/200% zoom). Auditor additions:

- **Stale-data honesty must be systematic:** every panel needs `generatedAt`/last-checked labeling, especially during socket-down polling and API-503 cache retention (A4 §5.5 allows stale reads — ensure UI never shows stale Down counts as current). (P1 implementation checklist item.)
- **Authorization UX:** route guards are navigation only (correctly stated). Add explicit acceptance: no protected query fires before session bootstrap resolves (no flash of prior owner data, no 401-toast storms). (Covered by A4 criteria; keep as gate.)
- **Error-boundary granularity:** panel boundaries good; ensure a chart library crash cannot blank detail config (A4 §2.12 — keep test).
- **Search control:** do not render a name-search box until the backend contract exists (C-21). A disabled “coming soon” search is worse than absence. (P1 product/UX decision.)

---

## 7. Testing and reliability audit

### 7.1 What the proposed criteria get right

A3 §10.6 (12 criteria) and A4 §11.9 (13 criteria) are unusually concrete: SSRF corpus at 100% with no-connection assertions, threshold sequences, cap enforcement, stall recovery, insert-failure broadcast suppression, 7/3→70% fixture, null-empty stats, persistence ordering. A4 adds dashboard consistency, rollback, keyset non-overlap, auth bypass, responsive/a11y. As *implementation acceptance gates* they are a strong start.

### 7.2 Gaps and vagueness (auditor findings; specialist test review pending at draft time — see §12 note)

| ID | Gap | Why it matters | Suggested measurable criterion |
|----|-----|----------------|-------------------------------|
| T-01 | No numeric scheduler tolerances (“within tolerance,” “approx. timeout,” “staggered,” “normal check cycle”). | Untestable as written; CI flakiness or false confidence. | Freeze: timeout abort within `timeout + max(250ms, 10%)` in test env; slot lateness p95 < X ms under defined load; next-slot timing assertions with fake timers + one real-timer smoke. |
| T-02 | No load/stress/soak criteria (executor cap test exists qualitatively; no monitor counts, durations, Atlas metrics, memory/FD bounds). | Cap-50 and tier sizing remain opinions. | Defined load profile (e.g., 200 monitors @10–60s mix, 30 min soak): zero unbounded growth (queue/FDs/memory), drop/coalesce counters reconcile, p95 API latency budget, Atlas CPU/IOPS within tier headroom. |
| T-03 | Network-instability matrix incomplete: packet loss, partial/truncated bodies, slow-drip, connection reset mid-body, DNS SERVFAIL vs NXDOMAIN, TLS alert variants, redirect loops/chains-to-public. | Classification (`errorType`) correctness is the product’s core value. | Corpus test per A3 §4.6 row with expected `status/errorType/statusCode` triples; 100% pass gate. |
| T-04 | Worker/process-kill tests missing (kill -9 mid-check, mid-insert, mid-cache-update, mid-broadcast; restart during shutdown). | Crash windows are where duplicates/stale cache arise. | Fault-injection suite: after kill at each pipeline point + restart+reconcile, invariants hold (≤1 PingLog/slot single-instance, cache eventually = latest PingLog, no phantom broadcast). |
| T-05 | Mongo outage *duration/recovery* untested beyond up/down snapshots (failover, primary step-down, auth failure, pool exhaustion behavior, retry storm). | Real outages are long and flappy. | Chaos test: 5-min Mongo unavailability during checks → zero fabricated PingLogs, bounded retries, clean recovery, no duplicate burst on heal. |
| T-06 | Duplicate-check tests cover same-process retry; multi-instance duplicate scenario correctly gated by D6 but has **no negative test** proving two schedulers *would* duplicate (guardrail test) nor deployment-topology check. | Accidental second instance is the top data-integrity risk. | Startup/topology guard test + staging two-instance *detection* drill (expect duplicates detected by metrics before D6) — or explicit risk acceptance signed. |
| T-07 | Event-delivery failure tests thin: broadcast-after-insert-failure covered; missing: emit-throws, slow consumer/backpressure, client receiving events for since-deleted monitor, duplicate delivery dedupe (ties to §6.3 pingLogId). | UI convergence bugs hide here. | Socket fault suite incl. duplicate/equal-timestamp event → no badge regression; deleted-monitor event ignored. |
| T-08 | Socket.IO reconnection *storms* and server restart with many clients untested. | Outage recovery can DDoS own API. | 100-client reconnect drill: bounded request rate, jitter observed, convergence to REST truth. |
| T-09 | Auth failure matrix conditional on D1: token expiry mid-poll, mid-socket, concurrent tabs, clock-skewed expiry, revoked session socket lifetime. | Long-lived sockets outliving sessions is a classic leak. | Per §5 S-04/S-05 tests once D1 frozen; until then mark criteria *blocked by D1*, not passed. |
| T-10 | SSRF corpus completeness: add parser-differential cases, 0.0.0.0/8 & special registries, IPv6 zone-ids, URL credentials/fragment confusion, redirect method-downgrade, HTTPS→HTTP downgrade attempt, DNS names resolving half-private across two queries (rebind sequence). | Corpus is only as good as its worst omission. | Corpus versioned; 100% reject **with connection-attempt instrumentation** (fake listener on forbidden addresses must see zero connects). |
| T-11 | Retention/TTL long-term: no test that 30d stats remain *complete* at day 30 (boundary), nor TTL deletion observability, nor storage-bound proof at min-interval volume. | Silent incompleteness is the failure mode A2 designed against. | Boundary fixture: checks at day −30d−ε excluded, −30d+ε included; TTL index + count-trend operational check in staging soak. |
| T-12 | Data-consistency invariant (Monitor cache == latest PingLog after reconcile) has no stated test cadence/query. | Cache drift discovered by users. | Reconciliation verification job/test: sampled monitors compare cache vs latest PingLog; zero unexplained mismatches post-reconcile in staging. |
| T-13 | Clock-skew tests absent (NTP step, container time drift, `checkedAt` vs slot divergence). | Ordering/pagination/retention all assume sane UTC. | Fake-clock step tests: no burst, no negative intervals, cursor monotonicity preserved. |
| T-14 | Graceful-shutdown timing unmeasured (drain bound, deploy overlap window with two instances briefly — interacts with D6!). | Rolling deploys briefly run two schedulers = duplicate checks by design until D6. | **Explicit deploy-topology acceptance:** either single-instance cutover with downtime, or accept+detect duplicates during overlap. Currently unaddressed anywhere — P1 process decision. |
| T-15 | Accessibility/responsive criteria qualitative (“pass keyboard traversal”). | Unverifiable sign-off. | Named checks: axe-level automated pass (0 critical/serious), keyboard script, 320px screenshot diff/no-overflow assertion, screen-reader smoke script. |

### 7.3 Production-readiness criteria (proposed gates; no results claimed)

Before production, require recorded evidence for: SSRF corpus 100% (with no-connect proofs); threshold/persistence-ordering suites green; load soak at stated envelope with reconciled counters; Mongo-outage + kill fault drills; backup **restore** drill (not just backup existence — A2 correctly demands; still P1); TTL boundary check; auth bypass suite (D1-dependent); socket reconnect convergence; egress-firewall verification from staging host. Each gate names owner + date + environment. **None of this evidence exists today.**

---

## 8. Architecture decision register (consolidated)

| ID | Decision | Why it matters | Choices | Auditor recommendation | Depends on | Postponement consequence | Blocks MVP? |
|----|----------|----------------|---------|------------------------|------------|--------------------------|-------------|
| D1 | Authentication model & tenancy | Keystone: schema, indexes, API/socket scope, CORS/CSRF, quotas, UI auth flows. Wrong/late choice ⇒ rewrite or public prober (S-01). | (a) Single-user trusted-only; (b) Multi-user accounts with `ownerId`; (c) Single-user now, migrate later. | **(b) if any non-LAN exposure is plausible; otherwise (a) with *technical* trust boundary + explicit “never internet-facing” constraint.** Avoid (c) unless migration cost is formally accepted. Prefer cookie-session design (§5 S-05) if (b). | — (root decision) | Every week deferred keeps schema/index/API/socket design provisional; deployment pressure will eventually force the worst default (ship unauthenticated). | **Yes — blocks schema/API freeze & any networked deployment.** Localhost-only prototyping may proceed behind mock auth seam. |
| D2 | PingLog retention (35d TTL) | Irreversible: uncollected/expired history cannot be recovered; caps all analytics. | 30d vs 35d vs longer+rollups. | **Confirm 35d** (supports 30d windows). Publish product limit “30-day windows.” | D7 (if longer history wanted) | Building 30d TTL then discovering stakeholder expects 90d loses data permanently. | **Yes for index creation** (one-line freeze, do it now). |
| D3 | Monitor deletion semantics | Determines schema (`deletedAt`?), DELETE status/copy, cascade/txn needs, history fate, UI flows. A1’s pause-as-delete conflation must die. | (a) Soft-delete distinct (needs `deletedAt` + read filters); (b) Hard delete cascade (needs replica-set txn or cleanup fallback); (c) Pause-as-delete (reject: ambiguous UX/data). | **(a) soft-delete distinct** for MVP (reversible mistakes, history preserved to TTL, no txn dependency), with explicit purge path later if privacy needs arise. Hard-delete only with D8 txn proof. | D1 (owner scope), D8 (if hard) | DELETE implemented twice or, worse, pause button secretly “deletes.” | **Yes — blocks DELETE.** Rest of app unblocked. |
| D4 | Duplicate identity | Unique index definition; `409` UX; query-variant bypass awareness. | Normalized `(url,method)` per scope (current) vs URL-only vs name-based. | **Confirm `(url,method)` per owner/scope** (with D1). Document query-variant distinctness in UI help. | D1 | M4 rebuild + dedupe migration. | With D1 (index freeze). |
| D5 | HTTP methods | Mutating probes harm third parties; enum trap (C-17). | GET/HEAD only vs full enum with warnings vs configurable per-monitor. | **GET/HEAD MVP;** revisit only with body/header/idempotency/side-effect policy + prominent warnings. Ship enum in schema but *disable* non-GET/HEAD at API/UI/config in one explicit place. | — | Shipping full enum by default creates abuse/legal exposure. | **Yes for method execution scope** (freeze GET/HEAD now). |
| D6 | Multi-instance scheduling & `checkId` | Duplicate PingLogs corrupt uptime (core metric). | Single instance vs leader election vs BullMQ/Redis deterministic jobs. | **Single-instance MVP + deterministic `checkId` (monitor+slot[+configVersion]) + unique sparse index designedNow, adopted before any second scheduler.** Strike A2 random-UUID text. Add topology guardrail (§4.7). | D8 (tier), R1 (fan-out) | Accidental scale-out silently corrupts history; migration under pressure. | **No for single-instance MVP; Yes before horizontal scale/deploy overlap (T-14).** |
| D7 | Long-term analytics/rollups | >35d reporting impossible without rollups; retroactive rollup impossible. | TTL-only vs daily rollups vs archive. | **TTL-only MVP with explicit 30d product limit (D2).** Revisit only on proven demand. | D2 | Stakeholder expects 90d trends product cannot show. | No (if copy honest). |
| D8 | Atlas tier/capabilities | Pool budget, txn availability (D3-hard), TTL/validation, PITR, IOPS/throughput at min-interval volume. | Tier/region by cost+features. | **Select dev tier now (validate replica set, connection limits, TTL, backup); prove prod tier with load soak + restore drill.** Size on minimum interval. | D1/D3 (features), scale envelope (§4.2) | Design assumes majority/txns/PITR the tier lacks; cost surprise at 30M-doc volume. | **Yes for production provisioning; dev tier needed for Phase 1.** |
| D9 | Percentile latency | p50/p95 need different aggregation cost/design. | $avg/$max vs percentiles. | **Averages MVP;** label honestly. Percentiles only on demand with bucketed aggregation design. | D8 (compute budget) | UI promises p95 the API computes expensively/wrongly. | No. |
| R1 | Real-time transport | Socket.IO vs SSE vs polling-only; auth handshake, proxy, scaling fan-out. | Socket.IO MVP (recommended) / SSE / polling-only. | **Approve Socket.IO single-instance MVP + polling fallback;** SSE migration path preserved (A4 §6.5). Add `pingLogId` to payload (§6.3). | D1 (socket auth), D6 (fan-out) | Frontend/backend build incompatible adapters; socket auth retrofitted insecurely. | **Yes for realtime implementation** (REST MVP can precede). |
| R2 | Dashboard refresh interval | Freshness vs API load; test expectations. | Polling 15s/30s/60s; socket-primary (no routine poll). | **Socket-primary; fallback poll 30s** with hidden/offline/429 backoff (A4 proposal). Freeze numeric value with R1. | R1 | Inconsistent freshness copy/tests; accidental poll storms. | With R1. |
| G-1 | Fleet uptime contract | KPI truthfulness (§6.2 Gap 1). | Omit vs check-weighted field. | **Decide omit-or-add explicitly;** auditor spec in §6.2 if added. | D8 (cost) | Fabricated/wrong KPI. | Only if KPI promised. |
| G-2 | Recent-activity contract (+ PingLog `ownerId` denorm) | Feed correctness + owner isolation (§6.2 Gap 2). | Omit vs new endpoint (+schema/index). | **Decide with D1;** if multi-user feed wanted, denormalize `ownerId` at write. Else omit feed. | D1 | N+1 fan-out or leaked cross-tenant feed. | Only if feed promised. |
| G-3 | Incident contract | Noise vs insight; backend vs frontend derivation (§6.2 Gap 3). | Backend endpoint vs bounded frontend derivation. | **Backend derivation with frozen run semantics.** | — | Micro-incident noise; partial-page lies. | Only if incidents UI promised. |
| G-4 | Scale envelope (monitors/owners/interval mix) | Justifies cap 50, Atlas tier, pool sizes. | Unstated today. | **State MVP envelope numerically** (e.g., monitors total/per-owner, min-interval share) before tuning constants. | D1, D8 | Magic numbers fail unpredictably at real scale. | **Yes for perf-affecting freezes.** |
| G-5 | Concurrency policy for edits | Last-writer-wins vs optimistic locking (C-19). | LWW vs version/ETag. | **LWW single-user MVP (stated); version check if multi-user.** Define config-version source if D6 adopts it. | D1 | Silent lost updates. | P1 (P0 multi-user). |
| G-6 | Deploy topology during rollout | Overlap = two schedulers (T-14). | Downtime cutover vs overlap-with-duplicates vs leader election. | **Single-instance cutover (no overlap) until D6.** Document in runbook. | D6 | Duplicate history on every deploy. | **Yes before first prod deploy.** |

---

## 9. Prioritized remediation roadmap

### P0 — Must resolve before implementation (or before the blocked slice)

| ID | Problem | Recommended correction | Affected docs/components | Verification |
|----|---------|------------------------|--------------------------|--------------|
| P0-01 | D1 unresolved; S-01/S-03 critical exposure path | Decide tenancy+auth mechanism+storage+CSRF together (§8 D1). Freeze `ownerId`, M4/M5, query/socket scoping, CORS credentials mode. | A1 §Security, A2 §3.1/§5/§10.6, A3 §9/§12, A4 §9–§10; schema/indexes/API/socket (future code) | ADR recorded; direct-API bypass tests planned as AC; no networked deployment before auth gate. |
| P0-02 | Superseded Activity 1 traps (fields, `setInterval`, 30d TTL, pause-as-delete, timeout-null, search promise) | Publish precedence note + superseded-items list; annotate A1 checklist as documentation-only. | All docs (reading guide); future implementers | Checklist exists; A1 items marked superseded with pointers to A2/A3 sections. |
| P0-03 | `checkId` contradiction (C-07) | Strike random-UUID recipe; adopt deterministic monitor+slot (+configVersion source defined or explicitly omitted for MVP) + unique sparse index plan. | A2 §6.5, A3 §6.4, D6 | Amended design text; dedupe design review vs two-scheduler scenario. |
| P0-04 | D3 delete semantics (C-12) | Choose soft-distinct (recommended) vs hard; amend schema (`deletedAt`) or txn plan accordingly; freeze DELETE status/copy/cache rules. | A2 §3.1/§6.3, A3 §9, A4 §7.6 | ADR + contract table rows frozen; UI copy review. |
| P0-05 | D5 method scope (C-17) | Freeze GET/HEAD MVP; single explicit enablement point in API/UI if enum retained. | A2 §3.1, A3 §4/§9, A4 §7.2 | Config/API test: POST monitor rejected/disabled per decision. |
| P0-06 | D2 retention freeze (C-09) | Confirm 35d TTL + “30d max window” product copy before index creation. | A2 §4.4, A3 D2, A4 D2 | ADR; boundary test planned (T-11). |
| P0-07 | Wire-contract freeze (field names, envelopes, cursor rules, PUT full-vs-merge C-20, `checkedAt` semantics) | Publish example payload pack + JSON-schema-style field tables for Monitor/list/summary/stats/logs/errors; resolve PUT merge language. | A3 §9, A4 §5 | Frontend+backend fixture diff clean; contract tests writable. |
| P0-08 | SSRF implementation contract details (TLS pinning (§4.4), redirect limit/method rules, parser canonicalization, `errorType` for policy-rejected (§4.3)) | Freeze connector spec: one parser, IP-pin + Host/SNI/cert rules, redirect cap+rules, downgrade bans, proxy-env ignore (already), resolver leak bound. | A3 §4/§7; future validator/connector | Design review sign-off; corpus plan (T-10) covers each rule. |
| P0-09 | Scale envelope + cap-50 derivation (G-4) | State MVP envelope; derive executor cap/queue/pool/Atlas starting points from it. | A3 §6, A2 §6.8, D8 | Envelope recorded; numbers traceable to it. |
| P0-10 | R1/R2 freeze for realtime slice | Approve Socket.IO MVP + fallback 30s (or choose otherwise); add `pingLogId` payload field (§6.3). | A3 Phase 6, A4 §6/§14 | ADR; payload example frozen. |

### P1 — Must resolve before production

| ID | Problem | Recommended correction | Affected docs/components | Verification |
|----|---------|------------------------|--------------------------|--------------|
| P1-01 | Time-blind Down threshold at long intervals (C-05/§4.3) | Product decision: add span-based condition or surface “failing: k” + interval-aware copy. | A3 §5, A4 §8.4 | Fixture: 1h-interval failure sequence renders intended badge/copy. |
| P1-02 | Incident contract (G-3) + flapping noise | Adopt §6.2 Gap-3 backend contract incl. gap/pause/truncation semantics. | A3 §9 (new), A4 §4.5 | Backend derivation tests vs frontend fixtures match. |
| P1-03 | Fleet-uptime & recent-activity decisions (G-1/G-2) | Omit explicitly or adopt §6.2 contracts (+PingLog `ownerId` if multi-user feed; +index/`explain()` proof). | A2 §5, A3 §9.5, A4 §4 | `explain()` evidence; owner-isolation tests. |
| P1-04 | Uptime denominator honesty (dropped/coalesced/paused gaps) | Include dropped-count visibility; reconcile stats with executor counters. | A3 §6/§9 stats, A4 §4.5 | Saturation test: stats disclose dropped checks. |
| P1-05 | Keyset tie-breaker index (P1 `_id` key?) | Decide via `explain()` at volume; adjust P1 or sort contract. | A2 §5.2/§8.4 | Execution-stats evidence recorded. |
| P1-06 | Ingest durability numbers (retry budget, reconcile cadence, shutdown grace, queue bound formula, phase-after-interval-change, jitter/slot identity) | Freeze each numeric/behavioral choice in implementation contract. | A3 §3/§6/§8 | Fault-injection tests (T-04/T-05) pass with frozen numbers. |
| P1-07 | Topology/deploy guardrails (two-scheduler accident, rolling overlap T-14/G-6) | Scheduler-role flag, startup warnings, no-overlap deploy runbook until D6. | A3 §6.5, deployment docs (future) | Two-instance drill detects/alarms; deploy rehearsal passes. |
| P1-08 | Abuse caps + audit logging (S-06/S-08) | Global/per-owner monitor caps, create/update rate limits; minimal audit schema/retention/access. | A3 §7.8/§9.3, A4 §10.7 | 429/cap tests; audit-write verification. |
| P1-09 | Egress defense-in-depth + secrets ops (S-02/S-11) | Host firewall deny private/metadata egress; CI secret scan; rotation runbook; Atlas allowlist proof. | A3 §7, A2 §7 | Staging probe from host to metadata IP fails at network layer. |
| P1-10 | D8 tier proof: load soak, restore drill, pool budget (T-02, §3.4) | Tier selected; soak at envelope; timed restore to scratch cluster. | A2 §6.4/§6.8, A3 §6.7 | Recorded soak + restore report (no results claimed today). |
| P1-11 | Test tolerances & chaos/load suites (T-01…T-15) | Adopt §7.2 criteria with numeric thresholds; gate production on evidence pack. | A3 §10, A4 §11 | Evidence pack reviewed; unmet gates block launch. |
| P1-12 | Config-version/concurrency policy (C-19/G-5) | State LWW vs versioning; define version source if D6 uses it. | A2 §3, A3 §3/§9, A4 §7.3 | Concurrent-edit test matches stated policy. |
| P1-13 | `finalUrl` minimization + error-detail restraint (S-07/§3.1) | Drop query from stored finalUrl (or field); generic create-time rejection copy. | A2 §4.2, A3 §7–§8 | Fixture asserts no secret-bearing query persisted. |
| P1-14 | Correlated-egress signaling (§4.3) | At minimum metrics/health distinction “probe infra impaired”; UI banner path designed. | A3 §5.5/§10, A4 §2.4 | Egress-loss drill: banner/health reflect infra, targets not mass-marked without context. |

### P2 — Future scalability and enhancement

| ID | Item | Correction path | Affected | Verification |
|----|------|-----------------|----------|--------------|
| P2-01 | D6 scale-out (deterministic `checkId` adoption, queue/leader election, Socket.IO Redis adapter) | Implement per A3 §6.4–§6.5 + A4 Phase 8 when scale/HA demands; migration + backfill plan for historical logs (null `checkId` sparse-unique safe). | Schema, scheduler, deployment | Two-instance exactly-once-per-slot proof. |
| P2-02 | D7 rollups for >30d analytics | Daily per-monitor rollups (+ fleet rollups if G-1 monitor-weighted ever wanted). | New collection, stats API | Rollup vs raw reconciliation in overlap window. |
| P2-03 | D9 percentiles (p50/p95) | Bucketed/percentile-accumulator design with cost proof. | Stats API/UI | Accuracy-vs-exact fixture within stated error. |
| P2-04 | Time-based + configurable thresholds, `consecutiveSuccesses`, flap-rate surfacing, second-probe corroboration | Evolve A3 §5.4 list behind schema change. | Schema, policy, UI | Flapping-endpoint scenario suite. |
| P2-05 | SSE transport option | Swap adapter behind publisher seam (A4 §6.5); proxy-buffering tests. | Realtime layer | Parity tests vs Socket.IO payload semantics. |
| P2-06 | Name search, CDNs/static hosting variants, dark mode/theme | Only with backend search contract (index justification) / design investment. | API, frontend | Search relevance + `explain()`; visual regression. |
| P2-07 | A1 checklist annotation + doc precedence guide | Small editorial pass when docs next revised. | A1 | Reviewer sign-off. |

---

## 10. Final readiness assessment

Scale: **Ready** (can implement now without rework risk) · **Conditionally ready** (design sound; named decisions/proofs gate implementation) · **Not ready** (blockers must clear first). “Ready” here means *ready to implement*, never “implemented.”

| Area | Verdict | Evidence |
|------|---------|----------|
| Database implementation | **Conditionally ready** | Schemas/indexes/retention/query patterns are coherent and detailed (A2), retention math checks out for 24h/7d/30d. Gates: D1 (`ownerId`/M4/M5), D3 (`deletedAt`/txn), D2 confirm, P1 tie-breaker index decision, D8 tier features (PITR/txn/pool). No code/collections exist. |
| Backend implementation | **Conditionally ready** | Engine/scheduler/executor/persistence designs (A3) are implementable and race-aware; SSRF design is strong. Gates: P0-08 connector freeze, P0-09 scale envelope, numeric bounds (§4), D5/D6/D8 constraints. Single-process MVP scope keeps it tractable; multi-instance is explicitly not ready (correctly fenced). |
| Frontend implementation | **Conditionally ready** | Structure/state/UX/accessibility designs (A4) are complete enough to build against *existing* A3 contracts (list/detail/logs/stats/summary). Gates: P0-07 field freeze, no search box (C-21), no fabricated KPIs/feeds (G-1…G-3), R1 for realtime phase. |
| API integration | **Not ready** (freeze blocked) | Routes/statuses/envelope direction are consistent, but field names/envelopes/cursors/PUT semantics/`checkedAt` meaning are not frozen (P0-07), and three dashboard contracts don’t exist (G-1…G-3). Integration *coding* against concepts would churn. |
| Security | **Not ready** | SSRF design excellent, deployment security absent: D1 open (S-01 Critical), auth/CSRF/socket-auth undecided (S-04/S-05), abuse/audit partial (S-06/S-08), egress firewall + testing are future work. Nothing implemented or evidenced. |
| Testing | **Not ready** | Criteria catalogues are strong (A3 §10.6, A4 §11.9) but zero tests exist, tolerances/envelope/soak/chaos gates missing (T-01…T-15), and several criteria are blocked by D1/D3/D8. A test *plan* is not test *readiness*. |
| MVP delivery | **Not ready** | MVP requires P0-01…P0-10 decisions + frozen contracts + built slices. A localhost-only, single-user, GET/HEAD, soft-delete-distinct, no-fleet-KPI/feed MVP is *plannable* today; it is not yet *ready to deliver* because the decisions and code don’t exist. |
| Production deployment | **Not ready** | Everything above plus D8 proof (soak/restore), egress controls, deploy-topology safety (G-6), observability/alerting evidence, and abuse/audit controls. No tier, host, TLS, or runbook exists. |

**What “conditionally ready” must not be misread as:** Activities 2–4 being well-written does not reduce implementation risk to zero. The riskiest code in this system (SSRF connector, scheduler/executor races, cache-counter atomicity) is precisely the code the documents describe most carefully because it is hardest to get right. Budget accordingly: validator/connector + scheduler/executor + persistence writer deserve senior review and fault-injection testing time disproportionate to their line count.

---

## 11. What the documents get right (for the record)

An independent audit should say plainly where the prior work is strong, lest remediation break it:

- **Persistence-before-broadcast + REST truth + reconnect-refetch** — correct distributed-systems instinct, consistently applied.
- **Execution-time SSRF with pinning and any-forbidden rejection** — the right model; many real systems fail here, these documents do not (on paper).
- **Fixed-slot scheduling with coalescing** instead of naive intervals — correct.
- **Keyset pagination, minimal indexes with write-cost awareness, TTL-bounded growth** — disciplined MongoDB design.
- **Honest decision logging (D1–D9, R1–R2)** without silent resolution — Activity 4 in particular models good practice; this audit’s job is to convert that honesty into gates.
- **Null-vs-zero metric semantics** (“no data” ≠ 0%) — small decision, outsized trust impact, handled correctly throughout.

---

## 12. Audit method and limitations

- All four documents were read (Activity 1 in full relevant sections; Activities 2–4 via full section reads + targeted searches for every cross-document claim in §2). Repository facts were verified from the working tree (file inventory, sizes/line counts, `git status`).
- Consistency claims were verified by search across the corpus (delete/TTL/checkId/socket/PUT/index/decision terms) and spot-reads of the exact lines cited.
- A specialist security review and a specialist test review were commissioned in parallel. The security specialist could not access the files in its session (tooling refusal) and returned no findings; §5 is therefore the lead auditor’s direct review — its severity ratings should be re-validated by a human security reviewer before implementation freezes. The test specialist’s report had not returned by the time this audit was drafted; §7 is likewise the lead’s direct assessment. **This limitation is recorded rather than papered over: treat §5/§7 as expert draft findings requiring independent re-review, precisely because this audit preaches evidence over assertion.**
- No code was run, no tests executed, no infrastructure inspected. “Verification method” entries in §9 are prescriptions, not results.
- Nothing in Activities 1–4 was modified by this audit. Disagreements are preserved as findings (C-07, C-12, C-20…) rather than silently harmonized.

---

*End of Activity 5 deliverable. Analysis only — no application code, configuration, dependencies, prior documents, Git configuration, or commits were created or modified by this audit.*
