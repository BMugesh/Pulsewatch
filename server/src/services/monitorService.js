import mongoose from 'mongoose';
import { getConfig } from '../config/env.js';
import { Monitor } from '../db/models/Monitor.js';
import {
  conflictError,
  notFoundError,
  preconditionFailedError,
  validationError,
} from '../utils/errors.js';
import { logger } from '../utils/logger.js';
import {
  decodeKeysetCursor,
  encodeKeysetCursor,
  isValidObjectId,
  parseWithSchema,
} from '../utils/validation.js';
import {
  listMonitorsQuerySchema,
  patchActiveBodySchema,
  validateMonitorPayload,
} from '../validators/monitorValidator.js';

export function formatMonitor(doc, { includeDeletedAt = false } = {}) {
  const out = {
    id: doc._id.toString(),
    ownerId: doc.ownerId.toString(),
    name: doc.name,
    url: doc.url,
    method: doc.method,
    interval: doc.interval,
    timeout: doc.timeout,
    expectedStatus: doc.expectedStatus,
    isActive: doc.isActive,
    currentStatus: doc.currentStatus,
    lastCheckedAt: doc.lastCheckedAt ? doc.lastCheckedAt.toISOString() : null,
    lastStatusCode: doc.lastStatusCode ?? null,
    lastResponseTime: doc.lastResponseTime ?? null,
    lastErrorMessage: doc.lastErrorMessage ?? null,
    consecutiveFailures: doc.consecutiveFailures ?? 0,
    configVersion: doc.configVersion,
    createdAt: doc.createdAt.toISOString(),
    updatedAt: doc.updatedAt.toISOString(),
  };
  if (includeDeletedAt) {
    out.deletedAt = doc.deletedAt ? doc.deletedAt.toISOString() : null;
  }
  return out;
}

function assertValidMonitorId(id) {
  // Blueprint §7.1: malformed-or-missing-or-cross-owner uniformly returns 404
  if (!isValidObjectId(id)) {
    throw notFoundError('Monitor not found');
  }
  return new mongoose.Types.ObjectId(id);
}

export function classifyConfigChange(existing, next) {
  const targetOrActiveChanged =
    existing.url !== next.url ||
    existing.method !== next.method ||
    existing.timeout !== next.timeout ||
    existing.expectedStatus !== next.expectedStatus ||
    existing.isActive !== next.isActive;

  if (targetOrActiveChanged) {
    return 'target_or_active';
  }
  if (existing.interval !== next.interval) {
    return 'interval_only';
  }
  if (existing.name !== next.name) {
    return 'name_only';
  }
  return 'no_op';
}

export function createMonitorService({ scheduler = null, broadcaster = null, lookupFn = undefined } = {}) {
  async function createMonitor(ownerId, rawBody) {
    const config = getConfig();
    const validated = await validateMonitorPayload(rawBody, { isUpdate: false, lookupFn });

    const liveCount = await Monitor.countDocuments({ ownerId, deletedAt: null });
    if (liveCount >= config.MAX_MONITORS_PER_OWNER) {
      throw validationError('Monitor limit reached', [
        {
          field: 'monitors',
          message: `Maximum of ${config.MAX_MONITORS_PER_OWNER} active/paused monitors reached`,
        },
      ]);
    }

    const now = new Date();
    let created;
    try {
      created = await Monitor.create({
        ownerId,
        ...validated,
        currentStatus: 'unknown',
        lastCheckedAt: null,
        lastStatusCode: null,
        lastResponseTime: null,
        lastErrorMessage: null,
        consecutiveFailures: 0,
        configVersion: 1,
        deletedAt: null,
        createdAt: now,
        updatedAt: now,
      });
    } catch (err) {
      if (err?.code === 11000) {
        throw conflictError('A monitor for this URL and HTTP method already exists');
      }
      throw err;
    }

    const formatted = formatMonitor(created);
    logger.info('audit.monitor.created', {
      ownerId: ownerId.toString(),
      monitorId: formatted.id,
      method: formatted.method,
      interval: formatted.interval,
    });

    if (scheduler && created.isActive) {
      try {
        scheduler.registerMonitor(created.toObject());
      } catch (err) {
        logger.error('scheduler.sync_failed', { monitorId: formatted.id, error: err });
      }
    }

    broadcaster?.emitMonitorLifecycle?.(ownerId.toString(), 'monitor:created', formatted);
    return formatted;
  }

  async function listMonitors(ownerId, rawQuery = {}) {
    const query = parseWithSchema(listMonitorsQuerySchema, rawQuery);
    const filter = {
      ownerId,
      deletedAt: null,
    };

    if (query.isActive !== undefined) {
      filter.isActive = query.isActive;
    }
    if (query.currentStatus !== undefined) {
      filter.currentStatus = query.currentStatus;
    }
    if (query.cursor) {
      const { timestamp, id } = decodeKeysetCursor(query.cursor);
      filter.$or = [
        { createdAt: { $lt: timestamp } },
        { createdAt: timestamp, _id: { $lt: id } },
      ];
    }

    const docs = await Monitor.find(filter)
      .sort({ createdAt: -1, _id: -1 })
      .limit(query.limit + 1)
      .lean();

    const hasNextPage = docs.length > query.limit;
    const pageDocs = hasNextPage ? docs.slice(0, query.limit) : docs;
    const lastDoc = pageDocs[pageDocs.length - 1];
    const nextCursor =
      hasNextPage && lastDoc ? encodeKeysetCursor(lastDoc.createdAt, lastDoc._id) : null;

    return {
      data: pageDocs.map((d) => formatMonitor(d)),
      nextCursor,
      hasNextPage,
    };
  }

  async function getMonitorById(ownerId, id) {
    const monitorObjectId = assertValidMonitorId(id);
    const doc = await Monitor.findOne({
      _id: monitorObjectId,
      ownerId,
      deletedAt: null,
    }).lean();

    if (!doc) {
      throw notFoundError('Monitor not found');
    }
    return formatMonitor(doc);
  }

  async function updateMonitor(ownerId, id, expectedVersion, rawBody) {
    const monitorObjectId = assertValidMonitorId(id);
    const validated = await validateMonitorPayload(rawBody, { isUpdate: true, lookupFn });

    const existing = await Monitor.findOne({
      _id: monitorObjectId,
      ownerId,
      deletedAt: null,
    }).lean();

    if (!existing) {
      throw notFoundError('Monitor not found');
    }

    if (existing.configVersion !== expectedVersion) {
      throw preconditionFailedError('Monitor was modified concurrently; refresh and retry');
    }

    const changeKind = classifyConfigChange(existing, validated);
    const now = new Date();
    const setFields = {
      ...validated,
      updatedAt: now,
    };
    const targetChanged =
      existing.url !== validated.url ||
      existing.method !== validated.method ||
      existing.expectedStatus !== validated.expectedStatus;
    if (targetChanged) {
      setFields.consecutiveFailures = 0;
      setFields.currentStatus = 'unknown';
    }

    let updated;
    try {
      updated = await Monitor.findOneAndUpdate(
        {
          _id: monitorObjectId,
          ownerId,
          deletedAt: null,
          configVersion: expectedVersion,
        },
        {
          $set: setFields,
          $inc: { configVersion: 1 },
        },
        { returnDocument: 'after', lean: true }
      );
    } catch (err) {
      if (err?.code === 11000) {
        throw conflictError('A monitor for this URL and HTTP method already exists');
      }
      throw err;
    }

    if (!updated) {
      // Lost race between read and conditional update
      throw preconditionFailedError('Monitor was modified concurrently; refresh and retry');
    }

    const formatted = formatMonitor(updated);
    logger.info('audit.monitor.updated', {
      ownerId: ownerId.toString(),
      monitorId: formatted.id,
      configVersion: formatted.configVersion,
      changeKind,
    });

    if (scheduler) {
      try {
        scheduler.handleMonitorUpdated(updated, changeKind);
      } catch (err) {
        logger.error('scheduler.sync_failed', { monitorId: formatted.id, error: err });
      }
    }

    broadcaster?.emitMonitorLifecycle?.(ownerId.toString(), 'monitor:updated', formatted);
    return formatted;
  }

  async function setMonitorActive(ownerId, id, rawBody) {
    const monitorObjectId = assertValidMonitorId(id);
    const { isActive } = parseWithSchema(patchActiveBodySchema, rawBody);

    const existing = await Monitor.findOne({
      _id: monitorObjectId,
      ownerId,
      deletedAt: null,
    }).lean();

    if (!existing) {
      throw notFoundError('Monitor not found');
    }

    // Idempotent repeated same-state call
    if (existing.isActive === isActive) {
      if (scheduler) {
        try {
          if (isActive) scheduler.ensureMonitorScheduled(existing);
          else scheduler.removeMonitor(existing._id.toString(), { abortInFlight: true });
        } catch (err) {
          logger.error('scheduler.sync_failed', { monitorId: id, error: err });
        }
      }
      return formatMonitor(existing);
    }

    const now = new Date();
    const updated = await Monitor.findOneAndUpdate(
      {
        _id: monitorObjectId,
        ownerId,
        deletedAt: null,
        isActive: !isActive,
      },
      {
        $set: {
          isActive,
          updatedAt: now,
        },
        $inc: { configVersion: 1 },
      },
      { returnDocument: 'after', lean: true }
    );

    if (!updated) {
      const latest = await Monitor.findOne({
        _id: monitorObjectId,
        ownerId,
        deletedAt: null,
      }).lean();
      if (!latest) {
        throw notFoundError('Monitor not found');
      }
      if (scheduler) {
        try {
          if (latest.isActive) scheduler.ensureMonitorScheduled(latest);
          else scheduler.removeMonitor(latest._id.toString(), { abortInFlight: true });
        } catch (err) {
          logger.error('scheduler.sync_failed', { monitorId: id, error: err });
        }
      }
      return formatMonitor(latest);
    }

    const formatted = formatMonitor(updated);
    logger.info('audit.monitor.active_changed', {
      ownerId: ownerId.toString(),
      monitorId: formatted.id,
      isActive,
      configVersion: formatted.configVersion,
    });

    if (scheduler) {
      try {
        if (isActive) {
          scheduler.registerMonitor(updated);
        } else {
          scheduler.removeMonitor(formatted.id, { abortInFlight: true });
        }
      } catch (err) {
        logger.error('scheduler.sync_failed', { monitorId: formatted.id, error: err });
      }
    }

    broadcaster?.emitMonitorLifecycle?.(ownerId.toString(), 'monitor:updated', formatted);
    return formatted;
  }

  async function deleteMonitor(ownerId, id) {
    const monitorObjectId = assertValidMonitorId(id);
    const now = new Date();

    const deleted = await Monitor.findOneAndUpdate(
      {
        _id: monitorObjectId,
        ownerId,
        deletedAt: null,
      },
      {
        $set: {
          deletedAt: now,
          isActive: false,
          updatedAt: now,
        },
        $inc: { configVersion: 1 },
      },
      { returnDocument: 'after', lean: true }
    );

    if (!deleted) {
      throw notFoundError('Monitor not found');
    }

    const formatted = formatMonitor(deleted, { includeDeletedAt: true });
    logger.info('audit.monitor.deleted', {
      ownerId: ownerId.toString(),
      monitorId: formatted.id,
      configVersion: formatted.configVersion,
    });

    if (scheduler) {
      try {
        scheduler.removeMonitor(formatted.id, { abortInFlight: true });
      } catch (err) {
        logger.error('scheduler.sync_failed', { monitorId: formatted.id, error: err });
      }
    }

    broadcaster?.emitMonitorLifecycle?.(ownerId.toString(), 'monitor:deleted', {
      id: formatted.id,
      deletedAt: formatted.deletedAt,
    });
    return formatted;
  }

  return {
    createMonitor,
    listMonitors,
    getMonitorById,
    updateMonitor,
    setMonitorActive,
    deleteMonitor,
  };
}
