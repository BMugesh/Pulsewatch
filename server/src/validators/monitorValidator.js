import { z } from 'zod';
import {
  ENABLED_EXECUTION_METHODS,
  MONITOR_DEFAULTS,
  MONITOR_LIMITS,
  MONITOR_METHODS_ENUM,
  MONITOR_STATUS_ENUM,
  PAGINATION_LIMITS,
} from '../config/constants.js';
import { validateAndNormalizeUrl } from '../security/urlValidator.js';
import { resolveAndValidateHost } from '../security/safeHttpClient.js';
import { validationError } from '../utils/errors.js';
import { assertNoOperatorKeys, formatZodErrors } from '../utils/validation.js';

const methodSchema = z
  .string()
  .trim()
  .transform((v) => v.toUpperCase())
  .refine((v) => MONITOR_METHODS_ENUM.includes(v), {
    message: `method must be one of ${MONITOR_METHODS_ENUM.join(', ')}`,
  })
  .refine((v) => ENABLED_EXECUTION_METHODS.includes(v), {
    message: `Only ${ENABLED_EXECUTION_METHODS.join(' and ')} methods are enabled in MVP`,
  });

function typedError(message) {
  return {
    error: (issue) => (issue.input === undefined ? 'Required' : message),
  };
}

const baseMutableFields = {
  name: z
    .string()
    .trim()
    .min(MONITOR_LIMITS.NAME_MIN, 'Monitor name is required')
    .max(MONITOR_LIMITS.NAME_MAX, `Monitor name must not exceed ${MONITOR_LIMITS.NAME_MAX} characters`),
  url: z
    .string()
    .min(1, 'Monitor URL is required')
    .max(MONITOR_LIMITS.URL_MAX, `URL must not exceed ${MONITOR_LIMITS.URL_MAX} characters`),
  method: methodSchema,
  interval: z
    .number(typedError('interval must be an integer'))
    .int('interval must be an integer')
    .min(MONITOR_LIMITS.INTERVAL_MIN, `interval must be at least ${MONITOR_LIMITS.INTERVAL_MIN} seconds`)
    .max(MONITOR_LIMITS.INTERVAL_MAX, `interval must not exceed ${MONITOR_LIMITS.INTERVAL_MAX} seconds`),
  timeout: z
    .number(typedError('timeout must be an integer'))
    .int('timeout must be an integer')
    .min(MONITOR_LIMITS.TIMEOUT_MIN, `timeout must be at least ${MONITOR_LIMITS.TIMEOUT_MIN} ms`)
    .max(MONITOR_LIMITS.TIMEOUT_MAX, `timeout must not exceed ${MONITOR_LIMITS.TIMEOUT_MAX} ms`),
  expectedStatus: z
    .number(typedError('expectedStatus must be an integer'))
    .int('expectedStatus must be an integer')
    .min(MONITOR_LIMITS.STATUS_MIN, `expectedStatus must be between ${MONITOR_LIMITS.STATUS_MIN} and ${MONITOR_LIMITS.STATUS_MAX}`)
    .max(MONITOR_LIMITS.STATUS_MAX, `expectedStatus must be between ${MONITOR_LIMITS.STATUS_MIN} and ${MONITOR_LIMITS.STATUS_MAX}`),
  isActive: z.boolean(typedError('isActive must be a boolean')),
};

export const createMonitorBodySchema = z
  .object({
    name: baseMutableFields.name,
    url: baseMutableFields.url,
    method: baseMutableFields.method.optional().default(MONITOR_DEFAULTS.method),
    interval: baseMutableFields.interval.optional().default(MONITOR_DEFAULTS.interval),
    timeout: baseMutableFields.timeout.optional().default(MONITOR_DEFAULTS.timeout),
    expectedStatus: baseMutableFields.expectedStatus
      .optional()
      .default(MONITOR_DEFAULTS.expectedStatus),
    isActive: baseMutableFields.isActive.optional().default(MONITOR_DEFAULTS.isActive),
  })
  .strict()
  .superRefine((data, ctx) => {
    if (data.timeout >= data.interval * 1000) {
      ctx.addIssue({
        code: 'custom',
        path: ['timeout'],
        message: 'timeout (ms) must be strictly less than interval * 1000',
      });
    }
  });

export const updateMonitorBodySchema = z
  .object(baseMutableFields)
  .strict()
  .superRefine((data, ctx) => {
    if (data.timeout >= data.interval * 1000) {
      ctx.addIssue({
        code: 'custom',
        path: ['timeout'],
        message: 'timeout (ms) must be strictly less than interval * 1000',
      });
    }
  });

export const patchActiveBodySchema = z
  .object({
    isActive: z.boolean(typedError('isActive must be a boolean')),
  })
  .strict();

export const listMonitorsQuerySchema = z
  .object({
    isActive: z
      .enum(['true', 'false'])
      .transform((v) => v === 'true')
      .optional(),
    currentStatus: z.enum(MONITOR_STATUS_ENUM).optional(),
    limit: z.coerce
      .number()
      .int()
      .min(1)
      .max(PAGINATION_LIMITS.MONITORS_MAX)
      .optional()
      .default(PAGINATION_LIMITS.MONITORS_DEFAULT),
    cursor: z.string().min(1).max(256).optional(),
  })
  .strict();

export function parseIfMatchVersion(headerValue) {
  if (typeof headerValue !== 'string' || headerValue.trim().length === 0) {
    throw validationError('If-Match header is required', [
      { field: 'If-Match', message: 'If-Match header containing configVersion is required' },
    ]);
  }
  const cleaned = headerValue.trim().replace(/^W\//, '').replace(/^"(.*)"$/, '$1');
  if (!/^[1-9]\d*$/.test(cleaned)) {
    throw validationError('Invalid If-Match header', [
      { field: 'If-Match', message: 'If-Match must be a positive integer configVersion' },
    ]);
  }
  return Number(cleaned);
}

/**
 * Validates and normalizes monitor create/update payloads, including URL normalization
 * and SSRF prevalidation (syntax, forbidden hostnames/IPs, and DNS pre-check when resolvable).
 */
export async function validateMonitorPayload(rawBody, { isUpdate = false, lookupFn = undefined } = {}) {
  assertNoOperatorKeys(rawBody);
  const schema = isUpdate ? updateMonitorBodySchema : createMonitorBodySchema;
  const parsed = schema.safeParse(rawBody);
  if (!parsed.success) {
    throw validationError('Validation failed', formatZodErrors(parsed.error));
  }

  const data = parsed.data;
  let urlInfo;
  try {
    urlInfo = validateAndNormalizeUrl(data.url);
  } catch (err) {
    const message =
      err.code === 'POLICY_REJECTED'
        ? 'Target address is not allowed'
        : err.message || 'Invalid URL';
    throw validationError('Validation failed', [{ field: 'url', message }]);
  }

  // Creation/update DNS prevalidation: if host resolves to any forbidden IP, reject immediately.
  // Transient/offline DNS errors do not block creation so execution-time dns_failure handles them.
  try {
    await resolveAndValidateHost(urlInfo.hostname, {
      timeoutMs: 1500,
      lookupFn,
    });
  } catch (err) {
    if (err.code === 'POLICY_REJECTED') {
      throw validationError('Validation failed', [
        { field: 'url', message: 'Target address is not allowed' },
      ]);
    }
  }

  return {
    ...data,
    url: urlInfo.normalizedUrl,
  };
}
