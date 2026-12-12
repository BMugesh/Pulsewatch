# PulseWatch Deployment & Operations Guide

## Deployment Topology (Single-Scheduler Constraint)

Per `IMPLEMENTATION_BLUEPRINT.md` §2 and §9 (D6, G-6):
- Run **exactly one** scheduler-enabled backend instance (`SCHEDULER_ENABLED=true`).
- During deployments/upgrades, perform a single-instance cutover (stop old instance with `SIGTERM`, wait for `SHUTDOWN_GRACE_MS` clean drain, then start the new instance) so two scheduler processes do not overlap.
- In production (`NODE_ENV=production`), `server/src/app.js` serves the compiled `client/dist` static bundle on the same origin, simplifying cookie (`SameSite=Lax`, `Secure`) and CORS configuration.

## Required Environment Variables

| Variable | Required | Default | Description |
|----------|----------|---------|-------------|
| `NODE_ENV` | Yes | `development` | Set to `production` in deployed environments (`Secure` cookies, static bundle serving). |
| `PORT` | No | `5000` | HTTP + Socket.IO server listening port. |
| `CLIENT_ORIGIN` | Yes | `http://localhost:5173` | Comma-separated exact origin allowlist (never `*`). |
| `TRUST_PROXY` | No | `false` | Express `trust proxy` setting (e.g. `1`, `loopback`, `true`) when deployed behind a reverse proxy forwarding `X-Forwarded-*`. |
| `MONGODB_URI` | Yes | — | MongoDB / MongoDB Atlas connection string. |
| `SESSION_SECRET` | Yes | — | ≥32 random characters in production. |
| `SESSION_COOKIE_NAME` | No | `pw_session` | Cookie name for server-side session token. |
| `SESSION_TTL_MS` | No | `604800000` | Sliding session lifetime in ms (7 days). |
| `SCHEDULER_ENABLED` | No | `true` | Enables background fixed-slot monitoring engine. |
| `EXECUTOR_MAX_CONCURRENT` | No | `50` | Global concurrent outbound HTTP check limit. |
| `EXECUTOR_QUEUE_MAX` | No | `100` | Bounded executor queue depth (`2 × cap`). |
| `SHUTDOWN_GRACE_MS` | No | `10000` | Graceful drain timeout (ms) before aborting remaining checks. |
| `MAX_MONITORS_PER_OWNER` | No | `500` | Maximum active + paused monitors per owner. |
| `MONGO_POOL_MAX` | No | `25` | Mongoose connection pool maximum. |
| `MONGO_POOL_MIN` | No | `5` | Mongoose connection pool minimum. |

## Production Build & Launch

```bash
npm ci
npm run build
NODE_ENV=production npm run seed:admin
NODE_ENV=production npm start
```

## Security & Host Hardening Checklist

1. **TLS Termination:** Terminate HTTPS/WSS at your reverse proxy (Nginx, Caddy, Cloud Run, ALB) and forward `X-Forwarded-*` headers; ensure `CLIENT_ORIGIN` uses `https://`.
2. **Host Egress Firewall (Defense-in-Depth):** Configure host/VPC firewall rules to deny outbound connections from the PulseWatch server to RFC1918 private networks, loopback, link-local (`169.254.0.0/16`), and cloud metadata endpoints (`169.254.169.254`, `fd00:ec2::254`).
3. **Health Checks:**
   - Liveness: `GET /health/live` → `200 { "status": "alive" }`
   - Readiness: `GET /health` → `200 { "status": "ready", "db": "up", "scheduler": "ready" }` (returns `503` if MongoDB or scheduler is unavailable).
4. **MongoDB Backups & Retention:** Enable Point-In-Time Recovery (PITR) on MongoDB Atlas. Raw `pinglogs` automatically expire after 35 days (`P2_checkedAt_ttl`, `expireAfterSeconds: 3024000`).
