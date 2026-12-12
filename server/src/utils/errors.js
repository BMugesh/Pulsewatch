export class AppError extends Error {
  constructor(statusCode, message, details = undefined, headers = undefined) {
    super(message);
    this.name = 'AppError';
    this.statusCode = statusCode;
    this.details = details;
    this.headers = headers;
  }
}

export function validationError(message = 'Validation failed', details = []) {
  return new AppError(400, message, details);
}

export function unauthorizedError(message = 'Authentication required') {
  return new AppError(401, message);
}

export function notFoundError(message = 'Resource not found') {
  return new AppError(404, message);
}

export function conflictError(message = 'Resource already exists') {
  return new AppError(409, message);
}

export function preconditionFailedError(message = 'Version mismatch; refresh and retry') {
  return new AppError(412, message);
}

export function lockedError(message = 'Account temporarily locked due to failed login attempts', retryAfterSeconds = 900) {
  return new AppError(423, message, undefined, {
    'Retry-After': String(Math.max(1, Math.ceil(retryAfterSeconds))),
  });
}

export function rateLimitError(message = 'Too many requests', retryAfterSeconds = 60) {
  return new AppError(429, message, undefined, {
    'Retry-After': String(Math.max(1, Math.ceil(retryAfterSeconds))),
  });
}

export function serviceUnavailableError(message = 'Service temporarily unavailable') {
  return new AppError(503, message);
}
