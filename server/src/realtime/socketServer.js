import { Server } from 'socket.io';
import { getConfig } from '../config/env.js';
import { Session } from '../db/models/Session.js';
import { validateSessionToken } from '../services/authService.js';
import { logger } from '../utils/logger.js';

const MAX_TIMEOUT_MS = 2147483647; // 2^31 - 1 (~24.8 days), Node setTimeout safe upper bound
const DEFAULT_SESSION_SWEEP_INTERVAL_MS = 15 * 60 * 1000;

function parseCookieHeader(header = '') {
  const cookies = {};
  if (typeof header !== 'string' || header.length === 0) {
    return cookies;
  }
  const pairs = header.split(';');
  for (const pair of pairs) {
    const idx = pair.indexOf('=');
    if (idx === -1) continue;
    const key = pair.slice(0, idx).trim();
    const val = pair.slice(idx + 1).trim();
    if (!key) continue;
    try {
      cookies[key] = decodeURIComponent(val);
    } catch {
      cookies[key] = val;
    }
  }
  return cookies;
}

async function defaultCheckSessionFn(sessionId) {
  const session = await Session.findById(sessionId).select('expiresAt').lean();
  if (!session) return null;
  return { expiresAt: session.expiresAt };
}

async function defaultBatchCheckSessionsFn(sessionIds) {
  if (!sessionIds || sessionIds.length === 0) return new Map();
  const docs = await Session.find({ _id: { $in: sessionIds } })
    .select('_id expiresAt')
    .lean();
  return new Map(docs.map((doc) => [doc._id.toString(), doc.expiresAt]));
}

export function createRealtimeServer(
  httpServer,
  {
    validateSessionFn = validateSessionToken,
    checkSessionFn = defaultCheckSessionFn,
    batchCheckSessionsFn = defaultBatchCheckSessionsFn,
    sessionSweepIntervalMs = DEFAULT_SESSION_SWEEP_INTERVAL_MS,
    nowFn = () => Date.now(),
  } = {}
) {
  const config = getConfig();
  const expiryTimers = new Map(); // socket.id -> timeout handle

  const io = new Server(httpServer, {
    cors: {
      origin(origin, callback) {
        if (!origin || config.allowedOrigins.includes(origin)) {
          callback(null, true);
          return;
        }
        callback(new Error('Origin not allowed'));
      },
      credentials: true,
      methods: ['GET', 'POST'],
    },
    transports: ['websocket', 'polling'],
  });

  function clearExpiryTimer(socketId) {
    const existing = expiryTimers.get(socketId);
    if (existing) {
      clearTimeout(existing);
      expiryTimers.delete(socketId);
    }
  }

  function disconnectExpiredSocket(socket, reason = 'Session expired') {
    clearExpiryTimer(socket.id);
    const principal = socket.data?.principal;
    logger.info('socket.session_expired', {
      socketId: socket.id,
      ownerId: principal?.ownerId,
      sessionId: principal?.sessionId,
      reason,
    });
    try {
      socket.emit('session:expired', { reason });
    } catch {
      // Ignore emit failures during disconnect
    }
    socket.disconnect(true);
  }

  function scheduleSessionExpiry(socket) {
    clearExpiryTimer(socket.id);
    const principal = socket.data?.principal;
    if (!principal?.expiresAt || !socket.connected) return;

    const expiresAtMs = new Date(principal.expiresAt).getTime();
    if (Number.isNaN(expiresAtMs)) return;

    const remainingMs = Math.max(0, expiresAtMs - nowFn());
    const delayMs = Math.min(remainingMs, MAX_TIMEOUT_MS);

    const handle = setTimeout(async () => {
      expiryTimers.delete(socket.id);
      if (!socket.connected) return;

      try {
        const authoritative = await checkSessionFn(principal.sessionId);
        const nowMs = nowFn();
        if (!authoritative || !authoritative.expiresAt) {
          disconnectExpiredSocket(socket, 'Session revoked or expired');
          return;
        }
        const authExpiresMs = new Date(authoritative.expiresAt).getTime();
        if (Number.isNaN(authExpiresMs) || authExpiresMs <= nowMs) {
          disconnectExpiredSocket(socket, 'Session expired');
          return;
        }
        // Session was legitimately extended (sliding renewal) or remaining > MAX_TIMEOUT_MS
        principal.expiresAt = new Date(authExpiresMs);
        scheduleSessionExpiry(socket);
      } catch (err) {
        logger.warn('socket.session_recheck_failed', {
          socketId: socket.id,
          sessionId: principal.sessionId,
          error: err,
        });
        // Retry bounded check in 30s rather than crashing or permanently skipping expiry
        const retryHandle = setTimeout(() => {
          expiryTimers.delete(socket.id);
          if (socket.connected) {
            scheduleSessionExpiry(socket);
          }
        }, 30000);
        retryHandle?.unref?.();
        expiryTimers.set(socket.id, retryHandle);
      }
    }, delayMs);

    handle?.unref?.();
    expiryTimers.set(socket.id, handle);
  }

  async function revalidateSessions() {
    const sockets = Array.from(io.sockets.sockets.values()).filter((s) => s.data?.principal?.sessionId);
    if (sockets.length === 0) return { checked: 0, disconnected: 0 };

    const uniqueSessionIds = Array.from(
      new Set(sockets.map((s) => s.data.principal.sessionId))
    );
    const validMap = await batchCheckSessionsFn(uniqueSessionIds);
    const nowMs = nowFn();
    let disconnected = 0;

    for (const socket of sockets) {
      const principal = socket.data.principal;
      const authExpiresAt = validMap.get(principal.sessionId);
      if (!authExpiresAt) {
        disconnectExpiredSocket(socket, 'Session revoked or expired');
        disconnected += 1;
        continue;
      }
      const authExpiresMs = new Date(authExpiresAt).getTime();
      if (Number.isNaN(authExpiresMs) || authExpiresMs <= nowMs) {
        disconnectExpiredSocket(socket, 'Session expired');
        disconnected += 1;
        continue;
      }
      const prevExpiresMs = principal.expiresAt ? new Date(principal.expiresAt).getTime() : 0;
      if (authExpiresMs !== prevExpiresMs) {
        principal.expiresAt = new Date(authExpiresMs);
        scheduleSessionExpiry(socket);
      }
    }

    return { checked: sockets.length, disconnected };
  }

  let sweepTimer = null;
  if (sessionSweepIntervalMs > 0) {
    sweepTimer = setInterval(() => {
      if (io.sockets.sockets.size === 0) return;
      revalidateSessions().catch((err) => {
        logger.warn('socket.session_sweep_failed', { error: err });
      });
    }, sessionSweepIntervalMs);
    sweepTimer?.unref?.();
  }

  io.use(async (socket, next) => {
    try {
      const origin = socket.handshake.headers.origin;
      if (origin && !config.allowedOrigins.includes(origin)) {
        next(new Error('Origin not allowed'));
        return;
      }

      const cookies = parseCookieHeader(socket.handshake.headers.cookie || '');
      const rawSid = cookies[config.SESSION_COOKIE_NAME];
      if (!rawSid) {
        next(new Error('Authentication required'));
        return;
      }

      const principal = await validateSessionFn(rawSid);
      if (!principal) {
        next(new Error('Session expired or invalid'));
        return;
      }

      const expiresAt = principal.expiresAt
        ? new Date(principal.expiresAt)
        : new Date(nowFn() + config.SESSION_TTL_MS);

      socket.data.principal = {
        userId: principal.userId.toString(),
        ownerId: principal.ownerId.toString(),
        sessionId: principal.sessionId,
        expiresAt,
      };
      next();
    } catch (err) {
      logger.warn('socket.auth_error', { error: err });
      next(new Error('Authentication failed'));
    }
  });

  io.on('connection', (socket) => {
    const { ownerId, sessionId } = socket.data.principal;
    const room = `owner:${ownerId}`;
    socket.join(room);
    scheduleSessionExpiry(socket);

    logger.info('socket.connected', {
      socketId: socket.id,
      ownerId,
      sessionId,
    });

    socket.on('disconnect', (reason) => {
      clearExpiryTimer(socket.id);
      logger.info('socket.disconnected', {
        socketId: socket.id,
        ownerId,
        reason,
      });
    });
  });

  function emitMonitorStatus(ownerId, payload) {
    io.to(`owner:${ownerId}`).emit('monitor:status', payload);
  }

  function emitMonitorLifecycle(ownerId, eventName, payload) {
    io.to(`owner:${ownerId}`).emit(eventName, payload);
  }

  function disconnectRevokedSessions(revokedSessionId, userId = null, keepSessionId = null) {
    for (const socket of io.sockets.sockets.values()) {
      const principal = socket.data?.principal;
      if (!principal) continue;
      if (revokedSessionId && principal.sessionId === revokedSessionId) {
        clearExpiryTimer(socket.id);
        socket.disconnect(true);
      } else if (userId && principal.userId === userId && principal.sessionId !== keepSessionId) {
        clearExpiryTimer(socket.id);
        socket.disconnect(true);
      }
    }
  }

  async function close() {
    if (sweepTimer) {
      clearInterval(sweepTimer);
      sweepTimer = null;
    }
    for (const handle of expiryTimers.values()) {
      clearTimeout(handle);
    }
    expiryTimers.clear();
    await new Promise((resolve) => {
      io.close(() => resolve());
    });
  }

  return {
    io,
    emitMonitorStatus,
    emitMonitorLifecycle,
    disconnectRevokedSessions,
    revalidateSessions,
    close,
  };
}
