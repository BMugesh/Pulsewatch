import { AppError } from '../utils/errors.js';
import { logger } from '../utils/logger.js';

export function errorHandler(err, req, res, _next) {
  if (res.headersSent) {
    return;
  }

  // Handle malformed JSON body from express.json()
  if (err instanceof SyntaxError && err.status === 400 && 'body' in err) {
    res.status(400).json({
      error: 'Invalid JSON request body',
      details: [{ field: 'body', message: 'Malformed JSON payload' }],
    });
    return;
  }

  // Handle payload too large
  if (err.type === 'entity.too.large') {
    res.status(400).json({
      error: 'Request payload too large',
      details: [{ field: 'body', message: 'Payload size exceeds limit' }],
    });
    return;
  }

  if (err instanceof AppError) {
    if (err.headers) {
      for (const [key, val] of Object.entries(err.headers)) {
        res.setHeader(key, val);
      }
    }
    const payload = { error: err.message };
    if (Array.isArray(err.details) && err.details.length > 0) {
      payload.details = err.details;
    }
    res.status(err.statusCode).json(payload);
    return;
  }

  // Mongo duplicate key fallback
  if (err && err.code === 11000) {
    res.status(409).json({ error: 'Resource already exists' });
    return;
  }

  // Mongoose validation error fallback
  if (err && err.name === 'ValidationError') {
    const details = Object.values(err.errors || {}).map((e) => ({
      field: e.path || 'body',
      message: e.message || 'Invalid value',
    }));
    res.status(400).json({
      error: 'Validation failed',
      details: details.length > 0 ? details : [{ field: 'body', message: 'Invalid document' }],
    });
    return;
  }

  // Mongo / Mongoose availability errors -> 503 Service Unavailable
  const errName = err?.name || '';
  const errMsg = String(err?.message || '');
  if (
    errName === 'MongoNetworkError' ||
    errName === 'MongoNetworkTimeoutError' ||
    errName === 'MongoServerSelectionError' ||
    errName === 'MongoNotConnectedError' ||
    errName === 'MongoWaitQueueTimeoutError' ||
    errName === 'MongooseServerSelectionError' ||
    (errName === 'MongooseError' && /buffering timed out|client must be connected/i.test(errMsg))
  ) {
    logger.warn('http.db_unavailable', {
      requestId: req.requestId,
      method: req.method,
      path: req.originalUrl?.split('?')[0],
      error: err,
    });
    res.status(503).json({ error: 'Database temporarily unavailable' });
    return;
  }

  logger.error('http.unhandled_error', {
    requestId: req.requestId,
    method: req.method,
    path: req.originalUrl?.split('?')[0],
    error: err,
  });

  res.status(500).json({ error: 'Internal server error' });
}
