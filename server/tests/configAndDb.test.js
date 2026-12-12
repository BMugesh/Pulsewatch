import mongoose from 'mongoose';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { loadConfig } from '../src/config/env.js';
import { RETENTION_POLICY } from '../src/config/constants.js';
import { Monitor } from '../src/db/models/Monitor.js';
import { PingLog } from '../src/db/models/PingLog.js';
import { computeCheckId } from '../src/engine/checkId.js';
import { clearTestDatabase, startTestDatabase, stopTestDatabase } from './helpers/testDb.js';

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
        SESSION_SECRET: '16-chars-only-xx',
      })
    ).toThrow(/32 characters/);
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
});
