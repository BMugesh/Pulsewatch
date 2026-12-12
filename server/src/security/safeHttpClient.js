import dns from 'node:dns';
import http from 'node:http';
import https from 'node:https';
import net from 'node:net';
import { ENGINE_POLICY } from '../config/constants.js';
import { validateResolvedAddresses } from './ipPolicy.js';
import { validateAndNormalizeUrl } from './urlValidator.js';

const REDIRECT_STATUS_CODES = new Set([301, 302, 303, 307, 308]);

/**
 * Resolves a hostname with an explicit timeout and validates ALL returned A/AAAA records
 * against the SSRF IP policy before allowing any socket connection.
 */
export async function resolveAndValidateHost(hostname, { timeoutMs, signal, lookupFn = dns.lookup } = {}) {
  if (net.isIP(hostname) !== 0) {
    const verdict = validateResolvedAddresses([{ address: hostname, family: net.isIP(hostname) }]);
    if (!verdict.allowed) {
      const err = new Error('Target address is not allowed');
      err.code = 'POLICY_REJECTED';
      throw err;
    }
    return verdict.addresses;
  }

  const effectiveTimeout = Math.min(timeoutMs || ENGINE_POLICY.DNS_TIMEOUT_MS, ENGINE_POLICY.DNS_TIMEOUT_MS);

  const records = await new Promise((resolve, reject) => {
    if (signal?.aborted) {
      const abortErr = new Error('Aborted');
      abortErr.code = signal.reason?.code || 'ABORTED';
      reject(abortErr);
      return;
    }

    let settled = false;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      const err = new Error('DNS resolution timed out');
      err.code = 'DNS_TIMEOUT';
      reject(err);
    }, effectiveTimeout);

    const onAbort = () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      const err = new Error('Aborted');
      err.code = signal?.reason?.code || 'ABORTED';
      reject(err);
    };

    signal?.addEventListener('abort', onAbort, { once: true });

    try {
      lookupFn(hostname, { all: true, verbatim: true }, (err, addresses) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        signal?.removeEventListener('abort', onAbort);
        if (err) {
          reject(err);
          return;
        }
        resolve(addresses);
      });
    } catch (syncErr) {
      if (!settled) {
        settled = true;
        clearTimeout(timer);
        signal?.removeEventListener('abort', onAbort);
        reject(syncErr);
      }
    }
  });

  const verdict = validateResolvedAddresses(records);
  if (!verdict.allowed) {
    const err = new Error('Target address is not allowed');
    err.code = 'POLICY_REJECTED';
    throw err;
  }

  return verdict.addresses;
}

/**
 * Executes a single HTTP/HTTPS hop pinned to pre-validated IP addresses,
 * preserving SNI and Host header, ignoring ambient proxy env vars, and
 * discarding response body up to MAX_RESPONSE_BYTES.
 */
function executePinnedHop({
  urlObj,
  method,
  pinnedAddresses,
  remainingMs,
  signal,
  transportOverride = null,
}) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      const err = new Error('Aborted');
      err.code = signal.reason?.code || 'ABORTED';
      reject(err);
      return;
    }

    const isHttps = urlObj.protocol === 'https:';
    const transport = transportOverride || (isHttps ? https : http);
    const port = urlObj.port ? Number(urlObj.port) : isHttps ? 443 : 80;
    const hostname = urlObj.hostname.startsWith('[') && urlObj.hostname.endsWith(']')
      ? urlObj.hostname.slice(1, -1)
      : urlObj.hostname;

    let settled = false;
    let headersReceivedStatusCode = null;
    let req = null;

    const cleanupAndReject = (err) => {
      if (settled) return;
      settled = true;
      signal?.removeEventListener('abort', onAbort);
      if (headersReceivedStatusCode !== null && err.statusCode === undefined) {
        err.statusCode = headersReceivedStatusCode;
      }
      reject(err);
    };

    const onAbort = () => {
      const err = new Error(signal?.reason?.message || 'Request deadline exceeded');
      err.code = signal?.reason?.code || 'DEADLINE_EXCEEDED';
      if (headersReceivedStatusCode !== null) {
        err.statusCode = headersReceivedStatusCode;
      }
      req?.destroy(err);
      cleanupAndReject(err);
    };

    signal?.addEventListener('abort', onAbort, { once: true });

    // Custom lookup returns ONLY the pre-validated pinned addresses, preventing DNS rebinding.
    const pinnedLookup = (_host, options, callback) => {
      if (typeof options === 'function') {
        callback = options;
        options = {};
      }
      if (options?.all) {
        callback(null, pinnedAddresses);
        return;
      }
      const chosen = pinnedAddresses[0];
      callback(null, chosen.address, chosen.family);
    };

    const requestOptions = {
      protocol: urlObj.protocol,
      hostname,
      port,
      path: `${urlObj.pathname}${urlObj.search}`,
      method,
      agent: false, // Never reuse sockets across checks; never read ambient proxy env vars
      lookup: pinnedLookup,
      timeout: Math.max(1, remainingMs),
      headers: {
        'User-Agent': 'PulseWatch-Monitor/1.0',
        Accept: '*/*',
        'Accept-Encoding': 'identity',
        Connection: 'close',
      },
    };

    if (isHttps) {
      requestOptions.servername = net.isIP(hostname) === 0 ? hostname : undefined;
      requestOptions.rejectUnauthorized = true;
      requestOptions.ALPNProtocols = ['http/1.1'];
    }

    req = transport.request(requestOptions, (res) => {
      headersReceivedStatusCode = res.statusCode ?? null;

      // For redirects, destroy/close immediately without draining an unbounded body
      if (REDIRECT_STATUS_CODES.has(res.statusCode) && res.headers.location) {
        const rawLocation = Array.isArray(res.headers.location)
          ? res.headers.location[0]
          : res.headers.location;
        res.on?.('error', () => {});
        if (typeof res.destroy === 'function') {
          res.destroy();
        } else {
          res.resume?.();
        }
        if (!settled) {
          settled = true;
          signal?.removeEventListener('abort', onAbort);
          resolve({
            statusCode: res.statusCode,
            location: String(rawLocation).trim(),
            isRedirect: true,
          });
        }
        return;
      }

      let bytesRead = 0;
      res.on('data', (chunk) => {
        bytesRead += chunk.length;
        if (bytesRead > ENGINE_POLICY.MAX_RESPONSE_BYTES) {
          const capErr = new Error('Response body exceeded maximum allowed size');
          capErr.code = 'RESPONSE_TOO_LARGE';
          capErr.statusCode = headersReceivedStatusCode;
          req.destroy(capErr);
          res.destroy();
          cleanupAndReject(capErr);
        }
      });

      res.on('end', () => {
        if (settled) return;
        settled = true;
        signal?.removeEventListener('abort', onAbort);
        resolve({
          statusCode: res.statusCode,
          location: null,
          isRedirect: false,
        });
      });

      res.on('aborted', () => {
        const abortErr = new Error('Response stream aborted');
        abortErr.code = 'INVALID_RESPONSE';
        abortErr.statusCode = headersReceivedStatusCode;
        cleanupAndReject(abortErr);
      });

      res.on('error', (resErr) => {
        resErr.statusCode = headersReceivedStatusCode;
        cleanupAndReject(resErr);
      });
    });

    req.on('timeout', () => {
      const timeoutErr = new Error('Request timed out');
      timeoutErr.code = 'DEADLINE_EXCEEDED';
      timeoutErr.statusCode = headersReceivedStatusCode;
      req.destroy(timeoutErr);
      cleanupAndReject(timeoutErr);
    });

    req.on('error', (err) => {
      cleanupAndReject(err);
    });

    req.end();
  });
}

function classifyError(err, hasAbortedForAdmin) {
  if (hasAbortedForAdmin) {
    return { aborted: true };
  }

  const code = err?.code || '';
  const msg = String(err?.message || '');
  const statusCode = typeof err?.statusCode === 'number' ? err.statusCode : null;

  if (code === 'POLICY_REJECTED') {
    return {
      status: 'failure',
      statusCode: null,
      errorType: 'policy_rejected',
      errorMessage: 'Target address is not allowed',
    };
  }

  if (code === 'INVALID_URL' || code === 'REDIRECT_LIMIT' || code === 'RESPONSE_TOO_LARGE' || code === 'INVALID_RESPONSE' || code === 'HPE_INVALID_CONSTANT' || code.startsWith('HPE_')) {
    return {
      status: 'failure',
      statusCode,
      errorType: 'invalid_response',
      errorMessage: sanitizeErrorMessage(msg || 'Invalid HTTP response'),
    };
  }

  if (code === 'DEADLINE_EXCEEDED' || code === 'DNS_TIMEOUT' || code === 'ETIMEDOUT' || code === 'UND_ERR_HEADERS_TIMEOUT') {
    return {
      status: 'failure',
      statusCode,
      errorType: 'timeout',
      errorMessage: 'Request deadline exceeded',
    };
  }

  if (code === 'ENOTFOUND' || code === 'EAI_AGAIN' || code === 'ENODATA' || code === 'ESERVFAIL') {
    return {
      status: 'failure',
      statusCode: null,
      errorType: 'dns_failure',
      errorMessage: 'DNS resolution failed',
    };
  }

  if (
    code.startsWith('ERR_TLS_') ||
    code.includes('CERT') ||
    code === 'UNABLE_TO_VERIFY_LEAF_SIGNATURE' ||
    code === 'DEPTH_ZERO_SELF_SIGNED_CERT' ||
    code === 'SELF_SIGNED_CERT_IN_CHAIN' ||
    code === 'ERR_SSL_WRONG_VERSION_NUMBER' ||
    msg.toLowerCase().includes('certificate') ||
    msg.toLowerCase().includes('tls')
  ) {
    return {
      status: 'failure',
      statusCode: null,
      errorType: 'tls_error',
      errorMessage: sanitizeErrorMessage(msg || 'TLS verification failed'),
    };
  }

  if (
    code === 'ECONNREFUSED' ||
    code === 'ECONNRESET' ||
    code === 'EHOSTUNREACH' ||
    code === 'ENETUNREACH' ||
    code === 'EPIPE' ||
    code === 'EAI_FAIL'
  ) {
    return {
      status: 'failure',
      statusCode: null,
      errorType: 'connection_error',
      errorMessage: sanitizeErrorMessage(msg || 'Connection failed'),
    };
  }

  return {
    status: 'failure',
    statusCode,
    errorType: 'other',
    errorMessage: sanitizeErrorMessage(msg || 'Request failed'),
  };
}

export function sanitizeErrorMessage(message) {
  if (!message) return null;
  // Strip accidental IPv4/IPv6 literals, control whitespace, and cap length
  const cleaned = String(message)
    .replace(/[\r\n\t]+/g, ' ')
    .replace(/\[([0-9a-fA-F:.]+)\](:\d+)?/g, (full, host, port = '') =>
      net.isIP(host) !== 0 ? `[redacted-ip]${port}` : full
    )
    .replace(/(^|[\s(])([0-9a-fA-F:.]{2,})(:\d+)?(?=[\s),;]|$)/g, (full, prefix, candidate, port = '') => {
      if (net.isIP(candidate) !== 0) {
        return `${prefix}[redacted-ip]${port}`;
      }
      if (!port && candidate.includes(':')) {
        const lastColon = candidate.lastIndexOf(':');
        const maybeIp = candidate.slice(0, lastColon);
        const maybePort = candidate.slice(lastColon);
        if (/^:\d+$/.test(maybePort) && net.isIP(maybeIp) !== 0) {
          return `${prefix}[redacted-ip]${maybePort}`;
        }
      }
      return full;
    })
    .trim();
  return cleaned.length > 500 ? `${cleaned.slice(0, 497)}...` : cleaned;
}

/**
 * Executes a full SSRF-safe HTTP/HTTPS health check with overall deadline,
 * hop-by-hop redirect validation, IP pinning, and normative outcome classification.
 */
export async function executeSafeHealthCheck(
  monitorConfig,
  {
    adminAbortSignal = null,
    lookupFn = dns.lookup,
    transportOverride = null,
  } = {}
) {
  const startNs = process.hrtime.bigint();
  const timeoutMs = monitorConfig.timeout;
  const deadlineController = new AbortController();
  let abortedForAdmin = false;

  const deadlineTimer = setTimeout(() => {
    const err = new Error('Request deadline exceeded');
    err.code = 'DEADLINE_EXCEEDED';
    deadlineController.abort(err);
  }, timeoutMs);

  const onAdminAbort = () => {
    abortedForAdmin = true;
    const err = new Error('Aborted by administrative change or shutdown');
    err.code = 'ADMIN_ABORTED';
    deadlineController.abort(err);
  };

  if (adminAbortSignal) {
    if (adminAbortSignal.aborted) {
      clearTimeout(deadlineTimer);
      return { aborted: true };
    }
    adminAbortSignal.addEventListener('abort', onAdminAbort, { once: true });
  }

  const deadlineEpochMs = Date.now() + timeoutMs;
  let redirectCount = 0;
  let currentUrl = monitorConfig.url;
  let finalHost = null;

  try {
    for (let hop = 0; hop <= ENGINE_POLICY.MAX_REDIRECTS; hop += 1) {
      const remainingMs = deadlineEpochMs - Date.now();
      if (remainingMs <= 0) {
        const err = new Error('Request deadline exceeded');
        err.code = 'DEADLINE_EXCEEDED';
        throw err;
      }

      let validated;
      try {
        validated = validateAndNormalizeUrl(currentUrl, { isRedirect: hop > 0 });
      } catch (valErr) {
        if (hop > 0 && valErr?.code === 'INVALID_URL') {
          const policyErr = new Error('Target address is not allowed');
          policyErr.code = 'POLICY_REJECTED';
          throw policyErr;
        }
        throw valErr;
      }
      const urlObj = new URL(validated.normalizedUrl);
      finalHost = validated.hostname;

      const pinnedAddresses = await resolveAndValidateHost(validated.hostname, {
        timeoutMs: remainingMs,
        signal: deadlineController.signal,
        lookupFn,
      });

      const remainingAfterDns = deadlineEpochMs - Date.now();
      if (remainingAfterDns <= 0) {
        const err = new Error('Request deadline exceeded');
        err.code = 'DEADLINE_EXCEEDED';
        throw err;
      }

      const hopResult = await executePinnedHop({
        urlObj,
        method: monitorConfig.method,
        pinnedAddresses,
        remainingMs: remainingAfterDns,
        signal: deadlineController.signal,
        transportOverride,
      });

      if (hopResult.isRedirect) {
        if (hop >= ENGINE_POLICY.MAX_REDIRECTS) {
          const redirectErr = new Error('Maximum redirect limit exceeded');
          redirectErr.code = 'REDIRECT_LIMIT';
          redirectErr.statusCode = hopResult.statusCode;
          throw redirectErr;
        }
        let nextResolvedUrl;
        try {
          nextResolvedUrl = new URL(hopResult.location, validated.normalizedUrl).toString();
        } catch {
          const badRedirect = new Error('Invalid redirect Location header');
          badRedirect.code = 'INVALID_RESPONSE';
          badRedirect.statusCode = hopResult.statusCode;
          throw badRedirect;
        }
        currentUrl = nextResolvedUrl;
        redirectCount += 1;
        continue;
      }

      const responseTime = Math.max(
        0,
        Math.round(Number(process.hrtime.bigint() - startNs) / 1_000_000)
      );

      const matched = hopResult.statusCode === monitorConfig.expectedStatus;
      return {
        aborted: false,
        status: matched ? 'success' : 'failure',
        statusCode: hopResult.statusCode,
        responseTime,
        errorType: matched ? null : 'status_mismatch',
        errorMessage: matched
          ? null
          : `Expected status ${monitorConfig.expectedStatus}, got ${hopResult.statusCode}`,
        checkedAt: new Date(),
        metadata: {
          finalHost,
          redirectCount,
        },
      };
    }

    const loopErr = new Error('Redirect loop detected');
    loopErr.code = 'REDIRECT_LIMIT';
    throw loopErr;
  } catch (err) {
    if (abortedForAdmin || adminAbortSignal?.aborted) {
      return { aborted: true };
    }
    const responseTime = Math.max(
      0,
      Math.round(Number(process.hrtime.bigint() - startNs) / 1_000_000)
    );
    const classified = classifyError(err, abortedForAdmin);
    return {
      aborted: false,
      status: classified.status,
      statusCode: classified.statusCode,
      responseTime,
      errorType: classified.errorType,
      errorMessage: classified.errorMessage,
      checkedAt: new Date(),
      metadata: finalHost ? { finalHost, redirectCount } : null,
    };
  } finally {
    clearTimeout(deadlineTimer);
    adminAbortSignal?.removeEventListener('abort', onAdminAbort);
  }
}
