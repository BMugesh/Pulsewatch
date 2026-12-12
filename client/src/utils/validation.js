export const CLIENT_MONITOR_DEFAULTS = {
  name: '',
  url: '',
  method: 'GET',
  interval: 60,
  timeout: 10000,
  expectedStatus: 200,
  isActive: true,
};

export const ENABLED_METHODS = ['GET', 'HEAD'];

export function validateMonitorFormValues(values) {
  const errors = {};

  const name = (values.name || '').trim();
  if (name.length < 1 || name.length > 120) {
    errors.name = 'Name must be between 1 and 120 characters.';
  }

  const url = (values.url || '').trim();
  if (!url) {
    errors.url = 'Endpoint URL is required.';
  } else if (url.length > 2048) {
    errors.url = 'URL must not exceed 2048 characters.';
  } else {
    try {
      const parsed = new URL(url);
      if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
        errors.url = 'URL must use http:// or https://.';
      } else if (parsed.username || parsed.password) {
        errors.url = 'URL must not include embedded credentials.';
      }
    } catch {
      errors.url = 'Enter a valid absolute URL (e.g. https://api.example.com/health).';
    }
  }

  if (!ENABLED_METHODS.includes(values.method)) {
    errors.method = 'Only GET and HEAD methods are enabled in MVP.';
  }

  const interval = Number(values.interval);
  if (!Number.isInteger(interval) || interval < 10 || interval > 86400) {
    errors.interval = 'Interval must be an integer between 10 and 86400 seconds.';
  }

  const timeout = Number(values.timeout);
  if (!Number.isInteger(timeout) || timeout < 100 || timeout > 300000) {
    errors.timeout = 'Timeout must be an integer between 100 and 300000 ms.';
  } else if (Number.isInteger(interval) && interval >= 10 && timeout >= interval * 1000) {
    errors.timeout = 'Timeout (ms) must be strictly less than interval * 1000.';
  }

  const expectedStatus = Number(values.expectedStatus);
  if (!Number.isInteger(expectedStatus) || expectedStatus < 100 || expectedStatus > 599) {
    errors.expectedStatus = 'Expected HTTP status must be an integer between 100 and 599.';
  }

  return errors;
}
