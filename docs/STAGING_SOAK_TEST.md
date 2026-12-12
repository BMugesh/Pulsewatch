# PulseWatch Staging Soak Test & Alerting Scope

**Date:** 2026-12-12  
**Related Finding:** `PW-P1-07`  
**Staging Soak Execution Status:** **OPERATOR ACTION REQUIRED** (30-minute live Atlas soak must be authorized and run against an isolated staging database).

---

## 1. Alerting Scope (Preserved MVP Boundary)

- **In-App Alerting Only:** PulseWatch evaluates `N=3` consecutive failures -> `down` and `M=1` success -> `up` (`1–2` failures = sub-threshold warning), persists `PingLog` + `Monitor` state, and pushes real-time `monitor:status` events over Socket.IO to authenticated dashboard clients (with REST refetch on reconnect).
- **Out of MVP Scope:** External email, SMS, Slack, PagerDuty, and webhook integrations are **intentionally omitted** from the MVP scope and must not be added without explicit product approval.

---

## 2. 30-Minute Staging Soak Test Procedure

Use the existing soak harness (`server/src/scripts/soakTest.js`) against an **isolated** MongoDB Atlas staging/test database (never production data, and ensure Render/staging service is on an always-on tier when validating unattended scheduler continuity):

```bash
SOAK_DURATION_MS=1800000 \
SOAK_MONITOR_COUNT=50 \
SOAK_INTERVAL_SEC=10 \
SOAK_SOCKET_CLIENTS=10 \
SOAK_MONGODB_URI="mongodb+srv://<staging_user>:<password>@<cluster>.mongodb.net/pulsewatch_soak?retryWrites=true&w=majority&appName=PulseWatch" \
npm --workspace=server run reliability:soak
```

### Target Parameters & Acceptance Thresholds

| Metric | Target / Tolerance |
|---|---|
| **Duration** | `1,800,000` ms (30 minutes unattended) |
| **Monitor Workload** | `50` active monitors at `10`s interval (`~5 checks/sec`, `~9,000` checks over 30m) |
| **Scheduler Drift (`schedulerMaxDriftMs` / `avgDriftMs`)** | Average drift `< 100 ms`; max drift `< 1000 ms` |
| **Check & Persistence Error Rates** | `persistenceFailures === 0`; `droppedQueueFullCount === 0`; `errorRatePct === 0` (against healthy stub target) |
| **Database Connectivity** | `readyState === 1` (`connected`) continuously; `0` unhandled disconnects |
| **Event Loop Lag (`eventLoopP99Ms`)** | `<= 250 ms` |
| **Memory & CPU** | Bounded RSS & heap (no monotonic leak slope across 30m; target `< 350 MB` RSS on 512 MB container) |
| **Socket.IO Clients** | `10/10` connected (`socketErrors === 0`, `unexpectedDisconnects === 0`), plus manual reconnect test verifying `refreshAllVisible()` restores state |

### Evidence Collection Checklist
Capture and attach to `docs/PRODUCTION_READINESS_CHECKLIST.md`:
1. Full JSON summary printed by `soakTest.js` on completion.
2. Process exit code (`0` = all soak thresholds passed).
3. Render Metrics screenshot/observation (CPU %, Memory RSS, active container uptime with zero spin-downs over 30 minutes with dashboard closed).
4. Atlas Metrics snapshot (connections `<= 25`, opcounters, query latency).
