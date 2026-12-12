import http from 'node:http';
import bcrypt from 'bcryptjs';
import mongoose from 'mongoose';
import request from 'supertest';
import { io as ioClient } from 'socket.io-client';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp } from '../src/app.js';
import { AUTH_POLICY } from '../src/config/constants.js';
import { Monitor } from '../src/db/models/Monitor.js';
import { PingLog } from '../src/db/models/PingLog.js';
import { Session } from '../src/db/models/Session.js';
import { User } from '../src/db/models/User.js';
import { computeCheckId } from '../src/engine/checkId.js';
import { createPersistenceWriter } from '../src/engine/persistenceWriter.js';
import { createScheduler } from '../src/engine/scheduler.js';
import { createRealtimeServer } from '../src/realtime/socketServer.js';
import { seedAdmin } from '../src/scripts/seedAdmin.js';
import { loginWithPassword, validateSessionToken } from '../src/services/authService.js';
import { clearTestDatabase, startTestDatabase, stopTestDatabase } from './helpers/testDb.js';

describe('Regression Tests: REV-02, REV-06, REV-04, REV-03', () => {
  beforeAll(async () => {
    await startTestDatabase();
  });

  afterAll(async () => {
    await stopTestDatabase();
  });

  beforeEach(async () => {
    await clearTestDatabase();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  describe('REV-02: Atomic login lockout', () => {
    it('keeps failedLoginCount exact at threshold under 8 concurrent invalid logins and rejects subsequent valid/invalid attempts', async () => {
      await seedAdmin({ email: 'admin@pulsewatch.local', password: 'StrongPassword123!' });
      const { app } = createApp({ enableScheduler: false });

      const responses = await Promise.all(
        Array.from({ length: 8 }, () =>
          request(app)
            .post('/api/auth/login')
            .set('X-Requested-With', 'PulseWatch')
            .send({ email: 'admin@pulsewatch.local', password: 'WrongPassword!' })
        )
      );

      const statuses = responses.map((r) => r.status);
      expect(statuses.filter((s) => s === 401)).toHaveLength(AUTH_POLICY.LOCKOUT_THRESHOLD - 1);
      expect(statuses.filter((s) => s === 423)).toHaveLength(
        8 - (AUTH_POLICY.LOCKOUT_THRESHOLD - 1)
      );

      const persisted = await User.findOne({ email: 'admin@pulsewatch.local' }).lean();
      expect(persisted.failedLoginCount).toBe(AUTH_POLICY.LOCKOUT_THRESHOLD);
      expect(persisted.lockedUntil).toBeInstanceOf(Date);
      expect(persisted.lockedUntil.getTime()).toBeGreaterThan(Date.now());

      // Requests against already locked account (both valid and invalid) return 423 without mutating count
      const validWhileLocked = await request(app)
        .post('/api/auth/login')
        .set('X-Requested-With', 'PulseWatch')
        .send({ email: 'admin@pulsewatch.local', password: 'StrongPassword123!' });
      expect(validWhileLocked.status).toBe(423);

      const invalidWhileLocked = await request(app)
        .post('/api/auth/login')
        .set('X-Requested-With', 'PulseWatch')
        .send({ email: 'admin@pulsewatch.local', password: 'WrongPassword!' });
      expect(invalidWhileLocked.status).toBe(423);

      const afterLockedAttempts = await User.findOne({ email: 'admin@pulsewatch.local' }).lean();
      expect(afterLockedAttempts.failedLoginCount).toBe(AUTH_POLICY.LOCKOUT_THRESHOLD);
      expect(await Session.countDocuments({})).toBe(0);
    });

    it('prevents a concurrent valid login from clearing an account when an invalid attempt reaches lockout threshold first', async () => {
      await seedAdmin({ email: 'admin@pulsewatch.local', password: 'StrongPassword123!' });
      await User.updateOne(
        { email: 'admin@pulsewatch.local' },
        { $set: { failedLoginCount: AUTH_POLICY.LOCKOUT_THRESHOLD - 1, lockedUntil: null } }
      );

      const origCompare = bcrypt.compare.bind(bcrypt);
      let releaseValidLogin;
      let validCompareReachedResolve;
      const validCompareReached = new Promise((resolve) => {
        validCompareReachedResolve = resolve;
      });
      const validCompareGate = new Promise((resolve) => {
        releaseValidLogin = resolve;
      });

      vi.spyOn(bcrypt, 'compare').mockImplementation(async (candidate, hash) => {
        const result = await origCompare(candidate, hash);
        if (result) {
          validCompareReachedResolve();
          await validCompareGate;
        }
        return result;
      });

      // Start valid login; it passes initial lockedUntil check and pauses right after bcrypt.compare(true)
      const validPromise = loginWithPassword({
        email: 'admin@pulsewatch.local',
        password: 'StrongPassword123!',
      }).catch((err) => err);

      await validCompareReached;

      // Threshold-reaching invalid login completes atomically (4 -> 5 + lockedUntil set)
      const invalidErr = await loginWithPassword({
        email: 'admin@pulsewatch.local',
        password: 'WrongPassword!',
      }).catch((err) => err);
      expect(invalidErr.statusCode).toBe(423);

      // Resume valid login; it MUST fail with 423 and MUST NOT reset failedLoginCount or lockedUntil
      releaseValidLogin();
      const validOutcome = await validPromise;
      expect(validOutcome).toBeInstanceOf(Error);
      expect(validOutcome.statusCode).toBe(423);

      const persisted = await User.findOne({ email: 'admin@pulsewatch.local' }).lean();
      expect(persisted.failedLoginCount).toBe(AUTH_POLICY.LOCKOUT_THRESHOLD);
      expect(persisted.lockedUntil).toBeInstanceOf(Date);
      expect(persisted.lockedUntil.getTime()).toBeGreaterThan(Date.now());
      expect(await Session.countDocuments({})).toBe(0);
    });

    it('resets failedLoginCount and lockedUntil on a genuinely successful login when not locked', async () => {
      await seedAdmin({ email: 'admin@pulsewatch.local', password: 'StrongPassword123!' });
      await User.updateOne(
        { email: 'admin@pulsewatch.local' },
        { $set: { failedLoginCount: 3, lockedUntil: null } }
      );

      const res = await loginWithPassword({
        email: 'admin@pulsewatch.local',
        password: 'StrongPassword123!',
      });
      expect(res.rawSid).toBeTruthy();

      const persisted = await User.findOne({ email: 'admin@pulsewatch.local' }).lean();
      expect(persisted.failedLoginCount).toBe(0);
      expect(persisted.lockedUntil).toBeNull();
      expect(await Session.countDocuments({})).toBe(1);
    });
  });

  describe('REV-06: Stale and soft-deleted monitor status broadcasts', () => {
    async function createTestMonitor(overrides = {}) {
      return Monitor.create({
        ownerId: new mongoose.Types.ObjectId(),
        name: 'Broadcast Guard Target',
        url: 'https://example.com/health',
        method: 'GET',
        interval: 60,
        timeout: 5000,
        expectedStatus: 200,
        isActive: true,
        currentStatus: 'unknown',
        lastCheckedAt: null,
        consecutiveFailures: 0,
        configVersion: 1,
        deletedAt: null,
        ...overrides,
      });
    }

    it('does not emit monitor:status when monitor is soft-deleted before persistence', async () => {
      const monitor = await createTestMonitor({ currentStatus: 'up' });
      const snapshot = monitor.toObject();
      await Monitor.updateOne(
        { _id: monitor._id },
        { $set: { deletedAt: new Date(), isActive: false } }
      );

      const broadcasts = [];
      const writer = createPersistenceWriter({
        broadcaster: { emitMonitorStatus: (oid, p) => broadcasts.push({ oid, p }) },
        sleepFn: () => Promise.resolve(),
      });

      const res = await writer.persistCheckOutcome({
        monitorSnapshot: snapshot,
        intendedSlotMs: Date.parse('2026-12-12T12:00:00.000Z'),
        outcome: {
          status: 'failure',
          statusCode: 500,
          responseTime: 250,
          errorType: 'status_mismatch',
          errorMessage: '500',
          checkedAt: new Date('2026-12-12T12:00:01.000Z'),
        },
      });

      expect(res.persisted).toBe(true);
      expect(res.deletedOrMissing).toBe(true);
      expect(res.broadcasted).toBe(false);
      expect(broadcasts).toHaveLength(0);

      const dbDoc = await Monitor.findById(monitor._id).lean();
      expect(dbDoc.deletedAt).toBeTruthy();
      expect(dbDoc.currentStatus).toBe('up');
    });

    it('does not emit monitor:status when Monitor.findOneAndUpdate returns null', async () => {
      const monitor = await createTestMonitor({ currentStatus: 'up' });
      const broadcasts = [];
      const writer = createPersistenceWriter({
        broadcaster: { emitMonitorStatus: (oid, p) => broadcasts.push({ oid, p }) },
        sleepFn: () => Promise.resolve(),
      });

      vi.spyOn(Monitor, 'findOneAndUpdate').mockResolvedValue(null);

      const res = await writer.persistCheckOutcome({
        monitorSnapshot: monitor.toObject(),
        intendedSlotMs: Date.parse('2026-12-12T12:01:00.000Z'),
        outcome: {
          status: 'failure',
          statusCode: 503,
          responseTime: 300,
          errorType: 'status_mismatch',
          errorMessage: '503',
          checkedAt: new Date('2026-12-12T12:01:01.000Z'),
        },
      });

      expect(res.persisted).toBe(true);
      expect(res.broadcasted).toBe(false);
      expect(broadcasts).toHaveLength(0);
    });

    it('prevents older out-of-order check from overwriting newer status or emitting stale broadcast', async () => {
      const newerCheckedAt = new Date('2026-12-12T12:05:00.000Z');
      const monitor = await createTestMonitor({
        currentStatus: 'up',
        lastCheckedAt: newerCheckedAt,
        lastStatusCode: 200,
        lastResponseTime: 45,
        consecutiveFailures: 0,
      });

      const broadcasts = [];
      const writer = createPersistenceWriter({
        broadcaster: { emitMonitorStatus: (oid, p) => broadcasts.push({ oid, p }) },
        sleepFn: () => Promise.resolve(),
      });

      const res = await writer.persistCheckOutcome({
        monitorSnapshot: monitor.toObject(),
        intendedSlotMs: Date.parse('2026-12-12T12:04:00.000Z'),
        outcome: {
          status: 'failure',
          statusCode: 502,
          responseTime: 500,
          errorType: 'status_mismatch',
          errorMessage: '502',
          checkedAt: new Date('2026-12-12T12:04:01.000Z'),
        },
      });

      expect(res.persisted).toBe(true);
      expect(res.staleOutOfOrder).toBe(true);
      expect(res.broadcasted).toBe(false);
      expect(broadcasts).toHaveLength(0);

      const dbDoc = await Monitor.findById(monitor._id).lean();
      expect(dbDoc.currentStatus).toBe('up');
      expect(dbDoc.lastCheckedAt.toISOString()).toBe(newerCheckedAt.toISOString());
      expect(dbDoc.lastStatusCode).toBe(200);
      expect(dbDoc.consecutiveFailures).toBe(0);
    });

    it('emits monitor:status on successful current update and suppresses emit when persistence fails', async () => {
      const monitor = await createTestMonitor();
      const broadcasts = [];
      const writer = createPersistenceWriter({
        broadcaster: { emitMonitorStatus: (oid, p) => broadcasts.push({ oid, p }) },
        sleepFn: () => Promise.resolve(),
      });

      const okRes = await writer.persistCheckOutcome({
        monitorSnapshot: monitor.toObject(),
        intendedSlotMs: Date.parse('2026-12-12T12:10:00.000Z'),
        outcome: {
          status: 'success',
          statusCode: 200,
          responseTime: 80,
          errorType: null,
          errorMessage: null,
          checkedAt: new Date('2026-12-12T12:10:01.000Z'),
        },
      });

      expect(okRes.persisted).toBe(true);
      expect(okRes.broadcasted).toBe(true);
      expect(broadcasts).toHaveLength(1);
      expect(broadcasts[0].p.currentStatus).toBe('up');
      expect(broadcasts[0].p.pingLogId).toBe(okRes.pingLogId);

      // Failed PingLog persistence must not update monitor or emit
      vi.spyOn(PingLog, 'create').mockRejectedValue(new Error('Write failure'));
      const failRes = await writer.persistCheckOutcome({
        monitorSnapshot: monitor.toObject(),
        intendedSlotMs: Date.parse('2026-12-12T12:11:00.000Z'),
        outcome: {
          status: 'failure',
          statusCode: 500,
          responseTime: 100,
          errorType: 'status_mismatch',
          errorMessage: '500',
          checkedAt: new Date('2026-12-12T12:11:01.000Z'),
        },
      });
      expect(failRes.persisted).toBe(false);
      expect(broadcasts).toHaveLength(1);

      // Failed Monitor cache query must also not emit
      vi.restoreAllMocks();
      vi.spyOn(Monitor, 'findOne').mockRejectedValue(new Error('Monitor lookup failed'));
      const cacheErrRes = await writer.persistCheckOutcome({
        monitorSnapshot: monitor.toObject(),
        intendedSlotMs: Date.parse('2026-12-12T12:12:00.000Z'),
        outcome: {
          status: 'failure',
          statusCode: 500,
          responseTime: 100,
          errorType: 'status_mismatch',
          errorMessage: '500',
          checkedAt: new Date('2026-12-12T12:12:01.000Z'),
        },
      });
      expect(cacheErrRes.persisted).toBe(true);
      expect(cacheErrRes.broadcasted).toBe(false);
      expect(broadcasts).toHaveLength(1);
    });
  });

  describe('REV-04: Socket.IO session expiry, DB outage fail-closed, and handshake race', () => {
    it('disconnects automatically via expiry timer and fails closed when DB check fails at expiry', async () => {
      const admin = await seedAdmin({
        email: 'admin@pulsewatch.local',
        password: 'StrongPassword123!',
      });

      const { app } = createApp({ enableScheduler: false });
      const httpServer = http.createServer(app);
      let failCheckSession = false;
      const realtime = createRealtimeServer(httpServer, {
        sessionSweepIntervalMs: 0,
        checkSessionFn: async (sessionId) => {
          if (failCheckSession) {
            throw new Error('MongoDB unavailable during expiry check');
          }
          const doc = await Session.findById(sessionId).select('expiresAt').lean();
          return doc ? { expiresAt: doc.expiresAt } : null;
        },
        batchCheckSessionsFn: async () => {
          if (failCheckSession) {
            throw new Error('MongoDB unavailable during batch check');
          }
          return new Map();
        },
      });

      await new Promise((resolve) => httpServer.listen(0, '127.0.0.1', resolve));
      const baseUrl = `http://127.0.0.1:${httpServer.address().port}`;

      try {
        // 1. Real expiry timer test (session expires naturally in 200ms)
        const agent1 = request.agent(app);
        const login1 = await agent1
          .post('/api/auth/login')
          .set('X-Requested-With', 'PulseWatch')
          .send({ email: 'admin@pulsewatch.local', password: 'StrongPassword123!' });
        const cookie1 = login1.headers['set-cookie'][0].split(';')[0];

        const shortExpiry1 = new Date(Date.now() + 200);
        await Session.updateMany({ userId: admin._id }, { $set: { expiresAt: shortExpiry1 } });

        const socket1 = ioClient(baseUrl, {
          transports: ['websocket'],
          reconnection: false,
          extraHeaders: { Cookie: cookie1 },
        });

        const expiredEvent1 = new Promise((resolve) => {
          socket1.once('session:expired', resolve);
        });
        const disconnected1 = new Promise((resolve) => {
          socket1.once('disconnect', resolve);
        });
        await new Promise((resolve, reject) => {
          socket1.once('connect', resolve);
          socket1.once('connect_error', reject);
        });

        await Promise.all([expiredEvent1, disconnected1]);
        expect(socket1.connected).toBe(false);
        socket1.close();

        // 2. DB failure during expiry timer -> must still disconnect at known expiry (not grant indefinite access)
        await Session.deleteMany({});
        const agent2 = request.agent(app);
        const login2 = await agent2
          .post('/api/auth/login')
          .set('X-Requested-With', 'PulseWatch')
          .send({ email: 'admin@pulsewatch.local', password: 'StrongPassword123!' });
        const cookie2 = login2.headers['set-cookie'][0].split(';')[0];

        await Session.updateMany(
          { userId: admin._id },
          { $set: { expiresAt: new Date(Date.now() + 200) } }
        );

        const socket2 = ioClient(baseUrl, {
          transports: ['websocket'],
          reconnection: false,
          extraHeaders: { Cookie: cookie2 },
        });
        await new Promise((resolve, reject) => {
          socket2.once('connect', resolve);
          socket2.once('connect_error', reject);
        });

        // Simulate DB outage before expiry timer fires
        failCheckSession = true;
        const expiredEvent2 = new Promise((resolve) => {
          socket2.once('session:expired', resolve);
        });
        const disconnected2 = new Promise((resolve) => {
          socket2.once('disconnect', resolve);
        });

        await Promise.all([expiredEvent2, disconnected2]);
        expect(socket2.connected).toBe(false);
        socket2.close();
      } finally {
        await realtime.close();
        await new Promise((resolve) => httpServer.close(resolve));
      }
    });

    it('rejects socket invalidated between handshake validation and room join, while valid sessions receive events', async () => {
      await seedAdmin({
        email: 'admin@pulsewatch.local',
        password: 'StrongPassword123!',
      });

      let realtime;
      const broadcasterProxy = {
        emitMonitorStatus: (o, p) => realtime?.emitMonitorStatus(o, p),
        emitMonitorLifecycle: (o, e, p) => realtime?.emitMonitorLifecycle(o, e, p),
        disconnectRevokedSessions: (s, u, k) => realtime?.disconnectRevokedSessions(s, u, k),
      };
      const { app } = createApp({ broadcaster: broadcasterProxy, enableScheduler: false });
      const httpServer = http.createServer(app);

      let interceptFirstHandshake = true;
      let handshakePausedResolve;
      const handshakePaused = new Promise((resolve) => {
        handshakePausedResolve = resolve;
      });
      let resumeHandshake;
      const handshakeGate = new Promise((resolve) => {
        resumeHandshake = resolve;
      });

      realtime = createRealtimeServer(httpServer, {
        sessionSweepIntervalMs: 0,
        validateSessionFn: async (rawSid) => {
          const res = await validateSessionToken(rawSid);
          if (res && interceptFirstHandshake) {
            interceptFirstHandshake = false;
            handshakePausedResolve();
            await handshakeGate;
          }
          return res;
        },
      });

      await new Promise((resolve) => httpServer.listen(0, '127.0.0.1', resolve));
      const baseUrl = `http://127.0.0.1:${httpServer.address().port}`;

      try {
        const agent = request.agent(app);
        const loginRes = await agent
          .post('/api/auth/login')
          .set('X-Requested-With', 'PulseWatch')
          .send({ email: 'admin@pulsewatch.local', password: 'StrongPassword123!' });
        const cookieHeader = loginRes.headers['set-cookie'][0].split(';')[0];
        const ownerId = loginRes.body.user.id;

        const receivedOnRevoked = [];
        const racingSocket = ioClient(baseUrl, {
          transports: ['websocket'],
          reconnection: false,
          extraHeaders: { Cookie: cookieHeader },
        });
        racingSocket.on('monitor:status', (p) => receivedOnRevoked.push(p));

        const raceOutcome = new Promise((resolve) => {
          racingSocket.once('connect', () => resolve('connected'));
          racingSocket.once('connect_error', (err) => resolve(`rejected:${err.message}`));
        });

        await handshakePaused;
        // Logout happens while handshake is mid-flight after validateSessionToken passed
        const logoutRes = await agent
          .post('/api/auth/logout')
          .set('X-Requested-With', 'PulseWatch');
        expect(logoutRes.status).toBe(204);
        resumeHandshake();

        const result = await raceOutcome;
        expect(result).toMatch(/^rejected:/);

        realtime.emitMonitorStatus(ownerId, { monitorId: 'm1', status: 'success' });
        await new Promise((r) => setTimeout(r, 100));
        expect(receivedOnRevoked).toHaveLength(0);
        racingSocket.close();

        // Legitimate new session connects and receives events normally
        const agentValid = request.agent(app);
        const loginValid = await agentValid
          .post('/api/auth/login')
          .set('X-Requested-With', 'PulseWatch')
          .send({ email: 'admin@pulsewatch.local', password: 'StrongPassword123!' });
        const cookieValid = loginValid.headers['set-cookie'][0].split(';')[0];

        const validSocket = ioClient(baseUrl, {
          transports: ['websocket'],
          reconnection: false,
          extraHeaders: { Cookie: cookieValid },
        });
        const receivedValid = [];
        validSocket.on('monitor:status', (p) => receivedValid.push(p));

        await new Promise((resolve, reject) => {
          validSocket.once('connect', resolve);
          validSocket.once('connect_error', reject);
        });
        realtime.emitMonitorStatus(ownerId, { monitorId: 'm2', status: 'success' });
        await new Promise((r) => setTimeout(r, 100));
        expect(receivedValid).toHaveLength(1);
        expect(receivedValid[0].monitorId).toBe('m2');
        validSocket.close();
      } finally {
        await realtime.close();
        await new Promise((resolve) => httpServer.close(resolve));
      }
    });
  });

  describe('REV-03: Bounded, non-overlapping scheduler reconciliation', () => {
    it('skips full-history PingLog scans for healthy monitors on recurring cycles, repairs stale state, and prevents overlap', async () => {
      const admin = await seedAdmin({
        email: 'admin@pulsewatch.local',
        password: 'StrongPassword123!',
      });
      let nowMs = Date.parse('2026-12-12T12:00:00.000Z');

      const healthyMon = await Monitor.create({
        ownerId: admin._id,
        name: 'Healthy Monitor',
        url: 'https://example.com/healthy',
        method: 'GET',
        interval: 60,
        timeout: 5000,
        expectedStatus: 200,
        isActive: true,
        currentStatus: 'up',
        lastCheckedAt: new Date(nowMs - 10_000),
        lastStatusCode: 200,
        lastResponseTime: 40,
        consecutiveFailures: 0,
        configVersion: 1,
      });

      const staleMon = await Monitor.create({
        ownerId: admin._id,
        name: 'Stale Monitor',
        url: 'https://example.com/stale',
        method: 'GET',
        interval: 60,
        timeout: 5000,
        expectedStatus: 200,
        isActive: true,
        currentStatus: 'unknown',
        lastCheckedAt: new Date(nowMs - 120_000),
        consecutiveFailures: 0,
        configVersion: 1,
      });

      // Historical PingLogs + 1 newer un-reflected PingLog for staleMon
      await PingLog.insertMany([
        {
          monitorId: healthyMon._id,
          ownerId: admin._id,
          checkId: computeCheckId(healthyMon._id, 1, nowMs - 86_400_000),
          status: 'success',
          statusCode: 200,
          responseTime: 40,
          checkedAt: new Date(nowMs - 86_400_000),
          configVersion: 1,
        },
        {
          monitorId: healthyMon._id,
          ownerId: admin._id,
          checkId: computeCheckId(healthyMon._id, 1, nowMs - 10_000),
          status: 'success',
          statusCode: 200,
          responseTime: 40,
          checkedAt: new Date(nowMs - 10_000),
          configVersion: 1,
        },
        {
          monitorId: staleMon._id,
          ownerId: admin._id,
          checkId: computeCheckId(staleMon._id, 1, nowMs - 120_000),
          status: 'success',
          statusCode: 200,
          responseTime: 50,
          checkedAt: new Date(nowMs - 120_000),
          configVersion: 1,
        },
        {
          monitorId: staleMon._id,
          ownerId: admin._id,
          checkId: computeCheckId(staleMon._id, 1, nowMs - 5_000),
          status: 'success',
          statusCode: 200,
          responseTime: 35,
          checkedAt: new Date(nowMs - 5_000),
          configVersion: 1,
        },
      ]);

      const aggregateSpy = vi.spyOn(PingLog, 'aggregate');
      const scheduler = createScheduler({
        executor: { enqueue: vi.fn(), abortMonitor: vi.fn(), shutdown: vi.fn(), resetForRestart: vi.fn() },
        persistenceWriter: { persistCheckOutcome: vi.fn() },
        nowFn: () => nowMs,
        rngFn: () => 0,
        reconcileIntervalMs: 0,
      });

      // 1. Startup reconciliation: bounded by checkedAt > min(lastCheckedAt), repairs staleMon
      await scheduler.start();
      expect(scheduler.getScheduledCount()).toBe(2);
      expect(aggregateSpy).toHaveBeenCalledTimes(1);
      const startupMatch = aggregateSpy.mock.calls[0][0][0].$match;
      expect(startupMatch.checkedAt).toBeDefined();
      expect(startupMatch.checkedAt.$gt).toBeInstanceOf(Date);

      const repairedStale = await Monitor.findById(staleMon._id).lean();
      expect(repairedStale.currentStatus).toBe('up');
      expect(repairedStale.lastCheckedAt.toISOString()).toBe(new Date(nowMs - 5_000).toISOString());

      // 2. Recurring cycle when all monitors are healthy & fresh -> ZERO PingLog.aggregate calls
      aggregateSpy.mockClear();
      nowMs += 10_000;
      await scheduler.reconcileWithDatabase();
      expect(aggregateSpy).not.toHaveBeenCalled();

      // 3. Overlap prevention: two concurrent reconcileWithDatabase() calls run only 1 Monitor.find pass
      const origFind = Monitor.find.bind(Monitor);
      let releaseFind;
      let findStartedResolve;
      const findStarted = new Promise((resolve) => {
        findStartedResolve = resolve;
      });
      const findGate = new Promise((resolve) => {
        releaseFind = resolve;
      });
      const findSpy = vi.spyOn(Monitor, 'find').mockImplementation((...args) => {
        findStartedResolve();
        const query = origFind(...args);
        const origLean = query.lean.bind(query);
        query.lean = async () => {
          await findGate;
          return origLean();
        };
        return query;
      });

      const p1 = scheduler.reconcileWithDatabase();
      await findStarted;
      const p2 = scheduler.reconcileWithDatabase();
      expect(findSpy).toHaveBeenCalledTimes(1);
      releaseFind();
      await Promise.all([p1, p2]);
      expect(findSpy).toHaveBeenCalledTimes(1);

      await scheduler.stop(50);
    });
  });
});
