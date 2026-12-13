import http from 'node:http';
import { MongoMemoryServer } from 'mongodb-memory-server';
import { resetConfigCache, getConfig } from '../config/env.js';
import { bootstrapDatabase } from '../db/bootstrap.js';
import { connectDatabase, disconnectDatabase } from '../db/connection.js';
import { createRealtimeServer } from '../realtime/socketServer.js';
import { createApp } from '../app.js';
import { seedDemoData } from './seedDemo.js';
import { logger } from '../utils/logger.js';

async function startDemoServer() {
  process.env.NODE_ENV = process.env.NODE_ENV || 'development';
  process.env.PORT = process.env.PORT || '5000';
  process.env.CLIENT_ORIGIN = process.env.CLIENT_ORIGIN || 'http://localhost:5173';
  process.env.SESSION_SECRET =
    process.env.SESSION_SECRET || 'pulsewatch-local-demo-session-secret-32chars';
  process.env.SCHEDULER_ENABLED = 'true';
  process.env.ADMIN_EMAIL = process.env.ADMIN_EMAIL || 'admin@pulsewatch.local';
  process.env.ADMIN_PASSWORD = process.env.ADMIN_PASSWORD || 'PulseWatchDemo!123';

  let mongod = null;
  if (!process.env.MONGODB_URI) {
    mongod = await MongoMemoryServer.create();
    process.env.MONGODB_URI = mongod.getUri('pulsewatch_demo');
    console.log(`[Demo] Started local MongoMemoryServer at ${process.env.MONGODB_URI}`);
  }

  resetConfigCache();
  const config = getConfig();

  await connectDatabase();
  await bootstrapDatabase();
  const { admin, monitors } = await seedDemoData({
    email: process.env.ADMIN_EMAIL,
    password: process.env.ADMIN_PASSWORD,
  });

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
    enableScheduler: true,
  });

  const httpServer = http.createServer(app);
  realtime = createRealtimeServer(httpServer);

  await scheduler.start();

  await new Promise((resolve) => {
    httpServer.listen(config.PORT, () => {
      console.log(`[Demo] PulseWatch API + Socket.IO listening on http://localhost:${config.PORT}`);
      console.log(`[Demo] Admin login: ${admin.email} / ${process.env.ADMIN_PASSWORD}`);
      console.log(`[Demo] Seeded ${monitors.length} default monitors:`);
      for (const m of monitors) {
        console.log(`       - ${m.name} (${m.method} ${m.url}) [${m.currentStatus}]`);
      }
      resolve();
    });
  });

  let shuttingDown = false;
  async function shutdown(signal) {
    if (shuttingDown) return;
    shuttingDown = true;
    logger.info('demo.shutdown_started', { signal });
    try {
      await scheduler.stop(config.SHUTDOWN_GRACE_MS);
      await realtime.close();
      if (httpServer.listening) {
        httpServer.closeAllConnections?.();
        await new Promise((resolve) => httpServer.close(resolve));
      }
      await disconnectDatabase();
      if (mongod) await mongod.stop();
      process.exit(0);
    } catch (err) {
      logger.error('demo.shutdown_error', { error: err });
      process.exit(1);
    }
  }

  process.on('SIGINT', () => shutdown('SIGINT'));
  process.on('SIGTERM', () => shutdown('SIGTERM'));
}

startDemoServer().catch((err) => {
  console.error('[Demo] Failed to start:', err);
  process.exit(1);
});
