import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import mongoose from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';
import { resetConfigCache } from '../../src/config/env.js';
import { connectDatabase, disconnectDatabase } from '../../src/db/connection.js';
import { bootstrapDatabase } from '../../src/db/bootstrap.js';

let mongod = null;

export async function createMemoryServer(options = {}) {
  try {
    return await MongoMemoryServer.create(options);
  } catch (err) {
    if (err?.code !== 'EPERM') {
      throw err;
    }
    // Windows fallback when a pre-v12 cached mongod binary lacks a .md5 sidecar and is locked by a running process
    const cacheDir = path.join(os.homedir(), '.cache', 'mongodb-binaries');
    if (fs.existsSync(cacheDir)) {
      const candidates = fs
        .readdirSync(cacheDir)
        .filter((f) => /^mongod.*\.exe$/i.test(f))
        .map((f) => path.join(cacheDir, f))
        .filter((p) => p !== err.path);
      if (candidates.length > 0) {
        return MongoMemoryServer.create({
          ...options,
          binary: { ...(options.binary || {}), systemBinary: candidates[0] },
        });
      }
    }
    throw err;
  }
}

export async function startTestDatabase() {
  process.env.NODE_ENV = 'test';
  process.env.SESSION_SECRET =
    'a3f9c2e7b1d4086f5a2c9e1b3d7f0482a6c4e8b2d0f135792468ace13579bdf0';
  process.env.CLIENT_ORIGIN = 'http://localhost:5173';
  process.env.SCHEDULER_ENABLED = 'false';
  delete process.env.MONGO_TLS;
  delete process.env.TRUST_PROXY;
  delete process.env.CSP_REPORT_ONLY;

  mongod = await createMemoryServer();
  process.env.MONGODB_URI = mongod.getUri('pulsewatch_test');
  resetConfigCache();

  await connectDatabase(process.env.MONGODB_URI);
  await bootstrapDatabase();
  return mongod;
}

export async function clearTestDatabase() {
  const db = mongoose.connection.db;
  if (!db) return;
  const collections = await db.listCollections().toArray();
  for (const col of collections) {
    await db.collection(col.name).deleteMany({});
  }
}

export async function stopTestDatabase() {
  await disconnectDatabase();
  if (mongod) {
    await mongod.stop();
    mongod = null;
  }
}

export function publicLookupStub(_hostname, options, callback) {
  if (typeof options === 'function') {
    callback = options;
    options = {};
  }
  if (options?.all) {
    callback(null, [{ address: '93.184.216.34', family: 4 }]);
    return;
  }
  callback(null, '93.184.216.34', 4);
}
