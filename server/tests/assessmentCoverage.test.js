import mongoose from 'mongoose';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createApp } from '../src/app.js';
import { Monitor } from '../src/db/models/Monitor.js';
import { PingLog } from '../src/db/models/PingLog.js';
import { createBoundedExecutor } from '../src/engine/executor.js';
import { computeCheckId } from '../src/engine/checkId.js';
import { seedAdmin } from '../src/scripts/seedAdmin.js';
import {
  clearTestDatabase,
  publicLookupStub,
  startTestDatabase,
  stopTestDatabase,
} from './helpers/testDb.js';

describe('Assessment Coverage: Analytics HTTP Routes, Bug Fixes, and Edge Cases', () => {
  let app;
  let adminUser;

  beforeAll(async () => {
    await startTestDatabase();
    ({ app } = createApp({
      enableScheduler: false,
      lookupFn: publicLookupStub,
    }));
  });

  afterAll(async () => {
    await stopTestDatabase();
  });

  beforeEach(async () => {
    await clearTestDatabase();
    adminUser = await seedAdmin({
      email: 'admin@pulsewatch.local',
      password: 'StrongPassword123!',
    });
  });

  async function loginAgent() {
    const agent = request.agent(app);
    const res = await agent
      .post('/api/auth/login')
      .set('X-Requested-With', 'PulseWatch')
      .send({ email: 'admin@pulsewatch.local', password: 'StrongPassword123!' });
    expect(res.status).toBe(200);
    return agent;
  }

  it('serves HTTP analytics, incidents, fleet-uptime, summary, and activity routes with strict ISO validation', async () => {
    const agent = await loginAgent();

    const createRes = await agent
      .post('/api/monitors')
      .set('X-Requested-With', 'PulseWatch')
      .send({
        name: 'Orders API',
        url: 'https://orders.example.com/health',
        method: 'GET',
        interval: 60,
        timeout: 5000,
        expectedStatus: 200,
        isActive: true,
      });
    expect(createRes.status).toBe(201);
    expect(createRes.headers.etag).toBe('1');
    const monitorId = createRes.body.id;

    const now = Date.now();
    const monitorObjectId = new mongoose.Types.ObjectId(monitorId);
    const logs = [
      {
        checkId: computeCheckId(monitorId, 1, new Date(now - 300_000)),
        monitorId: monitorObjectId,
        ownerId: adminUser._id,
        configVersion: 1,
        status: 'failure',
        statusCode: 503,
        responseTime: 250,
        errorType: 'status_mismatch',
        errorMessage: 'Expected 200, got 503',
        checkedAt: new Date(now - 300_000),
      },
      {
        checkId: computeCheckId(monitorId, 1, new Date(now - 200_000)),
        monitorId: monitorObjectId,
        ownerId: adminUser._id,
        configVersion: 1,
        status: 'success',
        statusCode: 200,
        responseTime: 100,
        errorType: null,
        errorMessage: null,
        checkedAt: new Date(now - 200_000),
      },
    ];
    await PingLog.insertMany(logs);

    const summaryRes = await agent.get('/api/dashboard/summary');
    expect(summaryRes.status).toBe(200);
    expect(summaryRes.body.totalMonitors).toBe(1);

    const fleetRes = await agent.get('/api/dashboard/fleet-uptime?window=24h');
    expect(fleetRes.status).toBe(200);
    expect(fleetRes.body.recordedChecks).toBe(2);
    expect(fleetRes.body.uptimePct).toBe(50);

    const statsRes = await agent.get(`/api/monitors/${monitorId}/stats?window=24h`);
    expect(statsRes.status).toBe(200);
    expect(statsRes.body.recordedChecks).toBe(2);
    expect(statsRes.body.uptimePct).toBe(50);

    const incidentsRes = await agent.get(`/api/monitors/${monitorId}/incidents`);
    expect(incidentsRes.status).toBe(200);
    expect(incidentsRes.body.data).toHaveLength(1);
    expect(incidentsRes.body.data[0].ongoing).toBe(false);

    const activityRes = await agent.get('/api/activity?status=failure');
    expect(activityRes.status).toBe(200);
    expect(activityRes.body.data).toHaveLength(1);
    expect(activityRes.body.data[0].monitorId).toBe(monitorId);

    // Reject non-ISO date strings in custom window
    const badDateRes = await agent.get(
      `/api/monitors/${monitorId}/stats?from=12345&to=${new Date(now).toISOString()}`
    );
    expect(badDateRes.status).toBe(400);
    expect(badDateRes.body.details[0].field).toBe('from');
  });

  it('computes accurate incident endedAt/ongoing for custom from/to windows when later checks exist', async () => {
    const agent = await loginAgent();
    const createRes = await agent
      .post('/api/monitors')
      .set('X-Requested-With', 'PulseWatch')
      .send({
        name: 'Custom Window API',
        url: 'https://window.example.com/health',
        method: 'GET',
        interval: 60,
        timeout: 5000,
        expectedStatus: 200,
        isActive: true,
      });
    const monitorId = createRes.body.id;
    const monitorObjectId = new mongoose.Types.ObjectId(monitorId);
    const now = Date.now();

    const tFail1 = new Date(now - 600_000);
    const tRecovery = new Date(now - 400_000);
    const tLaterFail = new Date(now - 100_000);

    await PingLog.insertMany([
      {
        checkId: computeCheckId(monitorId, 1, tFail1),
        monitorId: monitorObjectId,
        ownerId: adminUser._id,
        configVersion: 1,
        status: 'failure',
        statusCode: 500,
        responseTime: 100,
        errorType: 'status_mismatch',
        checkedAt: tFail1,
      },
      {
        checkId: computeCheckId(monitorId, 1, tRecovery),
        monitorId: monitorObjectId,
        ownerId: adminUser._id,
        configVersion: 1,
        status: 'success',
        statusCode: 200,
        responseTime: 50,
        checkedAt: tRecovery,
      },
      {
        checkId: computeCheckId(monitorId, 1, tLaterFail),
        monitorId: monitorObjectId,
        ownerId: adminUser._id,
        configVersion: 1,
        status: 'failure',
        statusCode: 502,
        responseTime: 90,
        errorType: 'status_mismatch',
        checkedAt: tLaterFail,
      },
    ]);

    const fromIso = new Date(now - 700_000).toISOString();
    const toIso = new Date(now - 500_000).toISOString();
    const res = await agent.get(
      `/api/monitors/${monitorId}/incidents?from=${encodeURIComponent(fromIso)}&to=${encodeURIComponent(toIso)}`
    );
    expect(res.status).toBe(200);
    expect(res.body.data).toHaveLength(1);
    expect(res.body.data[0].ongoing).toBe(false);
    expect(res.body.data[0].endedAt).toBe(tRecovery.toISOString());
  });

  it('returns live monitor activity even when >1000 newer logs belong to a soft-deleted monitor', async () => {
    const agent = await loginAgent();
    const liveRes = await agent
      .post('/api/monitors')
      .set('X-Requested-With', 'PulseWatch')
      .send({
        name: 'Live API',
        url: 'https://live.example.com/health',
        method: 'GET',
        interval: 60,
        timeout: 5000,
        expectedStatus: 200,
        isActive: true,
      });
    const liveId = liveRes.body.id;

    const deletedMonitor = await Monitor.create({
      ownerId: adminUser._id,
      name: 'Deleted API',
      url: 'https://deleted.example.com/health',
      method: 'GET',
      interval: 60,
      timeout: 5000,
      expectedStatus: 200,
      isActive: false,
      deletedAt: new Date(),
    });

    const baseMs = Date.now() - 2_000_000;
    await PingLog.create({
      checkId: computeCheckId(liveId, 1, new Date(baseMs)),
      monitorId: new mongoose.Types.ObjectId(liveId),
      ownerId: adminUser._id,
      configVersion: 1,
      status: 'success',
      statusCode: 200,
      responseTime: 42,
      checkedAt: new Date(baseMs),
    });

    const bulkDeleted = Array.from({ length: 1050 }, (_, idx) => {
      const ts = new Date(baseMs + (idx + 1) * 1000);
      return {
        checkId: computeCheckId(deletedMonitor._id.toString(), 1, ts),
        monitorId: deletedMonitor._id,
        ownerId: adminUser._id,
        configVersion: 1,
        status: 'success',
        statusCode: 200,
        responseTime: 10,
        checkedAt: ts,
      };
    });
    await PingLog.insertMany(bulkDeleted);

    const activityRes = await agent.get('/api/activity?limit=10');
    expect(activityRes.status).toBe(200);
    expect(activityRes.body.data).toHaveLength(1);
    expect(activityRes.body.data[0].monitorId).toBe(liveId);
  });

  it('guards setMonitorActive against concurrent double-increments, resets failures on target change, and returns 413 on oversized JSON', async () => {
    const agent = await loginAgent();
    const createRes = await agent
      .post('/api/monitors')
      .set('X-Requested-With', 'PulseWatch')
      .send({
        name: 'Target Reset API',
        url: 'https://reset.example.com/v1',
        method: 'GET',
        interval: 60,
        timeout: 5000,
        expectedStatus: 200,
        isActive: true,
      });
    const monitorId = createRes.body.id;

    // Simulate 2 prior failures on old target
    await Monitor.updateOne(
      { _id: monitorId },
      { $set: { consecutiveFailures: 2, currentStatus: 'down' } }
    );

    const updateRes = await agent
      .put(`/api/monitors/${monitorId}`)
      .set('X-Requested-With', 'PulseWatch')
      .set('If-Match', '1')
      .send({
        name: 'Target Reset API',
        url: 'https://reset.example.com/v2',
        method: 'GET',
        interval: 60,
        timeout: 5000,
        expectedStatus: 200,
        isActive: true,
      });
    expect(updateRes.status).toBe(200);
    expect(updateRes.body.consecutiveFailures).toBe(0);
    expect(updateRes.body.currentStatus).toBe('unknown');

    // Concurrent pause requests should increment configVersion only once (2 -> 3)
    const [p1, p2] = await Promise.all([
      agent
        .patch(`/api/monitors/${monitorId}/active`)
        .set('X-Requested-With', 'PulseWatch')
        .send({ isActive: false }),
      agent
        .patch(`/api/monitors/${monitorId}/active`)
        .set('X-Requested-With', 'PulseWatch')
        .send({ isActive: false }),
    ]);
    expect(p1.status).toBe(200);
    expect(p2.status).toBe(200);
    expect(p1.headers.etag).toBe('3');
    expect(p2.headers.etag).toBe('3');

    // Oversized JSON payload returns 413
    const bigBody = { name: 'x'.repeat(300_000) };
    const largeRes = await agent
      .post('/api/monitors')
      .set('X-Requested-With', 'PulseWatch')
      .send(bigBody);
    expect(largeRes.status).toBe(413);
  });

  it('removes aborted tombstones from executor queue so queueMax is not exhausted', async () => {
    let releaseFirst;
    const executor = createBoundedExecutor({
      maxConcurrent: 1,
      queueMax: 1,
      runCheckFn: async () => {
        await new Promise((resolve) => {
          releaseFirst = resolve;
        });
      },
    });

    const m1 = { _id: 'm1', interval: 60 };
    const m2 = { _id: 'm2', interval: 60 };
    const m3 = { _id: 'm3', interval: 60 };

    expect(executor.enqueue({ monitorSnapshot: m1 }).accepted).toBe(true);
    expect(executor.enqueue({ monitorSnapshot: m2 }).accepted).toBe(true);
    // Abort queued m2; queue should now have room for m3
    executor.abortMonitor('m2');
    expect(executor.enqueue({ monitorSnapshot: m3 }).accepted).toBe(true);

    releaseFirst?.();
    await executor.shutdown(1000);
  });
});
