import cors from 'cors';
import helmet from 'helmet';
import rateLimit from 'express-rate-limit';
import { getConfig } from '../config/env.js';
import { AppError, rateLimitError } from '../utils/errors.js';

const MUTATING_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

export function buildCspDirectives(config = getConfig()) {
  const connectSrc = new Set(["'self'"]);
  for (const rawOrigin of config.allowedOrigins) {
    try {
      const parsed = new URL(rawOrigin);
      connectSrc.add(parsed.origin);
      if (parsed.protocol === 'https:') {
        connectSrc.add(`wss://${parsed.host}`);
      } else if (parsed.protocol === 'http:') {
        connectSrc.add(`ws://${parsed.host}`);
      }
    } catch {
      // Ignore unparseable entries; CORS enforces valid origins
    }
  }

  const allHttps =
    config.isProduction &&
    config.allowedOrigins.length > 0 &&
    config.allowedOrigins.every((origin) => origin.startsWith('https://'));

  return {
    defaultSrc: ["'self'"],
    scriptSrc: ["'self'"],
    scriptSrcAttr: ["'none'"],
    styleSrc: ["'self'"],
    imgSrc: ["'self'"],
    fontSrc: ["'self'"],
    connectSrc: Array.from(connectSrc),
    objectSrc: ["'none'"],
    baseUri: ["'self'"],
    frameAncestors: ["'none'"],
    formAction: ["'self'"],
    upgradeInsecureRequests: allHttps ? [] : null,
  };
}

export function createHelmetMiddleware() {
  const config = getConfig();
  return helmet({
    contentSecurityPolicy: {
      useDefaults: false,
      directives: buildCspDirectives(config),
      reportOnly: config.CSP_REPORT_ONLY,
    },
    crossOriginOpenerPolicy: { policy: 'same-origin' },
    crossOriginResourcePolicy: { policy: 'same-site' },
    referrerPolicy: { policy: 'no-referrer' },
    strictTransportSecurity: config.isProduction
      ? { maxAge: 31536000, includeSubDomains: true }
      : false,
    xFrameOptions: { action: 'deny' },
  });
}

export function createCorsMiddleware() {
  const config = getConfig();
  return cors({
    origin(origin, callback) {
      // Allow non-browser clients (no Origin header) like curl/healthchecks
      if (!origin) {
        callback(null, true);
        return;
      }
      if (config.allowedOrigins.includes(origin)) {
        callback(null, true);
        return;
      }
      callback(new AppError(403, 'CORS origin not allowed'));
    },
    credentials: true,
    methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
    allowedHeaders: ['Content-Type', 'If-Match', 'X-Requested-With'],
    exposedHeaders: ['ETag', 'Retry-After'],
  });
}

/**
 * CSRF protection for cookie-based authentication:
 * - Verifies Origin/Referer against allowedOrigins when present
 * - Rejects Sec-Fetch-Site: cross-site
 * - Requires X-Requested-With: PulseWatch on mutating endpoints
 */
export function csrfProtection(req, _res, next) {
  if (!MUTATING_METHODS.has(req.method)) {
    next();
    return;
  }

  const config = getConfig();
  const origin = req.get('origin');
  if (origin && !config.allowedOrigins.includes(origin)) {
    next(new AppError(403, 'Cross-origin request rejected'));
    return;
  }

  const secFetchSite = req.get('sec-fetch-site');
  if (secFetchSite === 'cross-site') {
    next(new AppError(403, 'Cross-site request rejected'));
    return;
  }

  const xRequestedWith = req.get('x-requested-with');
  if (xRequestedWith !== 'PulseWatch') {
    next(new AppError(403, 'Missing required CSRF header'));
    return;
  }

  next();
}

function buildRateLimiter({ windowMs, max, message, skipInTest = true }) {
  return rateLimit({
    windowMs,
    max,
    standardHeaders: true,
    legacyHeaders: false,
    skip: () => skipInTest && process.env.NODE_ENV === 'test' && process.env.ENABLE_RATE_LIMIT_IN_TEST !== 'true',
    handler(_req, _res, next, options) {
      const retryAfterSec = Math.ceil(options.windowMs / 1000);
      next(rateLimitError(message, retryAfterSec));
    },
  });
}

export function createRateLimiters() {
  return {
    globalApi: buildRateLimiter({
      windowMs: 60 * 1000,
      max: 300,
      message: 'API rate limit exceeded',
    }),
    login: buildRateLimiter({
      windowMs: 15 * 60 * 1000,
      max: 30,
      message: 'Too many login attempts, please try again later',
    }),
    monitorWrite: buildRateLimiter({
      windowMs: 60 * 1000,
      max: 60,
      message: 'Too many monitor write requests',
    }),
  };
}
