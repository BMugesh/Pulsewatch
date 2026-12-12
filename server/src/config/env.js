import dotenv from 'dotenv';
import net from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { z } from 'zod';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootEnvPath = path.resolve(__dirname, '../../../.env');
const serverEnvPath = path.resolve(__dirname, '../../.env');

dotenv.config({ path: rootEnvPath, quiet: true });
dotenv.config({ path: serverEnvPath, quiet: true });

const LOCAL_HOSTNAMES = new Set([
  'localhost',
  'localhost.localdomain',
  '127.0.0.1',
  '0.0.0.0',
  '::1',
  '[::1]',
]);

const WEAK_SECRET_SUBSTRINGS = [
  'replace-with',
  'changeme',
  'change-me',
  'default-secret',
  'test-session-secret',
  'example-secret',
];

function isLoopbackOrLocalHost(hostname) {
  const normalized = hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (LOCAL_HOSTNAMES.has(normalized) || normalized.endsWith('.localhost')) {
    return true;
  }
  return net.isIP(normalized) !== 0;
}

function isStrongProductionSecret(secret) {
  if (typeof secret !== 'string' || secret.length < 64) {
    return { valid: false, reason: 'SESSION_SECRET must be at least 64 characters in production' };
  }
  const lower = secret.toLowerCase();
  if (WEAK_SECRET_SUBSTRINGS.some((marker) => lower.includes(marker))) {
    return { valid: false, reason: 'SESSION_SECRET must not use placeholder or default text in production' };
  }
  if (/^(.{1,8})\1+$/.test(secret)) {
    return { valid: false, reason: 'SESSION_SECRET must not be a repeated pattern in production' };
  }
  if (new Set(secret).size < 10) {
    return {
      valid: false,
      reason: 'SESSION_SECRET lacks sufficient character diversity for production',
    };
  }
  return { valid: true };
}

function parseStrictOrigin(rawOrigin, { requireHttps = false, rejectLocal = false } = {}) {
  let parsed;
  try {
    parsed = new URL(rawOrigin);
  } catch {
    throw new Error(`Invalid origin format: ${rawOrigin}`);
  }
  if (parsed.username || parsed.password) {
    throw new Error('Origin must not contain embedded credentials');
  }
  if (parsed.pathname !== '/' || parsed.search !== '' || parsed.hash !== '' || parsed.origin !== rawOrigin) {
    throw new Error(`Origin must be a canonical scheme://host[:port] without path or trailing slash: ${rawOrigin}`);
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error(`Unsupported origin protocol: ${parsed.protocol}`);
  }
  if (requireHttps && parsed.protocol !== 'https:') {
    throw new Error(`Origin must use https:// in production: ${rawOrigin}`);
  }
  if (rejectLocal && isLoopbackOrLocalHost(parsed.hostname)) {
    throw new Error(`Localhost or IP-literal origins are not permitted in production: ${rawOrigin}`);
  }
  return parsed;
}

const booleanFlagSchema = z
  .union([z.boolean(), z.string()])
  .transform((val, ctx) => {
    if (typeof val === 'boolean') return val;
    const normalized = val.trim().toLowerCase();
    if (normalized === 'true' || normalized === '1') return true;
    if (normalized === 'false' || normalized === '0') return false;
    ctx.addIssue({
      code: 'custom',
      message: `Invalid boolean string: ${val}`,
    });
    return z.NEVER;
  });

const trustProxySchema = z
  .union([z.boolean(), z.number().int().min(0), z.string()])
  .optional()
  .default(false)
  .transform((val) => {
    if (typeof val === 'boolean' || typeof val === 'number') return val;
    const trimmed = val.trim();
    if (trimmed === '' || trimmed.toLowerCase() === 'false') return false;
    if (trimmed.toLowerCase() === 'true') return true;
    if (/^\d+$/.test(trimmed)) return Number(trimmed);
    return trimmed;
  });

const envSchema = z
  .object({
    NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
    PORT: z.coerce.number().int().min(1).max(65535).default(5000),
    CLIENT_ORIGIN: z.string().trim().min(1, 'CLIENT_ORIGIN is required'),
    TRUST_PROXY: trustProxySchema,
    CSP_REPORT_ONLY: booleanFlagSchema.default(false),
    MONGODB_URI: z.string().trim().min(1, 'MONGODB_URI is required'),
    SESSION_SECRET: z
      .string()
      .min(16, 'SESSION_SECRET must be at least 16 characters'),
    SESSION_COOKIE_NAME: z.string().trim().min(1).default('pw_session'),
    SESSION_TTL_MS: z.coerce.number().int().min(60000).default(604800000),
    SCHEDULER_ENABLED: booleanFlagSchema.default(true),
    EXECUTOR_MAX_CONCURRENT: z.coerce.number().int().min(1).max(500).default(50),
    EXECUTOR_QUEUE_MAX: z.coerce.number().int().min(1).max(2000).default(100),
    SHUTDOWN_GRACE_MS: z.coerce.number().int().min(500).max(60000).default(10000),
    MAX_MONITORS_PER_OWNER: z.coerce.number().int().min(1).max(10000).default(500),
    MONGO_POOL_MAX: z.coerce.number().int().min(2).max(200).default(25),
    MONGO_POOL_MIN: z.coerce.number().int().min(0).max(50).default(5),
    MONGO_TLS: booleanFlagSchema.optional(),
    MONGO_CONNECT_TIMEOUT_MS: z.coerce.number().int().min(1000).max(60000).default(10000),
    MONGO_SERVER_SELECTION_TIMEOUT_MS: z.coerce.number().int().min(1000).max(60000).default(5000),
    MONGO_SOCKET_TIMEOUT_MS: z.coerce.number().int().min(5000).max(300000).default(45000),
    MONGO_HEARTBEAT_FREQUENCY_MS: z.coerce.number().int().min(1000).max(60000).default(10000),
  })
  .superRefine((data, ctx) => {
    if (data.NODE_ENV === 'production') {
      const secretCheck = isStrongProductionSecret(data.SESSION_SECRET);
      if (!secretCheck.valid) {
        ctx.addIssue({
          code: 'custom',
          path: ['SESSION_SECRET'],
          message: secretCheck.reason,
        });
      }
    }
    if (data.MONGO_POOL_MIN > data.MONGO_POOL_MAX) {
      ctx.addIssue({
        code: 'custom',
        path: ['MONGO_POOL_MIN'],
        message: 'MONGO_POOL_MIN must be less than or equal to MONGO_POOL_MAX',
      });
    }
  });

export function loadConfig(sourceEnv = process.env) {
  const normalizedEnv = { ...sourceEnv };
  const nodeEnv = normalizedEnv.NODE_ENV || 'development';
  const hasExplicitClientOrigin =
    typeof normalizedEnv.CLIENT_ORIGIN === 'string' && normalizedEnv.CLIENT_ORIGIN.trim() !== '';

  if (!hasExplicitClientOrigin) {
    if (
      typeof normalizedEnv.RENDER_EXTERNAL_URL === 'string' &&
      normalizedEnv.RENDER_EXTERNAL_URL.trim() !== ''
    ) {
      const candidate = normalizedEnv.RENDER_EXTERNAL_URL.trim();
      const parsedRenderUrl = parseStrictOrigin(candidate, {
        requireHttps: nodeEnv === 'production',
        rejectLocal: nodeEnv === 'production',
      });
      if (!parsedRenderUrl.hostname.toLowerCase().endsWith('.onrender.com')) {
        throw new Error(
          'Invalid server configuration: RENDER_EXTERNAL_URL fallback only accepts *.onrender.com; set explicit CLIENT_ORIGIN instead'
        );
      }
      normalizedEnv.CLIENT_ORIGIN = parsedRenderUrl.origin;
    } else if (nodeEnv !== 'production') {
      normalizedEnv.CLIENT_ORIGIN = 'http://localhost:5173';
    }
  }

  const parsed = envSchema.safeParse(normalizedEnv);
  if (!parsed.success) {
    const issues = parsed.error.issues
      .map((issue) => `${issue.path.join('.') || 'env'}: ${issue.message}`)
      .join('; ');
    throw new Error(`Invalid server configuration: ${issues}`);
  }

  const data = parsed.data;
  const allowedOrigins = data.CLIENT_ORIGIN.split(',')
    .map((origin) => origin.trim())
    .filter(Boolean);

  if (allowedOrigins.length === 0) {
    throw new Error('Invalid server configuration: CLIENT_ORIGIN must contain at least one origin');
  }
  if (allowedOrigins.includes('*')) {
    throw new Error('Invalid server configuration: wildcard CLIENT_ORIGIN is not permitted');
  }

  for (const origin of allowedOrigins) {
    try {
      parseStrictOrigin(origin, {
        requireHttps: data.NODE_ENV === 'production',
        rejectLocal: data.NODE_ENV === 'production',
      });
    } catch (err) {
      throw new Error(`Invalid server configuration: ${err.message}`);
    }
  }

  return {
    ...data,
    allowedOrigins,
    isProduction: data.NODE_ENV === 'production',
    isTest: data.NODE_ENV === 'test',
  };
}

let cachedConfig = null;

export function getConfig() {
  if (!cachedConfig) {
    cachedConfig = loadConfig(process.env);
  }
  return cachedConfig;
}

export function resetConfigCache() {
  cachedConfig = null;
}
