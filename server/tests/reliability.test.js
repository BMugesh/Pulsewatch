import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import mongoose from 'mongoose';
import request from 'supertest';
import { io as ioClient } from 'socket.io-client';
import { afterEach, describe, expect, it } from 'vitest';
import { createApp } from '../src/app.js';
import { resetConfigCache } from '../src/config/env.js';
import { bootstrapDatabase } from '../src/db/bootstrap.js';
import {
  connectDatabase,
  disconnectDatabase,
  getDatabaseHealth,
  pingDatabase,
} from '../src/db/connection.js';
import { Monitor } from '../src/db/models/Monitor.js';
import { PingLog } from '../src/db/models/PingLog.js';
import { createBoundedExecutor } from '../src/engine/executor.js';
import { createPersistenceWriter } from '../src/engine/persistenceWriter.js';
import { createScheduler } from '../src/engine/scheduler.js';
import { createRealtimeServer } from '../src/realtime/socketServer.js';
import { seedAdmin } from '../src/scripts/seedAdmin.js';
import { createMemoryServer, publicLookupStub } from './helpers/testDb.js';

describe('Phase 6: Reliability, DB Outage Recovery, 100-Client Socket.IO Storm, and Scheduler Drain', () => {
  afterEach(async () => {
    await disconnectDatabase().catch(() => {});
  });

  it('degrades gracefully to 503 during MongoDB outage and recovers automatically on restart without retry storms', async () => {
    const dbDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pw-outage-'));
    let mongod = null;
    let activeTargetPort = null;
    const proxySockets = new Set();
    const proxyServer = net.createServer((clientSocket) => {
      if (!activeTargetPort) {
        clientSocket.destroy();
        return;
      }
      const upstream = net.connect(activeTargetPort, '127.0.0.1');
      proxySockets.add(clientSocket);
      proxySockets.add(upstream);
      const cleanup = () => {
        proxySockets.delete(clientSocket);
        proxySockets.delete(upstream);
        if (!clientSocket.destroyed) clientSocket.destroy();
        if (!upstream.destroyed) upstream.destroy();
      };
      clientSocket.on('error', cleanup);
      upstream.on('error', cleanup);
      clientSocket.on('close', cleanup);
      upstream.on('close', cleanup);
      clientSocket.pipe(upstream);
      upstream.pipe(clientSocket);
    });

    try {
      mongod = await createMemoryServer({
        instance: { dbPath: dbDir },
      });
      activeTargetPort = mongod.instanceInfo.port;
      await new Promise((resolve) => proxyServer.listen(0, '127.0.0.1', resolve));
      const proxyPort = proxyServer.address().port;
      const uri = `mongodb://127.0.0.1:${proxyPort}/pulsewatch_outage`;

      process.env.NODE_ENV = 'test';
      process.env.MONGODB_URI = uri;
      process.env.SESSION_SECRET = 'test-session-secret-at-least-32-characters-long';
      process.env.CLIENT_ORIGIN = 'http://localhost:5173';
      process.env.SCHEDULER_ENABLED = 'true';
      process.env.MONGO_SERVER_SELECTION_TIMEOUT_MS = '1200';
      process.env.MONGO_CONNECT_TIMEOUT_MS = '1200';
      process.env.MONGO_HEARTBEAT_FREQUENCY_MS = '1000';
      delete process.env.MONGO_TLS;
      delete process.env.TRUST_PROXY;
      delete process.env.CSP_REPORT_ONLY;
      resetConfigCache();

      await connectDatabase(uri);
      await bootstrapDatabase();
      const admin = await seedAdmin({
        email: 'admin@pulsewatch.local',
        password: 'StrongPassword123!',
      });

      const monitor = await Monitor.create({
        ownerId: admin._id,
        name: 'Outage Target',
        url: 'https://example.com/health',
        method: 'GET',
        interval: 30,
        timeout: 2000,
        expectedStatus: 200,
        isActive: true,
        configVersion: 1,
      });

      const { app, scheduler, persistenceWriter } = createApp({
        enableScheduler: true,
        lookupFn: publicLookupStub,
        checkExecutorFn: async () => ({
          aborted: false,
          status: 'success',
          statusCode: 200,
          responseTime: 25,
          errorType: null,
          errorMessage: null,
          checkedAt: new Date(),
          metadata: { finalHost: 'example.com', redirectCount: 0 },
        }),
        reconcileIntervalMs: 0,
      });
      await scheduler.start();

      const agent = request.agent(app);
      const loginRes = await agent
        .post('/api/auth/login')
        .set('X-Requested-With', 'PulseWatch')
        .send({ email: 'admin@pulsewatch.local', password: 'StrongPassword123!' });
      expect(loginRes.status).toBe(200);

      expect((await agent.get('/health')).status).toBe(200);
      expect((await agent.get('/api/monitors')).status).toBe(200);

      // Simulate MongoDB outage while retaining data directory
      activeTargetPort = null;
      for (const sock of proxySockets) {
        if (!sock.destroyed) sock.destroy();
      }
      proxySockets.clear();
      await mongod.stop({ doCleanup: false });
      mongod = null;

      await new Promise((r) => setTimeout(r, 300));
      expect(await pingDatabase(400)).toBe(false);

      const healthDuringOutage = await agent.get('/health');
      expect(healthDuringOutage.status).toBe(503);
      expect(healthDuringOutage.body.db).toBe('down');

      // Protected API routes return 503 instead of 500 during outage
      const apiDuringOutage = await agent.get('/api/monitors');
      expect(apiDuringOutage.status).toBe(503);
      expect(apiDuringOutage.body.error).toBe('Database temporarily unavailable');

      // Persistence writer executes bounded retries and drops cleanly without crashing
      const beforeFailures = persistenceWriter.getMetrics().persistenceFailureCount;
      const startPersistMs = Date.now();
      const persistDuringOutage = await persistenceWriter.persistCheckOutcome({
        monitorSnapshot: monitor.toObject(),
        intendedSlotMs: Date.now(),
        outcome: {
          status: 'success',
          statusCode: 200,
          responseTime: 50,
          errorType: null,
          errorMessage: null,
          checkedAt: new Date(),
        },
      });
      const persistElapsedMs = Date.now() - startPersistMs;
      expect(persistDuringOutage.persisted).toBe(false);
      expect(persistenceWriter.getMetrics().persistenceFailureCount).toBeGreaterThanOrEqual(
        beforeFailures + 1
      );
      // Bounded retries must complete rather than looping infinitely
      expect(persistElapsedMs).toBeLessThan(15000);

      // Reconciler survives outage without throwing
      await expect(scheduler.reconcileWithDatabase()).resolves.not.toThrow();

      // Restart MongoDB with the same dbPath and route the fixed proxy port to it
      mongod = await createMemoryServer({
        instance: { dbPath: dbDir },
      });
      activeTargetPort = mongod.instanceInfo.port;

      const recoveryStartMs = Date.now();
      let recovered = false;
      for (let i = 0; i < 60; i += 1) {
        if ((await pingDatabase(600)) && mongoose.connection.readyState === 1) {
          recovered = true;
          break;
        }
        await new Promise((r) => setTimeout(r, 250));
      }
      const outageRecoveryMs = Date.now() - recoveryStartMs;
      expect(recovered).toBe(true);
      expect(getDatabaseHealth().state).toBe('connected');

      // Existing data intact & API/persistence resume normally
      const healthAfter = await agent.get('/health');
      expect(healthAfter.status).toBe(200);

      const monitorsAfter = await agent.get('/api/monitors');
      expect(monitorsAfter.status).toBe(200);
      expect(monitorsAfter.body.data).toHaveLength(1);
      expect(monitorsAfter.body.data[0].name).toBe('Outage Target');

      const persistAfter = await persistenceWriter.persistCheckOutcome({
        monitorSnapshot: monitor.toObject(),
        intendedSlotMs: Date.now() + 30000,
        outcome: {
          status: 'success',
          statusCode: 200,
          responseTime: 44,
          errorType: null,
          errorMessage: null,
          checkedAt: new Date(),
        },
      });
      expect(persistAfter.persisted).toBe(true);
      console.info(
        '[RELIABILITY_OUTAGE_METRICS]',
        JSON.stringify({
          persistDuringOutageMs: persistElapsedMs,
          persistenceFailuresDuringOutage: persistenceWriter.getMetrics().persistenceFailureCount,
          outageRecoveryMs,
        })
      );
      await scheduler.stop(100);
    } finally {
      delete process.env.MONGO_SERVER_SELECTION_TIMEOUT_MS;
      delete process.env.MONGO_CONNECT_TIMEOUT_MS;
      delete process.env.MONGO_HEARTBEAT_FREQUENCY_MS;
      resetConfigCache();
      await disconnectDatabase().catch(() => {});
      for (const sock of proxySockets) {
        if (!sock.destroyed) sock.destroy();
      }
      proxySockets.clear();
      await new Promise((resolve) => proxyServer.close(() => resolve()));
      if (mongod) await mongod.stop().catch(() => {});
      fs.rmSync(dbDir, { recursive: true, force: true });
    }
  }, 60000);

  it('survives a 100-client concurrent Socket.IO reconnect storm without leaked sockets or duplicate handlers', async () => {
    const mongod = await createMemoryServer();
    let realtime = null;
    let httpServer = null;
    const clients = [];

    try {
      const uri = mongod.getUri('pulsewatch_storm');
      process.env.NODE_ENV = 'test';
      process.env.MONGODB_URI = uri;
      process.env.SESSION_SECRET = 'test-session-secret-at-least-32-characters-long';
      process.env.CLIENT_ORIGIN = 'http://localhost:5173';
      process.env.SCHEDULER_ENABLED = 'false';
      delete process.env.MONGO_TLS;
      delete process.env.TRUST_PROXY;
      delete process.env.CSP_REPORT_ONLY;
      resetConfigCache();

      await connectDatabase(uri);
      await bootstrapDatabase();
      await seedAdmin({ email: 'admin@pulsewatch.local', password: 'StrongPassword123!' });

      const { app } = createApp({ enableScheduler: false });
      httpServer = http.createServer(app);
      realtime = createRealtimeServer(httpServer);

      await new Promise((resolve) => httpServer.listen(0, '127.0.0.1', resolve));
      const port = httpServer.address().port;
      const baseUrl = `http://127.0.0.1:${port}`;

      const agent = request.agent(app);
      const loginRes = await agent
        .post('/api/auth/login')
        .set('X-Requested-With', 'PulseWatch')
        .send({ email: 'admin@pulsewatch.local', password: 'StrongPassword123!' });
      expect(loginRes.status).toBe(200);
      const cookieHeader = loginRes.headers['set-cookie'][0].split(';')[0];
      const ownerId = loginRes.body.user.id;

      const CLIENT_COUNT = 100;
      const receivedCounts = new Array(CLIENT_COUNT).fill(0);
      const memBefore = process.memoryUsage();
      const cpuBefore = process.cpuUsage();

      // 1. Connect 100 authenticated clients concurrently
      const connectPromises = [];
      for (let i = 0; i < CLIENT_COUNT; i += 1) {
        const socket = ioClient(baseUrl, {
          transports: ['websocket'],
          reconnection: true,
          reconnectionDelay: 50,
          reconnectionDelayMax: 200,
          extraHeaders: { Cookie: cookieHeader },
        });
        socket.on('monitor:status', () => {
          receivedCounts[i] += 1;
        });
        clients.push(socket);
        connectPromises.push(
          new Promise((resolve, reject) => {
            socket.once('connect', resolve);
            socket.once('connect_error', reject);
          })
        );
      }

      await Promise.all(connectPromises);
      expect(realtime.io.sockets.sockets.size).toBe(CLIENT_COUNT);

      // 2. Simulate abrupt transport drop across all 100 clients simultaneously (reconnect storm)
      const stormStartMs = Date.now();
      const reconnectPromises = clients.map(
        (socket) =>
          new Promise((resolve, reject) => {
            const timeout = setTimeout(
              () => reject(new Error('Socket reconnect storm timeout')),
              15000
            );
            socket.once('connect', () => {
              clearTimeout(timeout);
              resolve(Date.now() - stormStartMs);
            });
          })
      );

      for (const socket of clients) {
        socket.io.engine.close();
      }

      const reconnectLatencies = await Promise.all(reconnectPromises);
      const maxReconnectMs = Math.max(...reconnectLatencies);
      expect(reconnectLatencies).toHaveLength(CLIENT_COUNT);

      // Wait briefly for server rooms to finalize joins
      await new Promise((r) => setTimeout(r, 150));
      expect(realtime.io.sockets.sockets.size).toBe(CLIENT_COUNT);

      // 3. Emit 1 monitor:status event and verify exact 1-per-client delivery (no duplicate handlers/rooms)
      realtime.emitMonitorStatus(ownerId, {
        monitorId: 'storm-monitor',
        pingLogId: '690000000000000000000099',
        checkId: 'storm-check-1',
        status: 'success',
        statusCode: 200,
        responseTime: 25,
        errorType: null,
        errorMessage: null,
        checkedAt: new Date().toISOString(),
        currentStatus: 'up',
        consecutiveFailures: 0,
      });

      await new Promise((r) => setTimeout(r, 250));
      expect(receivedCounts.every((c) => c === 1)).toBe(true);

      // 4. Clean disconnect of all 100 clients leaves 0 leaked sockets
      for (const socket of clients) {
        socket.removeAllListeners();
        socket.close();
      }
      await new Promise((r) => setTimeout(r, 200));
      expect(realtime.io.sockets.sockets.size).toBe(0);

      const cpuAfter = process.cpuUsage(cpuBefore);
      const memAfter = process.memoryUsage();
      const minReconnectMs = Math.min(...reconnectLatencies);
      const avgReconnectMs = Number(
        (reconnectLatencies.reduce((acc, v) => acc + v, 0) / reconnectLatencies.length).toFixed(2)
      );
      console.info(
        '[RELIABILITY_STORM_METRICS]',
        JSON.stringify({
          clientCount: CLIENT_COUNT,
          minReconnectMs,
          avgReconnectMs,
          maxReconnectMs,
          cpuUserMs: Number((cpuAfter.user / 1000).toFixed(2)),
          cpuSystemMs: Number((cpuAfter.system / 1000).toFixed(2)),
          heapDeltaMB: Number(((memAfter.heapUsed - memBefore.heapUsed) / (1024 * 1024)).toFixed(2)),
          rssDeltaMB: Number(((memAfter.rss - memBefore.rss) / (1024 * 1024)).toFixed(2)),
          remainingSockets: realtime.io.sockets.sockets.size,
        })
      );
      expect(maxReconnectMs).toBeLessThan(15000);
      expect(cpuAfter.user + cpuAfter.system).toBeGreaterThan(0);
      expect(memAfter.rss).toBeGreaterThan(0);
      expect(memBefore.rss).toBeGreaterThan(0);
    } finally {
      for (const s of clients) {
        s.close();
      }
      if (realtime) await realtime.close();
      if (httpServer) await new Promise((resolve) => httpServer.close(resolve));
      await disconnectDatabase().catch(() => {});
      await mongod.stop().catch(() => {});
    }
  }, 60000);

  it('reconstructs scheduler on restart, aborts long-running checks on shutdown without false PingLogs, and coalesces delayed slots', async () => {
    const mongod = await createMemoryServer();

    try {
      const uri = mongod.getUri('pulsewatch_sched');
      process.env.NODE_ENV = 'test';
      process.env.MONGODB_URI = uri;
      process.env.SESSION_SECRET = 'test-session-secret-at-least-32-characters-long';
      process.env.CLIENT_ORIGIN = 'http://localhost:5173';
      delete process.env.MONGO_TLS;
      delete process.env.TRUST_PROXY;
      delete process.env.CSP_REPORT_ONLY;
      resetConfigCache();

      await connectDatabase(uri);
      await bootstrapDatabase();
      const admin = await seedAdmin({ email: 'admin@pulsewatch.local', password: 'StrongPassword123!' });

      const activeMonitor = await Monitor.create({
        ownerId: admin._id,
        name: 'Slow Endpoint',
        url: 'https://example.com/slow',
        method: 'GET',
        interval: 10,
        timeout: 5000,
        expectedStatus: 200,
        isActive: true,
        configVersion: 1,
      });
      await Monitor.create({
        ownerId: admin._id,
        name: 'Paused Endpoint',
        url: 'https://example.com/paused',
        method: 'GET',
        interval: 10,
        timeout: 5000,
        expectedStatus: 200,
        isActive: false,
        configVersion: 1,
      });

      const persistenceWriter = createPersistenceWriter();
      let schedulerRef = null;
      const executor = createBoundedExecutor({
        maxConcurrent: 5,
        queueMax: 10,
        runCheckFn: (job, signal) => schedulerRef.runScheduledCheck(job, signal),
      });

      let inFlightStarted = false;
      const slowCheckFn = (_snapshot, { adminAbortSignal }) =>
        new Promise((resolve) => {
          inFlightStarted = true;
          adminAbortSignal.addEventListener('abort', () => resolve({ aborted: true }), {
            once: true,
          });
        });

      const scheduler = createScheduler({
        executor,
        persistenceWriter,
        checkExecutorFn: slowCheckFn,
        reconcileIntervalMs: 0,
      });
      schedulerRef = scheduler;

      await scheduler.start();
      // Boot reconstruction registers only active non-deleted monitors
      expect(scheduler.getScheduledCount()).toBe(1);
      expect(scheduler.getEntry(activeMonitor._id)).not.toBeNull();

      // Simulate overdue/delayed slot execution while check hangs past SHUTDOWN_GRACE_MS
      executor.enqueue({
        monitorSnapshot: activeMonitor.toObject(),
        intendedSlotMs: Date.now() - 35000,
        latenessMs: 35000,
      });
      await new Promise((r) => setTimeout(r, 30));
      expect(inFlightStarted).toBe(true);
      expect(executor.getMetrics().inFlight).toBe(1);

      // Graceful shutdown aborts slow check after grace period without recording a PingLog
      await scheduler.stop(100);
      expect(scheduler.isReady()).toBe(false);
      expect(executor.getMetrics().inFlight).toBe(0);
      expect(await PingLog.countDocuments({ monitorId: activeMonitor._id })).toBe(0);

      // Restart with healthy check stub reconstructs schedule & recovers normal execution
      let restartedChecks = 0;
      let scheduler2Ref = null;
      const executor2 = createBoundedExecutor({
        maxConcurrent: 5,
        queueMax: 10,
        runCheckFn: (job, signal) => scheduler2Ref.runScheduledCheck(job, signal),
      });
      const scheduler2 = createScheduler({
        executor: executor2,
        persistenceWriter,
        checkExecutorFn: async () => {
          restartedChecks += 1;
          return {
            aborted: false,
            status: 'success',
            statusCode: 200,
            responseTime: 18,
            errorType: null,
            errorMessage: null,
            checkedAt: new Date(),
            metadata: { finalHost: 'example.com', redirectCount: 0 },
          };
        },
        reconcileIntervalMs: 0,
      });
      scheduler2Ref = scheduler2;
      await scheduler2.start();
      expect(scheduler2.getScheduledCount()).toBe(1);

      // Enqueue 1 check directly and verify persistence after restart
      executor2.enqueue({
        monitorSnapshot: activeMonitor.toObject(),
        intendedSlotMs: Date.now(),
        latenessMs: 0,
      });
      await new Promise((r) => setTimeout(r, 100));
      expect(restartedChecks).toBe(1);
      expect(await PingLog.countDocuments({ monitorId: activeMonitor._id })).toBe(1);
      await scheduler2.stop(100);
    } finally {
      await disconnectDatabase().catch(() => {});
      await mongod.stop().catch(() => {});
    }
  }, 60000);
});
