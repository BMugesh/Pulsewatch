import { env } from '../config/env.js';

export class ApiError extends Error {
  constructor({ status, message, details = [], retryAfter = null, isAborted = false }) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.details = details;
    this.retryAfter = retryAfter;
    this.isAborted = isAborted;
  }
}

const MUTATING_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

export async function apiRequest(
  path,
  { method = 'GET', body = undefined, headers = {}, signal = undefined, timeoutMs = 15000 } = {}
) {
  const url = `${env.apiBaseUrl}${path}`;
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), timeoutMs);

  const onExternalAbort = () => controller.abort();
  if (signal) {
    if (signal.aborted) {
      clearTimeout(timeoutId);
      throw new ApiError({ status: 0, message: 'Request aborted', isAborted: true });
    }
    signal.addEventListener('abort', onExternalAbort, { once: true });
  }

  const finalHeaders = {
    Accept: 'application/json',
    ...headers,
  };

  if (MUTATING_METHODS.has(method)) {
    finalHeaders['X-Requested-With'] = 'PulseWatch';
  }
  if (body !== undefined) {
    finalHeaders['Content-Type'] = 'application/json';
  }

  try {
    const response = await fetch(url, {
      method,
      credentials: 'include',
      headers: finalHeaders,
      body: body !== undefined ? JSON.stringify(body) : undefined,
      signal: controller.signal,
    });

    if (response.status === 204) {
      return null;
    }

    let data = null;
    const contentType = response.headers.get('content-type') || '';
    if (contentType.includes('application/json')) {
      data = await response.json().catch(() => null);
    }

    if (!response.ok) {
      const retryAfterRaw = response.headers.get('retry-after');
      const retryAfter = retryAfterRaw ? Number(retryAfterRaw) : null;
      throw new ApiError({
        status: response.status,
        message: data?.error || `Request failed with status ${response.status}`,
        details: Array.isArray(data?.details) ? data.details : [],
        retryAfter: Number.isFinite(retryAfter) ? retryAfter : null,
      });
    }

    return data;
  } catch (err) {
    if (err instanceof ApiError) {
      throw err;
    }
    if (err?.name === 'AbortError') {
      if (signal?.aborted) {
        throw new ApiError({ status: 0, message: 'Request aborted', isAborted: true });
      }
      throw new ApiError({ status: 0, message: 'Request timed out' });
    }
    throw new ApiError({
      status: 0,
      message: 'Unable to reach PulseWatch API',
    });
  } finally {
    clearTimeout(timeoutId);
    signal?.removeEventListener('abort', onExternalAbort);
  }
}
