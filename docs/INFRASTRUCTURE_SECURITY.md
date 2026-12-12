# PulseWatch Infrastructure, Network & SSRF Egress Security

**Date:** 2026-12-12  
**Status Summary:**
- Code-level SSRF & proxy hardening: `[PASS]`
- Local SSRF & HTTP security automated verification: `[PASS]`
- Deployed staging egress firewall & live TLS proxy verification: `[BLOCKED]` (requires live staging VM/container network + reverse proxy host)

---

## 1. Application-Layer SSRF Defense-in-Depth

PulseWatch accepts arbitrary HTTP/HTTPS URLs from authenticated users and dispatches outbound checks (`server/src/security/`). All 3 layers are active and verified by [securityAndSsrf.test.js](file:///c:/Mugi/Projects/Pulsewatch/server/tests/securityAndSsrf.test.js):

1. **URL Normalization & Lexical Policy ([urlValidator.js](file:///c:/Mugi/Projects/Pulsewatch/server/src/security/urlValidator.js)):**
   - Permits `http:` and `https:` schemes only (`URL_MAX: 2048`).
   - Rejects whitespace, control characters, backslashes, embedded credentials (`user:pass@`), IPv6 zone IDs (`%`), trailing dots, and non-canonical IPv4 encodings (decimal integer `2130706433`, hex `0x7f000001`, octal `0177.0.0.1`, shortened `127.1`, leading-zero octets).
   - Blocks reserved hostnames (`localhost`, `localhost.localdomain`, `ip6-localhost`, `ip6-loopback`, `metadata.google.internal`, `metadata`, `169.254.169.254`) and suffixes (`.localhost`, `.local`, `.internal`).
2. **Destination IP Classification ([ipPolicy.js](file:///c:/Mugi/Projects/Pulsewatch/server/src/security/ipPolicy.js)):**
   - Denies all non-globally-routable IPv4 CIDRs (`0.0.0.0/8`, `10.0.0.0/8`, `100.64.0.0/10`, `127.0.0.0/8`, `169.254.0.0/16`, `172.16.0.0/12`, `192.0.0.0/24`, `192.0.2.0/24`, `192.88.99.0/24`, `192.168.0.0/16`, `198.18.0.0/15`, `198.51.100.0/24`, `203.0.113.0/24`, `224.0.0.0/4`, `240.0.0.0/4`, `255.255.255.255/32`).
   - Denies IPv6 special/private/transition ranges (`::/128`, `::1/128`, `::/96`, `::ffff:0:0:0/96`, `64:ff9b::/96`, `64:ff9b:1::/48`, `100::/64`, `2001::/32`, `2001:2::/48`, `2001:10::/28`, `2001:20::/28`, `2001:db8::/32`, `2002::/16`, `fc00::/7`, `fe80::/10`, `fec0::/10`, `ff00::/8`).
   - Unwraps IPv4-mapped IPv6 addresses (`::ffff:a.b.c.d`, hex `::ffff:7f00:1`, expanded `0:0:0:0:0:ffff:7f00:1`) and validates embedded IPv4 against IPv4 policy.
   - Evaluates **all** DNS A/AAAA records; if any single returned record violates policy, the entire target fails with `policy_rejected`.
3. **Pinned-IP HTTP Client & Hop-by-Hop Redirect Validation ([safeHttpClient.js](file:///c:/Mugi/Projects/Pulsewatch/server/src/security/safeHttpClient.js)):**
   - Pre-resolves hostname with bounded `DNS_TIMEOUT_MS`, validates all returned records, then passes a static `pinnedLookup` to `http.request`/`https.request` so sockets cannot trigger TOCTOU DNS rebinding after validation.
   - Sets `agent: false` and `Connection: close` so sockets are never reused and ambient `HTTP_PROXY` / `HTTPS_PROXY` environment variables cannot detour outbound traffic through an internal proxy.
   - Preserves TLS `servername` (SNI) for non-IP hostnames and enforces `rejectUnauthorized: true`.
   - Follows up to `MAX_REDIRECTS` (`5`) manually: re-validates every `Location` target URL (including protocol-relative and relative paths), classifies non-HTTP(S) redirect schemes (e.g., `file:///`) or prohibited hosts as `policy_rejected`, resolves and pins each redirect hop's DNS, and **immediately calls `res.destroy()` on redirect responses** so unbounded redirect bodies cannot tie up sockets.
   - Enforces total deadline (`timeout`) and 1 MiB response body byte limit.

### 1.1 Edge-Case Regression Tests Added (Phase 5)
In [securityAndSsrf.test.js](file:///c:/Mugi/Projects/Pulsewatch/server/tests/securityAndSsrf.test.js), 7/7 tests pass covering:
- IPv4 private/loopback/link-local/CGNAT/multicast/metadata literals & hostnames (`0/`, `[::]/`, `0x7f000001`, decimal integer, zero-padded octets).
- IPv6 `::1`, `fc00::1`, `fe80::1`, `::ffff:127.0.0.1`, hex IPv4-mapped `::ffff:7f00:1`, expanded `0:0:0:0:0:ffff:a9fe:a9fe`, and NAT64 `64:ff9b::127.0.0.1`.
- Protocol-relative (`//169.254.169.254/...`) and `file:///` redirect SSRF targets.
- DNS rebinding between hop 1 (public IP) and redirect hop 2 (loopback).
- Pre-connect DNS timeout & post-deadline DNS resolution discard.
- Ignoring ambient `HTTP_PROXY` / `HTTPS_PROXY` with pinned IP lookup + SNI + `rejectUnauthorized: true`.

---

## 2. Host & Cloud Egress Firewall Requirements (`[BLOCKED]` Pending Staging Host)

Application SSRF filters protect at Layer 7, but defense-in-depth requires OS / cloud security-group egress controls blocking outbound connections from the PulseWatch application user/workload to internal or metadata CIDRs even if a bug were discovered in a future parser or dependency.

### 2.1 Allowed Outbound Traffic from PulseWatch Process
| Destination | Port / Protocol | Purpose | Required |
|---|---|---|---|
| System / Cloud DNS Resolver (e.g. local systemd-resolved / VPC DNS IP) | `53/UDP`, `53/TCP` | Target hostname DNS resolution & Atlas SRV lookups | Yes (restrict to authorized DNS server IP only, not arbitrary internal hosts) |
| MongoDB Atlas Staging Cluster (`*.mongodb.net` / PrivateLink endpoint) | `27017/TCP` (TLS) | Database persistence & sessions | Yes |
| Monitored Public Internet Targets (global unicast IPs only) | `80/TCP`, `443/TCP` | Legitimate HTTP/HTTPS endpoint monitoring (`http://` and `https://` public endpoints, plus non-standard public ports if user monitors custom ports — see note below) | Yes |
| Package registry / OS update mirror (deployment-time only) | `443/TCP` | Optional maintenance window only | Maintenance |

> **Port Policy Note:** Application `validateAndNormalizeUrl()` currently allows custom public ports on monitored URLs (`URL` port field). If staging policy restricts monitoring strictly to `80` and `443` (or `80`, `443`, `8080`, `8443`), configure firewall egress destination rules accordingly, otherwise permit global unicast TCP egress while **denying all private/internal/metadata CIDRs below**.

### 2.2 Mandatory Denied Egress Destinations (IPv4 & IPv6)

All non-global destinations **MUST** be rejected/dropped before leaving the host or VPC subnet:

- **IPv4 Denied CIDRs:**
  - `0.0.0.0/8` (this-network / unspecified)
  - `127.0.0.0/8` (loopback)
  - `10.0.0.0/8`, `172.16.0.0/12`, `192.168.0.0/16` (RFC 1918 private)
  - `169.254.0.0/16` (link-local & AWS/GCP/Azure metadata `169.254.169.254`)
  - `100.64.0.0/10` (CGNAT / Shared Address Space — includes Alibaba `100.100.100.200`)
  - `192.0.0.0/24`, `192.0.2.0/24`, `198.18.0.0/15`, `198.51.100.0/24`, `203.0.113.0/24`
  - `224.0.0.0/4`, `240.0.0.0/4`, `255.255.255.255/32`
- **IPv6 Denied CIDRs:**
  - `::/128`, `::1/128` (unspecified & loopback)
  - `::ffff:0:0/96` and `::ffff:0:0:0/96` (IPv4-mapped & translated)
  - `fc00::/7` (ULA — includes AWS EC2 IMDSv2 IPv6 `fd00:ec2::254`)
  - `fe80::/10` (link-local)
  - `64:ff9b::/96`, `64:ff9b:1::/48` (NAT64)
  - `2001:db8::/32`, `ff00::/8`
- **Exceptions on Host Only:** Allow loopback `127.0.0.1:5000` strictly between the local Nginx/Caddy reverse proxy and PulseWatch Node listener, and allow the specific VPC/system DNS resolver IP if local/VPC-private (preferably scope iptables/nftables `-m owner --uid-owner pulsewatch` so ONLY the `pulsewatch` service UID is blocked from touching RFC1918/metadata, avoiding breaking OS/proxy loopback communication!).

### 2.3 Reference Host `nftables` Ruleset (`/etc/nftables.d/pulsewatch-egress.conf`)

Apply to a dedicated OS service account (`pulsewatch`) running `node server/src/index.js`:

```nft
table inet pulsewatch_egress {
    set blocked_v4 {
        type ipv4_addr
        flags interval
        elements = {
            0.0.0.0/8,
            10.0.0.0/8,
            100.64.0.0/10,
            127.0.0.0/8,
            169.254.0.0/16,
            172.16.0.0/12,
            192.0.0.0/24,
            192.0.2.0/24,
            192.168.0.0/16,
            198.18.0.0/15,
            198.51.100.0/24,
            203.0.113.0/24,
            224.0.0.0/4,
            240.0.0.0/4
        }
    }

    set blocked_v6 {
        type ipv6_addr
        flags interval
        elements = {
            ::/128,
            ::1/128,
            ::ffff:0.0.0.0/96,
            64:ff9b::/96,
            100::/64,
            2001:db8::/32,
            fc00::/7,
            fe80::/10,
            ff00::/8
        }
    }

    chain output {
        type filter hook output priority 0; policy accept;
        meta skuid "pulsewatch" ct state established,related accept
        # Allow local DNS stub if systemd-resolved runs on 127.0.0.53 (drop other loopback!)
        meta skuid "pulsewatch" ip daddr 127.0.0.53 udp dport 53 accept
        meta skuid "pulsewatch" ip daddr 127.0.0.53 tcp dport 53 accept
        # Block all private, loopback, link-local, and cloud metadata destinations
        meta skuid "pulsewatch" ip daddr @blocked_v4 reject with icmp type admin-prohibited
        meta skuid "pulsewatch" ip6 daddr @blocked_v6 reject with icmpv6 type admin-prohibited
    }
}
```
*(In cloud environments such as AWS/GCP/Azure, pair host firewall rules with Cloud Security Groups / VPC Network Firewall denying internal VPC CIDR egress from the PulseWatch subnet and enforce IMDSv2 hop-limit=1 / metadata firewall rules.)*

### 2.4 Staging Egress Verification Procedure (Execute Once Deployed)
From the `pulsewatch` UID on the staging host, confirm metadata/private egress fails while public HTTPS monitoring succeeds:
```bash
sudo -u pulsewatch curl -sS --max-time 3 http://169.254.169.254/latest/meta-data/ || echo "PASS: IMDS blocked"
sudo -u pulsewatch curl -sS --max-time 3 http://127.0.0.1:5000/health || echo "PASS: Loopback app port blocked for worker UID"
sudo -u pulsewatch curl -sS --max-time 3 http://10.0.0.1/ || echo "PASS: RFC1918 blocked"
sudo -u pulsewatch curl -sSI --max-time 5 https://example.com | head -n 1  # Must return HTTP/2 200 (public egress preserved)
```

---

## 3. Reverse Proxy Trust, CORS & Cookie Posture

- **`TRUST_PROXY=1`:** Express parses only the single reverse-proxy hop (`X-Forwarded-For` written by Nginx/Caddy/ALB from `$remote_addr`), preventing client IP spoofing against `express-rate-limit`. Setting `TRUST_PROXY=true` emits a startup warning (`config.broad_trust_proxy`) in production ([index.js](file:///c:/Mugi/Projects/Pulsewatch/server/src/index.js#L13-L16)).
- **HTTPS/WSS Enforcement:** In production (`NODE_ENV=production`), session cookies always carry `HttpOnly; Secure; SameSite=Lax` ([auth.js](file:///c:/Mugi/Projects/Pulsewatch/server/src/middleware/auth.js#L5-L17)), HSTS (`max-age=31536000; includeSubDomains`) is sent, and Socket.IO restricts handshakes to exact origins configured in `CLIENT_ORIGIN` ([socketServer.js](file:///c:/Mugi/Projects/Pulsewatch/server/src/realtime/socketServer.js#L31-L51)).
- **Staging Validation Required (`[BLOCKED]` locally):** After deploying behind TLS/Nginx/Caddy, verify in browser DevTools that:
  1. `Set-Cookie` contains `Secure; HttpOnly; SameSite=Lax`.
  2. Socket.IO connects via `wss://<staging-domain>/socket.io/?EIO=4&transport=websocket` (`101 Switching Protocols`).
  3. Cross-origin requests from unauthorized domains fail CORS (`403`) and Socket.IO handshake fails (`Origin not allowed`).
