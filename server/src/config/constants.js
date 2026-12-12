export const MONITOR_METHODS_ENUM = ['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE'];

// D5 MVP gate: only non-mutating probes enabled in execution and API acceptance
export const ENABLED_EXECUTION_METHODS = ['GET', 'HEAD'];

export const MONITOR_STATUS_ENUM = ['unknown', 'up', 'down'];

export const PINGLOG_STATUS_ENUM = ['success', 'failure'];

export const PINGLOG_ERROR_TYPES = [
  'timeout',
  'dns_failure',
  'connection_error',
  'tls_error',
  'status_mismatch',
  'invalid_response',
  'policy_rejected',
  'other',
];

export const MONITOR_DEFAULTS = {
  method: 'GET',
  interval: 60,
  timeout: 10000,
  expectedStatus: 200,
  isActive: true,
};

export const MONITOR_LIMITS = {
  NAME_MIN: 1,
  NAME_MAX: 120,
  URL_MAX: 2048,
  INTERVAL_MIN: 10,
  INTERVAL_MAX: 86400,
  TIMEOUT_MIN: 100,
  TIMEOUT_MAX: 300000,
  STATUS_MIN: 100,
  STATUS_MAX: 599,
  ERROR_MESSAGE_MAX: 500,
};

export const ENGINE_POLICY = {
  CONSECUTIVE_FAILURE_THRESHOLD: 3,
  RECOVERY_SUCCESS_THRESHOLD: 1,
  MAX_REDIRECTS: 5,
  MAX_RESPONSE_BYTES: 1024 * 1024, // 1 MiB
  INITIAL_JITTER_MAX_MS: 60000,
  DNS_TIMEOUT_MS: 5000,
  PERSISTENCE_RETRY_ATTEMPTS: 3,
  PERSISTENCE_RETRY_BASE_MS: 100,
  PERSISTENCE_RETRY_MAX_MS: 2000,
};

export const RETENTION_POLICY = {
  PINGLOG_TTL_SECONDS: 3024000, // 35 days
  MAX_ANALYTICS_WINDOW_DAYS: 30,
};

export const PAGINATION_LIMITS = {
  MONITORS_DEFAULT: 50,
  MONITORS_MAX: 100,
  LOGS_DEFAULT: 50,
  LOGS_MAX: 200,
  ACTIVITY_DEFAULT: 25,
  ACTIVITY_MAX: 200,
  INCIDENTS_DEFAULT: 50,
  INCIDENTS_MAX: 200,
};

export const AUTH_POLICY = {
  BCRYPT_ROUNDS: 12,
  LOCKOUT_THRESHOLD: 5,
  LOCKOUT_DURATION_MS: 15 * 60 * 1000,
  PASSWORD_MIN_LENGTH: 10,
  PASSWORD_MAX_LENGTH: 128,
};
