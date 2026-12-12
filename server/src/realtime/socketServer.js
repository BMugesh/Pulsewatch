import { Server } from 'socket.io';
import { getConfig } from '../config/env.js';
import { validateSessionToken } from '../services/authService.js';
import { logger } from '../utils/logger.js';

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

export function createRealtimeServer(httpServer, { validateSessionFn = validateSessionToken } = {}) {
  const config = getConfig();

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

      socket.data.principal = {
        userId: principal.userId.toString(),
        ownerId: principal.ownerId.toString(),
        sessionId: principal.sessionId,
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

    logger.info('socket.connected', {
      socketId: socket.id,
      ownerId,
      sessionId,
    });

    socket.on('disconnect', (reason) => {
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
        socket.disconnect(true);
      } else if (userId && principal.userId === userId && principal.sessionId !== keepSessionId) {
        socket.disconnect(true);
      }
    }
  }

  async function close() {
    await new Promise((resolve) => {
      io.close(() => resolve());
    });
  }

  return {
    io,
    emitMonitorStatus,
    emitMonitorLifecycle,
    disconnectRevokedSessions,
    close,
  };
}
