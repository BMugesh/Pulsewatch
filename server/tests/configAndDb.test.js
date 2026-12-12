import mongoose from 'mongoose';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { loadConfig, resetConfigCache } from '../src/config/env.js';
import { RETENTION_POLICY } from '../src/config/constants.js';
import { bootstrapDatabase, verifyDatabaseReady } from '../src/db/bootstrap.js';
import { Monitor } from '../src/db/models/Monitor.js';
import { PingLog } from '../src/db/models/PingLog.js';
import { computeCheckId } from '../src/engine/checkId.js';
import { startServer } from '../src/index.js';
import { logger } from '../src/utils/logger.js';
import { clearTestDatabase, startTestDatabase, stopTestDatabase } from './helpers/testDb.js';

const STRONG_PROD_SECRET =
  'b4e8f2a1c9d7036e5b1a8c4d9f0273e6a5c8d1f4b7e02938475610abcdef1234';

describe('Phase 0 & 1: Config validation, MongoDB $jsonSchema, and Indexes', () => {
  beforeAll(async () => {
    await startTestDatabase();
  });

  afterAll(async () => {
    await stopTestDatabase();
  });

  beforeEach(async () => {
    await clearTestDatabase();
  });

  it('fails fast on missing MONGODB_URI, short SESSION_SECRET, or wildcard CLIENT_ORIGIN and parses TRUST_PROXY', () => {
    expect(() => loadConfig({ SESSION_SECRET: '1234567890abcdef' })).toThrow(/MONGODB_URI/);
    expect(() =>
      loadConfig({ MONGODB_URI: 'mongodb://localhost:27017/x', SESSION_SECRET: 'short' })
    ).toThrow(/SESSION_SECRET/);
    expect(() =>
      loadConfig({
        NODE_ENV: 'production',
        MONGODB_URI: 'mongodb://localhost:27017/x',
        CLIENT_ORIGIN: 'https://pulsewatch.example.com',
        SESSION_SECRET: '16-chars-only-xx',
      })
    ).toThrow(/64 characters/);

    // Missing CLIENT_ORIGIN in production fails fast
    expect(() =>
      loadConfig({
        NODE_ENV: 'production',
        MONGODB_URI: 'mongodb+srv://user:secret@cluster.example.net/pw',
        SESSION_SECRET: STRONG_PROD_SECRET,
      })
    ).toThrow(/CLIENT_ORIGIN/);

    // HTTP and localhost origins rejected in production
    expect(() =>
      loadConfig({
        NODE_ENV: 'production',
        MONGODB_URI: 'mongodb+srv://user:secret@cluster.example.net/pw',
        CLIENT_ORIGIN: 'http://pulsewatch.example.com',
        SESSION_SECRET: STRONG_PROD_SECRET,
      })
    ).toThrow(/https:\/\//);

    expect(() =>
      loadConfig({
        NODE_ENV: 'production',
        MONGODB_URI: 'mongodb+srv://user:secret@cluster.example.net/pw',
        CLIENT_ORIGIN: 'https://localhost:5173',
        SESSION_SECRET: STRONG_PROD_SECRET,
      })
    ).toThrow(/Localhost or IP-literal/);

    // Non-onrender RENDER_EXTERNAL_URL rejected as implicit fallback
    expect(() =>
      loadConfig({
        NODE_ENV: 'production',
        MONGODB_URI: 'mongodb+srv://user:secret@cluster.example.net/pw',
        RENDER_EXTERNAL_URL: 'https://arbitrary.example.com',
        SESSION_SECRET: STRONG_PROD_SECRET,
      })
    ).toThrow(/onrender\.com/);

    // Weak 64-char secrets fail and error messages never leak secret values
    const repeatedWeak = 'a'.repeat(64);
    let caughtMessage = '';
    try {
      loadConfig({
        NODE_ENV: 'production',
        MONGODB_URI: 'mongodb+srv://user:SuperSecretPass@cluster.example.net/pw',
        CLIENT_ORIGIN: 'https://pulsewatch.example.com',
        SESSION_SECRET: repeatedWeak,
      });
    } catch (err) {
      caughtMessage = err.message;
    }
    expect(caughtMessage).toMatch(/SESSION_SECRET/);
    expect(caughtMessage).not.toContain(repeatedWeak);
    expect(caughtMessage).not.toContain('SuperSecretPass');

    const prodValid = loadConfig({
      NODE_ENV: 'production',
      MONGODB_URI: 'mongodb+srv://user:secret@cluster.example.net/pw',
      CLIENT_ORIGIN: 'https://pulsewatch.example.com',
      SESSION_SECRET: STRONG_PROD_SECRET,
    });
    expect(prodValid.allowedOrigins).toEqual(['https://pulsewatch.example.com']);

    const prodRender = loadConfig({
      NODE_ENV: 'production',
      MONGODB_URI: 'mongodb+srv://user:secret@cluster.example.net/pw',
      RENDER_EXTERNAL_URL: 'https://pulsewatch-staging.onrender.com',
      SESSION_SECRET: STRONG_PROD_SECRET,
    });
    expect(prodRender.allowedOrigins).toEqual(['https://pulsewatch-staging.onrender.com']);
    expect(() =>
      loadConfig({
        MONGODB_URI: 'mongodb://localhost:27017/x',
        SESSION_SECRET: 'valid-secret-at-least-16-chars',
        CLIENT_ORIGIN: '*',
      })
    ).toThrow(/wildcard/i);

    const base = {
      MONGODB_URI: 'mongodb://localhost:27017/x',
      SESSION_SECRET: 'valid-secret-at-least-32-chars-long',
    };
    expect(loadConfig(base).TRUST_PROXY).toBe(false);
    expect(loadConfig({ ...base, TRUST_PROXY: '1' }).TRUST_PROXY).toBe(1);
    expect(loadConfig({ ...base, TRUST_PROXY: 'loopback' }).TRUST_PROXY).toBe('loopback');
    expect(loadConfig({ ...base, TRUST_PROXY: 'true' }).TRUST_PROXY).toBe(true);
    expect(() => loadConfig({ ...base, SCHEDULER_ENABLED: 'maybe' })).toThrow(/SCHEDULER_ENABLED/);
    expect(() => loadConfig({ ...base, PORT: 'not-a-port' })).toThrow(/PORT/);
    expect(() => loadConfig({ ...base, MONGO_POOL_MAX: '4', MONGO_POOL_MIN: '5' })).toThrow(
      /MONGO_POOL_MIN/
    );
    expect(loadConfig({ ...base, MONGO_TLS: 'true' }).MONGO_TLS).toBe(true);
    expect(
      loadConfig({ ...base, RENDER_EXTERNAL_URL: 'https://pulsewatch.onrender.com' }).allowedOrigins
    ).toEqual(['https://pulsewatch.onrender.com']);
    expect(
      loadConfig({
        ...base,
        CLIENT_ORIGIN: 'https://custom.example.com',
        RENDER_EXTERNAL_URL: 'https://pulsewatch.onrender.com',
      }).allowedOrigins
    ).toEqual(['https://custom.example.com']);
  });

  it('enforces $jsonSchema backstop directly at MongoDB level', async () => {
    const db = mongoose.connection.db;
    const ownerId = new mongoose.Types.ObjectId();
    const now = new Date();

    // Missing required ownerId
    await expect(
      db.collection('monitors').insertOne({
        name: 'Bad',
        url: 'https://example.com',
        method: 'GET',
        interval: 60,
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
        createdAt: now,
        updatedAt: now,
      })
    ).rejects.toThrow();

    // Invalid interval (<10) and unknown extra property
    await expect(
      db.collection('monitors').insertOne({
        ownerId,
        name: 'Bad',
        url: 'https://example.com',
        method: 'GET',
        interval: 5,
        timeout: 1000,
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
        createdAt: now,
        updatedAt: now,
        extraField: 'nope',
      })
    ).rejects.toThrow();
  });

  it('creates all frozen indexes including TTL 3024000, M4 partial unique, and P3 unique checkId', async () => {
    const monitorIndexes = await Monitor.collection.indexes();
    const pingLogIndexes = await PingLog.collection.indexes();

    const m4 = monitorIndexes.find((i) => i.name === 'M4_owner_url_method_unique');
    expect(m4).toBeDefined();
    expect(m4.unique).toBe(true);
    expect(m4.partialFilterExpression).toEqual({ deletedAt: null });

    const p1 = pingLogIndexes.find((i) => i.name === 'P1_monitor_checked_id_desc');
    expect(p1).toBeDefined();
    expect(p1.key).toEqual({ monitorId: 1, checkedAt: -1, _id: -1 });

    const p2 = pingLogIndexes.find((i) => i.name === 'P2_checkedAt_ttl');
    expect(p2).toBeDefined();
    expect(p2.expireAfterSeconds).toBe(RETENTION_POLICY.PINGLOG_TTL_SECONDS);

    const p3 = pingLogIndexes.find((i) => i.name === 'P3_checkId_unique');
    expect(p3).toBeDefined();
    expect(p3.unique).toBe(true);

    const p4 = pingLogIndexes.find((i) => i.name === 'P4_owner_checked_id_desc');
    expect(p4).toBeDefined();
    expect(p4.key).toEqual({ ownerId: 1, checkedAt: -1, _id: -1 });
  });

  it('rejects duplicate checkId via P3 and uses P1/P4 indexes in explain()', async () => {
    const ownerId = new mongoose.Types.ObjectId();
    const monitorId = new mongoose.Types.ObjectId();
    const checkedAt = new Date();
    const checkId = computeCheckId(monitorId, 1, checkedAt);

    await PingLog.create({
      monitorId,
      ownerId,
      checkId,
      status: 'success',
      statusCode: 200,
      responseTime: 42,
      errorType: null,
      errorMessage: null,
      checkedAt,
      metadata: null,
      configVersion: 1,
    });

    await expect(
      PingLog.create({
        monitorId,
        ownerId,
        checkId,
        status: 'success',
        statusCode: 200,
        responseTime: 45,
        errorType: null,
        errorMessage: null,
        checkedAt,
        metadata: null,
        configVersion: 1,
      })
    ).rejects.toMatchObject({ code: 11000 });

    const p1Explain = await PingLog.collection
      .find({ monitorId })
      .sort({ checkedAt: -1, _id: -1 })
      .limit(20)
      .explain('queryPlanner');
    const p1Plan = JSON.stringify(p1Explain.queryPlanner.winningPlan);
    expect(p1Plan).toContain('P1_monitor_checked_id_desc');

    const p4Explain = await PingLog.collection
      .find({ ownerId })
      .sort({ checkedAt: -1, _id: -1 })
      .limit(20)
      .explain('queryPlanner');
    const p4Plan = JSON.stringify(p4Explain.queryPlanner.winningPlan);
    expect(p4Plan).toContain('P4_owner_checked_id_desc');
  });

  it('separates DB bootstrap from ordinary startup, verifies readiness, and surfaces safe permission errors', async () => {
    // 1. Repeated bootstrap is idempotent
    await expect(bootstrapDatabase()).resolves.toBeUndefined();
    await expect(bootstrapDatabase()).resolves.toBeUndefined();
    await expect(verifyDatabaseReady()).resolves.toBeUndefined();

    // 2. Normal startup verifies schema without running collMod / createCollection / createIndexes
    const db = mongoose.connection.db;
    const cmdSpy = vi.spyOn(db, 'command');
    const createColSpy = vi.spyOn(db, 'createCollection');
    const prevSched = process.env.SCHEDULER_ENABLED;
    process.env.SCHEDULER_ENABLED = 'false';
    resetConfigCache();

    const serverHandle = await startServer({
      listen: false,
      registerSignalHandlers: false,
      connectDbFn: async () => mongoose.connection,
      disconnectDbFn: async () => {},
    });
    try {
      const collModCalls = cmdSpy.mock.calls.filter(([arg]) => arg && 'collMod' in arg);
      expect(collModCalls).toHaveLength(0);
      expect(createColSpy).not.toHaveBeenCalled();
    } finally {
      await serverHandle.gracefulShutdown('TEST', 0);
      cmdSpy.mockRestore();
      createColSpy.mockRestore();
      if (prevSched === undefined) delete process.env.SCHEDULER_ENABLED;
      else process.env.SCHEDULER_ENABLED = prevSched;
      resetConfigCache();
    }

    // 3. Permission failures produce safe, actionable errors
    const fakeUnauthorized = Object.assign(new Error('not authorized on pulsewatch to execute command'), {
      code: 13,
      codeName: 'Unauthorized',
    });
    const listSpy = vi.spyOn(db, 'listCollections').mockImplementation(() => ({
      toArray: async () => {
        throw fakeUnauthorized;
      },
    }));
    try {
      await expect(verifyDatabaseReady()).rejects.toMatchObject({
        code: 'DB_RUNTIME_UNAUTHORIZED',
        message: expect.stringContaining('readWrite'),
      });
      await expect(bootstrapDatabase()).rejects.toMatchObject({
        code: 'DB_BOOTSTRAP_UNAUTHORIZED',
        message: expect.stringContaining('npm run db:bootstrap'),
      });
    } finally {
      listSpy.mockRestore();
    }

    // 4. Missing collection fails fast with actionable message
    const missingSpy = vi.spyOn(db, 'listCollections').mockImplementation(() => ({
      toArray: async () => [],
    }));
    try {
      await expect(verifyDatabaseReady()).rejects.toMatchObject({
        code: 'DB_NOT_INITIALIZED',
        message: expect.stringContaining('npm run db:bootstrap'),
      });
    } finally {
      missingSpy.mockRestore();
    }
  });

  it('preserves err.code and redacted stack in structured logs without leaking credentials', () => {
    const prevLogInTests = process.env.LOG_IN_TESTS;
    process.env.LOG_IN_TESTS = 'true';
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});

    try {
      const err = new Error(
        'Failed connecting to mongodb+srv://admin:SuperSecret123@cluster0.mongodb.net/pulsewatch with Bearer secretTokenValue'
      );
      err.code = 'ECONNREFUSED';
      err.stack = `Error: ${err.message}\n    at connect (file:///app/db.js:10:5)`;

      logger.error('test.structured_error', {
        requestId: 'req-123',
        authorization: 'Bearer rawHeaderSecret',
        cookie: 'pw_session=rawSessionCookie',
        error: err,
      });

      expect(errorSpy).toHaveBeenCalledTimes(1);
      const parsed = JSON.parse(errorSpy.mock.calls[0][0]);
      expect(parsed.level).toBe('error');
      expect(parsed.event).toBe('test.structured_error');
      expect(parsed.requestId).toBe('req-123');
      expect(parsed.authorization).toBe('[REDACTED]');
      expect(parsed.cookie).toBe('[REDACTED]');
      expect(parsed.error.code).toBe('ECONNREFUSED');
      expect(parsed.error.message).toContain('mongodb+srv://[REDACTED]:[REDACTED]@');
      expect(parsed.error.message).toContain('Bearer [REDACTED]');
      expect(parsed.error.stack).toContain('at connect');
      expect(parsed.error.stack).not.toContain('SuperSecret123');
      expect(parsed.error.stack).not.toContain('secretTokenValue');
    } finally {
      errorSpy.mockRestore();
      if (prevLogInTests === undefined) delete process.env.LOG_IN_TESTS;
      else process.env.LOG_IN_TESTS = prevLogInTests;
    }
  });
});
