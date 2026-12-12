import http from 'node:http';
import { getConfig } from './config/env.js';
import { connectDatabase, disconnectDatabase } from './db/connection.js';
import { bootstrapDatabase } from './db/bootstrap.js';
import { createRealtimeServer } from './realtime/socketServer.js';
import { createApp } from './app.js';
import { logger } from './utils/logger.js';

async function main() {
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
    if (config.allowedOrigins.some((origin) => origin.startsWith('http://'))) {
      logger.warn('config.non_https_origin_in_production');
    }
  }

  await connectDatabase();
  await bootstrapDatabase();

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

  const { app, scheduler } = createApp({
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

  let shuttingDown = false;
  async function gracefulShutdown(signal) {
    if (shuttingDown) return;
    shuttingDown = true;
    logger.info('server.shutdown_started', { signal, graceMs: config.SHUTDOWN_GRACE_MS });

    try {
      await new Promise((resolve) => {
        httpServer.close(() => resolve());
      });
      if (config.SCHEDULER_ENABLED) {
        await scheduler.stop(config.SHUTDOWN_GRACE_MS);
      }
      await realtime.close();
      await disconnectDatabase();
      logger.info('server.shutdown_complete');
      process.exit(0);
    } catch (err) {
      logger.error('server.shutdown_error', { error: err });
      process.exit(1);
    }
  }

  process.on('SIGINT', () => gracefulShutdown('SIGINT'));
  process.on('SIGTERM', () => gracefulShutdown('SIGTERM'));
}

main().catch((err) => {
  logger.error('server.boot_failed', { error: err });
  process.exit(1);
});
