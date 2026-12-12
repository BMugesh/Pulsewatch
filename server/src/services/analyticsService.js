import mongoose from 'mongoose';
import { z } from 'zod';
import {
  PAGINATION_LIMITS,
  PINGLOG_STATUS_ENUM,
  RETENTION_POLICY,
} from '../config/constants.js';
import { Monitor } from '../db/models/Monitor.js';
import { PingLog } from '../db/models/PingLog.js';
import { notFoundError, validationError } from '../utils/errors.js';
import {
  decodeKeysetCursor,
  encodeKeysetCursor,
  isValidObjectId,
  parseWithSchema,
} from '../utils/validation.js';

const WINDOW_MS = {
  '24h': 24 * 60 * 60 * 1000,
  '7d': 7 * 24 * 60 * 60 * 1000,
  '30d': 30 * 24 * 60 * 60 * 1000,
};

const MAX_ANALYTICS_WINDOW_MS = RETENTION_POLICY.MAX_ANALYTICS_WINDOW_DAYS * 24 * 60 * 60 * 1000;
const RETENTION_WINDOW_MS = RETENTION_POLICY.PINGLOG_TTL_SECONDS * 1000;

const logsQuerySchema = z
  .object({
    from: z.string().optional(),
    to: z.string().optional(),
    status: z.enum(PINGLOG_STATUS_ENUM).optional(),
    limit: z.coerce
      .number()
      .int()
      .min(1)
      .max(PAGINATION_LIMITS.LOGS_MAX)
      .optional()
      .default(PAGINATION_LIMITS.LOGS_DEFAULT),
    cursor: z.string().min(1).max(256).optional(),
  })
  .strict();

const statsQuerySchema = z
  .object({
    window: z.enum(['24h', '7d', '30d']).optional(),
    from: z.string().optional(),
    to: z.string().optional(),
  })
  .strict();

const fleetUptimeQuerySchema = z
  .object({
    window: z.enum(['24h', '7d', '30d']).optional().default('7d'),
  })
  .strict();

const activityQuerySchema = z
  .object({
    limit: z.coerce
      .number()
      .int()
      .min(1)
      .max(PAGINATION_LIMITS.ACTIVITY_MAX)
      .optional()
      .default(PAGINATION_LIMITS.ACTIVITY_DEFAULT),
    status: z.enum(PINGLOG_STATUS_ENUM).optional(),
    cursor: z.string().min(1).max(256).optional(),
  })
  .strict();

const incidentsQuerySchema = z
  .object({
    from: z.string().optional(),
    to: z.string().optional(),
    limit: z.coerce
      .number()
      .int()
      .min(1)
      .max(PAGINATION_LIMITS.INCIDENTS_MAX)
      .optional()
      .default(PAGINATION_LIMITS.INCIDENTS_DEFAULT),
    cursor: z.string().min(1).max(256).optional(),
  })
  .strict();

function parseIsoDateParam(value, fieldName) {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) {
    throw validationError('Validation failed', [
      { field: fieldName, message: `${fieldName} must be a valid UTC ISO-8601 timestamp` },
    ]);
  }
  return date;
}

function resolveAnalyticsWindow({ window, from, to }, defaultWindow = '24h') {
  const now = new Date();
  if (from !== undefined || to !== undefined) {
    if (window !== undefined) {
      throw validationError('Validation failed', [
        { field: 'window', message: 'Provide either window or from/to, not both' },
      ]);
    }
    if (from === undefined || to === undefined) {
      throw validationError('Validation failed', [
        { field: 'from', message: 'Both from and to are required when specifying a custom range' },
      ]);
    }
    const start = parseIsoDateParam(from, 'from');
    const end = parseIsoDateParam(to, 'to');
    if (start >= end) {
      throw validationError('Validation failed', [
        { field: 'from', message: 'from must be strictly earlier than to' },
      ]);
    }
    if (end.getTime() - start.getTime() > MAX_ANALYTICS_WINDOW_MS) {
      throw validationError('Validation failed', [
        {
          field: 'from',
          message: `Maximum analytics window is ${RETENTION_POLICY.MAX_ANALYTICS_WINDOW_DAYS} days`,
        },
      ]);
    }
    const oldestRetained = new Date(now.getTime() - RETENTION_WINDOW_MS);
    if (start < oldestRetained) {
      throw validationError('Validation failed', [
        {
          field: 'from',
          message: 'Requested range extends beyond the 35-day raw PingLog retention window',
        },
      ]);
    }
    return { windowStart: start, windowEnd: end, windowLabel: null };
  }

  const chosen = window || defaultWindow;
  const windowEnd = now;
  const windowStart = new Date(now.getTime() - WINDOW_MS[chosen]);
  return { windowStart, windowEnd, windowLabel: chosen };
}

export function formatPingLog(doc) {
  return {
    id: doc._id.toString(),
    monitorId: doc.monitorId.toString(),
    checkId: doc.checkId,
    configVersion: doc.configVersion,
    status: doc.status,
    statusCode: doc.statusCode ?? null,
    responseTime: doc.responseTime,
    errorType: doc.errorType ?? null,
    errorMessage: doc.errorMessage ?? null,
    checkedAt: doc.checkedAt.toISOString(),
    metadata: doc.metadata
      ? {
          ...(doc.metadata.finalHost ? { finalHost: doc.metadata.finalHost } : {}),
          ...(doc.metadata.redirectCount !== undefined
            ? { redirectCount: doc.metadata.redirectCount }
            : {}),
        }
      : null,
  };
}

/**
 * Derives maximal runs of consecutive failure PingLogs in ascending check order.
 */
export function deriveIncidentsFromLogs(ascendingLogs, { latestOverallCheck = null, now = new Date() } = {}) {
  const incidents = [];
  let current = null;

  for (let i = 0; i < ascendingLogs.length; i += 1) {
    const log = ascendingLogs[i];
    if (log.status === 'failure') {
      if (!current) {
        current = {
          startedAt: log.checkedAt,
          endedAt: null,
          failureCount: 1,
          ongoing: false,
          firstErrorType: log.errorType || 'other',
          lastStatusCode: log.statusCode ?? null,
          truncatedAtStart: i === 0,
          _lastLogId: log._id,
          _lastCheckedAt: log.checkedAt,
        };
      } else {
        current.failureCount += 1;
        current.lastStatusCode = log.statusCode ?? null;
        current._lastLogId = log._id;
        current._lastCheckedAt = log.checkedAt;
      }
    } else if (log.status === 'success' && current) {
      current.endedAt = log.checkedAt;
      current.ongoing = false;
      incidents.push(current);
      current = null;
    }
  }

  if (current) {
    const reachesLatest =
      !latestOverallCheck ||
      String(latestOverallCheck._id) === String(current._lastLogId);
    if (reachesLatest) {
      current.ongoing = true;
      current.endedAt = null;
    } else if (latestOverallCheck.status === 'success') {
      current.ongoing = false;
      current.endedAt = latestOverallCheck.checkedAt;
    } else {
      current.ongoing = true;
      current.endedAt = null;
    }
    incidents.push(current);
  }

  // Format newest-first
  return incidents.reverse().map((inc) => {
    const endTimeMs = inc.endedAt ? inc.endedAt.getTime() : now.getTime();
    const durationSeconds = Math.max(0, Math.round((endTimeMs - inc.startedAt.getTime()) / 1000));
    return {
      startedAt: inc.startedAt.toISOString(),
      endedAt: inc.endedAt ? inc.endedAt.toISOString() : null,
      durationSeconds,
      failureCount: inc.failureCount,
      ongoing: inc.ongoing,
      firstErrorType: inc.firstErrorType,
      lastStatusCode: inc.lastStatusCode,
      truncatedAtStart: inc.truncatedAtStart,
      _cursorId: inc._lastLogId,
      _cursorTs: inc.startedAt,
    };
  });
}

export function createAnalyticsService({ executor = null } = {}) {
  async function assertOwnedLiveMonitor(ownerId, monitorId) {
    if (!isValidObjectId(monitorId)) {
      throw notFoundError('Monitor not found');
    }
    const monitor = await Monitor.findOne({
      _id: new mongoose.Types.ObjectId(monitorId),
      ownerId,
      deletedAt: null,
    }).lean();
    if (!monitor) {
      throw notFoundError('Monitor not found');
    }
    return monitor;
  }

  async function getMonitorLogs(ownerId, monitorId, rawQuery = {}) {
    const monitor = await assertOwnedLiveMonitor(ownerId, monitorId);
    const query = parseWithSchema(logsQuerySchema, rawQuery);

    const filter = { monitorId: monitor._id };
    if (query.status) {
      filter.status = query.status;
    }

    const checkedAtFilter = {};
    if (query.from) {
      checkedAtFilter.$gte = parseIsoDateParam(query.from, 'from');
    }
    if (query.to) {
      checkedAtFilter.$lte = parseIsoDateParam(query.to, 'to');
    }
    if (checkedAtFilter.$gte && checkedAtFilter.$lte && checkedAtFilter.$gte > checkedAtFilter.$lte) {
      throw validationError('Validation failed', [
        { field: 'from', message: 'from must not be later than to' },
      ]);
    }
    if (Object.keys(checkedAtFilter).length > 0) {
      filter.checkedAt = checkedAtFilter;
    }

    if (query.cursor) {
      const { timestamp, id } = decodeKeysetCursor(query.cursor);
      filter.$or = [
        { checkedAt: { $lt: timestamp } },
        { checkedAt: timestamp, _id: { $lt: id } },
      ];
    }

    const docs = await PingLog.find(filter)
      .sort({ checkedAt: -1, _id: -1 })
      .limit(query.limit + 1)
      .lean();

    const hasNextPage = docs.length > query.limit;
    const pageDocs = hasNextPage ? docs.slice(0, query.limit) : docs;
    const lastDoc = pageDocs[pageDocs.length - 1];
    const nextCursor =
      hasNextPage && lastDoc ? encodeKeysetCursor(lastDoc.checkedAt, lastDoc._id) : null;

    return {
      data: pageDocs.map(formatPingLog),
      nextCursor,
      hasNextPage,
    };
  }

  async function getMonitorStats(ownerId, monitorId, rawQuery = {}) {
    const monitor = await assertOwnedLiveMonitor(ownerId, monitorId);
    const query = parseWithSchema(statsQuerySchema, rawQuery);
    const { windowStart, windowEnd } = resolveAnalyticsWindow(query, '24h');

    const [agg] = await PingLog.aggregate([
      {
        $match: {
          monitorId: monitor._id,
          checkedAt: { $gte: windowStart, $lte: windowEnd },
        },
      },
      {
        $group: {
          _id: null,
          recordedChecks: { $sum: 1 },
          successCount: {
            $sum: { $cond: [{ $eq: ['$status', 'success'] }, 1, 0] },
          },
          failureCount: {
            $sum: { $cond: [{ $eq: ['$status', 'failure'] }, 1, 0] },
          },
          sumResponseTime: { $sum: '$responseTime' },
          sumSuccessResponseTime: {
            $sum: { $cond: [{ $eq: ['$status', 'success'] }, '$responseTime', 0] },
          },
          maxResponseTime: { $max: '$responseTime' },
        },
      },
    ]);

    const droppedChecksApprox = executor
      ? executor.getDroppedCountSince(monitor._id.toString(), windowStart.getTime())
      : 0;

    if (!agg || agg.recordedChecks === 0) {
      return {
        windowStart: windowStart.toISOString(),
        windowEnd: windowEnd.toISOString(),
        recordedChecks: 0,
        successCount: 0,
        failureCount: 0,
        uptimePct: null,
        avgResponseTime: null,
        avgResponseTimeSuccessOnly: null,
        maxResponseTime: null,
        droppedChecksApprox,
      };
    }

    return {
      windowStart: windowStart.toISOString(),
      windowEnd: windowEnd.toISOString(),
      recordedChecks: agg.recordedChecks,
      successCount: agg.successCount,
      failureCount: agg.failureCount,
      uptimePct: Number(((agg.successCount / agg.recordedChecks) * 100).toFixed(2)),
      avgResponseTime: Math.round(agg.sumResponseTime / agg.recordedChecks),
      avgResponseTimeSuccessOnly:
        agg.successCount > 0 ? Math.round(agg.sumSuccessResponseTime / agg.successCount) : null,
      maxResponseTime: agg.maxResponseTime,
      droppedChecksApprox,
    };
  }

  async function getMonitorIncidents(ownerId, monitorId, rawQuery = {}) {
    const monitor = await assertOwnedLiveMonitor(ownerId, monitorId);
    const query = parseWithSchema(incidentsQuerySchema, rawQuery);
    const hasCustomRange = query.from !== undefined || query.to !== undefined;
    const { windowStart, windowEnd } = resolveAnalyticsWindow(
      hasCustomRange ? { from: query.from, to: query.to } : { window: '30d' },
      '30d'
    );

    const cursorBound = query.cursor ? decodeKeysetCursor(query.cursor) : null;
    const cursorIdStr = cursorBound ? cursorBound.id.toString() : null;
    const now = new Date();

    const latestOverallCheck = await PingLog.findOne({ monitorId: monitor._id })
      .sort({ checkedAt: -1, _id: -1 })
      .select('_id status checkedAt')
      .lean();

    const collected = [];
    let pendingRun = null;
    let nextSuccessAfterPending = null;
    let seenAnySuccess = false;

    const finalizePendingRun = (truncatedAtStart) => {
      if (!pendingRun) return;
      const run = pendingRun;
      pendingRun = null;

      let endedAt = null;
      let ongoing = false;

      if (!seenAnySuccess) {
        const reachesLatest =
          !latestOverallCheck ||
          String(latestOverallCheck._id) === String(run._lastLogId);
        if (reachesLatest) {
          ongoing = true;
          endedAt = null;
        } else if (latestOverallCheck.status === 'success') {
          ongoing = false;
          endedAt = latestOverallCheck.checkedAt;
        } else {
          ongoing = true;
          endedAt = null;
        }
      } else {
        endedAt = nextSuccessAfterPending;
        ongoing = false;
      }

      if (cursorBound) {
        const startedMs = run.startedAt.getTime();
        const boundMs = cursorBound.timestamp.getTime();
        const matchesCursor =
          startedMs < boundMs ||
          (startedMs === boundMs && String(run._lastLogId) < cursorIdStr);
        if (!matchesCursor) {
          return;
        }
      }

      const endTimeMs = endedAt ? endedAt.getTime() : now.getTime();
      const durationSeconds = Math.max(0, Math.round((endTimeMs - run.startedAt.getTime()) / 1000));
      collected.push({
        startedAt: run.startedAt.toISOString(),
        endedAt: endedAt ? endedAt.toISOString() : null,
        durationSeconds,
        failureCount: run.failureCount,
        ongoing,
        firstErrorType: run.firstErrorType,
        lastStatusCode: run.lastStatusCode,
        truncatedAtStart,
        _cursorId: run._lastLogId,
        _cursorTs: run.startedAt,
      });
    };

    const cursor = PingLog.find({
      monitorId: monitor._id,
      checkedAt: { $gte: windowStart, $lte: windowEnd },
    })
      .sort({ checkedAt: -1, _id: -1 })
      .select('_id status statusCode errorType checkedAt')
      .lean()
      .cursor({ batchSize: 1000 });

    try {
      for await (const log of cursor) {
        if (log.status === 'failure') {
          if (!pendingRun) {
            pendingRun = {
              startedAt: log.checkedAt,
              failureCount: 1,
              firstErrorType: log.errorType || 'other',
              lastStatusCode: log.statusCode ?? null,
              _lastLogId: log._id,
            };
          } else {
            pendingRun.failureCount += 1;
            pendingRun.startedAt = log.checkedAt;
            pendingRun.firstErrorType = log.errorType || 'other';
          }
        } else if (log.status === 'success') {
          if (pendingRun) {
            finalizePendingRun(false);
            if (collected.length > query.limit) {
              break;
            }
          }
          seenAnySuccess = true;
          nextSuccessAfterPending = log.checkedAt;
        }
      }
    } finally {
      await cursor.close().catch(() => {});
    }

    if (pendingRun && collected.length <= query.limit) {
      finalizePendingRun(true);
    }

    const hasNextPage = collected.length > query.limit;
    const page = hasNextPage ? collected.slice(0, query.limit) : collected;
    const last = page[page.length - 1];
    const nextCursor =
      hasNextPage && last ? encodeKeysetCursor(last._cursorTs, last._cursorId) : null;

    return {
      data: page.map(({ _cursorId, _cursorTs, ...rest }) => rest),
      nextCursor,
      hasNextPage,
    };
  }

  async function getDashboardSummary(ownerId) {
    const now = new Date();
    const oneHourAgo = new Date(now.getTime() - 60 * 60 * 1000);

    const [monitors, failuresLastHour] = await Promise.all([
      Monitor.find({ ownerId, deletedAt: null })
        .select('isActive currentStatus lastResponseTime')
        .lean(),
      PingLog.countDocuments({
        ownerId,
        status: 'failure',
        checkedAt: { $gte: oneHourAgo },
      }),
    ]);

    let activeMonitors = 0;
    let pausedMonitors = 0;
    const countsByCurrentStatus = { up: 0, down: 0, unknown: 0 };
    let responseTimeSum = 0;
    let responseTimeCount = 0;

    for (const m of monitors) {
      if (m.isActive) {
        activeMonitors += 1;
        if (m.currentStatus === 'up') countsByCurrentStatus.up += 1;
        else if (m.currentStatus === 'down') countsByCurrentStatus.down += 1;
        else countsByCurrentStatus.unknown += 1;

        if (typeof m.lastResponseTime === 'number') {
          responseTimeSum += m.lastResponseTime;
          responseTimeCount += 1;
        }
      } else {
        pausedMonitors += 1;
      }
    }

    return {
      totalMonitors: monitors.length,
      activeMonitors,
      pausedMonitors,
      countsByCurrentStatus,
      avgLastResponseTime:
        responseTimeCount > 0 ? Math.round(responseTimeSum / responseTimeCount) : null,
      failuresLastHour,
      generatedAt: now.toISOString(),
    };
  }

  async function getFleetUptime(ownerId, rawQuery = {}) {
    const query = parseWithSchema(fleetUptimeQuerySchema, rawQuery);
    const { windowStart, windowEnd, windowLabel } = resolveAnalyticsWindow(
      { window: query.window },
      '7d'
    );

    const activeMonitors = await Monitor.find({
      ownerId,
      isActive: true,
      deletedAt: null,
    })
      .select('_id')
      .lean();

    const now = new Date();
    if (activeMonitors.length === 0) {
      return {
        window: windowLabel,
        windowStart: windowStart.toISOString(),
        windowEnd: windowEnd.toISOString(),
        recordedChecks: 0,
        successCount: 0,
        uptimePct: null,
        generatedAt: now.toISOString(),
      };
    }

    const activeIds = activeMonitors.map((m) => m._id);
    const [agg] = await PingLog.aggregate([
      {
        $match: {
          ownerId,
          monitorId: { $in: activeIds },
          checkedAt: { $gte: windowStart, $lte: windowEnd },
        },
      },
      {
        $group: {
          _id: null,
          recordedChecks: { $sum: 1 },
          successCount: {
            $sum: { $cond: [{ $eq: ['$status', 'success'] }, 1, 0] },
          },
        },
      },
    ]);

    if (!agg || agg.recordedChecks === 0) {
      return {
        window: windowLabel,
        windowStart: windowStart.toISOString(),
        windowEnd: windowEnd.toISOString(),
        recordedChecks: 0,
        successCount: 0,
        uptimePct: null,
        generatedAt: now.toISOString(),
      };
    }

    return {
      window: windowLabel,
      windowStart: windowStart.toISOString(),
      windowEnd: windowEnd.toISOString(),
      recordedChecks: agg.recordedChecks,
      successCount: agg.successCount,
      uptimePct: Number(((agg.successCount / agg.recordedChecks) * 100).toFixed(2)),
      generatedAt: now.toISOString(),
    };
  }

  async function getGlobalActivity(ownerId, rawQuery = {}) {
    const query = parseWithSchema(activityQuerySchema, rawQuery);

    const liveMonitors = await Monitor.find({ ownerId, deletedAt: null })
      .select('_id name currentStatus')
      .lean();

    if (liveMonitors.length === 0) {
      return { data: [], nextCursor: null, hasNextPage: false };
    }

    const monitorMap = new Map(liveMonitors.map((m) => [m._id.toString(), m]));

    const items = [];
    let cursorState = query.cursor ? decodeKeysetCursor(query.cursor) : null;
    const batchSize = Math.min(200, Math.max(query.limit * 2, 50));
    let exhausted = false;

    // Fetch in bounded chunks excluding soft-deleted monitors
    for (let rounds = 0; rounds < 5 && items.length <= query.limit && !exhausted; rounds += 1) {
      const filter = { ownerId };
      if (query.status) {
        filter.status = query.status;
      }
      if (cursorState) {
        filter.$or = [
          { checkedAt: { $lt: cursorState.timestamp } },
          { checkedAt: cursorState.timestamp, _id: { $lt: cursorState.id } },
        ];
      }

      const batch = await PingLog.find(filter)
        .sort({ checkedAt: -1, _id: -1 })
        .limit(batchSize)
        .lean();

      if (batch.length < batchSize) {
        exhausted = true;
      }

      for (const row of batch) {
        cursorState = { timestamp: row.checkedAt, id: row._id };
        const monitor = monitorMap.get(row.monitorId.toString());
        if (!monitor) {
          continue; // Excluded: monitor soft-deleted
        }
        items.push({
          pingLogId: row._id.toString(),
          checkId: row.checkId,
          monitorId: row.monitorId.toString(),
          monitorName: monitor.name,
          status: row.status,
          statusCode: row.statusCode ?? null,
          responseTime: row.responseTime,
          errorType: row.errorType ?? null,
          currentStatus: monitor.currentStatus,
          checkedAt: row.checkedAt.toISOString(),
          _cursorTs: row.checkedAt,
          _cursorId: row._id,
        });
        if (items.length > query.limit) {
          break;
        }
      }
    }

    const hasNextPage = items.length > query.limit;
    const page = hasNextPage ? items.slice(0, query.limit) : items;
    const last = page[page.length - 1];
    const nextCursor =
      hasNextPage && last ? encodeKeysetCursor(last._cursorTs, last._cursorId) : null;

    return {
      data: page.map(({ _cursorTs, _cursorId, ...rest }) => rest),
      nextCursor,
      hasNextPage,
    };
  }

  return {
    getMonitorLogs,
    getMonitorStats,
    getMonitorIncidents,
    getDashboardSummary,
    getFleetUptime,
    getGlobalActivity,
  };
}
