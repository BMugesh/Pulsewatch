# Code0 AI Development Usage Documentation (`CODE0_USAGE.md`)

## 1. Scope & Plan Constraints

During the development of **PulseWatch**, Code0 usage was constrained by its paid code-generation feature limits. As a result, Code0 was used strictly as an **engineering planning, architecture analysis, and audit assistant**—**not** as an automated source-code generator for the application.

- **What Code0 helped with:** Engineering assessment planning, integration architecture analysis, MongoDB schema & index design reviews, REST/Socket.IO API contract gap identification, security & quality audits, and consolidating findings into an implementation blueprint.
- **What remained my responsibility:** All application source-code implementation (`server/` and `client/`), bug fixes, dependency configuration, automated test execution, live verification, and final engineering sign-off.
- **No fabricated claims:** Code0 did **not** generate or modify the production Node.js/Express/React source code, and no Code0 prompts, generated code, or execution results have been invented.

---

## 2. Documented Code0 Activities (Chronological)

### Activity 1: Project Architecture Review (`ENGINEERING_ASSESSMENT.md` & `INTEGRATION_ASSESSMENT.md`)
- **Development Task:** Establish the initial MERN architecture, React routing and component organization, and frontend–backend integration structure before source-code implementation.
- **Prompt / Instructions Provided to Code0:** Instructed Code0 under plan [`6b1c1e87cefa7ecc436671f2`](.code0/tasks/6b1c1e87cefa7ecc436671f2.md) to inspect the empty repository and produce an engineering assessment and integration specification covering React routing, component organization, state ownership, and API integration boundaries without creating source files.
- **How Code0 Assisted:** Authored [`ENGINEERING_ASSESSMENT.md`](ENGINEERING_ASSESSMENT.md) (618 lines) outlining the 8-phase roadmap and [`INTEGRATION_ASSESSMENT.md`](INTEGRATION_ASSESSMENT.md) (1,674 lines) defining React folder structure, lazy routing, React Query cache ownership, error boundaries, and REST-as-source-of-truth + Socket.IO integration.
- **My Independent Verification:** Verified file existence (byte sizes and `grep '^## '` section checks), confirmed via `git status` that no unauthorized source modifications occurred, and critically reviewed sub-agent outputs (flagging that the `test-writer` sub-agent lacked in-session file access and treating its output as a draft).
- **Final Outcome:** Produced the layered architecture blueprint (`client/src/{app,components,hooks,pages,services}` and `server/src/{routes,services,engine,db,middleware}`) with REST polling fallback alongside Socket.IO.

---

### Activity 2: MongoDB Database Design (`DATABASE_DESIGN.md`)
- **Development Task:** Review Mongoose schemas, collection relationships, indexes, and the `PingLog` data retention strategy.
- **Prompt / Instructions Provided to Code0:** Scoped Activity 2 under plan `6b1c1e87cefa7ecc436671f2` to design MongoDB collections, schema validation rules, query-aligned indexes, and TTL retention for `monitors` and `pinglogs`.
- **How Code0 Assisted:** Authored [`DATABASE_DESIGN.md`](DATABASE_DESIGN.md) (771 lines), proposing unidirectional `pinglogs.monitorId -> monitors._id` references (preventing 16 MB array bloat), cached latest status fields on `Monitor`, `$jsonSchema` validation, compound/partial indexes, and a `35`-day TTL (`3024000`s) on `PingLog.checkedAt`.
- **My Independent Verification:** Audited the design against `QUALITY_AUDIT.md`, catching that random-UUID `checkId` conflicted with deterministic slot idempotency, adding `_id` tie-breakers to `P1`/`P4` sort indexes, and ensuring `ownerId` + `deletedAt` fields were included before writing [`server/src/db/models/`](server/src/db/models) and [`server/src/db/jsonSchemas.js`](server/src/db/jsonSchemas.js).
- **Final Outcome:** Finalized four Mongoose schemas (`User`, `Session`, `Monitor`, `PingLog`) with strict `$jsonSchema` validators, partial unique index `M4_owner_url_method_unique`, deterministic SHA-256 `P3_checkId_unique`, and the `35`-day `P2_checkedAt_ttl` index.

---

### Activity 3: Backend API Integration (`BACKEND_MONITORING_ASSESSMENT.md` & `INTEGRATION_ASSESSMENT.md`)
- **Development Task:** Define dashboard API contracts, monitor management endpoints, fleet uptime, global activity, and incident derivation APIs.
- **Prompt / Instructions Provided to Code0:** Scoped Activities 3 and 4 to specify the monitoring engine lifecycle, Express REST contracts, and missing dashboard APIs needed by the React frontend.
- **How Code0 Assisted:** Authored [`BACKEND_MONITORING_ASSESSMENT.md`](BACKEND_MONITORING_ASSESSMENT.md) (1,641 lines) specifying fixed-slot scheduling, `3`-failure `down` / `1`-success `up` transitions, and monitor/stats/logs/summary contracts; then resolved the three missing API contracts (`GET /api/dashboard/fleet-uptime`, `GET /api/activity`, and `GET /api/monitors/:id/incidents`) in [`INTEGRATION_ASSESSMENT.md`](INTEGRATION_ASSESSMENT.md).
- **My Independent Verification:** Verified cross-document API consistency, resolved `PUT` full-replacement + `If-Match` `configVersion` concurrency and `DELETE` soft-delete (`200` with `deletedAt`) semantics, and implemented/verified every endpoint in [`server/src/routes/`](server/src/routes) and [`server/src/services/`](server/src/services).
- **Final Outcome:** Delivered consistent REST API contracts across `/api/auth/*`, `/api/monitors/*`, `/api/dashboard/*`, `/api/activity`, and `/health`, backed by Supertest integration tests.

---

### Activity 4: Security and Code Quality (`QUALITY_AUDIT.md`)
- **Development Task:** Audit authentication and authorization boundaries, input validation, SSRF defenses, error handling, and cross-document consistency.
- **Prompt / Instructions Provided to Code0:** Initiated the Activity 5 critical audit workflow (`code0_start_work` → plan submission) instructing Code0 to challenge all prior assessments for security gaps, validation flaws, and contradictions.
- **How Code0 Assisted:** Authored [`QUALITY_AUDIT.md`](QUALITY_AUDIT.md) (446 lines, 12 sections), cataloging contradictions (`C-01`–`C-21`), security findings (`S-01`–`S-12` covering `ownerId` scoping, CSRF/cookie posture, and SSRF execution-time DNS pinning), and `P0`–`P2` remediation gates.
- **My Independent Verification:** Flagged in `QUALITY_AUDIT.md` §12 that Code0's spawned `security-reviewer` sub-agent lacked in-session file access, treating §5 as a draft requiring human review. During implementation, independently verified and tested `bcryptjs` lockout (`423`), `SameSite=Lax` + `Origin` + `X-Requested-With` CSRF checks, Helmet CSP, NoSQL operator sanitization, and `ipaddr.js` SSRF IP pinning.
- **Final Outcome:** Prevented premature readiness claims and guided concrete security controls verified in [`server/tests/securityAndSsrf.test.js`](server/tests/securityAndSsrf.test.js) and [`server/tests/authAndMonitors.test.js`](server/tests/authAndMonitors.test.js).

---

### Activity 5: Testing and Implementation Planning (`QUALITY_AUDIT.md` & `IMPLEMENTATION_BLUEPRINT.md`)
- **Development Task:** Consolidate test coverage requirements (`T-01`–`T-15`), resolve remaining contradictions, sequence the implementation roadmap, and validate build/lint/test readiness.
- **Prompt / Instructions Provided to Code0:** Executed the Activity 10 consolidation workflow (`code0_start_work` → `code0_task_start` → `code0_task_complete`) to synthesize Activities 1–5 into an authoritative implementation blueprint with phase-by-phase test and verification gates.
- **How Code0 Assisted:** Authored [`IMPLEMENTATION_BLUEPRINT.md`](IMPLEMENTATION_BLUEPRINT.md) (673 lines, 14 sections), closing `P0-01`–`P0-10` items (marking random-UUID `checkId` and pause-as-delete as `SUPERSEDED`, standardizing `35`-day TTL, defining `configVersion` and `pingLogId` dedupe) and defining the 10-phase roadmap (Phases 0–9).
- **My Independent Verification:** Verified `IMPLEMENTATION_BLUEPRINT.md` structure and `SUPERSEDED` markers on disk, confirmed prior documents remained byte-unchanged, then independently implemented `server/` and `client/`, executed `npm run lint`, `npm run build`, and `npm test` (`47` server tests + `21` client tests passing), and resolved edge-case bugs documented in [`PROJECT_AUDIT.md`](PROJECT_AUDIT.md) and [`TESTING_REPORT.md`](TESTING_REPORT.md).
- **Final Outcome:** Delivered a blueprint-aligned, lint-clean, tested MERN application (`68` automated tests and production build passing locally).

---

## 3. Clear Separation of Responsibilities

| Phase | Primary Owner | Role of Code0 |
|---|---|---|
| **Planning & Architecture Analysis** | Human + Code0 | Reviewed engineering docs, identified API/schema gaps, drafted `INTEGRATION_ASSESSMENT.md`, `QUALITY_AUDIT.md`, and `IMPLEMENTATION_BLUEPRINT.md` |
| **Source Code Implementation** | Human | Not used for application code generation due to plan limits |
| **Testing & Debugging** | Human (and local dev tooling) | Not used; tests executed locally via Vitest, Supertest, `mongodb-memory-server`, and Testing Library |
| **Human Verification** | Human | Independently verified all documents, code, security controls, builds, and test outputs |
