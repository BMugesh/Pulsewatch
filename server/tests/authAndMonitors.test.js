import fs from 'node:fs';
import path from 'node:path';
import bcrypt from 'bcryptjs';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createApp } from '../src/app.js';
import { resetConfigCache } from '../src/config/env.js';
import { Session } from '../src/db/models/Session.js';
import { User } from '../src/db/models/User.js';
import { PingLog } from '../src/db/models/PingLog.js';
import { computeCheckId } from '../src/engine/checkId.js';
import { seedAdmin } from '../src/scripts/seedAdmin.js';
import {
  clearTestDatabase,
  publicLookupStub,
  startTestDatabase,
  stopTestDatabase,
} from './helpers/testDb.js';

describe('Phase 2 & 3: Auth, Security, Monitor CRUD, If-Match 412, and Ownership', () => {
  let app;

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
    await seedAdmin({ email: 'admin@pulsewatch.local', password: 'StrongPassword123!' });
  });

  async function loginAgent(email = 'admin@pulsewatch.local', password = 'StrongPassword123!') {
    const agent = request.agent(app);
    const res = await agent
      .post('/api/auth/login')
      .set('X-Requested-With', 'PulseWatch')
      .send({ email, password });
    expect(res.status).toBe(200);
    return agent;
  }

  it('requires authentication on all monitor/dashboard routes and blocks CSRF mutations', async () => {
    const unauth = await request(app).get('/api/monitors');
    expect(unauth.status).toBe(401);

    const unauthSummary = await request(app).get('/api/dashboard/summary');
    expect(unauthSummary.status).toBe(401);

    const unauthDiag = await request(app).get('/api/dashboard/diagnostics');
    expect(unauthDiag.status).toBe(401);

    // Correlation X-Request-Id header returned on responses
    expect(unauthDiag.headers['x-request-id']).toBeTruthy();

    // Missing CSRF header
    const noCsrf = await request(app)
      .post('/api/auth/login')
      .send({ email: 'admin@pulsewatch.local', password: 'StrongPassword123!' });
    expect(noCsrf.status).toBe(403);

    // Disallowed cross-origin
    const crossOrigin = await request(app)
      .post('/api/auth/login')
      .set('Origin', 'https://evil.example.com')
      .set('X-Requested-With', 'PulseWatch')
      .send({ email: 'admin@pulsewatch.local', password: 'StrongPassword123!' });
    expect(crossOrigin.status).toBe(403);
  });

  it('logs in, checks /me, locks account after 5 failures, changes password, and logs out', async () => {
    // 4 bad logins -> 401; 5th -> 423 locked
    for (let i = 0; i < 4; i += 1) {
      const bad = await request(app)
        .post('/api/auth/login')
        .set('X-Requested-With', 'PulseWatch')
        .send({ email: 'admin@pulsewatch.local', password: 'WrongPassword!' });
      expect(bad.status).toBe(401);
    }
    const locked = await request(app)
      .post('/api/auth/login')
      .set('X-Requested-With', 'PulseWatch')
      .send({ email: 'admin@pulsewatch.local', password: 'WrongPassword!' });
    expect(locked.status).toBe(423);
    expect(locked.headers['retry-after']).toBeDefined();

    // Even valid password rejected while locked
    const whileLocked = await request(app)
      .post('/api/auth/login')
      .set('X-Requested-With', 'PulseWatch')
      .send({ email: 'admin@pulsewatch.local', password: 'StrongPassword123!' });
    expect(whileLocked.status).toBe(423);

    // Reset lockout via seed --reset-password
    await seedAdmin({
      email: 'admin@pulsewatch.local',
      password: 'StrongPassword123!',
      resetPassword: true,
    });

    const agent = await loginAgent();
    const me = await agent.get('/api/auth/me');
    expect(me.status).toBe(200);
    expect(me.body.user.email).toBe('admin@pulsewatch.local');
    expect(me.body.user.passwordHash).toBeUndefined();

    const diag = await agent
      .get('/api/dashboard/diagnostics')
      .set('X-Request-Id', 'diag-check-001');
    expect(diag.status).toBe(200);
    expect(diag.headers['x-request-id']).toBe('diag-check-001');
    expect(diag.body).toHaveProperty('activeMonitorCount');
    expect(diag.body).toHaveProperty('scheduler');
    expect(diag.body).toHaveProperty('executor');
    expect(diag.body).toHaveProperty('persistence');
    expect(diag.body).toHaveProperty('database.state', 'connected');
    expect(diag.body).toHaveProperty('eventLoopLagMs.p99');

    const changePw = await agent
      .post('/api/auth/change-password')
      .set('X-Requested-With', 'PulseWatch')
      .send({
        currentPassword: 'StrongPassword123!',
        newPassword: 'UpdatedPassword456!',
      });
    expect(changePw.status).toBe(204);

    const logout = await agent
      .post('/api/auth/logout')
      .set('X-Requested-With', 'PulseWatch');
    expect(logout.status).toBe(204);

    const afterLogout = await agent.get('/api/auth/me');
    expect(afterLogout.status).toBe(401);

    // New password works
    const agent2 = await loginAgent('admin@pulsewatch.local', 'UpdatedPassword456!');
    expect((await agent2.get('/api/auth/me')).status).toBe(200);
  });

  it('enforces deterministic lockout under concurrent failed login attempts without lost increments', async () => {
    const attempts = await Promise.all(
      Array.from({ length: 5 }, () =>
        request(app)
          .post('/api/auth/login')
          .set('X-Requested-With', 'PulseWatch')
          .send({ email: 'admin@pulsewatch.local', password: 'WrongPassword!' })
      )
    );

    const statuses = attempts.map((r) => r.status);
    expect(statuses.filter((s) => s === 423).length).toBeGreaterThanOrEqual(1);
    expect(statuses.every((s) => s === 401 || s === 423)).toBe(true);

    const userDoc = await User.findOne({ email: 'admin@pulsewatch.local' }).lean();
    expect(userDoc.failedLoginCount).toBe(5);
    expect(userDoc.lockedUntil).toBeTruthy();

    // Valid password must now be rejected with 423
    const validWhileLocked = await request(app)
      .post('/api/auth/login')
      .set('X-Requested-With', 'PulseWatch')
      .send({ email: 'admin@pulsewatch.local', password: 'StrongPassword123!' });
    expect(validWhileLocked.status).toBe(423);
  });

  it('supports Monitor CRUD, strict validation, duplicate 409, If-Match 412, pause idempotency, and soft-delete', async () => {
    const agent = await loginAgent();

    // Validation errors: timeout >= interval*1000, operator key, unknown field, POST method
    const badTimeout = await agent
      .post('/api/monitors')
      .set('X-Requested-With', 'PulseWatch')
      .send({ name: 'API', url: 'https://example.com/health', interval: 10, timeout: 10000 });
    expect(badTimeout.status).toBe(400);
    expect(badTimeout.body.details[0].field).toBe('timeout');

    const badOperator = await agent
      .post('/api/monitors')
      .set('X-Requested-With', 'PulseWatch')
      .send({ name: 'API', url: 'https://example.com/health', $where: '1==1' });
    expect(badOperator.status).toBe(400);

    const badMethod = await agent
      .post('/api/monitors')
      .set('X-Requested-With', 'PulseWatch')
      .send({ name: 'API', url: 'https://example.com/health', method: 'POST' });
    expect(badMethod.status).toBe(400);

    const badIntervalType = await agent
      .post('/api/monitors')
      .set('X-Requested-With', 'PulseWatch')
      .send({ name: 'API', url: 'https://example.com/health', interval: 'fast' });
    expect(badIntervalType.status).toBe(400);
    expect(badIntervalType.body.details[0]).toEqual({
      field: 'interval',
      message: 'interval must be an integer',
    });

    const unknownField = await agent
      .post('/api/monitors')
      .set('X-Requested-With', 'PulseWatch')
      .send({ name: 'API', url: 'https://example.com/health', unexpected: true });
    expect(unknownField.status).toBe(400);
    expect(unknownField.body.details[0]).toEqual({
      field: 'unexpected',
      message: 'Unknown field: unexpected',
    });

    // SSRF blocked at creation
    const ssrfCreate = await agent
      .post('/api/monitors')
      .set('X-Requested-With', 'PulseWatch')
      .send({ name: 'Internal', url: 'http://169.254.169.254/latest/meta-data/' });
    expect(ssrfCreate.status).toBe(400);
    expect(ssrfCreate.body.details[0].message).toBe('Target address is not allowed');

    // Create happy path with defaults
    const createdRes = await agent
      .post('/api/monitors')
      .set('X-Requested-With', 'PulseWatch')
      .send({ name: '  Example Health  ', url: 'HTTPS://Example.COM:443/health#frag' });
    expect(createdRes.status).toBe(201);
    const created = createdRes.body;
    expect(created.name).toBe('Example Health');
    expect(created.url).toBe('https://example.com/health');
    expect(created.method).toBe('GET');
    expect(created.interval).toBe(60);
    expect(created.timeout).toBe(10000);
    expect(created.expectedStatus).toBe(200);
    expect(created.isActive).toBe(true);
    expect(created.currentStatus).toBe('unknown');
    expect(created.configVersion).toBe(1);

    // Duplicate identity (ownerId, normalized url, method) -> 409
    const dupRes = await agent
      .post('/api/monitors')
      .set('X-Requested-With', 'PulseWatch')
      .send({ name: 'Another Name', url: 'https://example.com/health', method: 'GET' });
    expect(dupRes.status).toBe(409);

    // Different method (HEAD) allowed
    const headRes = await agent
      .post('/api/monitors')
      .set('X-Requested-With', 'PulseWatch')
      .send({ name: 'Example HEAD', url: 'https://example.com/health', method: 'HEAD' });
    expect(headRes.status).toBe(201);

    // Stale If-Match -> 412
    const stalePut = await agent
      .put(`/api/monitors/${created.id}`)
      .set('X-Requested-With', 'PulseWatch')
      .set('If-Match', '99')
      .send({
        name: 'Updated',
        url: 'https://example.com/v2/health',
        method: 'GET',
        interval: 30,
        timeout: 5000,
        expectedStatus: 200,
        isActive: true,
      });
    expect(stalePut.status).toBe(412);

    // Valid If-Match -> 200 and configVersion incremented
    const validPut = await agent
      .put(`/api/monitors/${created.id}`)
      .set('X-Requested-With', 'PulseWatch')
      .set('If-Match', String(created.configVersion))
      .send({
        name: 'Updated',
        url: 'https://example.com/v2/health',
        method: 'GET',
        interval: 30,
        timeout: 5000,
        expectedStatus: 204,
        isActive: true,
      });
    expect(validPut.status).toBe(200);
    expect(validPut.body.configVersion).toBe(2);
    expect(validPut.body.expectedStatus).toBe(204);

    // Idempotent pause
    const pause1 = await agent
      .patch(`/api/monitors/${created.id}/active`)
      .set('X-Requested-With', 'PulseWatch')
      .send({ isActive: false });
    expect(pause1.status).toBe(200);
    expect(pause1.body.isActive).toBe(false);
    expect(pause1.body.configVersion).toBe(3);

    const pause2 = await agent
      .patch(`/api/monitors/${created.id}/active`)
      .set('X-Requested-With', 'PulseWatch')
      .send({ isActive: false });
    expect(pause2.status).toBe(200);
    expect(pause2.body.configVersion).toBe(3); // Idempotent: unchanged

    // Attach a PingLog to verify retention after soft-delete
    const checkedAt = new Date();
    await PingLog.create({
      monitorId: created.id,
      ownerId: created.ownerId,
      checkId: computeCheckId(created.id, 3, checkedAt),
      status: 'success',
      statusCode: 204,
      responseTime: 50,
      errorType: null,
      errorMessage: null,
      checkedAt,
      metadata: null,
      configVersion: 3,
    });

    // Soft delete -> 200 with deletedAt; hidden from reads; re-delete -> 404; logs retained
    const delRes = await agent
      .delete(`/api/monitors/${created.id}`)
      .set('X-Requested-With', 'PulseWatch');
    expect(delRes.status).toBe(200);
    expect(delRes.body.deletedAt).toBeTruthy();

    expect((await agent.get(`/api/monitors/${created.id}`)).status).toBe(404);
    expect(
      (await agent.delete(`/api/monitors/${created.id}`).set('X-Requested-With', 'PulseWatch'))
        .status
    ).toBe(404);
    expect(await PingLog.countDocuments({ monitorId: created.id })).toBe(1);

    // Recreate same URL + method succeeds after soft-delete
    const recreate = await agent
      .post('/api/monitors')
      .set('X-Requested-With', 'PulseWatch')
      .send({ name: 'Recreated', url: 'https://example.com/v2/health', method: 'GET' });
    expect(recreate.status).toBe(201);
  });

  it('conceals cross-owner and malformed IDs uniformly with 404', async () => {
    const adminAgent = await loginAgent();
    const created = await adminAgent
      .post('/api/monitors')
      .set('X-Requested-With', 'PulseWatch')
      .send({ name: 'Admin Monitor', url: 'https://example.com/owned' });
    expect(created.status).toBe(201);

    // Create second user directly in DB to verify multi-owner isolation seam
    const now = new Date();
    const hash = await bcrypt.hash('OtherUserPass123!', 10);
    await User.create({
      email: 'other@pulsewatch.local',
      passwordHash: hash,
      role: 'admin',
      failedLoginCount: 0,
      lockedUntil: null,
      createdAt: now,
      updatedAt: now,
    });
    const otherAgent = await loginAgent('other@pulsewatch.local', 'OtherUserPass123!');

    expect((await otherAgent.get(`/api/monitors/${created.body.id}`)).status).toBe(404);
    expect((await otherAgent.get('/api/monitors/not-an-object-id')).status).toBe(404);
    expect((await otherAgent.get(`/api/monitors/${created.body.id}/logs`)).status).toBe(404);
    expect((await otherAgent.get('/api/monitors')).body.data).toHaveLength(0);
  });

  it('serves /health readiness/liveness, renews sliding session cookies, and enforces rate limits with TRUST_PROXY', async () => {
    const agent = await loginAgent();

    const liveRes = await request(app).get('/health/live');
    expect(liveRes.status).toBe(200);
    expect(liveRes.body.status).toBe('alive');

    const readyRes = await request(app).get('/health');
    expect(readyRes.status).toBe(200);
    expect(readyRes.body.status).toBe('ready');

    // Simulate >25% of TTL elapsed since lastActivityAt -> requireAuth must re-issue cookie
    await Session.updateMany({}, { $set: { lastActivityAt: new Date(Date.now() - 200 * 60 * 60 * 1000) } });
    const meRenewed = await agent.get('/api/auth/me');
    expect(meRenewed.status).toBe(200);
    expect(meRenewed.headers['set-cookie']?.[0]).toContain('pw_session=');

    // Degraded DB readiness -> 503
    const { app: degradedApp } = createApp({
      enableScheduler: false,
      pingDatabaseFn: async () => false,
    });
    const degradedRes = await request(degradedApp).get('/health');
    expect(degradedRes.status).toBe(503);
    expect(degradedRes.body.db).toBe('down');

    // Rate limit 429 + Retry-After + TRUST_PROXY X-Forwarded-For isolation
    const prevRateFlag = process.env.ENABLE_RATE_LIMIT_IN_TEST;
    const prevTrustProxy = process.env.TRUST_PROXY;
    process.env.ENABLE_RATE_LIMIT_IN_TEST = 'true';
    process.env.TRUST_PROXY = '1';
    resetConfigCache();

    try {
      const { app: limitedApp } = createApp({ enableScheduler: false });
      for (let i = 0; i < 30; i += 1) {
        const res = await request(limitedApp)
          .post('/api/auth/login')
          .set('X-Forwarded-For', '198.51.100.10')
          .set('X-Requested-With', 'PulseWatch')
          .send({ email: 'nobody@pulsewatch.local', password: 'WrongPassword!' });
        expect(res.status).toBe(401);
      }
      const blocked = await request(limitedApp)
        .post('/api/auth/login')
        .set('X-Forwarded-For', '198.51.100.10')
        .set('X-Requested-With', 'PulseWatch')
        .send({ email: 'nobody@pulsewatch.local', password: 'WrongPassword!' });
      expect(blocked.status).toBe(429);
      expect(blocked.headers['retry-after']).toBeDefined();

      // Different client IP via X-Forwarded-For is not blocked
      const otherIp = await request(limitedApp)
        .post('/api/auth/login')
        .set('X-Forwarded-For', '198.51.100.11')
        .set('X-Requested-With', 'PulseWatch')
        .send({ email: 'nobody@pulsewatch.local', password: 'WrongPassword!' });
      expect(otherIp.status).toBe(401);
    } finally {
      if (prevRateFlag === undefined) delete process.env.ENABLE_RATE_LIMIT_IN_TEST;
      else process.env.ENABLE_RATE_LIMIT_IN_TEST = prevRateFlag;
      if (prevTrustProxy === undefined) delete process.env.TRUST_PROXY;
      else process.env.TRUST_PROXY = prevTrustProxy;
      resetConfigCache();
    }
  });

  it('enforces restrictive Helmet CSP and HTTP security headers aligned with CLIENT_ORIGIN', async () => {
    const baseRes = await request(app).get('/health/live');
    expect(baseRes.status).toBe(200);
    const csp = baseRes.headers['content-security-policy'];
    expect(csp).toBeDefined();
    expect(csp).toContain("default-src 'self'");
    expect(csp).toContain("script-src 'self'");
    expect(csp).toContain("style-src 'self'");
    expect(csp).toContain("font-src 'self'");
    expect(csp).toContain("object-src 'none'");
    expect(csp).toContain("frame-ancestors 'none'");
    expect(csp).toContain("connect-src 'self' http://localhost:5173 ws://localhost:5173");
    expect(csp).not.toContain("'unsafe-inline'");
    expect(csp).not.toContain("'unsafe-eval'");
    expect(csp).not.toContain('cdn.jsdelivr.net');
    expect(csp).not.toContain('fonts.googleapis.com');
    expect(baseRes.headers['x-frame-options']).toBe('DENY');
    expect(baseRes.headers['x-content-type-options']).toBe('nosniff');
    expect(baseRes.headers['referrer-policy']).toBe('no-referrer');
    expect(baseRes.headers['cross-origin-opener-policy']).toBe('same-origin');
    expect(baseRes.headers['cross-origin-resource-policy']).toBe('same-site');

    // Production HTTPS origin + report-only toggle verification
    const prevNodeEnv = process.env.NODE_ENV;
    const prevOrigin = process.env.CLIENT_ORIGIN;
    const prevReportOnly = process.env.CSP_REPORT_ONLY;
    const prevTrustProxy = process.env.TRUST_PROXY;
    process.env.NODE_ENV = 'production';
    process.env.CLIENT_ORIGIN = 'https://monitor.pulsewatch.example';
    process.env.CSP_REPORT_ONLY = 'true';
    resetConfigCache();

    try {
      const { app: prodApp } = createApp({ enableScheduler: false });
      const prodRes = await request(prodApp).get('/health/live');
      expect(prodRes.status).toBe(200);
      const reportOnlyCsp = prodRes.headers['content-security-policy-report-only'];
      expect(reportOnlyCsp).toBeDefined();
      expect(reportOnlyCsp).toContain('https://monitor.pulsewatch.example');
      expect(reportOnlyCsp).toContain('wss://monitor.pulsewatch.example');
      expect(reportOnlyCsp).toContain('upgrade-insecure-requests');
      expect(prodRes.headers['strict-transport-security']).toContain('max-age=31536000');

      // Reverse proxy single-hop HTTPS login sets Secure + HttpOnly + SameSite=Lax session cookie
      process.env.TRUST_PROXY = '1';
      resetConfigCache();
      const { app: proxyApp } = createApp({ enableScheduler: false });
      const proxyLogin = await request(proxyApp)
        .post('/api/auth/login')
        .set('Origin', 'https://monitor.pulsewatch.example')
        .set('X-Forwarded-Proto', 'https')
        .set('X-Forwarded-For', '203.0.113.42')
        .set('X-Requested-With', 'PulseWatch')
        .send({ email: 'admin@pulsewatch.local', password: 'StrongPassword123!' });
      expect(proxyLogin.status).toBe(200);
      const setCookie = proxyLogin.headers['set-cookie']?.[0] || '';
      expect(setCookie).toContain('HttpOnly');
      expect(setCookie).toContain('Secure');
      expect(setCookie).toContain('SameSite=Lax');

      // Static asset caching: immutable /assets/* and no-cache index.html
      const distAssetsDir = path.resolve(process.cwd(), '../client/dist/assets');
      if (fs.existsSync(distAssetsDir)) {
        const jsAsset = fs.readdirSync(distAssetsDir).find((f) => /^index-.*\.js$/.test(f));
        expect(jsAsset).toBeTruthy();

        const indexRes = await request(proxyApp).get('/');
        expect(indexRes.status).toBe(200);
        expect(indexRes.headers['cache-control']).toBe('no-cache');

        const spaRes = await request(proxyApp).get('/monitors');
        expect(spaRes.status).toBe(200);
        expect(spaRes.headers['cache-control']).toBe('no-cache');

        const assetRes = await request(proxyApp).get(`/assets/${jsAsset}`);
        expect(assetRes.status).toBe(200);
        expect(assetRes.headers['cache-control']).toContain('max-age=31536000');
        expect(assetRes.headers['cache-control']).toContain('immutable');
      }
    } finally {
      process.env.NODE_ENV = prevNodeEnv;
      process.env.CLIENT_ORIGIN = prevOrigin;
      if (prevTrustProxy === undefined) delete process.env.TRUST_PROXY;
      else process.env.TRUST_PROXY = prevTrustProxy;
      if (prevReportOnly === undefined) delete process.env.CSP_REPORT_ONLY;
      else process.env.CSP_REPORT_ONLY = prevReportOnly;
      resetConfigCache();
    }
  });
});
