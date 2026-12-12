import { ENGINE_POLICY } from '../config/constants.js';
import { Monitor } from '../db/models/Monitor.js';
import { PingLog } from '../db/models/PingLog.js';
import { executeSafeHealthCheck } from '../security/safeHttpClient.js';
import { logger } from '../utils/logger.js';
import { computeNextMonitorState } from './persistenceWriter.js';

const RECONCILE_BATCH_SIZE = 250;

/**
 * Fixed-slot single-process scheduler with drift-free slot advancement,
 * configVersion snapshot discipline, jitter, and periodic DB reconciliation (§5.1).
 */
export function createScheduler({
  executor,
  persistenceWriter,
  checkExecutorFn = executeSafeHealthCheck,
  reconcileIntervalMs = 60000,
  nowFn = () => Date.now(),
  rngFn = Math.random,
  setTimeoutFn = setTimeout,
  clearTimeoutFn = clearTimeout,
  setIntervalFn = setInterval,
  clearIntervalFn = clearInterval,
} = {}) {
  const registry = new Map(); // monitorId -> { snapshot, nextSlotMs, timerHandle, active, lastLogScanAtMs }
  let reconcileTimer = null;
  let reconcileInFlight = null;
  let running = false;
  let stopped = false;
  let ready = false;
  const metrics = {
    dispatchedCount: 0,
    totalLatenessMs: 0,
    maxLatenessMs: 0,
  };

  function computeInitialJitterMs(intervalSec) {
    const maxJitterMs = Math.min(intervalSec * 1000, ENGINE_POLICY.INITIAL_JITTER_MAX_MS);
    return Math.floor(rngFn() * Math.max(1, maxJitterMs));
  }

  function computeRecoveryDelayMs(intervalSec, overdueIndex = 0, overdueTotal = 1) {
    const maxWindowMs = Math.min(intervalSec * 1000, ENGINE_POLICY.INITIAL_JITTER_MAX_MS);
    if (overdueTotal > 1) {
      const sliceMs = Math.max(1, Math.floor(maxWindowMs / overdueTotal));
      const baseOffsetMs = Math.floor((overdueIndex / overdueTotal) * maxWindowMs);
      const jitterMs = Math.floor(rngFn() * sliceMs);
      return Math.min(maxWindowMs, baseOffsetMs + jitterMs);
    }
    return Math.floor(rngFn() * Math.max(1, maxWindowMs));
  }

  function advanceNextSlot(currentSlotMs, intervalMs, referenceNowMs) {
    let next = currentSlotMs + intervalMs;
    while (next <= referenceNowMs) {
      next += intervalMs;
    }
    return next;
  }

  function scheduleTimer(monitorId) {
    const entry = registry.get(monitorId);
    if (!entry || !running || !entry.active) return;

    if (entry.timerHandle) {
      clearTimeoutFn(entry.timerHandle);
      entry.timerHandle = null;
    }

    const now = nowFn();
    const delayMs = Math.max(0, entry.nextSlotMs - now);

    entry.timerHandle = setTimeoutFn(() => {
      entry.timerHandle = null;
      if (!running || !entry.active) return;

      const intendedSlotMs = entry.nextSlotMs;
      const intervalMs = entry.snapshot.interval * 1000;
      const fireNow = nowFn();
      const latenessMs = Math.max(0, fireNow - intendedSlotMs);
      metrics.dispatchedCount += 1;
      metrics.totalLatenessMs += latenessMs;
      if (latenessMs > metrics.maxLatenessMs) {
        metrics.maxLatenessMs = latenessMs;
      }

      // Advance fixed slot strictly before/regardless of completion time (no drift, no burst)
      entry.nextSlotMs = advanceNextSlot(intendedSlotMs, intervalMs, fireNow);
      scheduleTimer(monitorId);

      const snapshotCopy = { ...entry.snapshot };
      executor.enqueue({
        monitorSnapshot: snapshotCopy,
        intendedSlotMs,
        latenessMs,
      });
    }, delayMs);

    entry.timerHandle?.unref?.();
  }

  function registerMonitor(
    monitorDoc,
    {
      initialDelayMs = null,
      respectLastCheckedAt = false,
      overdueIndex = 0,
      overdueTotal = 1,
    } = {}
  ) {
    if (!monitorDoc || !monitorDoc.isActive || monitorDoc.deletedAt) {
      return;
    }
    const monitorId = String(monitorDoc._id);
    const existing = registry.get(monitorId);
    if (existing?.timerHandle) {
      clearTimeoutFn(existing.timerHandle);
    }

    const now = nowFn();
    const intervalMs = monitorDoc.interval * 1000;
    let nextSlotMs;

    if (initialDelayMs !== null) {
      nextSlotMs = now + initialDelayMs;
    } else if (respectLastCheckedAt && monitorDoc.lastCheckedAt) {
      const lastCheckedMs = new Date(monitorDoc.lastCheckedAt).getTime();
      const dueMs = Number.isNaN(lastCheckedMs) ? NaN : lastCheckedMs + intervalMs;
      if (!Number.isNaN(dueMs) && dueMs > now) {
        nextSlotMs = dueMs;
      } else {
        nextSlotMs = now + computeRecoveryDelayMs(monitorDoc.interval, overdueIndex, overdueTotal);
      }
    } else {
      nextSlotMs = now + computeInitialJitterMs(monitorDoc.interval);
    }

    registry.set(monitorId, {
      snapshot: { ...monitorDoc },
      nextSlotMs,
      timerHandle: null,
      active: true,
      lastLogScanAtMs: existing?.lastLogScanAtMs ?? now,
    });

    if (running) {
      scheduleTimer(monitorId);
    }
  }

  function ensureMonitorScheduled(monitorDoc) {
    if (!monitorDoc || !monitorDoc.isActive || monitorDoc.deletedAt) {
      return;
    }
    const monitorId = String(monitorDoc._id);
    if (!registry.has(monitorId)) {
      registerMonitor(monitorDoc, { respectLastCheckedAt: true });
    }
  }

  function removeMonitor(monitorId, { abortInFlight = true } = {}) {
    const key = String(monitorId);
    const entry = registry.get(key);
    if (entry) {
      entry.active = false;
      if (entry.timerHandle) {
        clearTimeoutFn(entry.timerHandle);
        entry.timerHandle = null;
      }
      registry.delete(key);
    }
    if (abortInFlight) {
      executor.abortMonitor(key);
    }
  }

  function handleMonitorUpdated(monitorDoc, changeKind) {
    const monitorId = String(monitorDoc._id);

    if (!monitorDoc.isActive || monitorDoc.deletedAt) {
      removeMonitor(monitorId, { abortInFlight: true });
      return;
    }

    if (changeKind === 'name_only') {
      const existing = registry.get(monitorId);
      if (existing) {
        existing.snapshot = { ...monitorDoc };
      } else {
        registerMonitor(monitorDoc, { respectLastCheckedAt: true });
      }
      return;
    }

    if (changeKind === 'interval_only') {
      const existing = registry.get(monitorId);
      if (!existing) {
        registerMonitor(monitorDoc, { respectLastCheckedAt: true });
        return;
      }
      // Preserve phase anchor: next slot = smallest anchor + k * newInterval strictly after now
      const anchorMs = existing.nextSlotMs;
      const newIntervalMs = monitorDoc.interval * 1000;
      const now = nowFn();
      let nextSlotMs = anchorMs;
      if (nextSlotMs <= now) {
        while (nextSlotMs <= now) {
          nextSlotMs += newIntervalMs;
        }
      } else {
        // Also pull closer if new interval is shorter and anchor - k*newInterval > now
        while (nextSlotMs - newIntervalMs > now) {
          nextSlotMs -= newIntervalMs;
        }
      }
      if (existing.timerHandle) {
        clearTimeoutFn(existing.timerHandle);
        existing.timerHandle = null;
      }
      existing.snapshot = { ...monitorDoc };
      existing.nextSlotMs = nextSlotMs;
      if (running) {
        scheduleTimer(monitorId);
      }
      return;
    }

    // target_or_active change: abort in-flight attempt and reschedule cleanly
    executor.abortMonitor(monitorId);
    registerMonitor(monitorDoc, { respectLastCheckedAt: false });
  }

  async function runScheduledCheck(job, adminAbortSignal) {
    const { monitorSnapshot, intendedSlotMs, latenessMs } = job;
    const outcome = await checkExecutorFn(monitorSnapshot, { adminAbortSignal });
    if (outcome.aborted) {
      logger.info('check.aborted', {
        monitorId: String(monitorSnapshot._id),
        configVersion: monitorSnapshot.configVersion,
      });
      return;
    }

    const result = await persistenceWriter.persistCheckOutcome({
      monitorSnapshot,
      intendedSlotMs,
      outcome,
    });

    logger.info('check.completed', {
      monitorId: String(monitorSnapshot._id),
      ownerId: String(monitorSnapshot.ownerId),
      checkId: result.checkId,
      outcome: outcome.status,
      statusCode: outcome.statusCode,
      errorType: outcome.errorType,
      responseTime: outcome.responseTime,
      redirectCount: outcome.metadata?.redirectCount ?? 0,
      latenessMs,
      persisted: result.persisted,
      duplicate: result.duplicate,
    });
  }

  function getMonitorScanLowerBoundMs(doc) {
    if (doc.lastCheckedAt) {
      const ts = new Date(doc.lastCheckedAt).getTime();
      if (!Number.isNaN(ts)) return ts;
    }
    const entry = registry.get(doc._id.toString());
    if (entry?.lastLogScanAtMs) {
      return Math.max(0, entry.lastLogScanAtMs - 60000);
    }
    return null;
  }

  function monitorNeedsRepairCheck(doc, now) {
    const entry = registry.get(doc._id.toString());
    if (!entry) {
      // Newly discovered / startup monitor: check once for un-reflected PingLogs
      return true;
    }
    if (entry.snapshot.configVersion !== doc.configVersion) {
      return true;
    }
    if (!doc.lastCheckedAt) {
      return !entry.lastLogScanAtMs || now - entry.lastLogScanAtMs >= doc.interval * 1000;
    }
    const lastCheckedMs = new Date(doc.lastCheckedAt).getTime();
    return Number.isNaN(lastCheckedMs) || now - lastCheckedMs >= doc.interval * 1000;
  }

  async function fetchLatestPingLogsBatched(monitors) {
    const latestByMonitorId = new Map();
    if (monitors.length === 0) {
      return latestByMonitorId;
    }

    // Sort monitors with tighter checkedAt lower bounds first so healthy recent batches
    // never widen their index scan window to older/unbounded monitors.
    const ordered = [...monitors].sort((a, b) => {
      const boundA = getMonitorScanLowerBoundMs(a) ?? -Infinity;
      const boundB = getMonitorScanLowerBoundMs(b) ?? -Infinity;
      return boundB - boundA;
    });

    for (let i = 0; i < ordered.length; i += RECONCILE_BATCH_SIZE) {
      const batch = ordered.slice(i, i + RECONCILE_BATCH_SIZE);
      const batchIds = batch.map((m) => m._id);
      let batchMinBoundMs = Infinity;
      let allBounded = true;

      for (const m of batch) {
        const bound = getMonitorScanLowerBoundMs(m);
        if (bound === null) {
          allBounded = false;
          break;
        }
        if (bound < batchMinBoundMs) {
          batchMinBoundMs = bound;
        }
      }

      const matchStage =
        allBounded && Number.isFinite(batchMinBoundMs)
          ? { monitorId: { $in: batchIds }, checkedAt: { $gt: new Date(batchMinBoundMs) } }
          : { monitorId: { $in: batchIds } };

      const rows = await PingLog.aggregate([
        { $match: matchStage },
        { $sort: { monitorId: 1, checkedAt: -1, _id: -1 } },
        {
          $group: {
            _id: '$monitorId',
            checkedAt: { $first: '$checkedAt' },
            status: { $first: '$status' },
            statusCode: { $first: '$statusCode' },
            responseTime: { $first: '$responseTime' },
            errorMessage: { $first: '$errorMessage' },
            configVersion: { $first: '$configVersion' },
          },
        },
      ]);
      for (const row of rows) {
        latestByMonitorId.set(row._id.toString(), row);
      }
    }

    return latestByMonitorId;
  }

  async function runReconcilePass() {
    const activeMonitors = await Monitor.find({
      isActive: true,
      deletedAt: null,
    }).lean();
    if (stopped) return;

    const activeMap = new Map(activeMonitors.map((m) => [m._id.toString(), m]));

    // Remove monitors no longer active/live in DB
    for (const monitorId of Array.from(registry.keys())) {
      if (!activeMap.has(monitorId)) {
        removeMonitor(monitorId, { abortInFlight: true });
      }
    }

    // Restrict PingLog drift inspection to monitors that actually need repair
    const now = nowFn();
    const monitorsNeedingRepair = activeMonitors.filter((doc) => monitorNeedsRepairCheck(doc, now));
    const latestLogsMap = await fetchLatestPingLogsBatched(monitorsNeedingRepair);
    if (stopped) return;

    const scanCompletedAtMs = nowFn();
    for (const doc of monitorsNeedingRepair) {
      const existingEntry = registry.get(doc._id.toString());
      if (existingEntry) {
        existingEntry.lastLogScanAtMs = scanCompletedAtMs;
      }
    }

    const bulkRepairs = [];

    for (const doc of monitorsNeedingRepair) {
      const latestLog = latestLogsMap.get(doc._id.toString());
      if (
        latestLog &&
        latestLog.configVersion === doc.configVersion &&
        (!doc.lastCheckedAt || latestLog.checkedAt > doc.lastCheckedAt)
      ) {
        const nextState = computeNextMonitorState(doc, latestLog);
        doc.currentStatus = nextState.currentStatus;
        doc.lastCheckedAt = latestLog.checkedAt;
        doc.lastStatusCode = latestLog.statusCode ?? null;
        doc.lastResponseTime = latestLog.responseTime;
        doc.lastErrorMessage = latestLog.errorMessage ?? null;
        doc.consecutiveFailures = nextState.consecutiveFailures;

        bulkRepairs.push({
          updateOne: {
            filter: {
              _id: doc._id,
              deletedAt: null,
              configVersion: doc.configVersion,
              $or: [{ lastCheckedAt: null }, { lastCheckedAt: { $lt: latestLog.checkedAt } }],
            },
            update: {
              $set: {
                currentStatus: nextState.currentStatus,
                lastCheckedAt: latestLog.checkedAt,
                lastStatusCode: latestLog.statusCode ?? null,
                lastResponseTime: latestLog.responseTime,
                lastErrorMessage: latestLog.errorMessage ?? null,
                consecutiveFailures: nextState.consecutiveFailures,
              },
            },
          },
        });
      }
    }

    if (bulkRepairs.length > 0) {
      await Monitor.bulkWrite(bulkRepairs, { ordered: false });
      if (stopped) return;
      logger.info('reconciler.cache_repaired', {
        repairedCount: bulkRepairs.length,
      });
    }

    // Identify missing monitors that are overdue vs future-due so overdue recovery staggers smoothly
    const scheduleNow = nowFn();
    const missingEntries = [];
    for (const [monitorId, doc] of activeMap.entries()) {
      if (!registry.has(monitorId)) {
        missingEntries.push(doc);
      }
    }

    const overdueDocs = missingEntries.filter((doc) => {
      if (!doc.lastCheckedAt) return true;
      const dueMs = new Date(doc.lastCheckedAt).getTime() + doc.interval * 1000;
      return Number.isNaN(dueMs) || dueMs <= scheduleNow;
    });
    const overdueTotal = overdueDocs.length;
    const overdueIndexMap = new Map(overdueDocs.map((doc, idx) => [doc._id.toString(), idx]));

    // Add missing or repair configVersion drift
    for (const [monitorId, doc] of activeMap.entries()) {
      const entry = registry.get(monitorId);
      if (!entry) {
        registerMonitor(doc, {
          respectLastCheckedAt: true,
          overdueIndex: overdueIndexMap.get(monitorId) ?? 0,
          overdueTotal: Math.max(1, overdueTotal),
        });
        const createdEntry = registry.get(monitorId);
        if (createdEntry) {
          createdEntry.lastLogScanAtMs = scanCompletedAtMs;
        }
      } else if (entry.snapshot.configVersion !== doc.configVersion) {
        const prev = entry.snapshot;
        const targetChanged =
          prev.url !== doc.url ||
          prev.method !== doc.method ||
          prev.timeout !== doc.timeout ||
          prev.expectedStatus !== doc.expectedStatus;
        if (targetChanged) {
          handleMonitorUpdated(doc, 'target_or_active');
        } else if (prev.interval !== doc.interval) {
          handleMonitorUpdated(doc, 'interval_only');
        } else {
          entry.snapshot = { ...doc };
        }
      }
    }
  }

  async function reconcileWithDatabase() {
    if (reconcileInFlight) {
      return reconcileInFlight;
    }

    reconcileInFlight = (async () => {
      try {
        await runReconcilePass();
      } catch (err) {
        logger.error('scheduler.reconcile_failed', { error: err });
      } finally {
        reconcileInFlight = null;
      }
    })();

    return reconcileInFlight;
  }

  async function start() {
    if (running) return;
    stopped = false;
    running = true;
    executor.resetForRestart();
    await reconcileWithDatabase();
    ready = true;
    if (reconcileIntervalMs > 0) {
      reconcileTimer = setIntervalFn(() => {
        reconcileWithDatabase();
      }, reconcileIntervalMs);
      reconcileTimer?.unref?.();
    }
    logger.info('scheduler.started', { scheduledMonitors: registry.size });
  }

  async function stop(graceMs = 10000) {
    running = false;
    stopped = true;
    ready = false;
    if (reconcileTimer) {
      clearIntervalFn(reconcileTimer);
      reconcileTimer = null;
    }
    if (reconcileInFlight) {
      await reconcileInFlight.catch(() => {});
    }
    for (const entry of registry.values()) {
      entry.active = false;
      if (entry.timerHandle) {
        clearTimeoutFn(entry.timerHandle);
        entry.timerHandle = null;
      }
    }
    registry.clear();
    await executor.shutdown(graceMs);
    logger.info('scheduler.stopped');
  }

  return {
    start,
    stop,
    registerMonitor,
    ensureMonitorScheduled,
    removeMonitor,
    handleMonitorUpdated,
    runScheduledCheck,
    reconcileWithDatabase,
    isReady: () => ready,
    getScheduledCount: () => registry.size,
    getEntry: (id) => registry.get(String(id)) || null,
    getMetrics: () => ({
      scheduledCount: registry.size,
      dispatchedCount: metrics.dispatchedCount,
      avgLatenessMs:
        metrics.dispatchedCount > 0
          ? Number((metrics.totalLatenessMs / metrics.dispatchedCount).toFixed(2))
          : 0,
      maxLatenessMs: metrics.maxLatenessMs,
    }),
  };
}
