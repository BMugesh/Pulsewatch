import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { getConfig } from './config/env.js';
import { connectDatabase, disconnectDatabase } from './db/connection.js';
import { verifyDatabaseReady } from './db/bootstrap.js';
import { createRealtimeServer } from './realtime/socketServer.js';
import { createApp } from './app.js';
import { logger } from './utils/logger.js';

export async function startServer({
  connectDbFn = connectDatabase,
  verifyDbFn = verifyDatabaseReady,
  disconnectDbFn = disconnectDatabase,
  listen = true,
  registerSignalHandlers = true,
  metricsIntervalMs = 60000,
  exitFn = (code) => process.exit(code),
} = {}) {
  const config = getConfig();

  if (config.isProduction) {
    if (config.TRUST_PROXY === true) {
      logger.warn('config.broad_trust_proxy', {
        recommendation: 'Set TRUST_PROXY=1 when behind a single reverse proxy hop',
      });
    }
    if (config.CSP_REPORT_ONLY) {
      logger.warn('config.csp_report_only_active');
    }
    if (typeof process.env.ADMIN_PASSWORD === 'string' && process.env.ADMIN_PASSWORD.length > 0) {
      logger.warn('config.admin_password_present_in_runtime', {
        recommendation: 'Unset ADMIN_PASSWORD from production runtime environment after initial seed',
      });
    }
  }

  await connectDbFn();
  await verifyDbFn();

  let realtime = null;
  const broadcasterProxy = {
    emitMonitorStatus(ownerId, payload) {
      realtime?.emitMonitorStatus(ownerId, payload);
    },
    emitMonitorLifecycle(ownerId, eventName, payload) {
      realtime?.emitMonitorLifecycle(ownerId, eventName, payload);
    },
    disconnectRevokedSessions(sessionId, userId, keepSessionId) {
      realtime?.disconnectRevokedSessions(sessionId, userId, keepSessionId);
    },
  };

  const { app, scheduler, executor, persistenceWriter, getOperationalMetrics, stopTelemetry } =
    createApp({
      broadcaster: broadcasterProxy,
      enableScheduler: config.SCHEDULER_ENABLED,
    });

  const httpServer = http.createServer(app);
  realtime = createRealtimeServer(httpServer);

  if (config.SCHEDULER_ENABLED) {
    await scheduler.start();
  } else {
    logger.info('scheduler.disabled_by_config');
  }

  if (listen) {
    await new Promise((resolve) => {
      httpServer.listen(config.PORT, () => {
        logger.info('server.listening', {
          port: config.PORT,
          nodeEnv: config.NODE_ENV,
          schedulerEnabled: config.SCHEDULER_ENABLED,
        });
        resolve();
      });
    });
  }

  let metricsTimer = null;
  if (metricsIntervalMs > 0) {
    metricsTimer = setInterval(() => {
      logger.info('engine.metrics', getOperationalMetrics());
    }, metricsIntervalMs);
    metricsTimer?.unref?.();
  }

  let shuttingDown = false;
  async function gracefulShutdown(signal, exitCode = 0) {
    if (shuttingDown) return;
    shuttingDown = true;
    logger.info('server.shutdown_started', {
      signal,
      exitCode,
      graceMs: config.SHUTDOWN_GRACE_MS,
    });

    if (metricsTimer) {
      clearInterval(metricsTimer);
      metricsTimer = null;
    }

    const forceExitTimer = setTimeout(() => {
      logger.error('server.shutdown_forced_timeout', { signal, exitCode: 1 });
      if (registerSignalHandlers) {
        exitFn(1);
      }
    }, config.SHUTDOWN_GRACE_MS + 2000);
    forceExitTimer?.unref?.();

    try {
      stopTelemetry?.();
      if (config.SCHEDULER_ENABLED) {
        await scheduler.stop(config.SHUTDOWN_GRACE_MS);
      }
      await realtime.close();
      if (httpServer.listening) {
        httpServer.closeAllConnections?.();
        await new Promise((resolve) => {
          httpServer.close(() => resolve());
        });
      }
      await disconnectDbFn();
      clearTimeout(forceExitTimer);
      logger.info('server.shutdown_complete', { exitCode });
      if (registerSignalHandlers) {
        exitFn(exitCode);
      }
    } catch (err) {
      clearTimeout(forceExitTimer);
      logger.error('server.shutdown_error', { error: err });
      if (registerSignalHandlers) {
        exitFn(1);
      }
    }
  }

  if (registerSignalHandlers) {
    process.on('SIGINT', () => gracefulShutdown('SIGINT', 0));
    process.on('SIGTERM', () => gracefulShutdown('SIGTERM', 0));
    process.on('unhandledRejection', (reason) => {
      const error = reason instanceof Error ? reason : new Error(String(reason));
      logger.error('process.unhandled_rejection', { error });
      gracefulShutdown('unhandledRejection', 1);
    });
    process.on('uncaughtException', (err) => {
      logger.error('process.uncaught_exception', { error: err });
      gracefulShutdown('uncaughtException', 1);
    });
  }

  return {
    app,
    httpServer,
    realtime,
    scheduler,
    executor,
    persistenceWriter,
    getOperationalMetrics,
    gracefulShutdown,
  };
}

const currentFilePath = fileURLToPath(import.meta.url);
const entryArgPath = process.argv[1] ? path.resolve(process.argv[1]) : '';
const isEntrypoint =
  process.platform === 'win32'
    ? currentFilePath.toLowerCase() === entryArgPath.toLowerCase()
    : currentFilePath === entryArgPath;

if (isEntrypoint) {
  startServer().catch((err) => {
    logger.error('server.boot_failed', { error: err });
    process.exit(1);
  });
}
