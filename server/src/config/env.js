import dotenv from 'dotenv';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { z } from 'zod';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootEnvPath = path.resolve(__dirname, '../../../.env');
const serverEnvPath = path.resolve(__dirname, '../../.env');

dotenv.config({ path: rootEnvPath, quiet: true });
dotenv.config({ path: serverEnvPath, quiet: true });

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
    CLIENT_ORIGIN: z.string().trim().min(1).default('http://localhost:5173'),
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
    if (data.NODE_ENV === 'production' && data.SESSION_SECRET.length < 32) {
      ctx.addIssue({
        code: 'custom',
        path: ['SESSION_SECRET'],
        message: 'SESSION_SECRET must be at least 32 characters in production',
      });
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
  if (
    (!normalizedEnv.CLIENT_ORIGIN || normalizedEnv.CLIENT_ORIGIN.trim() === '') &&
    typeof normalizedEnv.RENDER_EXTERNAL_URL === 'string' &&
    normalizedEnv.RENDER_EXTERNAL_URL.trim() !== ''
  ) {
    normalizedEnv.CLIENT_ORIGIN = normalizedEnv.RENDER_EXTERNAL_URL.trim();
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
