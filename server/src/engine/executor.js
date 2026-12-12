import { logger } from '../utils/logger.js';

/**
 * Bounded concurrency executor with per-monitor single-flight and staleness dropping (§5.2).
 */
export function createBoundedExecutor({
  maxConcurrent = 50,
  queueMax = 100,
  runCheckFn,
  nowFn = () => Date.now(),
} = {}) {
  const runningByMonitor = new Map(); // monitorId -> { abortController, promise }
  const queuedByMonitor = new Map(); // monitorId -> job
  const queue = [];
  let shuttingDown = false;

  const metrics = {
    executedCount: 0,
    coalescedCount: 0,
    droppedQueueFullCount: 0,
    droppedStaleCount: 0,
    abortedCount: 0,
    droppedByMonitorWindow: new Map(), // monitorId -> [{ ts }]
  };

  function recordMonitorDrop(monitorId, ts) {
    const key = String(monitorId);
    const list = metrics.droppedByMonitorWindow.get(key) || [];
    list.push(ts);
    // Prune entries older than 30 days in memory lazily
    const cutoff = ts - 30 * 24 * 60 * 60 * 1000;
    while (list.length > 0 && list[0] < cutoff) {
      list.shift();
    }
    metrics.droppedByMonitorWindow.set(key, list);
  }

  function getDroppedCountSince(monitorId, sinceMs) {
    const list = metrics.droppedByMonitorWindow.get(String(monitorId));
    if (!list) return 0;
    let count = 0;
    for (const ts of list) {
      if (ts >= sinceMs) count += 1;
    }
    return count;
  }

  function enqueue(job) {
    if (shuttingDown) return { accepted: false, reason: 'shutting_down' };
    const monitorId = String(job.monitorSnapshot._id);

    // Per-monitor single-flight: never allow >1 running or queued per monitor
    if (runningByMonitor.has(monitorId) || queuedByMonitor.has(monitorId)) {
      metrics.coalescedCount += 1;
      recordMonitorDrop(monitorId, nowFn());
      job.onSettled?.();
      return { accepted: false, reason: 'coalesced' };
    }

    if (queue.length >= queueMax) {
      metrics.droppedQueueFullCount += 1;
      recordMonitorDrop(monitorId, nowFn());
      logger.warn('executor.queue_full_drop', {
        monitorId,
        queueLength: queue.length,
        queueMax,
      });
      job.onSettled?.();
      return { accepted: false, reason: 'queue_full' };
    }

    job.enqueuedAtMs = nowFn();
    queuedByMonitor.set(monitorId, job);
    queue.push(job);
    pump();
    return { accepted: true };
  }

  function pump() {
    while (!shuttingDown && runningByMonitor.size < maxConcurrent && queue.length > 0) {
      const job = queue.shift();
      const monitorId = String(job.monitorSnapshot._id);
      if (!queuedByMonitor.has(monitorId)) {
        continue; // Was cancelled while queued
      }
      queuedByMonitor.delete(monitorId);

      const now = nowFn();
      const intervalMs = job.monitorSnapshot.interval * 1000;
      const staleThresholdMs = Math.min(30000, Math.floor(intervalMs / 2));
      if (now - job.enqueuedAtMs > staleThresholdMs) {
        metrics.droppedStaleCount += 1;
        recordMonitorDrop(monitorId, now);
        logger.warn('executor.stale_drop', {
          monitorId,
          ageMs: now - job.enqueuedAtMs,
          staleThresholdMs,
        });
        job.onSettled?.();
        continue;
      }

      startJob(monitorId, job);
    }
  }

  function startJob(monitorId, job) {
    const abortController = new AbortController();
    metrics.executedCount += 1;

    const promise = (async () => {
      try {
        await runCheckFn(job, abortController.signal);
      } catch (err) {
        logger.error('executor.job_error', { monitorId, error: err });
      } finally {
        runningByMonitor.delete(monitorId);
        job.onSettled?.();
        if (!shuttingDown) {
          pump();
        }
      }
    })();

    runningByMonitor.set(monitorId, { abortController, promise });
  }

  function abortMonitor(monitorId) {
    const key = String(monitorId);
    const queued = queuedByMonitor.get(key);
    if (queued) {
      queuedByMonitor.delete(key);
      metrics.abortedCount += 1;
      queued.onSettled?.();
    }
    const running = runningByMonitor.get(key);
    if (running) {
      metrics.abortedCount += 1;
      running.abortController.abort(new Error('Aborted by administrative change'));
    }
  }

  async function shutdown(graceMs = 10000) {
    shuttingDown = true;

    // Clear all queued work without executing or logging failures
    while (queue.length > 0) {
      const queued = queue.shift();
      const key = String(queued.monitorSnapshot._id);
      queuedByMonitor.delete(key);
      queued.onSettled?.();
    }

    if (runningByMonitor.size === 0) {
      return;
    }

    const inFlightPromises = Array.from(runningByMonitor.values()).map((r) => r.promise);
    let timer = null;
    await Promise.race([
      Promise.allSettled(inFlightPromises),
      new Promise((resolve) => {
        timer = setTimeout(resolve, graceMs);
      }),
    ]);
    if (timer) clearTimeout(timer);

    // Force-abort any remaining in-flight checks
    for (const { abortController } of runningByMonitor.values()) {
      abortController.abort(new Error('Shutdown grace period elapsed'));
    }
    if (runningByMonitor.size > 0) {
      await Promise.allSettled(Array.from(runningByMonitor.values()).map((r) => r.promise));
    }
  }

  function resetForRestart() {
    shuttingDown = false;
  }

  return {
    enqueue,
    abortMonitor,
    shutdown,
    resetForRestart,
    getDroppedCountSince,
    getMetrics: () => ({
      executedCount: metrics.executedCount,
      coalescedCount: metrics.coalescedCount,
      droppedQueueFullCount: metrics.droppedQueueFullCount,
      droppedStaleCount: metrics.droppedStaleCount,
      abortedCount: metrics.abortedCount,
      inFlight: runningByMonitor.size,
      queued: queuedByMonitor.size,
    }),
  };
}
