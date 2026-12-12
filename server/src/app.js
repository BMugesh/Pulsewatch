import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import express from 'express';
import cookieParser from 'cookie-parser';
import { getConfig } from './config/env.js';
import { pingDatabase } from './db/connection.js';
import { createBoundedExecutor } from './engine/executor.js';
import { createPersistenceWriter } from './engine/persistenceWriter.js';
import { createScheduler } from './engine/scheduler.js';
import { errorHandler } from './middleware/errorHandler.js';
import {
  createCorsMiddleware,
  createHelmetMiddleware,
  createRateLimiters,
  csrfProtection,
} from './middleware/security.js';
import { createAuthRouter } from './routes/authRoutes.js';
import { createActivityRouter, createDashboardRouter } from './routes/dashboardRoutes.js';
import { createMonitorRouter } from './routes/monitorRoutes.js';
import { createAnalyticsService } from './services/analyticsService.js';
import { createMonitorService } from './services/monitorService.js';
import { notFoundError } from './utils/errors.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

export function createApp({
  broadcaster = null,
  enableScheduler = true,
  lookupFn = undefined,
  checkExecutorFn = undefined,
  pingDatabaseFn = pingDatabase,
  reconcileIntervalMs = 60000,
} = {}) {
  const config = getConfig();
  const app = express();

  let schedulerRef = null;
  const executor = createBoundedExecutor({
    maxConcurrent: config.EXECUTOR_MAX_CONCURRENT,
    queueMax: config.EXECUTOR_QUEUE_MAX,
    runCheckFn: (job, signal) => schedulerRef.runScheduledCheck(job, signal),
  });

  const persistenceWriter = createPersistenceWriter({ broadcaster });
  const scheduler = createScheduler({
    executor,
    persistenceWriter,
    checkExecutorFn,
    reconcileIntervalMs,
  });
  schedulerRef = scheduler;

  const monitorService = createMonitorService({
    scheduler: enableScheduler ? scheduler : null,
    broadcaster,
    lookupFn,
  });

  const analyticsService = createAnalyticsService({
    executor: enableScheduler ? executor : null,
  });

  const limiters = createRateLimiters();

  app.disable('x-powered-by');
  if (config.TRUST_PROXY !== false) {
    app.set('trust proxy', config.TRUST_PROXY);
  }
  app.use(createHelmetMiddleware());
  app.use(createCorsMiddleware());
  app.use(express.json({ limit: '64kb' }));
  app.use(cookieParser());

  // Readiness / liveness endpoint (unauthenticated per §7.2)
  app.get('/health', async (_req, res) => {
    const dbUp = await pingDatabaseFn();
    const schedulerReady = !config.SCHEDULER_ENABLED || !enableScheduler || scheduler.isReady();
    if (dbUp && schedulerReady) {
      res.status(200).json({
        status: 'ready',
        db: 'up',
        scheduler: config.SCHEDULER_ENABLED && enableScheduler ? 'ready' : 'disabled',
      });
      return;
    }
    res.status(503).json({
      status: 'degraded',
      db: dbUp ? 'up' : 'down',
      scheduler: schedulerReady ? 'ready' : 'starting',
    });
  });

  app.get('/health/live', (_req, res) => {
    res.status(200).json({ status: 'alive' });
  });

  // Apply global API rate limiter & CSRF protection across /api/*
  app.use('/api', limiters.globalApi);
  app.use('/api', csrfProtection);

  app.use(
    '/api/auth',
    createAuthRouter({
      loginLimiter: limiters.login,
      onSessionRevoked: broadcaster?.disconnectRevokedSessions || null,
    })
  );

  app.use(
    '/api/monitors',
    createMonitorRouter({
      monitorService,
      analyticsService,
      writeLimiter: limiters.monitorWrite,
    })
  );

  app.use('/api/dashboard', createDashboardRouter({ analyticsService }));
  app.use('/api/activity', createActivityRouter({ analyticsService }));

  // Serve built React frontend in production when dist exists
  const clientDistPath = path.resolve(__dirname, '../../client/dist');
  if (config.isProduction && fs.existsSync(clientDistPath)) {
    app.use(express.static(clientDistPath));
    app.get('*', (req, res, next) => {
      if (req.path.startsWith('/api') || req.path.startsWith('/health')) {
        next(notFoundError('Endpoint not found'));
        return;
      }
      res.sendFile(path.join(clientDistPath, 'index.html'));
    });
  }

  app.use((_req, _res, next) => {
    next(notFoundError('Endpoint not found'));
  });

  app.use(errorHandler);

  return {
    app,
    scheduler,
    executor,
    persistenceWriter,
    monitorService,
    analyticsService,
  };
}
