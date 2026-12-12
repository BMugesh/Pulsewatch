import http from 'node:http';
import { EventEmitter } from 'node:events';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { classifyIpAddress, validateResolvedAddresses } from '../src/security/ipPolicy.js';
import { validateAndNormalizeUrl } from '../src/security/urlValidator.js';
import { executeSafeHealthCheck, sanitizeErrorMessage } from '../src/security/safeHttpClient.js';

describe('Phase 4: SSRF IP policy, URL parser differential defense, and HTTP check classification', () => {
  let forbiddenServer;
  let forbiddenPort;
  let forbiddenConnectionCount = 0;

  beforeAll(async () => {
    forbiddenServer = http.createServer((_req, res) => {
      res.writeHead(200);
      res.end('internal-secret');
    });
    forbiddenServer.on('connection', () => {
      forbiddenConnectionCount += 1;
    });
    await new Promise((resolve) => {
      forbiddenServer.listen(0, '127.0.0.1', () => {
        forbiddenPort = forbiddenServer.address().port;
        resolve();
      });
    });
  });

  afterAll(async () => {
    await new Promise((resolve) => forbiddenServer.close(resolve));
  });

  it('blocks all private, loopback, link-local, metadata, CGNAT, and translation IP ranges', () => {
    const blockedIps = [
      '0.0.0.0',
      '10.0.0.1',
      '100.64.0.1',
      '127.0.0.1',
      '127.255.255.254',
      '169.254.169.254',
      '172.16.0.1',
      '172.31.255.254',
      '192.0.0.1',
      '192.0.2.1',
      '192.88.99.1',
      '192.168.1.1',
      '198.18.0.1',
      '198.51.100.1',
      '203.0.113.1',
      '224.0.0.1',
      '240.0.0.1',
      '255.255.255.255',
      '::',
      '::1',
      '::ffff:127.0.0.1',
      '::ffff:169.254.169.254',
      '::ffff:10.0.0.5',
      '::ffff:0:127.0.0.1',
      '::ffff:0:169.254.169.254',
      '64:ff9b::1.2.3.4',
      '100::1',
      '2001::1',
      '2001:db8::1',
      '2002:7f00:0001::1',
      'fc00::1',
      'fd00:ec2::254',
      'fe80::1',
      'ff02::1',
      'fe80::1%eth0',
    ];

    for (const ip of blockedIps) {
      expect(classifyIpAddress(ip).allowed, `Expected ${ip} to be blocked`).toBe(false);
    }

    const publicIps = ['93.184.216.34', '1.1.1.1', '8.8.8.8', '2606:4700:4700::1111'];
    for (const ip of publicIps) {
      expect(classifyIpAddress(ip).allowed, `Expected ${ip} to be allowed`).toBe(true);
    }
  });

  it('rejects mixed public and private DNS records', () => {
    const verdict = validateResolvedAddresses([
      { address: '93.184.216.34', family: 4 },
      { address: '10.0.0.5', family: 4 },
    ]);
    expect(verdict.allowed).toBe(false);
  });

  it('blocks parser differentials, embedded creds, non-canonical IPv4, trailing dots, and bad schemes', () => {
    const badUrls = [
      'ftp://example.com/file',
      'file:///etc/passwd',
      'http://user:pass@example.com/health',
      'http://localhost:8080/health',
      'http://api.localhost/health',
      'http://metadata.google.internal/computeMetadata/v1/',
      'http://2130706433/health',
      'http://0x7f000001/health',
      'http://0177.0.0.1/health',
      'http://127.1/health',
      'http://[::1]/health',
      'http://[::1%25eth0]/health',
      'http://example.com./health',
      'http://example.com/hello\\world',
      'http://example.com/has space',
      'http://example.com/\nheader',
    ];

    for (const url of badUrls) {
      expect(() => validateAndNormalizeUrl(url), `Expected ${url} to throw`).toThrow();
    }

    const normalized = validateAndNormalizeUrl('HTTPS://Example.COM:443/api/health?x=1#frag');
    expect(normalized.normalizedUrl).toBe('https://example.com/api/health?x=1');
  });

  it('never attempts a TCP connection to forbidden addresses via direct URL, DNS rebinding, or redirect', async () => {
    const beforeCount = forbiddenConnectionCount;

    // 1. Direct loopback URL
    const directRes = await executeSafeHealthCheck({
      url: `http://127.0.0.1:${forbiddenPort}/secret`,
      method: 'GET',
      timeout: 2000,
      expectedStatus: 200,
    });
    expect(directRes.status).toBe('failure');
    expect(directRes.errorType).toBe('policy_rejected');

    // 2. DNS rebinding simulation: hostname resolves to loopback
    const rebindLookup = (_host, _opts, cb) => {
      cb(null, [{ address: '127.0.0.1', family: 4 }]);
    };
    const rebindRes = await executeSafeHealthCheck(
      {
        url: `http://rebind.example.com:${forbiddenPort}/secret`,
        method: 'GET',
        timeout: 2000,
        expectedStatus: 200,
      },
      { lookupFn: rebindLookup }
    );
    expect(rebindRes.status).toBe('failure');
    expect(rebindRes.errorType).toBe('policy_rejected');

    // 3. Redirect to forbidden target
    const mockRedirectTransport = {
      request(_opts, onRes) {
        const req = new EventEmitter();
        req.end = () => {
          const res = new EventEmitter();
          res.statusCode = 302;
          res.headers = { location: `http://127.0.0.1:${forbiddenPort}/secret` };
          res.resume = () => {};
          onRes(res);
        };
        req.destroy = () => {};
        return req;
      },
    };
    const publicLookup = (_host, _opts, cb) =>
      cb(null, [{ address: '93.184.216.34', family: 4 }]);

    const redirectRes = await executeSafeHealthCheck(
      {
        url: 'http://public.example.com/start',
        method: 'GET',
        timeout: 2000,
        expectedStatus: 200,
      },
      { lookupFn: publicLookup, transportOverride: mockRedirectTransport }
    );
    expect(redirectRes.status).toBe('failure');
    expect(redirectRes.errorType).toBe('policy_rejected');

    // Zero connections observed on forbidden server
    expect(forbiddenConnectionCount).toBe(beforeCount);
  });

  it('classifies success, status_mismatch, timeout after headers, body-cap abort, DNS, and TLS errors', async () => {
    const { EventEmitter } = await import('node:events');
    const publicLookup = (_host, _opts, cb) =>
      cb(null, [{ address: '93.184.216.34', family: 4 }]);

    const makeTransport = (handler) => ({
      request(opts, onRes) {
        const req = new EventEmitter();
        req.destroy = (err) => {
          if (err) queueMicrotask(() => req.emit('error', err));
        };
        req.end = () => handler(opts, req, onRes);
        return req;
      },
    });

    // Exact match -> success
    const ok = await executeSafeHealthCheck(
      { url: 'http://example.com/ok', method: 'GET', timeout: 2000, expectedStatus: 200 },
      {
        lookupFn: publicLookup,
        transportOverride: makeTransport((_opts, _req, onRes) => {
          const res = new EventEmitter();
          res.statusCode = 200;
          res.headers = {};
          onRes(res);
          res.emit('data', Buffer.from('ok'));
          res.emit('end');
        }),
      }
    );
    expect(ok.status).toBe('success');
    expect(ok.statusCode).toBe(200);
    expect(ok.errorType).toBeNull();

    // Status mismatch
    const mismatch = await executeSafeHealthCheck(
      { url: 'http://example.com/503', method: 'GET', timeout: 2000, expectedStatus: 200 },
      {
        lookupFn: publicLookup,
        transportOverride: makeTransport((_opts, _req, onRes) => {
          const res = new EventEmitter();
          res.statusCode = 503;
          res.headers = {};
          onRes(res);
          res.emit('end');
        }),
      }
    );
    expect(mismatch.status).toBe('failure');
    expect(mismatch.statusCode).toBe(503);
    expect(mismatch.errorType).toBe('status_mismatch');

    // Timeout AFTER headers received -> statusCode recorded AND errorType timeout
    const timeoutAfterHeaders = await executeSafeHealthCheck(
      { url: 'http://example.com/slow', method: 'GET', timeout: 120, expectedStatus: 200 },
      {
        lookupFn: publicLookup,
        transportOverride: makeTransport((_opts, _req, onRes) => {
          const res = new EventEmitter();
          res.statusCode = 200;
          res.headers = {};
          res.destroy = () => {};
          onRes(res);
          // Never emit end; wait for overall deadline
        }),
      }
    );
    expect(timeoutAfterHeaders.status).toBe('failure');
    expect(timeoutAfterHeaders.statusCode).toBe(200);
    expect(timeoutAfterHeaders.errorType).toBe('timeout');

    // Body > 1 MiB -> invalid_response
    const oversized = await executeSafeHealthCheck(
      { url: 'http://example.com/huge', method: 'GET', timeout: 2000, expectedStatus: 200 },
      {
        lookupFn: publicLookup,
        transportOverride: makeTransport((_opts, _req, onRes) => {
          const res = new EventEmitter();
          res.statusCode = 200;
          res.headers = {};
          res.destroy = () => {};
          onRes(res);
          res.emit('data', Buffer.alloc(1024 * 1024 + 10));
        }),
      }
    );
    expect(oversized.status).toBe('failure');
    expect(oversized.errorType).toBe('invalid_response');

    // DNS failure
    const dnsFail = await executeSafeHealthCheck(
      { url: 'http://missing.example.com/', method: 'GET', timeout: 2000, expectedStatus: 200 },
      {
        lookupFn: (_host, _opts, cb) => {
          const err = new Error('not found');
          err.code = 'ENOTFOUND';
          cb(err);
        },
      }
    );
    expect(dnsFail.status).toBe('failure');
    expect(dnsFail.statusCode).toBeNull();
    expect(dnsFail.errorType).toBe('dns_failure');

    // TLS failure
    const tlsFail = await executeSafeHealthCheck(
      { url: 'https://badcert.example.com/', method: 'GET', timeout: 2000, expectedStatus: 200 },
      {
        lookupFn: publicLookup,
        transportOverride: makeTransport((_opts, req) => {
          const err = new Error('self signed certificate');
          err.code = 'DEPTH_ZERO_SELF_SIGNED_CERT';
          queueMicrotask(() => req.emit('error', err));
        }),
      }
    );
    expect(tlsFail.status).toBe('failure');
    expect(tlsFail.statusCode).toBeNull();
    expect(tlsFail.errorType).toBe('tls_error');

    // Redirect limit > 5 hops -> invalid_response with 302
    let hopCounter = 0;
    const loopRes = await executeSafeHealthCheck(
      { url: 'http://example.com/loop', method: 'GET', timeout: 2000, expectedStatus: 200 },
      {
        lookupFn: publicLookup,
        transportOverride: makeTransport((_opts, _req, onRes) => {
          hopCounter += 1;
          const res = new EventEmitter();
          res.statusCode = 302;
          res.headers = { location: `http://example.com/step-${hopCounter}` };
          res.resume = () => {};
          onRes(res);
        }),
      }
    );
    expect(loopRes.status).toBe('failure');
    expect(loopRes.errorType).toBe('invalid_response');
    expect(loopRes.statusCode).toBe(302);
    expect(hopCounter).toBe(6);
  });

  it('redacts accidental IPv4 and IPv6 literals in sanitized error messages without breaking timestamps', () => {
    expect(sanitizeErrorMessage('connect ECONNREFUSED 93.184.216.34:443')).toBe(
      'connect ECONNREFUSED [redacted-ip]:443'
    );
    expect(sanitizeErrorMessage('connect EHOSTUNREACH [2606:4700:4700::1111]:443')).toBe(
      'connect EHOSTUNREACH [redacted-ip]:443'
    );
    expect(sanitizeErrorMessage('connect ECONNREFUSED [::1]:8080')).toBe(
      'connect ECONNREFUSED [redacted-ip]:8080'
    );
    expect(sanitizeErrorMessage('connect ECONNREFUSED ::1')).toBe(
      'connect ECONNREFUSED [redacted-ip]'
    );
    expect(sanitizeErrorMessage('Expected status 200, got 503 at 12:34:56')).toBe(
      'Expected status 200, got 503 at 12:34:56'
    );
  });

  it('blocks extended IPv6/non-canonical SSRF, redirect chains, late DNS rebinding, and ignores ambient HTTP_PROXY', async () => {
    const beforeCount = forbiddenConnectionCount;

    const extendedBadUrls = [
      'gopher://127.0.0.1:70/',
      'javascript:alert(1)',
      'http://[::ffff:7f00:1]/',
      'http://[0:0:0:0:0:ffff:7f00:1]/',
      'http://[::127.0.0.1]/',
      'http://[64:ff9b::169.254.169.254]/',
      'http://127.000.000.001/',
      'http://192.168.1/',
      'http://0/',
      'http://[::]/',
      'http://example.com:@127.0.0.1/',
      'http://127.0.0.1#@example.com',
    ];
    for (const bad of extendedBadUrls) {
      expect(() => validateAndNormalizeUrl(bad), `Expected ${bad} to throw`).toThrow();
    }

    const publicLookup = (_host, _opts, cb) =>
      cb(null, [{ address: '93.184.216.34', family: 4 }]);

    // Redirect to protocol-relative loopback, file://, metadata, and DNS-rebinding host
    const redirectTargets = [
      `//127.0.0.1:${forbiddenPort}/secret`,
      'file:///etc/passwd',
      'http://169.254.169.254/latest/meta-data/',
      `http://[::1]:${forbiddenPort}/secret`,
      'http://rebind-hop.example.com/internal',
    ];

    for (const loc of redirectTargets) {
      const lookupWithRebind = (host, _opts, cb) => {
        if (host === 'rebind-hop.example.com') {
          cb(null, [{ address: '10.0.0.5', family: 4 }]);
          return;
        }
        cb(null, [{ address: '93.184.216.34', family: 4 }]);
      };
      const redirectTransport = {
        request(_opts, onRes) {
          const req = new EventEmitter();
          req.destroy = () => {};
          req.end = () => {
            const res = new EventEmitter();
            res.statusCode = 302;
            res.headers = { location: loc };
            res.destroy = () => {};
            onRes(res);
          };
          return req;
        },
      };
      const res = await executeSafeHealthCheck(
        { url: 'http://public.example.com/start', method: 'GET', timeout: 2000, expectedStatus: 200 },
        { lookupFn: lookupWithRebind, transportOverride: redirectTransport }
      );
      expect(res.status).toBe('failure');
      expect(res.errorType).toBe('policy_rejected');
    }

    // Late DNS resolver firing after deadline must never attempt a socket connection
    let transportCalled = false;
    const lateLookup = (_host, _opts, cb) => {
      setTimeout(() => cb(null, [{ address: '93.184.216.34', family: 4 }]), 220);
    };
    const spyTransport = {
      request() {
        transportCalled = true;
        return new EventEmitter();
      },
    };
    const lateDnsRes = await executeSafeHealthCheck(
      { url: 'http://slow-dns.example.com/', method: 'GET', timeout: 100, expectedStatus: 200 },
      { lookupFn: lateLookup, transportOverride: spyTransport }
    );
    await new Promise((r) => setTimeout(r, 180));
    expect(lateDnsRes.errorType).toBe('timeout');
    expect(transportCalled).toBe(false);

    // Ambient HTTP_PROXY / HTTPS_PROXY must be ignored by pinned execution
    const prevHttpProxy = process.env.HTTP_PROXY;
    const prevHttpsProxy = process.env.HTTPS_PROXY;
    process.env.HTTP_PROXY = `http://127.0.0.1:${forbiddenPort}`;
    process.env.HTTPS_PROXY = `http://127.0.0.1:${forbiddenPort}`;
    try {
      let observedRequestOptions = null;
      const captureTransport = {
        request(opts, onRes) {
          observedRequestOptions = opts;
          const req = new EventEmitter();
          req.destroy = () => {};
          req.end = () => {
            const res = new EventEmitter();
            res.statusCode = 200;
            res.headers = {};
            onRes(res);
            res.emit('end');
          };
          return req;
        },
      };
      const proxiedCheck = await executeSafeHealthCheck(
        { url: 'https://api.example.com/health', method: 'GET', timeout: 2000, expectedStatus: 200 },
        { lookupFn: publicLookup, transportOverride: captureTransport }
      );
      expect(proxiedCheck.status).toBe('success');
      expect(observedRequestOptions.agent).toBe(false);
      expect(observedRequestOptions.servername).toBe('api.example.com');
      expect(observedRequestOptions.rejectUnauthorized).toBe(true);
    } finally {
      if (prevHttpProxy === undefined) delete process.env.HTTP_PROXY;
      else process.env.HTTP_PROXY = prevHttpProxy;
      if (prevHttpsProxy === undefined) delete process.env.HTTPS_PROXY;
      else process.env.HTTPS_PROXY = prevHttpsProxy;
    }

    expect(forbiddenConnectionCount).toBe(beforeCount);
  });
});
