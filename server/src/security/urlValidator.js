import net from 'node:net';
import ipaddr from 'ipaddr.js';
import { MONITOR_LIMITS } from '../config/constants.js';
import { classifyIpAddress } from './ipPolicy.js';

const CONTROL_OR_WHITESPACE_RE = /[\s\u0000-\u001F\u007F]/;

const FORBIDDEN_HOSTNAMES = new Set([
  'localhost',
  'localhost.localdomain',
  'ip6-localhost',
  'ip6-loopback',
  'metadata.google.internal',
  'metadata',
  '169.254.169.254',
]);

const FORBIDDEN_SUFFIXES = ['.localhost', '.local', '.internal'];

/**
 * Detects non-canonical IPv4 forms (decimal integer, hex 0x..., octal 0..., or shortened 127.1).
 * Only strict canonical dotted-quad (4 decimal octets without leading zeros) is permitted as an IPv4 literal.
 */
function looksLikeNonCanonicalIpLiteral(hostname) {
  if (/^\d+$/.test(hostname)) {
    return true;
  }
  if (/^0x[0-9a-f]+$/i.test(hostname)) {
    return true;
  }
  const parts = hostname.split('.');
  // All-numeric labels (hex/octal/decimal) must be strictly 4 decimal octets with no leading zero
  const allNumericParts = parts.every((p) => /^(0x[0-9a-f]+|0[0-7]+|\d+)$/i.test(p));
  if (allNumericParts) {
    if (parts.length !== 4) {
      return true;
    }
    for (const part of parts) {
      if (!/^(0|[1-9]\d{0,2})$/.test(part)) {
        return true;
      }
      const n = Number(part);
      if (n < 0 || n > 255) {
        return true;
      }
    }
  }
  return false;
}

function isValidHostnameSyntax(hostname) {
  if (!hostname || hostname.length > 253) return false;
  if (hostname.endsWith('.')) return false; // Reject trailing dot per A3 §7.3
  const labels = hostname.split('.');
  for (const label of labels) {
    if (label.length === 0 || label.length > 63) return false;
    if (!/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/i.test(label)) {
      return false;
    }
  }
  return true;
}

/**
 * Validates and normalizes an http/https URL for monitor storage or redirect execution.
 * Throws Error with `.code = 'INVALID_URL'` or `'POLICY_REJECTED'` so callers can map cleanly.
 */
export function validateAndNormalizeUrl(rawUrl, { isRedirect = false } = {}) {
  if (typeof rawUrl !== 'string') {
    const err = new Error('URL must be a string');
    err.code = 'INVALID_URL';
    throw err;
  }

  if (rawUrl.length === 0 || rawUrl.length > MONITOR_LIMITS.URL_MAX) {
    const err = new Error(`URL must be between 1 and ${MONITOR_LIMITS.URL_MAX} characters`);
    err.code = 'INVALID_URL';
    throw err;
  }

  if (CONTROL_OR_WHITESPACE_RE.test(rawUrl)) {
    const err = new Error('URL must not contain whitespace or control characters');
    err.code = 'INVALID_URL';
    throw err;
  }

  if (rawUrl.includes('\\')) {
    const err = new Error('URL must not contain backslashes');
    err.code = 'INVALID_URL';
    throw err;
  }

  // Reject scheme-relative URLs or missing scheme
  if (!/^https?:\/\//i.test(rawUrl)) {
    const err = new Error('URL must start with http:// or https://');
    err.code = 'INVALID_URL';
    throw err;
  }

  // Reject unescaped IPv6 zone identifiers in authority before WHATWG URL parsing
  const authorityPreview = rawUrl.replace(/^https?:\/\//i, '').split(/[/?#]/)[0];
  if (authorityPreview.includes('@')) {
    const err = new Error('URL must not contain embedded credentials');
    err.code = 'INVALID_URL';
    throw err;
  }
  if (authorityPreview.includes('%')) {
    const err = new Error('Host must not contain percent-encoded or zone identifiers');
    err.code = 'INVALID_URL';
    throw err;
  }

  let parsed;
  try {
    parsed = new URL(rawUrl);
  } catch {
    const err = new Error('URL is malformed');
    err.code = 'INVALID_URL';
    throw err;
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    const err = new Error('Only http and https protocols are allowed');
    err.code = 'INVALID_URL';
    throw err;
  }

  if (parsed.username || parsed.password) {
    const err = new Error('URL must not contain embedded credentials');
    err.code = 'INVALID_URL';
    throw err;
  }

  if (!parsed.hostname) {
    const err = new Error('URL must include a valid host');
    err.code = 'INVALID_URL';
    throw err;
  }

  // Reject non-canonical IPv4 encodings in raw authority before WHATWG normalizes 2130706433 -> 127.0.0.1
  const rawHost = extractRawHost(authorityPreview);
  if (!rawHost) {
    const err = new Error('URL must include a valid host');
    err.code = 'INVALID_URL';
    throw err;
  }

  if (!rawHost.startsWith('[') && looksLikeNonCanonicalIpLiteral(rawHost)) {
    const err = new Error('Non-canonical IP host encodings are not allowed');
    err.code = 'POLICY_REJECTED';
    throw err;
  }

  // Normalize host (WHATWG already converts IDNA to punycode and lowercases ASCII)
  const normalizedHost = parsed.hostname.toLowerCase();

  // Reject trailing dot hostnames
  if (rawHost.endsWith('.') || normalizedHost.endsWith('.')) {
    const err = new Error('Trailing-dot hostnames are not allowed');
    err.code = 'INVALID_URL';
    throw err;
  }

  // Validate port if explicitly present
  if (parsed.port) {
    const portNum = Number(parsed.port);
    if (!Number.isInteger(portNum) || portNum < 1 || portNum > 65535) {
      const err = new Error('URL port must be between 1 and 65535');
      err.code = 'INVALID_URL';
      throw err;
    }
  }

  // Check if host is an IP literal
  const isBracketedV6 = rawHost.startsWith('[') && rawHost.endsWith(']');
  const bareHost = normalizedHost.startsWith('[') && normalizedHost.endsWith(']')
    ? normalizedHost.slice(1, -1)
    : normalizedHost;

  if (isBracketedV6 || net.isIP(bareHost) !== 0) {
    const ipVerdict = classifyIpAddress(bareHost);
    if (!ipVerdict.allowed) {
      const err = new Error('Target address is not allowed');
      err.code = 'POLICY_REJECTED';
      throw err;
    }
    if (net.isIPv6(bareHost)) {
      const canonical = ipaddr.parse(bareHost).toNormalizedString();
      parsed.hostname = `[${canonical}]`;
    } else {
      parsed.hostname = bareHost;
    }
  } else {
    if (!isValidHostnameSyntax(bareHost)) {
      const err = new Error('URL hostname syntax is invalid');
      err.code = 'INVALID_URL';
      throw err;
    }
    if (
      FORBIDDEN_HOSTNAMES.has(bareHost) ||
      FORBIDDEN_SUFFIXES.some((suffix) => bareHost.endsWith(suffix))
    ) {
      const err = new Error('Target address is not allowed');
      err.code = 'POLICY_REJECTED';
      throw err;
    }
    parsed.hostname = bareHost;
  }

  // Drop fragments; preserve path and query string
  parsed.hash = '';

  // WHATWG URL automatically elides default ports (:80 for http, :443 for https)
  const normalizedUrl = parsed.toString();
  if (!isRedirect && normalizedUrl.length > MONITOR_LIMITS.URL_MAX) {
    const err = new Error(`URL must not exceed ${MONITOR_LIMITS.URL_MAX} characters`);
    err.code = 'INVALID_URL';
    throw err;
  }

  return {
    normalizedUrl,
    hostname: bareHost,
    protocol: parsed.protocol,
  };
}

function extractRawHost(authority) {
  if (!authority) return '';
  if (authority.startsWith('[')) {
    const closeIdx = authority.indexOf(']');
    if (closeIdx === -1) return '';
    return authority.slice(0, closeIdx + 1);
  }
  const colonIdx = authority.indexOf(':');
  return colonIdx === -1 ? authority : authority.slice(0, colonIdx);
}
