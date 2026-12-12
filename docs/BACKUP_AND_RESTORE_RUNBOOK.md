# PulseWatch Backup, PITR & Restore Readiness Runbook

**Date:** 2026-12-12  
**Related Finding:** `PW-P0-03`  
**Infrastructure Verification Status:** **OPERATOR ACTION REQUIRED**

---

## 1. Recovery Objectives & Atlas Tier Requirements

| Objective | Production Target | Notes |
|---|---|---|
| **RPO (Recovery Point Objective)** | **<= 5 minutes** | Requires continuous oplog-based Point-in-Time Recovery (PITR) |
| **RTO (Recovery Time Objective)** | **<= 30 minutes** | Measured from restore initiation to verified application readiness |

### Why Atlas `M0 Free` / Shared Tiers Are Ineligible for Production
- Atlas `M0` (and shared tiers) do **not** provide automated Cloud Backup snapshots or oplog-based PITR.
- **Production Requirement:** Provision a **MongoDB Atlas `M10` or higher Dedicated Replica Set** across availability zones with **Continuous Cloud Backup + PITR** enabled.
- **Recommended Retention Policy:**
  - Snapshot schedule: Every 6–12 hours.
  - Snapshot retention: Daily (7+ days), Weekly (4+ weeks).
  - PITR restore window: Minimum 24–72 hours (supporting <= 5-minute RPO).
  - Encryption at rest enabled (Atlas default or KMS CMK).

---

## 2. Repeatable Restore-Drill Procedure (Isolated Recovery Target)

> **Critical Safety Rule:** Never overwrite the active staging or production database during a restore drill. Always restore into an **isolated temporary Atlas cluster** or **isolated recovery database** (`pulsewatch_recovery_drill`).

### Step 1 — Pre-Drill Baseline & RPO Timestamp
1. In **MongoDB Atlas -> Backup -> Snapshots**, record:
   - Most recent completed snapshot ID and timestamp (`T_snapshot`).
   - Current PITR oplog timestamp (`T_pitr_head`), confirming lag against current UTC time is **<= 5 minutes**.
2. On the source database (read-only check), record baseline counts:
   - `db.users.countDocuments({})`
   - `db.monitors.countDocuments({ deletedAt: null })`
   - `db.pinglogs.countDocuments({})`
   - Latest `PingLog.checkedAt` timestamp (`T_source_latest`).

### Step 2 — Initiate Isolated Restore & Measure RTO
1. Record start time **`T_start`** (UTC).
2. In Atlas **Backup -> Restore**, choose **Point-in-Time Restore** to `T_target = T_pitr_head` (or latest snapshot) targeting an **isolated temporary cluster** (e.g., `pulsewatch-restore-drill`, `M10`, restricted IP access list).
3. Wait until the recovery cluster reports **Ready / Accepting Connections** and record **`T_ready`** (UTC).
4. Compute **Measured RTO = `T_ready - T_start`** (must be **<= 30 minutes**).

### Step 3 — Post-Restore Data Integrity & Schema Verification
Connect `mongosh` to the **isolated recovery URI** and verify:
```js
use pulsewatch_prod; // or pulsewatch_staging

// 1. Document counts
printjson({
  users: db.users.countDocuments({}),
  liveMonitors: db.monitors.countDocuments({ deletedAt: null }),
  pingLogs: db.pinglogs.countDocuments({}),
  sessions: db.sessions.countDocuments({})
});

// 2. Latest PingLog timestamp -> compute Measured RPO = T_source_latest - T_restored_latest
const latestPing = db.pinglogs.find().sort({ checkedAt: -1, _id: -1 }).limit(1).toArray()[0];
printjson({ latestCheckedAt: latestPing?.checkedAt });

// 3. Required indexes (must include TTL, unique checkId, M4 partial unique)
printjson({
  userIndexes: db.users.getIndexes().map(i => i.name),
  sessionIndexes: db.sessions.getIndexes().map(i => i.name),
  monitorIndexes: db.monitors.getIndexes().map(i => i.name),
  pingLogIndexes: db.pinglogs.getIndexes().map(i => i.name)
});

// 4. $jsonSchema validators intact
printjson({
  monitorsValidator: Boolean(db.getCollectionInfos({ name: 'monitors' })[0]?.options?.validator?.$jsonSchema),
  pinglogsValidator: Boolean(db.getCollectionInfos({ name: 'pinglogs' })[0]?.options?.validator?.$jsonSchema)
});
```

### Step 4 — Read-Only Application Verification Against Recovery Target
Launch a temporary local verification instance with `SCHEDULER_ENABLED=false` (so it does not probe external targets or write new checks) pointed at the recovery URI:
1. Confirm `verifyDatabaseReady()` passes (`db.schema.verified`).
2. Confirm `GET /health` returns `200 {"status":"ready","db":"up","scheduler":"disabled"}`.
3. Log in and verify `GET /api/monitors`, `GET /api/dashboard/summary`, and `GET /api/monitors/:id/logs` return expected historical data.

### Step 5 — Cleanup & Evidence Recording
1. Terminate the temporary `pulsewatch-restore-drill` cluster in Atlas.
2. Record the drill evidence in `docs/PRODUCTION_READINESS_CHECKLIST.md`:
   - Date/Operator
   - Atlas Cluster Tier & Region
   - `T_start`, `T_ready`, **Measured RTO** (target `<= 30m`)
   - `T_source_latest`, `T_restored_latest`, **Measured RPO** (target `<= 5m`)
   - Index & `$jsonSchema` integrity pass/fail
   - Recovery cluster teardown confirmed
