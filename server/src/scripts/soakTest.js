import http from 'node:http';
import { monitorEventLoopDelay, performance } from 'node:perf_hooks';
import mongoose from 'mongoose';
import request from 'supertest';
import { io as ioClient } from 'socket.io-client';
import { createApp } from '../app.js';
import { getConfig, resetConfigCache } from '../config/env.js';
import { bootstrapDatabase } from '../db/bootstrap.js';
import { connectDatabase, disconnectDatabase, getDatabaseHealth } from '../db/connection.js';
import { Monitor } from '../db/models/Monitor.js';
import { PingLog } from '../db/models/PingLog.js';
import { createRealtimeServer } from '../realtime/socketServer.js';
import { seedAdmin } from './seedAdmin.js';

/**
 * Repeatable PulseWatch Soak Test Harness (Phase 6 / §9.1).
 *
 * Defaults:
 *   SOAK_DURATION_MS=1800000 (30 minutes)
 *   SOAK_MONITOR_COUNT=50
 *   SOAK_INTERVAL_SEC=10
 *   SOAK_SOCKET_CLIENTS=10
 *   SOAK_SAMPLE_INTERVAL_MS=5000
 *   SOAK_MONGODB_URI=<optional isolated staging URI; uses MongoMemoryServer if omitted>
 */
async function startMockTargetServer() {
  const server = http.createServer((_req, res) => {
    res.writeHead(200, { 'Content-Type': 'text/plain' });
    res.end('ok');
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  return { server, port };
}

async function runSoak() {
  const durationMs = Number(process.env.SOAK_DURATION_MS || 1800000);
  const monitorCount = Number(process.env.SOAK_MONITOR_COUNT || 50);
  const intervalSec = Number(process.env.SOAK_INTERVAL_SEC || 10);
  const socketClientCount = Number(process.env.SOAK_SOCKET_CLIENTS || 10);
  const sampleIntervalMs = Number(process.env.SOAK_SAMPLE_INTERVAL_MS || 5000);

  let mongod = null;
  let targetServer = null;
  let httpServer = null;
  let realtime = null;
  let scheduler = null;
  const socketClients = [];

  const elMonitor = monitorEventLoopDelay({ resolution: 20 });
  elMonitor.enable();

  try {
    targetServer = await startMockTargetServer();

    if (process.env.SOAK_MONGODB_URI) {
      process.env.MONGODB_URI = process.env.SOAK_MONGODB_URI;
    } else {
      const { createMemoryServer } = await import('../../tests/helpers/testDb.js');
      mongod = await createMemoryServer();
      process.env.MONGODB_URI = mongod.getUri('pulsewatch_soak');
      delete process.env.MONGO_TLS;
      delete process.env.TRUST_PROXY;
      delete process.env.CSP_REPORT_ONLY;
    }

    process.env.NODE_ENV = 'development';
    process.env.PORT = '5099';
    process.env.CLIENT_ORIGIN = 'http://127.0.0.1';
    process.env.SESSION_SECRET =
      process.env.SESSION_SECRET ||
      '9f4b2a7d1e8c503a6b4e9d2f1c7a8b3e5d0f2a4c6e8b1d3f5a7c9e0b2d4f6a8c';
    process.env.SCHEDULER_ENABLED = 'true';
    resetConfigCache();
    const config = getConfig();

    await connectDatabase(config.MONGODB_URI);
    await bootstrapDatabase();

    // Clean soak namespace if running against dedicated local/staging test DB
    await Monitor.deleteMany({});
    await PingLog.deleteMany({});

    const admin = await seedAdmin({
      email: 'soak-admin@pulsewatch.local',
      password: 'SoakPassword!12345',
    });

    const targetUrl = `http://soak-target.example.com:${targetServer.port}/health`;
    const seededMonitors = [];
    for (let i = 0; i < monitorCount; i += 1) {
      seededMonitors.push({
        ownerId: admin._id,
        name: `Soak Monitor ${i + 1}`,
        url: `${targetUrl}?idx=${i}`,
        method: 'GET',
        interval: intervalSec,
        timeout: 3000,
        expectedStatus: 200,
        isActive: true,
        configVersion: 1,
      });
    }
    await Monitor.insertMany(seededMonitors);

    // Local DNS + HTTP bridge to local stub server without weakening production ipPolicy
    const { executeSafeHealthCheck } = await import('../security/safeHttpClient.js');
    const localPublicLookup = (_host, opts, cb) => {
      if (typeof opts === 'function') {
        opts(null, '93.184.216.34', 4);
        return;
      }
      if (opts?.all) {
        cb(null, [{ address: '93.184.216.34', family: 4 }]);
        return;
      }
      cb(null, '93.184.216.34', 4);
    };

    const loopbackBridgeTransport = {
      request(opts, onRes) {
        return http.request(
          {
            hostname: '127.0.0.1',
            port: targetServer.port,
            path: opts.path,
            method: opts.method,
            headers: opts.headers,
            agent: false,
          },
          onRes
        );
      },
    };

    const checkExecutorFn = (snapshot, opts) =>
      executeSafeHealthCheck(snapshot, {
        ...opts,
        lookupFn: localPublicLookup,
        transportOverride: loopbackBridgeTransport,
      });

    const broadcasterProxy = {
      emitMonitorStatus: (ownerId, payload) => realtime?.emitMonitorStatus(ownerId, payload),
      emitMonitorLifecycle: (ownerId, eventName, payload) =>
        realtime?.emitMonitorLifecycle(ownerId, eventName, payload),
      disconnectRevokedSessions: (sid, uid, keep) =>
        realtime?.disconnectRevokedSessions(sid, uid, keep),
    };

    const appBundle = createApp({
      broadcaster: broadcasterProxy,
      enableScheduler: true,
      lookupFn: localPublicLookup,
      checkExecutorFn,
      reconcileIntervalMs: 15000,
    });
    scheduler = appBundle.scheduler;
    const { app, executor, persistenceWriter } = appBundle;

    httpServer = http.createServer(app);
    realtime = createRealtimeServer(httpServer);
    await new Promise((resolve) => httpServer.listen(0, '127.0.0.1', resolve));
    const appPort = httpServer.address().port;
    const baseUrl = `http://127.0.0.1:${appPort}`;

    await scheduler.start();

    // Authenticate and open Socket.IO clients
    const agent = request.agent(app);
    const loginRes = await agent
      .post('/api/auth/login')
      .set('X-Requested-With', 'PulseWatch')
      .send({ email: 'soak-admin@pulsewatch.local', password: 'SoakPassword!12345' });
    if (loginRes.status !== 200) {
      throw new Error(`Soak login failed with status ${loginRes.status}`);
    }
    const cookieHeader = loginRes.headers['set-cookie'][0].split(';')[0];

    let totalSocketEvents = 0;
    let totalSocketDisconnects = 0;
    let totalSocketErrors = 0;

    await Promise.all(
      Array.from({ length: socketClientCount }, () => {
        const s = ioClient(baseUrl, {
          transports: ['websocket'],
          reconnection: true,
          extraHeaders: { Cookie: cookieHeader },
        });
        s.on('monitor:status', () => {
          totalSocketEvents += 1;
        });
        s.on('disconnect', () => {
          totalSocketDisconnects += 1;
        });
        s.on('connect_error', () => {
          totalSocketErrors += 1;
        });
        socketClients.push(s);
        return new Promise((resolve, reject) => {
          s.once('connect', resolve);
          s.once('connect_error', reject);
        });
      })
    );

    const samples = [];
    const queryLatenciesMs = [];
    const startWallMs = Date.now();
    let prevCpu = process.cpuUsage();
    let prevSampleHr = process.hrtime.bigint();

    while (Date.now() - startWallMs < durationMs) {
      await new Promise((r) => setTimeout(r, Math.min(sampleIntervalMs, durationMs)));
      const nowHr = process.hrtime.bigint();
      const elapsedSec = Number(nowHr - prevSampleHr) / 1e9;
      prevSampleHr = nowHr;

      const cpuDelta = process.cpuUsage(prevCpu);
      prevCpu = process.cpuUsage();
      const cpuPct = Number(
        (((cpuDelta.user + cpuDelta.system) / 1e6 / Math.max(0.001, elapsedSec)) * 100).toFixed(2)
      );

      const qStart = performance.now();
      await PingLog.find({ ownerId: admin._id }).sort({ checkedAt: -1, _id: -1 }).limit(25).lean();
      const queryMs = Number((performance.now() - qStart).toFixed(2));
      queryLatenciesMs.push(queryMs);

      const mem = process.memoryUsage();
      const execMetrics = executor.getMetrics();
      const writerMetrics = persistenceWriter.getMetrics();

      samples.push({
        elapsedSec: Math.round((Date.now() - startWallMs) / 1000),
        cpuPct,
        rssMB: Number((mem.rss / 1048576).toFixed(2)),
        heapUsedMB: Number((mem.heapUsed / 1048576).toFixed(2)),
        heapTotalMB: Number((mem.heapTotal / 1048576).toFixed(2)),
        eventLoopP99Ms: Number((elMonitor.percentile(99) / 1e6).toFixed(2)),
        mongoQueryMs: queryMs,
        dbState: getDatabaseHealth().state,
        activeSockets: realtime.io.sockets.sockets.size,
        executedCount: execMetrics.executedCount,
        queuedDepth: execMetrics.queued,
        inFlight: execMetrics.inFlight,
        droppedQueueFull: execMetrics.droppedQueueFullCount,
        droppedStale: execMetrics.droppedStaleCount,
        persistedCount: writerMetrics.persistedCount,
        persistenceFailures: writerMetrics.persistenceFailureCount,
      });
    }

    const totalPingLogs = await PingLog.countDocuments({ ownerId: admin._id });
    const [latencyAgg] = await PingLog.aggregate([
      { $match: { ownerId: admin._id } },
      {
        $group: {
          _id: null,
          avgResponseMs: { $avg: '$responseTime' },
          maxResponseMs: { $max: '$responseTime' },
          failures: { $sum: { $cond: [{ $eq: ['$status', 'failure'] }, 1, 0] } },
        },
      },
    ]);

    const firstSample = samples[0];
    const lastSample = samples[samples.length - 1];
    const peakRssMB = Math.max(...samples.map((s) => s.rssMB));
    const peakHeapUsedMB = Math.max(...samples.map((s) => s.heapUsedMB));
    const peakQueueDepth = Math.max(...samples.map((s) => s.queuedDepth));
    const avgCpuPct = Number(
      (samples.reduce((acc, s) => acc + s.cpuPct, 0) / Math.max(1, samples.length)).toFixed(2)
    );
    const avgQueryMs = Number(
      (queryLatenciesMs.reduce((a, b) => a + b, 0) / Math.max(1, queryLatenciesMs.length)).toFixed(2)
    );
    const maxQueryMs = Math.max(...queryLatenciesMs);
    const execFinal = executor.getMetrics();
    const schedFinal = scheduler.getMetrics();
    const writerFinal = persistenceWriter.getMetrics();
    const errorRatePct =
      totalPingLogs > 0 && latencyAgg
        ? Number(((latencyAgg.failures / totalPingLogs) * 100).toFixed(2))
        : 0;

    const summary = {
      config: {
        durationMs,
        monitorCount,
        intervalSec,
        socketClientCount,
        mongoDbMode: process.env.SOAK_MONGODB_URI ? 'external' : 'mongodb-memory-server',
      },
      resources: {
        avgCpuPct,
        initialRssMB: firstSample?.rssMB ?? 0,
        finalRssMB: lastSample?.rssMB ?? 0,
        peakRssMB,
        initialHeapUsedMB: firstSample?.heapUsedMB ?? 0,
        finalHeapUsedMB: lastSample?.heapUsedMB ?? 0,
        peakHeapUsedMB,
        heapDeltaMB: Number(((lastSample?.heapUsedMB ?? 0) - (firstSample?.heapUsedMB ?? 0)).toFixed(2)),
        eventLoopMeanMs: Number((elMonitor.mean / 1e6).toFixed(2)),
        eventLoopP99Ms: Number((elMonitor.percentile(99) / 1e6).toFixed(2)),
        eventLoopMaxMs: Number((elMonitor.max / 1e6).toFixed(2)),
      },
      database: {
        readyState: mongoose.connection.readyState,
        avgQueryMs,
        maxQueryMs,
        totalPingLogs,
        persistenceFailures: writerFinal.persistenceFailureCount,
        dedupedCount: writerFinal.dedupedCount,
      },
      engine: {
        scheduledCount: schedFinal.scheduledCount,
        schedulerDispatchedCount: schedFinal.dispatchedCount,
        schedulerAvgDriftMs: schedFinal.avgLatenessMs,
        schedulerMaxDriftMs: schedFinal.maxLatenessMs,
        executedCount: execFinal.executedCount,
        coalescedCount: execFinal.coalescedCount,
        droppedQueueFullCount: execFinal.droppedQueueFullCount,
        droppedStaleCount: execFinal.droppedStaleCount,
        peakQueueDepth,
        avgCheckLatencyMs: latencyAgg ? Number(latencyAgg.avgResponseMs.toFixed(2)) : 0,
        maxCheckLatencyMs: latencyAgg ? latencyAgg.maxResponseMs : 0,
        errorRatePct,
      },
      realtime: {
        expectedClients: socketClientCount,
        finalConnectedClients: realtime.io.sockets.sockets.size,
        totalEventsDelivered: totalSocketEvents,
        unexpectedDisconnects: totalSocketDisconnects,
        socketErrors: totalSocketErrors,
      },
      sampleCount: samples.length,
    };

    console.log(JSON.stringify(summary, null, 2));

    const failedChecks = [];
    if (summary.database.persistenceFailures > 0) failedChecks.push('persistenceFailures > 0');
    if (summary.engine.droppedQueueFullCount > 0) failedChecks.push('droppedQueueFullCount > 0');
    if (summary.engine.errorRatePct > 0) failedChecks.push('errorRatePct > 0');
    if (summary.realtime.finalConnectedClients !== socketClientCount) {
      failedChecks.push('socketClientsDisconnected');
    }
    if (summary.realtime.socketErrors > 0) failedChecks.push('socketErrors > 0');
    if (summary.resources.eventLoopP99Ms > 250) failedChecks.push('eventLoopP99Ms > 250');

    if (failedChecks.length > 0) {
      console.error('SOAK_THRESHOLDS_FAILED:', failedChecks.join(', '));
      process.exitCode = 1;
    }
  } catch (err) {
    console.error('Soak execution error:', err);
    throw err;
  } finally {
    elMonitor.disable();
    for (const s of socketClients) {
      s.removeAllListeners();
      s.close();
    }
    if (scheduler) await scheduler.stop(2000).catch(() => {});
    if (realtime) await realtime.close().catch(() => {});
    if (httpServer) await new Promise((resolve) => httpServer.close(resolve));
    await disconnectDatabase().catch(() => {});
    if (mongod) await mongod.stop().catch(() => {});
    if (targetServer?.server) await new Promise((resolve) => targetServer.server.close(resolve));
  }
}

runSoak().catch((err) => {
  console.error('Soak test failed:', err);
  process.exit(1);
});
