const REDACTED_KEYS = new Set([
  'password',
  'passwordhash',
  'currentpassword',
  'newpassword',
  'secret',
  'sessionsecret',
  'token',
  'sessionid',
  'cookie',
  'set-cookie',
  'authorization',
  'x-api-key',
  'mongodb_uri',
  'uri',
  'body',
  'reqbody',
  'requestbody',
]);

function redactConnectionSecrets(text) {
  return String(text)
    .replace(
      /(mongodb(?:\+srv)?:\/\/)([^:@\s]+):([^@\s]+)@/gi,
      '$1[REDACTED]:[REDACTED]@'
    )
    .replace(/\b(Bearer\s+)[A-Za-z0-9\-._~+/]+=*/gi, '$1[REDACTED]')
    .replace(/(pw_session=)([^;\s]+)/gi, '$1[REDACTED]');
}

function sanitizeErrorStack(stack) {
  if (!stack) return undefined;
  const redacted = redactConnectionSecrets(stack);
  return redacted.length > 2000 ? `${redacted.slice(0, 1997)}...` : redacted;
}

function sanitizeLogValue(value, depth = 0) {
  if (value === null || value === undefined) return value;
  if (depth > 4) return '[truncated]';

  if (value instanceof Error) {
    const out = {
      name: value.name,
      message: redactConnectionSecrets(value.message || ''),
    };
    if (value.code !== undefined && value.code !== null) {
      out.code = value.code;
    }
    const stack = sanitizeErrorStack(value.stack);
    if (stack) {
      out.stack = stack;
    }
    return out;
  }

  if (Array.isArray(value)) {
    return value.slice(0, 25).map((item) => sanitizeLogValue(item, depth + 1));
  }

  if (typeof value === 'object') {
    const out = {};
    for (const [k, v] of Object.entries(value)) {
      if (REDACTED_KEYS.has(k.toLowerCase())) {
        out[k] = '[REDACTED]';
      } else {
        out[k] = sanitizeLogValue(v, depth + 1);
      }
    }
    return out;
  }

  if (typeof value === 'string') {
    const redacted = redactConnectionSecrets(value);
    return redacted.length > 500 ? `${redacted.slice(0, 497)}...` : redacted;
  }

  return value;
}

function writeLog(level, event, meta = {}) {
  if (process.env.NODE_ENV === 'test' && process.env.LOG_IN_TESTS !== 'true') {
    return;
  }
  const record = {
    ts: new Date().toISOString(),
    level,
    event,
    ...sanitizeLogValue(meta),
  };
  const line = JSON.stringify(record);
  if (level === 'error') {
    console.error(line);
  } else if (level === 'warn') {
    console.warn(line);
  } else {
    console.log(line);
  }
}

export const logger = {
  info: (event, meta) => writeLog('info', event, meta),
  warn: (event, meta) => writeLog('warn', event, meta),
  error: (event, meta) => writeLog('error', event, meta),
  debug: (event, meta) => {
    if (process.env.LOG_LEVEL === 'debug') {
      writeLog('debug', event, meta);
    }
  },
};
