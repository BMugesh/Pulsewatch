import ipaddr from 'ipaddr.js';

/**
 * Normative IP destination policy (BACKEND_MONITORING_ASSESSMENT.md §7.4 & Blueprint §6.3).
 * Only globally routable public unicast destinations are permitted.
 */
const BLOCKED_IPV4_CIDRS = [
  ['0.0.0.0/8', 'unspecified'],
  ['10.0.0.0/8', 'private_rfc1918'],
  ['100.64.0.0/10', 'cgnat'],
  ['127.0.0.0/8', 'loopback'],
  ['169.254.0.0/16', 'link_local'],
  ['172.16.0.0/12', 'private_rfc1918'],
  ['192.0.0.0/24', 'special_purpose'],
  ['192.0.2.0/24', 'documentation'],
  ['192.88.99.0/24', 'deprecated_6to4_relay'],
  ['192.168.0.0/16', 'private_rfc1918'],
  ['198.18.0.0/15', 'benchmarking'],
  ['198.51.100.0/24', 'documentation'],
  ['203.0.113.0/24', 'documentation'],
  ['224.0.0.0/4', 'multicast'],
  ['240.0.0.0/4', 'reserved'],
  ['255.255.255.255/32', 'broadcast'],
].map(([cidr, reason]) => ({ cidr: ipaddr.parseCIDR(cidr), reason }));

const BLOCKED_IPV6_CIDRS = [
  ['::/128', 'unspecified'],
  ['::1/128', 'loopback'],
  ['::/96', 'ipv4_compatible_deprecated'],
  ['::ffff:0:0:0/96', 'ipv4_translated'],
  ['64:ff9b::/96', 'nat64_well_known'],
  ['64:ff9b:1::/48', 'nat64_local'],
  ['100::/64', 'discard_only'],
  ['2001::/32', 'teredo'],
  ['2001:2::/48', 'benchmarking'],
  ['2001:10::/28', 'orchid'],
  ['2001:20::/28', 'orchid_v2'],
  ['2001:db8::/32', 'documentation'],
  ['2002::/16', '6to4'],
  ['fc00::/7', 'unique_local'],
  ['fe80::/10', 'link_local'],
  ['fec0::/10', 'site_local_deprecated'],
  ['ff00::/8', 'multicast'],
].map(([cidr, reason]) => ({ cidr: ipaddr.parseCIDR(cidr), reason }));

function classifyIPv4(addr) {
  for (const entry of BLOCKED_IPV4_CIDRS) {
    if (addr.match(entry.cidr)) {
      return { allowed: false, family: 4, normalizedIp: addr.toString(), reason: entry.reason };
    }
  }
  return { allowed: true, family: 4, normalizedIp: addr.toString(), reason: null };
}

function classifyIPv6(addr) {
  // Unwrap IPv4-mapped IPv6 (::ffff:a.b.c.d) and classify embedded IPv4
  if (addr.isIPv4MappedAddress()) {
    const embedded = addr.toIPv4Address();
    const inner = classifyIPv4(embedded);
    if (!inner.allowed) {
      return {
        allowed: false,
        family: 6,
        normalizedIp: addr.toNormalizedString(),
        reason: `ipv4_mapped_${inner.reason}`,
      };
    }
    return {
      allowed: true,
      family: 6,
      normalizedIp: addr.toNormalizedString(),
      reason: null,
    };
  }

  for (const entry of BLOCKED_IPV6_CIDRS) {
    if (addr.match(entry.cidr)) {
      return {
        allowed: false,
        family: 6,
        normalizedIp: addr.toNormalizedString(),
        reason: entry.reason,
      };
    }
  }

  return {
    allowed: true,
    family: 6,
    normalizedIp: addr.toNormalizedString(),
    reason: null,
  };
}

/**
 * Classifies an IP string. Rejects unparseable or zone-qualified addresses.
 */
export function classifyIpAddress(ipString) {
  if (typeof ipString !== 'string' || ipString.length === 0 || ipString.includes('%')) {
    return { allowed: false, family: null, normalizedIp: null, reason: 'invalid_ip' };
  }

  let parsed;
  try {
    parsed = ipaddr.parse(ipString);
  } catch {
    return { allowed: false, family: null, normalizedIp: null, reason: 'invalid_ip' };
  }

  if (parsed.kind() === 'ipv4') {
    return classifyIPv4(parsed);
  }
  if (parsed.kind() === 'ipv6') {
    return classifyIPv6(parsed);
  }
  return { allowed: false, family: null, normalizedIp: null, reason: 'unknown_family' };
}

/**
 * Evaluates a complete list of DNS records ({ address, family }).
 * If ANY resolved address is forbidden, the entire destination is rejected.
 */
export function validateResolvedAddresses(records) {
  if (!Array.isArray(records) || records.length === 0) {
    return { allowed: false, addresses: [], reason: 'no_addresses' };
  }

  const validated = [];
  for (const rec of records) {
    const ip = typeof rec === 'string' ? rec : rec?.address;
    const verdict = classifyIpAddress(ip);
    if (!verdict.allowed) {
      return { allowed: false, addresses: [], reason: verdict.reason };
    }
    validated.push({
      address: verdict.normalizedIp,
      family: verdict.family,
    });
  }

  return { allowed: true, addresses: validated, reason: null };
}
