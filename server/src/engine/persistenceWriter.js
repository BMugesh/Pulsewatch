import mongoose from 'mongoose';
import { ENGINE_POLICY } from '../config/constants.js';
import { Monitor } from '../db/models/Monitor.js';
import { PingLog } from '../db/models/PingLog.js';
import { logger } from '../utils/logger.js';
import { computeCheckId } from './checkId.js';

function isTransientMongoError(err) {
  if (!err) return false;
  if (err.code === 11000) return false;
  if (err.name === 'ValidationError' || err.code === 121) return false; // $jsonSchema / validation failure
  return true;
}

function computeRetryDelayMs(attemptIndex) {
  const exp = ENGINE_POLICY.PERSISTENCE_RETRY_BASE_MS * Math.pow(2, attemptIndex);
  const capped = Math.min(exp, ENGINE_POLICY.PERSISTENCE_RETRY_MAX_MS);
  const jitter = Math.floor(Math.random() * Math.max(10, Math.floor(capped * 0.3)));
  return capped + jitter;
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Computes next Monitor cache state from current snapshot + check outcome (§5.3).
 *   N = 3 consecutive failures -> DOWN
 *   M = 1 success -> UP
 */
export function computeNextMonitorState(currentMonitor, outcome) {
  if (outcome.status === 'success') {
    return {
      currentStatus: 'up',
      consecutiveFailures: 0,
    };
  }
  const nextFailures = (currentMonitor.consecutiveFailures || 0) + 1;
  const nextStatus =
    nextFailures >= ENGINE_POLICY.CONSECUTIVE_FAILURE_THRESHOLD
      ? 'down'
      : currentMonitor.currentStatus || 'unknown';
  return {
    currentStatus: nextStatus,
    consecutiveFailures: nextFailures,
  };
}

export function createPersistenceWriter({ broadcaster = null, sleepFn = sleep } = {}) {
  const metrics = {
    persistedCount: 0,
    dedupedCount: 0,
    persistenceFailureCount: 0,
  };

  async function insertPingLogWithRetry(pingLogDoc) {
    let lastError = null;
    for (let attempt = 0; attempt < ENGINE_POLICY.PERSISTENCE_RETRY_ATTEMPTS; attempt += 1) {
      try {
        await PingLog.create(pingLogDoc);
        return { inserted: true, duplicate: false };
      } catch (err) {
        if (err?.code === 11000) {
          return { inserted: false, duplicate: true };
        }
        lastError = err;
        if (!isTransientMongoError(err) || attempt === ENGINE_POLICY.PERSISTENCE_RETRY_ATTEMPTS - 1) {
          break;
        }
        await sleepFn(computeRetryDelayMs(attempt));
      }
    }
    throw lastError;
  }

  async function persistCheckOutcome({ monitorSnapshot, intendedSlotMs, outcome }) {
    const monitorId = monitorSnapshot._id;
    const ownerId = monitorSnapshot.ownerId;
    const configVersion = monitorSnapshot.configVersion;
    const checkId = computeCheckId(monitorId, configVersion, intendedSlotMs);
    const pingLogId = new mongoose.Types.ObjectId();
    const checkedAt = outcome.checkedAt instanceof Date ? outcome.checkedAt : new Date();

    const pingLogDoc = {
      _id: pingLogId,
      monitorId,
      ownerId,
      checkId,
      status: outcome.status,
      statusCode: outcome.statusCode ?? null,
      responseTime: Math.max(0, Math.round(outcome.responseTime)),
      errorType: outcome.status === 'success' ? null : outcome.errorType || 'other',
      errorMessage: outcome.status === 'success' ? null : outcome.errorMessage || null,
      checkedAt,
      metadata: outcome.metadata || null,
      configVersion,
    };

    // Step 2: Insert PingLog (idempotent on checkId P3)
    try {
      const insertRes = await insertPingLogWithRetry(pingLogDoc);
      if (insertRes.duplicate) {
        metrics.dedupedCount += 1;
        logger.info('check.deduped', {
          monitorId: monitorId.toString(),
          checkId,
          configVersion,
        });
        return { persisted: false, duplicate: true, checkId };
      }
      metrics.persistedCount += 1;
    } catch (err) {
      metrics.persistenceFailureCount += 1;
      logger.error('check.persistence_failed', {
        monitorId: monitorId.toString(),
        checkId,
        error: err,
      });
      return { persisted: false, duplicate: false, error: err, checkId };
    }

    // Step 3: Recency- and configVersion-guarded atomic Monitor cache update
    let updatedMonitor = null;
    let staleConfigVersion = false;
    let staleOutOfOrder = false;
    let monitorDeletedOrMissing = false;
    try {
      for (let attempt = 0; attempt < 2; attempt += 1) {
        const latestMonitor = await Monitor.findOne({
          _id: monitorId,
          deletedAt: null,
        }).lean();

        if (!latestMonitor) {
          monitorDeletedOrMissing = true;
          break;
        }

        if (latestMonitor.configVersion !== configVersion) {
          staleConfigVersion = true;
          logger.info('check.stale_config_cache_skipped', {
            monitorId: monitorId.toString(),
            checkId,
            snapshotConfigVersion: configVersion,
            currentConfigVersion: latestMonitor.configVersion,
          });
          break;
        }

        if (latestMonitor.lastCheckedAt && latestMonitor.lastCheckedAt > checkedAt) {
          staleOutOfOrder = true;
          logger.info('check.out_of_order_cache_skipped', {
            monitorId: monitorId.toString(),
            checkId,
            checkedAt: checkedAt.toISOString(),
            lastCheckedAt: latestMonitor.lastCheckedAt.toISOString(),
          });
          break;
        }

        const nextState = computeNextMonitorState(latestMonitor, outcome);
        const lastCheckedFilter = latestMonitor.lastCheckedAt
          ? { lastCheckedAt: latestMonitor.lastCheckedAt }
          : { lastCheckedAt: null };

        updatedMonitor = await Monitor.findOneAndUpdate(
          {
            _id: monitorId,
            deletedAt: null,
            configVersion,
            ...lastCheckedFilter,
          },
          {
            $set: {
              currentStatus: nextState.currentStatus,
              lastCheckedAt: checkedAt,
              lastStatusCode: pingLogDoc.statusCode,
              lastResponseTime: pingLogDoc.responseTime,
              lastErrorMessage: pingLogDoc.errorMessage,
              consecutiveFailures: nextState.consecutiveFailures,
            },
          },
          { returnDocument: 'after', lean: true }
        );

        if (updatedMonitor) {
          break;
        }
      }
    } catch (err) {
      logger.error('check.cache_update_failed', {
        monitorId: monitorId.toString(),
        checkId,
        error: err,
      });
    }

    // Step 4: Broadcast monitor:status strictly after PingLog and Monitor cache updates succeed
    const effectiveCurrentStatus = updatedMonitor?.currentStatus ?? null;

    if (broadcaster && updatedMonitor) {
      try {
        broadcaster.emitMonitorStatus(ownerId.toString(), {
          monitorId: monitorId.toString(),
          pingLogId: pingLogId.toString(),
          checkId,
          status: pingLogDoc.status,
          statusCode: pingLogDoc.statusCode,
          responseTime: pingLogDoc.responseTime,
          errorType: pingLogDoc.errorType,
          errorMessage: pingLogDoc.errorMessage,
          checkedAt: checkedAt.toISOString(),
          currentStatus: updatedMonitor.currentStatus,
          consecutiveFailures: updatedMonitor.consecutiveFailures,
        });
      } catch (err) {
        logger.error('realtime.broadcast_failed', {
          monitorId: monitorId.toString(),
          checkId,
          error: err,
        });
      }
    }

    return {
      persisted: true,
      duplicate: false,
      staleConfig: staleConfigVersion,
      staleOutOfOrder,
      deletedOrMissing: monitorDeletedOrMissing,
      broadcasted: Boolean(broadcaster && updatedMonitor),
      pingLogId: pingLogId.toString(),
      checkId,
      currentStatus: effectiveCurrentStatus,
    };
  }

  return {
    persistCheckOutcome,
    getMetrics: () => ({ ...metrics }),
  };
}
