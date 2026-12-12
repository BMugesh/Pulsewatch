# PulseWatch Reliability & Load Test Report

**Date:** 2026-12-12  
**Test Environment:** Local Windows host (`Node.js v24.12.0`), isolated `mongodb-memory-server` / `mongod 7.0.16` fallback binary  
**Automated Harness Added:**
- Integration suite: [server/tests/reliability.test.js](file:///c:/Mugi/Projects/Pulsewatch/server/tests/reliability.test.js)
- Repeatable soak script (`npm --workspace=server run reliability:soak`): [server/src/scripts/soakTest.js](file:///c:/Mugi/Projects/Pulsewatch/server/src/scripts/soakTest.js)

**Status Summary:**
- Code-level reliability & harness implementation: `[PASS]`
- Local verification (DB outage recovery, 100-client reconnect storm, scheduler restart/drain, 60s soak): `[PASS]`
- 30-minute staging soak test (`SOAK_DURATION_MS=1800000`) & live Atlas failover drill: `[BLOCKED]` (requires deployed staging host + Atlas cluster)

---

## 1. Sustained Soak Test

### 1.1 Local 60-Second Soak Execution (`[PASS]` Locally / `[PARTIAL]` vs 30-Min Staging Target)
Command run after all code edits:
```powershell
$env:SOAK_DURATION_MS='60000'; $env:SOAK_MONITOR_COUNT='50'; $env:SOAK_INTERVAL_SEC='10'; $env:SOAK_SOCKET_CLIENTS='10'; $env:SOAK_SAMPLE_INTERVAL_MS='5000'; $env:LOG_LEVEL='error'; npm --workspace=server run reliability:soak
```
Exit code: `0` (Duration: `1m 6s`, `12` periodic resource samples collected).

#### Measured Metrics (`soakTest.js` JSON Output)
| Category | Metric | Measured Value | Threshold / Expectation | Status |
|---|---|---|---|---|
| Workload | `durationMs` / `monitorCount` / `intervalSec` | `60000 ms` / `50` / `10 s` | Sustained active load | `[PASS]` |
| Resources | `avgCpuPct` | `5.2%` | Stable CPU utilization | `[PASS]` |
| Resources | `initialRssMB` -> `finalRssMB` (`peakRssMB`) | `135.32 MB` -> `103.89 MB` (`135.32 MB`) | No runaway RSS growth | `[PASS]` |
| Resources | `initialHeapUsedMB` -> `finalHeapUsedMB` (`peakHeapUsedMB`) | `44.98 MB` -> `42 MB` (`44.98 MB`) | No sustained heap leak | `[PASS]` |
| Resources | `heapDeltaMB` | `-2.98 MB` | <= `+50 MB` over run | `[PASS]` |
| Resources | `eventLoopMeanMs` / `p99` / `max` | `30.22 ms` / `34.28 ms` / `208.4 ms` | `p99 <= 250 ms` | `[PASS]` |
| Database | `avgQueryMs` / `maxQueryMs` | `2.74 ms` / `4.99 ms` | Low tail query latency | `[PASS]` |
| Database | `totalPingLogs` / `persistenceFailures` / `dedupedCount` | `305` / `0` / `0` | `0` failed writes | `[PASS]` |
| Engine | `scheduledCount` / `schedulerDispatchedCount` / `executedCount` | `50` / `305` / `305` | All due slots executed | `[PASS]` |
| Engine | `schedulerAvgDriftMs` / `schedulerMaxDriftMs` | `6.62 ms` / `32 ms` | Bounded timer drift | `[PASS]` |
| Engine | `coalescedCount` / `droppedQueueFullCount` / `droppedStaleCount` / `peakQueueDepth` | `0` / `0` / `0` / `0` | Zero saturation drops | `[PASS]` |
| Engine | `avgCheckLatencyMs` / `maxCheckLatencyMs` / `errorRatePct` | `3.21 ms` / `148 ms` / `0%` | `0%` error rate | `[PASS]` |
| Socket.IO | `expectedClients` / `finalConnectedClients` / `totalEventsDelivered` | `10` / `10` / `3020` | `100%` stay connected | `[PASS]` |
| Socket.IO | `unexpectedDisconnects` / `socketErrors` | `0` / `0` | Zero dropped sockets | `[PASS]` |

### 1.2 Staging 30-Minute Soak (`[BLOCKED]`)
To execute the mandatory 30-minute staging soak against an isolated Atlas staging database (`SOAK_MONGODB_URI` pointing to staging recovery/soak DB, never production):
```bash
SOAK_DURATION_MS=1800000 SOAK_MONITOR_COUNT=50 SOAK_INTERVAL_SEC=10 SOAK_SOCKET_CLIENTS=10 SOAK_MONGODB_URI="mongodb+srv://..." npm --workspace=server run reliability:soak
```

---

## 2. MongoDB Outage & Failover Recovery Test (`[PASS]` Local / `[BLOCKED]` Staging Atlas Failover)

Verified in [server/tests/reliability.test.js](file:///c:/Mugi/Projects/Pulsewatch/server/tests/reliability.test.js) (`10,620 ms` in post-edit `npm test`):
- Setup connected Mongoose through a local TCP proxy (`127.0.0.1`) to `MongoMemoryServer` (`dbDir` retained), created user/monitor, started scheduler, logged in via cookie session.
- **Simulated Outage:** Severed active TCP proxy connections and stopped `mongod` (`doCleanup: false`).
  - `pingDatabase(400)` returned `false`.
  - `GET /health` returned **`503`** (`{"db":"down"}`).
  - `GET /api/monitors` returned **`503`** (`{"error":"Database temporarily unavailable"}`) rather than `500` or unhandled exceptions (verified via [errorHandler.js](file:///c:/Mugi/Projects/Pulsewatch/server/src/middleware/errorHandler.js#L60-L79)).
  - `persistenceWriter.persistCheckOutcome()` executed bounded retries (`persistDuringOutageMs: 4004 ms`, `persistenceFailuresDuringOutage: 1`) and returned cleanly without retry storms or crash.
  - `scheduler.reconcileWithDatabase()` resolved gracefully without throwing.
- **Simulated Recovery:** Restarted `mongod` on the preserved `dbDir` and re-pointed proxy.
  - Mongoose topology recovered automatically in **`520 ms`** (`getDatabaseHealth().state === 'connected'`).
  - `GET /health` returned `200`; pre-outage session cookie remained valid and `GET /api/monitors` returned `200` with existing monitor `Outage Target` intact.
  - Subsequent `persistenceWriter.persistCheckOutcome()` returned `persisted: true`.

---

## 3. 100-Client Concurrent Socket.IO Reconnect Storm (`[PASS]`)

Verified in [server/tests/reliability.test.js](file:///c:/Mugi/Projects/Pulsewatch/server/tests/reliability.test.js) (`2,976 ms` in post-edit `npm test`):
- Connected **100** authenticated WebSocket clients concurrently with session cookies.
- Closed all **100** Engine.IO transports simultaneously (`socket.io.engine.close()`) to simulate a simultaneous reconnect storm.
- **Measured Results:**
  - Connection & reconnect success rate: **`100 / 100` (100%)**
  - Reconnect latency: **min `268 ms`**, **avg `351.99 ms`**, **max `372 ms`** (threshold `< 15000 ms`)
  - Process CPU during storm/cleanup: **user `890 ms`**, **system `156 ms`**
  - Memory delta during 100-socket lifecycle: **`+19.56 MB` heapUsed**, **`+32.87 MB` RSS**
  - Duplicate subscription / handler check: Single `monitor:status` emission delivered **`1` event per client** across all 100 sockets (`0` duplicates).
  - Resource cleanup: After disconnecting all 100 clients, `realtime.io.sockets.sockets.size === 0` (`0` leaked sockets).

---

## 4. Scheduler Verification & Single-Instance Constraint (`[PASS]`)

Verified in [server/tests/reliability.test.js](file:///c:/Mugi/Projects/Pulsewatch/server/tests/reliability.test.js) (`1,525 ms` in post-edit `npm test`):
- **Boot reconstruction:** Scheduler loaded active non-deleted monitor (`isActive: true`) while excluding paused (`isActive: false`) and soft-deleted (`deletedAt != null`) monitors.
- **Overdue / slow check shutdown:** Enqueued an overdue slot against a hanging check stub, called `scheduler.stop(100)`, verified grace timeout aborted the in-flight check (`executor.getMetrics().inFlight === 0`), set `scheduler.isReady() === false`, and prevented partial/false `PingLog` persistence (`countDocuments === 0`).
- **Restart recovery:** Instantiating and starting a new scheduler restored the active monitor schedule (`getScheduledCount() === 1`) and persisted subsequent checks cleanly (`PingLog` count `1`).
- **Architectural Preservation:** The single-scheduler constraint (`SCHEDULER_ENABLED=true` on exactly one backend instance) is preserved without introducing distributed locks or leader election.
