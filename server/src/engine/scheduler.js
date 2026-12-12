import { ENGINE_POLICY } from '../config/constants.js';
import { Monitor } from '../db/models/Monitor.js';
import { PingLog } from '../db/models/PingLog.js';
import { executeSafeHealthCheck } from '../security/safeHttpClient.js';
import { logger } from '../utils/logger.js';
import { computeNextMonitorState } from './persistenceWriter.js';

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
  const registry = new Map(); // monitorId -> { snapshot, nextSlotMs, timerHandle, active }
  let reconcileTimer = null;
  let running = false;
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

  function registerMonitor(monitorDoc, { initialDelayMs = null } = {}) {
    if (!monitorDoc || !monitorDoc.isActive || monitorDoc.deletedAt) {
      return;
    }
    const monitorId = String(monitorDoc._id);
    const existing = registry.get(monitorId);
    if (existing?.timerHandle) {
      clearTimeoutFn(existing.timerHandle);
    }

    const now = nowFn();
    const jitterMs =
      initialDelayMs !== null ? initialDelayMs : computeInitialJitterMs(monitorDoc.interval);
    // Align intended slot cleanly on millisecond UTC epoch
    const nextSlotMs = now + jitterMs;

    registry.set(monitorId, {
      snapshot: { ...monitorDoc },
      nextSlotMs,
      timerHandle: null,
      active: true,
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
      registerMonitor(monitorDoc);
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
        registerMonitor(monitorDoc);
      }
      return;
    }

    if (changeKind === 'interval_only') {
      const existing = registry.get(monitorId);
      if (!existing) {
        registerMonitor(monitorDoc);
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
    registerMonitor(monitorDoc);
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

  async function reconcileWithDatabase() {
    try {
      const activeMonitors = await Monitor.find({
        isActive: true,
        deletedAt: null,
      }).lean();

      const activeMap = new Map(activeMonitors.map((m) => [m._id.toString(), m]));

      // Remove monitors no longer active/live in DB
      for (const monitorId of Array.from(registry.keys())) {
        if (!activeMap.has(monitorId)) {
          removeMonitor(monitorId, { abortInFlight: true });
        }
      }

      // Add missing or repair configVersion drift
      for (const [monitorId, doc] of activeMap.entries()) {
        const entry = registry.get(monitorId);
        if (!entry) {
          registerMonitor(doc);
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

      // Repair Monitor cache drift against latest PingLog (e.g. if crash occurred between PingLog insert & Monitor update)
      for (const doc of activeMonitors) {
        const latestLog = await PingLog.findOne({ monitorId: doc._id })
          .sort({ checkedAt: -1, _id: -1 })
          .lean();
        if (
          latestLog &&
          (!doc.lastCheckedAt || latestLog.checkedAt > doc.lastCheckedAt)
        ) {
          const nextState = computeNextMonitorState(doc, latestLog);
          await Monitor.updateOne(
            {
              _id: doc._id,
              deletedAt: null,
              $or: [{ lastCheckedAt: null }, { lastCheckedAt: { $lt: latestLog.checkedAt } }],
            },
            {
              $set: {
                currentStatus: nextState.currentStatus,
                lastCheckedAt: latestLog.checkedAt,
                lastStatusCode: latestLog.statusCode ?? null,
                lastResponseTime: latestLog.responseTime,
                lastErrorMessage: latestLog.errorMessage ?? null,
                consecutiveFailures: nextState.consecutiveFailures,
              },
            }
          );
          logger.info('reconciler.cache_repaired', {
            monitorId: doc._id.toString(),
            checkedAt: latestLog.checkedAt.toISOString(),
          });
        }
      }
    } catch (err) {
      logger.error('scheduler.reconcile_failed', { error: err });
    }
  }

  async function start() {
    if (running) return;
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
    ready = false;
    if (reconcileTimer) {
      clearIntervalFn(reconcileTimer);
      reconcileTimer = null;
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
