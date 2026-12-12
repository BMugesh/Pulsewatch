import mongoose from 'mongoose';
import { getConfig } from '../config/env.js';
import { logger } from '../utils/logger.js';

let listenersAttached = false;
const dbHealthState = {
  disconnectedSince: null,
  lastReconnectedAt: null,
  lastErrorAt: null,
  reconnectCount: 0,
};

const READY_STATE_LABELS = {
  0: 'disconnected',
  1: 'connected',
  2: 'connecting',
  3: 'disconnecting',
};

export function getDatabaseHealth() {
  const readyState = mongoose.connection.readyState;
  return {
    readyState,
    state: READY_STATE_LABELS[readyState] || 'unknown',
    reconnectCount: dbHealthState.reconnectCount,
    disconnectedSince: dbHealthState.disconnectedSince,
    lastReconnectedAt: dbHealthState.lastReconnectedAt,
    lastErrorAt: dbHealthState.lastErrorAt,
  };
}

export async function connectDatabase(uriOverride = null) {
  const config = getConfig();
  const uri = uriOverride || config.MONGODB_URI;

  if (!listenersAttached) {
    listenersAttached = true;
    mongoose.connection.on('connected', () => {
      dbHealthState.disconnectedSince = null;
    });
    mongoose.connection.on('error', (err) => {
      dbHealthState.lastErrorAt = new Date().toISOString();
      logger.error('db.connection.error', { error: err });
    });
    mongoose.connection.on('disconnected', () => {
      if (!dbHealthState.disconnectedSince) {
        dbHealthState.disconnectedSince = new Date().toISOString();
      }
      logger.warn('db.connection.disconnected');
    });
    mongoose.connection.on('reconnected', () => {
      dbHealthState.disconnectedSince = null;
      dbHealthState.reconnectCount += 1;
      dbHealthState.lastReconnectedAt = new Date().toISOString();
      logger.info('db.connection.reconnected', {
        reconnectCount: dbHealthState.reconnectCount,
      });
    });
  }

  if (mongoose.connection.readyState === 1) {
    return mongoose.connection;
  }

  const connectOptions = {
    maxPoolSize: config.MONGO_POOL_MAX,
    minPoolSize: config.MONGO_POOL_MIN,
    connectTimeoutMS: config.MONGO_CONNECT_TIMEOUT_MS,
    serverSelectionTimeoutMS: config.MONGO_SERVER_SELECTION_TIMEOUT_MS,
    socketTimeoutMS: config.MONGO_SOCKET_TIMEOUT_MS,
    heartbeatFrequencyMS: config.MONGO_HEARTBEAT_FREQUENCY_MS,
    retryWrites: true,
    retryReads: true,
    autoIndex: false,
  };
  if (config.MONGO_TLS !== undefined) {
    connectOptions.tls = config.MONGO_TLS;
  }

  await mongoose.connect(uri, connectOptions);

  logger.info('db.connected', {
    maxPoolSize: config.MONGO_POOL_MAX,
    minPoolSize: config.MONGO_POOL_MIN,
    tlsExplicit: config.MONGO_TLS ?? 'auto',
    srv: uri.startsWith('mongodb+srv://'),
  });

  return mongoose.connection;
}

export async function disconnectDatabase() {
  if (mongoose.connection.readyState !== 0) {
    await mongoose.disconnect();
    logger.info('db.disconnected');
  }
}

export async function pingDatabase(timeoutMs = 2000) {
  if (mongoose.connection.readyState !== 1 || !mongoose.connection.db) {
    return false;
  }
  let timer = null;
  try {
    const admin = mongoose.connection.db.admin();
    await Promise.race([
      admin.ping(),
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error('DB ping timeout')), timeoutMs);
      }),
    ]);
    return true;
  } catch {
    return false;
  } finally {
    if (timer) clearTimeout(timer);
  }
}
