# PulseWatch — Staging Deployment Verification (Wave 0)

**Target URL:** `https://pulsewatch-staging.onrender.com/`  
**Verification Date:** 2026-12-12  
**Deployed Commit Status:** `DEPLOYED_COMMIT_UNVERIFIED`

> **Scope & Safety Boundary:** Only safe, non-destructive public HTTP checks and unauthenticated/read-only browser rendering observations were performed against `https://pulsewatch-staging.onrender.com/`. No authentication mutations, high-volume load tests, or Render/Atlas infrastructure changes were performed.

---

## 1. Confirmed Live Observations

### A. HTTPS Availability & Redirect Behavior
- `GET http://pulsewatch-staging.onrender.com/` -> **`301 Moved Permanently`** redirecting to `Location: https://pulsewatch-staging.onrender.com/`.
- `GET https://pulsewatch-staging.onrender.com/` -> **`200 OK`** (`text/html; charset=UTF-8`, served behind Cloudflare + Render edge `x-render-origin-server: Render`).

### B. Health Endpoints (Confirmed from `server/src/app.js`)
- `GET https://pulsewatch-staging.onrender.com/health/live` -> **`200 OK`**, JSON body:
  ```json
  {"status":"alive"}
  ```
- `GET https://pulsewatch-staging.onrender.com/health` -> **`200 OK`**, JSON body:
  ```json
  {"status":"ready","db":"up","scheduler":"ready"}
  ```

### C. Security & Caching Headers (Observed on `GET /` and `/assets/*`)
- `Content-Security-Policy`:
  `default-src 'self';script-src 'self';script-src-attr 'none';style-src 'self';img-src 'self';font-src 'self';connect-src 'self' https://pulsewatch-staging.onrender.com wss://pulsewatch-staging.onrender.com;object-src 'none';base-uri 'self';frame-ancestors 'none';form-action 'self';upgrade-insecure-requests`
- `Strict-Transport-Security`: `max-age=31536000; includeSubDomains`
- `X-Frame-Options`: `DENY`
- `X-Content-Type-Options`: `nosniff`
- `Referrer-Policy`: `no-referrer`
- `Cross-Origin-Opener-Policy`: `same-origin`
- `Cross-Origin-Resource-Policy`: `same-site`
- **Caching Gap Confirmed Live (`PW-P2-03`):**
  - `GET /` returned `Cache-Control: public, max-age=0`.
  - `GET /assets/index-BDPbX3Iv.js` (`200 OK`, `application/javascript`) returned `Cache-Control: public, max-age=0` (not `immutable`).
  - `GET /assets/index-DTQG56sP.css` (`200 OK`, `text/css`) returned `Cache-Control: public, max-age=0` (not `immutable`).

### D. SPA Deep-Link Routing & API 404 Isolation
- `GET https://pulsewatch-staging.onrender.com/login` -> `200 text/html; charset=UTF-8`
- `GET https://pulsewatch-staging.onrender.com/monitors` -> `200 text/html; charset=UTF-8`
- `GET https://pulsewatch-staging.onrender.com/api/nonexistent` -> `404 application/json; charset=utf-8` (`{"error":"Endpoint not found"}`)

### E. Socket.IO Handshake Availability
- `GET https://pulsewatch-staging.onrender.com/socket.io/?EIO=4&transport=polling` -> **`200 OK`** (`text/plain; charset=UTF-8`), returning Engine.IO v4 open packet:
  `0{"sid":"...","upgrades":["websocket"],"pingInterval":25000,"pingTimeout":20000,"maxPayload":1000000}`

### F. Browser Rendering, Assets, Console & Responsive Observation
Verified via headless browser session against `https://pulsewatch-staging.onrender.com`:
- **Console Errors:** `0` console errors and `0` CSP violations observed.
- **Asset Loading:** `/assets/index-BDPbX3Iv.js`, `/assets/index-DTQG56sP.css`, and 5 self-hosted `.woff2` fonts (`inter-latin-400/500/600/700`, `jetbrains-mono-latin-400`) loaded with HTTP `200`. Zero external CDN origins contacted.
- **Responsive Layout Observation (`970x800`):**
  - No document-level horizontal overflow (`html`/`body` width matched `955.2px` content width).
  - The `250px` sidebar remained expanded at `970px`, leaving `~705px` for `<main>` (`615.6px` inside card containers), causing the `Overall Uptime (7d)` segmented control (`24h | 7d | 30d`) to wrap onto its own row and the `Endpoint Overview` `<table>` (`769.11px` wide) to scroll horizontally inside its wrapper.

---

## 2. Deployment Commit Verification

- **Status:** **`DEPLOYED_COMMIT_UNVERIFIED`**
- **Reason:** No Render dashboard/API credentials or build metadata endpoints are exposed in public HTTP responses. While `GET /` references `/assets/index-BDPbX3Iv.js` and `/assets/index-DTQG56sP.css` (matching the Vite chunk filenames produced by local `npm run build` on `4ad7db1`), identical bundle hashes do not cryptographically prove the deployed backend server commit SHA.

---

## 3. Unverified Assumptions (External Infrastructure)

The following items cannot be verified from public HTTP/browser probing and remain **unverified** pending operator Render/Atlas verification:
1. Live Render service plan tier (`free` vs `starter`+) and `numInstances` count.
2. Live Render environment variables (`MONGODB_URI`, `SESSION_SECRET` entropy/uniqueness, `CLIENT_ORIGIN`, absence of `ADMIN_PASSWORD`).
3. Live MongoDB Atlas network access list (confirming `0.0.0.0/0` removal and regional CIDR allowlisting).
4. Live Atlas database user privileges (confirming least-privilege `readWrite` vs `atlasAdmin`).
5. Live Atlas tier (`M0` vs `M10+`), Cloud Backup / PITR configuration, and executed restore drill.
6. Unattended 30-minute staging soak stability (`PW-P1-07`).

---

## 4. Authenticated Read-Only Verification Update (2026-12-14)

**Verification Date:** 2026-12-14  
**Scope:** Authenticated read-only browser verification against `https://pulsewatch-staging.onrender.com/` using the evaluator account (`admin@pluse.com` documented in [`README.md`](../README.md)). No monitors were created, modified, paused, or deleted.

- **Cold Start & Login:** Initial `GET /` hit Render free-tier cold start (`HTTP 503` loading screen) and then booted cleanly. Unauthenticated `/` redirected to `/login` (`GET /api/auth/me` returned `401`). Signing in via `POST /api/auth/login` returned `200` and navigated to `/`.
- **Dashboard & Real-Time Updates:** Dashboard rendered `5` total endpoints (`3` Up, `1` Down, `1` Unknown; `57.21%` 7d uptime), `Live` Socket.IO badge, Infrastructure Health Overview bar, API Response Time Analytics chart, and Endpoint Status Distribution chart with zero console errors.
- **Monitors, Details, Analytics, Incidents & History:** `/monitors` listed all 5 monitors with live-updating timestamps and response times; `/monitors/new` form rendered cleanly (not submitted — staging monitor creation mutation remains **NOT VERIFIED**); `/monitors/:id`, `/analytics`, `/incidents`, and `/history` loaded cleanly.
- **Browser Reload Persistence:** Reloading `/analytics` returned `HTTP 200`, preserved the authenticated session, and re-established the `Live` Socket.IO badge.
