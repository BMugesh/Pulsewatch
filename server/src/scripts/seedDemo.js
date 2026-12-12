import { Monitor } from '../db/models/Monitor.js';
import { PingLog } from '../db/models/PingLog.js';
import { computeCheckId } from '../engine/checkId.js';
import { seedAdmin } from './seedAdmin.js';
import { logger } from '../utils/logger.js';

const DEMO_MONITORS = [
  {
    name: 'JSONPlaceholder Posts API',
    url: 'https://jsonplaceholder.typicode.com/posts/1',
    method: 'GET',
    interval: 30,
    timeout: 8000,
    expectedStatus: 200,
    isActive: true,
    scenario: 'up',
  },
  {
    name: 'GitHub Zen API',
    url: 'https://api.github.com/zen',
    method: 'GET',
    interval: 45,
    timeout: 8000,
    expectedStatus: 200,
    isActive: true,
    scenario: 'up_with_past_blip',
  },
  {
    name: 'Payment Gateway Health (503 Demo)',
    url: 'https://httpbin.org/status/503',
    method: 'GET',
    interval: 30,
    timeout: 8000,
    expectedStatus: 200,
    isActive: true,
    scenario: 'down',
  },
];

export async function seedDemoData({
  email = process.env.ADMIN_EMAIL || 'admin@pulsewatch.local',
  password = process.env.ADMIN_PASSWORD || 'PulseWatchDemo!123',
} = {}) {
  const admin = await seedAdmin({ email, password });
  const ownerId = admin._id;
  const nowMs = Date.now();
  const createdMonitors = [];

  for (const spec of DEMO_MONITORS) {
    let monitor = await Monitor.findOne({
      ownerId,
      url: spec.url,
      method: spec.method,
      deletedAt: null,
    });

    if (monitor) {
      createdMonitors.push(monitor);
      continue;
    }

    const createdAt = new Date(nowMs - 20 * 60 * 1000);
    const logs = [];
    const checkCount = 8;

    for (let i = 0; i < checkCount; i += 1) {
      const slotMs = nowMs - (checkCount - i) * spec.interval * 1000;
      const checkedAt = new Date(slotMs + 120);
      const isDownScenario = spec.scenario === 'down' && i >= checkCount - 4;
      const isPastBlip = spec.scenario === 'up_with_past_blip' && (i === 2 || i === 3);
      const isFailure = isDownScenario || isPastBlip;

      logs.push({
        monitorId: null, // filled after monitor creation
        ownerId,
        checkId: null,
        status: isFailure ? 'failure' : 'success',
        statusCode: isFailure ? 503 : 200,
        responseTime: isFailure ? (spec.scenario === 'down' ? 420 + i * 15 : 310) : 95 + (i % 4) * 28,
        errorType: isFailure ? 'status_mismatch' : null,
        errorMessage: isFailure ? 'Expected status 200, got 503' : null,
        checkedAt,
        metadata: {
          finalHost: new URL(spec.url).hostname,
          redirectCount: 0,
        },
        configVersion: 1,
      });
    }

    const lastLog = logs[logs.length - 1];
    const isCurrentlyDown = spec.scenario === 'down';

    monitor = await Monitor.create({
      ownerId,
      name: spec.name,
      url: spec.url,
      method: spec.method,
      interval: spec.interval,
      timeout: spec.timeout,
      expectedStatus: spec.expectedStatus,
      isActive: spec.isActive,
      currentStatus: isCurrentlyDown ? 'down' : 'up',
      lastCheckedAt: lastLog.checkedAt,
      lastStatusCode: lastLog.statusCode,
      lastResponseTime: lastLog.responseTime,
      lastErrorMessage: lastLog.errorMessage,
      consecutiveFailures: isCurrentlyDown ? 4 : 0,
      configVersion: 1,
      deletedAt: null,
      createdAt,
      updatedAt: createdAt,
    });

    for (const entry of logs) {
      entry.monitorId = monitor._id;
      entry.checkId = computeCheckId(monitor._id, 1, entry.checkedAt);
    }

    await PingLog.insertMany(logs);
    createdMonitors.push(monitor);
  }

  logger.info('seed.demo.complete', {
    adminEmail: admin.email,
    monitorCount: createdMonitors.length,
  });

  return { admin, monitors: createdMonitors };
}
