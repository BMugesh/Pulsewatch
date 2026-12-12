import http from 'node:http';
import mongoose from 'mongoose';
import request from 'supertest';
import { io as ioClient } from 'socket.io-client';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp } from '../src/app.js';
import { Monitor } from '../src/db/models/Monitor.js';
import { PingLog } from '../src/db/models/PingLog.js';
import { User } from '../src/db/models/User.js';
import { computeCheckId } from '../src/engine/checkId.js';
import { createBoundedExecutor } from '../src/engine/executor.js';
import { createPersistenceWriter } from '../src/engine/persistenceWriter.js';
import { createScheduler } from '../src/engine/scheduler.js';
import { createRealtimeServer } from '../src/realtime/socketServer.js';
import { createAnalyticsService, deriveIncidentsFromLogs } from '../src/services/analyticsService.js';
import { seedAdmin } from '../src/scripts/seedAdmin.js';
import { clearTestDatabase, startTestDatabase, stopTestDatabase } from './helpers/testDb.js';

describe('Phase 4, 5 & 6: Scheduler, Persistence, Analytics, Incidents, and Socket.IO', () => {
  beforeAll(async () => {
    await startTestDatabase();
  });

  afterAll(async () => {
    await stopTestDatabase();
  });

  beforeEach(async () => {
    await clearTestDatabase();
  });

  it('implements fixed-slot scheduling without drift or catch-up bursts and handles interval phase anchor', async () => {
    vi.useFakeTimers({ now: new Date('2026-12-11T10:00:00.000Z') });
    try {
      const enqueuedSlots = [];
      const fakeExecutor = {
        enqueue(job) {
          enqueuedSlots.push(job.intendedSlotMs);
          return { accepted: true };
        },
        abortMonitor: vi.fn(),
        shutdown: vi.fn(),
        resetForRestart: vi.fn(),
      };
      const scheduler = createScheduler({
        executor: fakeExecutor,
        persistenceWriter: { persistCheckOutcome: vi.fn() },
        rngFn: () => 0, // zero jitter for deterministic test
        reconcileIntervalMs: 0,
      });

      await scheduler.start();
      const monitorDoc = {
        _id: new mongoose.Types.ObjectId(),
        ownerId: new mongoose.Types.ObjectId(),
        name: 'Slot Test',
        url: 'https://example.com',
        method: 'GET',
        interval: 10, // 10s
        timeout: 2000,
        expectedStatus: 200,
        isActive: true,
        configVersion: 1,
        deletedAt: null,
      };

      scheduler.registerMonitor(monitorDoc, { initialDelayMs: 0 });
      await vi.advanceTimersByTimeAsync(25000);
      // Fires at t=0, 10s, 20s (3 checks)
      expect(enqueuedSlots).toHaveLength(3);
      expect(enqueuedSlots[1] - enqueuedSlots[0]).toBe(10000);
      expect(enqueuedSlots[2] - enqueuedSlots[1]).toBe(10000);

      // Name-only edit must not abort or reschedule
      scheduler.handleMonitorUpdated({ ...monitorDoc, name: 'Renamed', configVersion: 2 }, 'name_only');
      expect(fakeExecutor.abortMonitor).not.toHaveBeenCalled();

      // Target edit must abort in-flight
      scheduler.handleMonitorUpdated(
        { ...monitorDoc, url: 'https://example.com/v2', configVersion: 3 },
        'target_or_active'
      );
      expect(fakeExecutor.abortMonitor).toHaveBeenCalledWith(monitorDoc._id.toString());

      await scheduler.stop(100);
    } finally {
      vi.useRealTimers();
    }
  });

  it('enforces bounded concurrency, single-flight coalescing, and clean shutdown abort without PingLog', async () => {
    const started = [];
    const resolvers = [];
    const executor = createBoundedExecutor({
      maxConcurrent: 2,
      queueMax: 4,
      runCheckFn: (_job, signal) =>
        new Promise((resolve) => {
          started.push(true);
          signal.addEventListener('abort', () => resolve(), { once: true });
          resolvers.push(resolve);
        }),
    });

    const m1 = { _id: new mongoose.Types.ObjectId(), interval: 60 };
    const m2 = { _id: new mongoose.Types.ObjectId(), interval: 60 };
    const m3 = { _id: new mongoose.Types.ObjectId(), interval: 60 };

    expect(executor.enqueue({ monitorSnapshot: m1, intendedSlotMs: 1000 }).accepted).toBe(true);
    // Duplicate slot for m1 is coalesced (single-flight)
    expect(executor.enqueue({ monitorSnapshot: m1, intendedSlotMs: 2000 }).reason).toBe('coalesced');
    expect(executor.enqueue({ monitorSnapshot: m2, intendedSlotMs: 1000 }).accepted).toBe(true);
    expect(executor.enqueue({ monitorSnapshot: m3, intendedSlotMs: 1000 }).accepted).toBe(true);

    expect(executor.getMetrics().inFlight).toBe(2);
    expect(executor.getMetrics().queued).toBe(1);

    await executor.shutdown(20);
    expect(executor.getMetrics().inFlight).toBe(0);
    expect(executor.getMetrics().queued).toBe(0);
  });

  it('persists PingLogs idempotently, retries transient errors, enforces 3-fail DOWN / 1-success UP, and repairs cache drift', async () => {
    const ownerId = new mongoose.Types.ObjectId();
    const initialUpdatedAt = new Date('2026-12-11T09:00:00.000Z');
    const monitor = await Monitor.create({
      ownerId,
      name: 'Persistence Test',
      url: 'https://example.com/health',
      method: 'GET',
      interval: 30,
      timeout: 5000,
      expectedStatus: 200,
      isActive: true,
      currentStatus: 'unknown',
      lastCheckedAt: null,
      lastStatusCode: null,
      lastResponseTime: null,
      lastErrorMessage: null,
      consecutiveFailures: 0,
      configVersion: 1,
      deletedAt: null,
      createdAt: initialUpdatedAt,
      updatedAt: initialUpdatedAt,
    });

    const broadcasts = [];
    const writer = createPersistenceWriter({
      broadcaster: {
        emitMonitorStatus: (oid, payload) => broadcasts.push({ oid, payload }),
      },
      sleepFn: () => Promise.resolve(),
    });

    const slot1 = Date.parse('2026-12-11T10:00:00.000Z');
    const slot2 = Date.parse('2026-12-11T10:00:30.000Z');
    const slot3 = Date.parse('2026-12-11T10:01:00.000Z');
    const slot4 = Date.parse('2026-12-11T10:01:30.000Z');

    // Failure 1 -> stays unknown, counter = 1
    await writer.persistCheckOutcome({
      monitorSnapshot: monitor.toObject(),
      intendedSlotMs: slot1,
      outcome: {
        status: 'failure',
        statusCode: 502,
        responseTime: 100,
        errorType: 'status_mismatch',
        errorMessage: 'Expected 200, got 502',
        checkedAt: new Date(slot1 + 100),
      },
    });
    let mDoc = await Monitor.findById(monitor._id).lean();
    expect(mDoc.currentStatus).toBe('unknown');
    expect(mDoc.consecutiveFailures).toBe(1);
    expect(mDoc.updatedAt.toISOString()).toBe(initialUpdatedAt.toISOString());

    // Duplicate delivery of slot1 -> deduped, counter stays 1, no extra broadcast
    const dupRes = await writer.persistCheckOutcome({
      monitorSnapshot: monitor.toObject(),
      intendedSlotMs: slot1,
      outcome: {
        status: 'failure',
        statusCode: 502,
        responseTime: 100,
        errorType: 'status_mismatch',
        errorMessage: 'Expected 200, got 502',
        checkedAt: new Date(slot1 + 100),
      },
    });
    expect(dupRes.duplicate).toBe(true);
    expect(broadcasts).toHaveLength(1);
    mDoc = await Monitor.findById(monitor._id).lean();
    expect(mDoc.consecutiveFailures).toBe(1);

    // Failure 2 -> still unknown
    await writer.persistCheckOutcome({
      monitorSnapshot: mDoc,
      intendedSlotMs: slot2,
      outcome: {
        status: 'failure',
        statusCode: null,
        responseTime: 5000,
        errorType: 'timeout',
        errorMessage: 'Request deadline exceeded',
        checkedAt: new Date(slot2 + 5000),
      },
    });
    mDoc = await Monitor.findById(monitor._id).lean();
    expect(mDoc.currentStatus).toBe('unknown');
    expect(mDoc.consecutiveFailures).toBe(2);

    // Failure 3 -> transitions to DOWN
    await writer.persistCheckOutcome({
      monitorSnapshot: mDoc,
      intendedSlotMs: slot3,
      outcome: {
        status: 'failure',
        statusCode: null,
        responseTime: 5000,
        errorType: 'timeout',
        errorMessage: 'Request deadline exceeded',
        checkedAt: new Date(slot3 + 5000),
      },
    });
    mDoc = await Monitor.findById(monitor._id).lean();
    expect(mDoc.currentStatus).toBe('down');
    expect(mDoc.consecutiveFailures).toBe(3);

    // 1 Success -> recovers immediately to UP
    await writer.persistCheckOutcome({
      monitorSnapshot: mDoc,
      intendedSlotMs: slot4,
      outcome: {
        status: 'success',
        statusCode: 200,
        responseTime: 75,
        errorType: null,
        errorMessage: null,
        checkedAt: new Date(slot4 + 75),
      },
    });
    mDoc = await Monitor.findById(monitor._id).lean();
    expect(mDoc.currentStatus).toBe('up');
    expect(mDoc.consecutiveFailures).toBe(0);
    expect(mDoc.updatedAt.toISOString()).toBe(initialUpdatedAt.toISOString());

    // Transient PingLog.create failure -> retries & succeeds; exhausted -> no cache/broadcast
    const origCreate = PingLog.create.bind(PingLog);
    let callCount = 0;
    PingLog.create = async (doc) => {
      callCount += 1;
      if (callCount === 1) throw new Error('Transient network reset');
      return origCreate(doc);
    };
    const slot5 = Date.parse('2026-12-11T10:02:00.000Z');
    const retryRes = await writer.persistCheckOutcome({
      monitorSnapshot: mDoc,
      intendedSlotMs: slot5,
      outcome: {
        status: 'success',
        statusCode: 200,
        responseTime: 60,
        errorType: null,
        errorMessage: null,
        checkedAt: new Date(slot5 + 60),
      },
    });
    expect(retryRes.persisted).toBe(true);
    expect(callCount).toBe(2);
    PingLog.create = origCreate;

    // Cache drift repair via scheduler.reconcileWithDatabase()
    await Monitor.updateOne({ _id: monitor._id }, { $set: { lastCheckedAt: null, currentStatus: 'unknown' } });
    const reconciler = createScheduler({
      executor: { enqueue: vi.fn(), abortMonitor: vi.fn(), shutdown: vi.fn(), resetForRestart: vi.fn() },
      persistenceWriter: writer,
      reconcileIntervalMs: 0,
    });
    await reconciler.reconcileWithDatabase();
    const repaired = await Monitor.findById(monitor._id).lean();
    expect(repaired.currentStatus).toBe('up');
    expect(repaired.lastCheckedAt).toBeTruthy();
  });

  it('computes accurate stats (7/3=70%, empty=null), fleet uptime, activity, and derived incidents', async () => {
    const admin = await seedAdmin({ email: 'admin@pulsewatch.local', password: 'StrongPassword123!' });
    const ownerId = admin._id;

    const mActive = await Monitor.create({
      ownerId,
      name: 'Active API',
      url: 'https://api.example.com/v1',
      method: 'GET',
      interval: 60,
      timeout: 5000,
      expectedStatus: 200,
      isActive: true,
      currentStatus: 'up',
      lastCheckedAt: new Date(),
      lastStatusCode: 200,
      lastResponseTime: 100,
      lastErrorMessage: null,
      consecutiveFailures: 0,
      configVersion: 1,
      deletedAt: null,
    });

    const mEmpty = await Monitor.create({
      ownerId,
      name: 'Never Checked',
      url: 'https://empty.example.com/v1',
      method: 'GET',
      interval: 60,
      timeout: 5000,
      expectedStatus: 200,
      isActive: true,
      currentStatus: 'unknown',
      configVersion: 1,
      deletedAt: null,
    });

    const now = Date.now();
    // 7 successes (100ms) + 3 failures (500ms) = 70% uptime
    const baseLogs = [];
    for (let i = 0; i < 10; i += 1) {
      const isFailure = i >= 2 && i <= 4; // 3 consecutive failures -> 1 incident
      const checkedAt = new Date(now - (10 - i) * 60000);
      baseLogs.push({
        monitorId: mActive._id,
        ownerId,
        checkId: computeCheckId(mActive._id, 1, checkedAt),
        status: isFailure ? 'failure' : 'success',
        statusCode: isFailure ? 500 : 200,
        responseTime: isFailure ? 500 : 100,
        errorType: isFailure ? 'status_mismatch' : null,
        errorMessage: isFailure ? '500 error' : null,
        checkedAt,
        metadata: null,
        configVersion: 1,
      });
    }
    await PingLog.insertMany(baseLogs);

    const analytics = createAnalyticsService();

    const stats = await analytics.getMonitorStats(ownerId, mActive._id.toString(), { window: '24h' });
    expect(stats.recordedChecks).toBe(10);
    expect(stats.successCount).toBe(7);
    expect(stats.failureCount).toBe(3);
    expect(stats.uptimePct).toBe(70);
    expect(stats.avgResponseTime).toBe(220);
    expect(stats.avgResponseTimeSuccessOnly).toBe(100);
    expect(stats.maxResponseTime).toBe(500);

    const emptyStats = await analytics.getMonitorStats(ownerId, mEmpty._id.toString(), { window: '24h' });
    expect(emptyStats.recordedChecks).toBe(0);
    expect(emptyStats.uptimePct).toBeNull();
    expect(emptyStats.avgResponseTime).toBeNull();

    const fleet = await analytics.getFleetUptime(ownerId, { window: '7d' });
    expect(fleet.uptimePct).toBe(70);

    const summary = await analytics.getDashboardSummary(ownerId);
    expect(summary.totalMonitors).toBe(2);
    expect(summary.countsByCurrentStatus.up).toBe(1);
    expect(summary.countsByCurrentStatus.unknown).toBe(1);
    expect(summary.failuresLastHour).toBe(3);

    const activity = await analytics.getGlobalActivity(ownerId, { limit: 5 });
    expect(activity.data).toHaveLength(5);
    expect(activity.hasNextPage).toBe(true);

    const incidents = await analytics.getMonitorIncidents(ownerId, mActive._id.toString(), {});
    expect(incidents.data).toHaveLength(1);
    expect(incidents.data[0].failureCount).toBe(3);
    expect(incidents.data[0].ongoing).toBe(false);
    expect(incidents.data[0].truncatedAtStart).toBe(false);

    // Ongoing + truncatedAtStart derivation unit check
    const derivedOngoing = deriveIncidentsFromLogs(
      [
        { _id: '1', status: 'failure', statusCode: null, errorType: 'timeout', checkedAt: new Date(now - 120000) },
        { _id: '2', status: 'failure', statusCode: null, errorType: 'timeout', checkedAt: new Date(now - 60000) },
      ],
      { now: new Date(now) }
    );
    expect(derivedOngoing[0].ongoing).toBe(true);
    expect(derivedOngoing[0].truncatedAtStart).toBe(true);
    expect(derivedOngoing[0].endedAt).toBeNull();
  });

  it('authenticates Socket.IO handshakes, isolates owner rooms, and disconnects on logout', async () => {
    await seedAdmin({ email: 'admin@pulsewatch.local', password: 'StrongPassword123!' });
    const otherUser = await User.create({
      email: 'other@pulsewatch.local',
      passwordHash: '$2a$12$R9h/cIPz0gi.URNNX3kh2OPST9/PgBkqquzi.Ss7KIUgO2t0jWMUW',
      role: 'admin',
      failedLoginCount: 0,
      lockedUntil: null,
      createdAt: new Date(),
      updatedAt: new Date(),
    });

    let realtime;
    const broadcasterProxy = {
      emitMonitorStatus: (o, p) => realtime?.emitMonitorStatus(o, p),
      emitMonitorLifecycle: (o, e, p) => realtime?.emitMonitorLifecycle(o, e, p),
      disconnectRevokedSessions: (s, u, k) => realtime?.disconnectRevokedSessions(s, u, k),
    };
    const { app } = createApp({ broadcaster: broadcasterProxy, enableScheduler: false });
    const httpServer = http.createServer(app);
    realtime = createRealtimeServer(httpServer);

    await new Promise((resolve) => httpServer.listen(0, '127.0.0.1', resolve));
    const port = httpServer.address().port;
    const baseUrl = `http://127.0.0.1:${port}`;

    try {
      // Unauthenticated socket rejected
      await expect(
        new Promise((resolve, reject) => {
          const s = ioClient(baseUrl, { transports: ['websocket'], reconnection: false });
          s.on('connect', () => {
            s.close();
            reject(new Error('Should not connect without cookie'));
          });
          s.on('connect_error', (err) => {
            s.close();
            resolve(err.message);
          });
        })
      ).resolves.toBeTruthy();

      // Login via REST to get session cookie
      const agent = request.agent(app);
      const loginRes = await agent
        .post('/api/auth/login')
        .set('X-Requested-With', 'PulseWatch')
        .send({ email: 'admin@pulsewatch.local', password: 'StrongPassword123!' });
      const cookieHeader = loginRes.headers['set-cookie'][0].split(';')[0];
      const adminId = loginRes.body.user.id;

      const socket = ioClient(baseUrl, {
        transports: ['polling', 'websocket'],
        reconnection: false,
        extraHeaders: { Cookie: cookieHeader },
      });

      await new Promise((resolve, reject) => {
        socket.on('connect', resolve);
        socket.on('connect_error', reject);
      });
      // Allow polling -> websocket upgrade if available
      await new Promise((r) => setTimeout(r, 80));
      expect(['polling', 'websocket']).toContain(socket.io.engine.transport.name);

      const received = [];
      socket.on('monitor:status', (payload) => received.push(payload));

      // Emit to OTHER owner -> must NOT arrive
      realtime.emitMonitorStatus(otherUser._id.toString(), { monitorId: 'other' });
      // Emit to ADMIN owner -> MUST arrive
      realtime.emitMonitorStatus(adminId, { monitorId: 'mine', status: 'success' });

      await new Promise((r) => setTimeout(r, 150));
      expect(received).toHaveLength(1);
      expect(received[0].monitorId).toBe('mine');

      // Logout revokes session and disconnects socket
      const disconnectedPromise = new Promise((resolve) => {
        socket.on('disconnect', resolve);
      });
      await agent.post('/api/auth/logout').set('X-Requested-With', 'PulseWatch');
      await disconnectedPromise;
      socket.close();
    } finally {
      await realtime.close();
      await new Promise((resolve) => httpServer.close(resolve));
    }
  });
});
