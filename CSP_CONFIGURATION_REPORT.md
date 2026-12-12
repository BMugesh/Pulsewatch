# PulseWatch CSP & Frontend Security Configuration Report

**Date:** 2026-12-12  
**Status Summary:**
- Code-level remediation: `[PASS]`
- Local verification (Chrome DevTools + Supertest + Production Build): `[PASS]`
- Staging deployment verification: `[PARTIAL]` (`https://` `upgrade-insecure-requests` and live reverse-proxy `wss://` verified via unit assertions & config, awaiting live staging HTTPS host)
- Production verification: `[BLOCKED]` (awaiting live production deployment)

---

## 1. Removal of External Runtime CDN Dependencies

### 1.1 Local Bundling of Three.js
- **Before:** [FacetShardCanvas.jsx](file:///c:/Mugi/Projects/Pulsewatch/client/src/components/visuals/FacetShardCanvas.jsx) loaded Three.js `0.169.0` at runtime from `https://cdn.jsdelivr.net/npm/three@0.169.0/build/three.module.js` without Subresource Integrity.
- **After:** Installed `three@0.169.0` in [client/package.json](file:///c:/Mugi/Projects/Pulsewatch/client/package.json#L22) and updated [FacetShardCanvas.jsx](file:///c:/Mugi/Projects/Pulsewatch/client/src/components/visuals/FacetShardCanvas.jsx#L37) to `await import('three')`.
- **Preserved Behavior:** Same `0.169.0` WebGL scene, `MeshPhysicalMaterial`, iridescence/lighting shaders, icosahedron/octahedron shard geometry, hover tilt, resize handling, reduced-motion fallback, and WebGL disposal cleanup. Vite splits Three.js into a lazy chunk (`dist/assets/three.module-D5rf0S9N.js`, `684.15 kB`), loaded only when `/login` renders WebGL.

### 1.2 Self-Hosted Typography (`@fontsource/inter` & `@fontsource/jetbrains-mono`)
- **Choice Rationale (Option A):** Self-hosting removes runtime dependencies on `https://fonts.googleapis.com` and `https://fonts.gstatic.com`, shrinks `style-src`/`font-src` strictly to `'self'`, and eliminates third-party availability or privacy exposure.
- **Changes:**
  - Removed external Google Fonts `<link>` tags from [client/index.html](file:///c:/Mugi/Projects/Pulsewatch/client/index.html).
  - Installed `@fontsource/inter@5.3.1` and `@fontsource/jetbrains-mono@5.3.1` in [client/package.json](file:///c:/Mugi/Projects/Pulsewatch/client/package.json#L14-L15).
  - Imported weights `400`, `500`, `600`, `700` of Inter and `400`, `500` of JetBrains Mono in [client/src/main.jsx](file:///c:/Mugi/Projects/Pulsewatch/client/src/main.jsx#L3-L8).
- **Vite Asset Inlining Fix (`build.assetsInlineLimit: 0`):** During browser CSP report-only validation, small non-Latin `@fontsource` `.woff`/`.woff2` subset files (<4 KiB) were initially base64-inlined as `data:font/woff2;base64,...` by Vite, which violates `font-src 'self'`. Setting `build: { assetsInlineLimit: 0 }` in [client/vite.config.js](file:///c:/Mugi/Projects/Pulsewatch/client/vite.config.js#L6-L8) forces Vite to emit every font file as a static same-origin `.woff`/`.woff2` asset with zero `data:` URIs.

---

## 2. Helmet Content Security Policy & HTTP Security Headers

Configured in [server/src/middleware/security.js](file:///c:/Mugi/Projects/Pulsewatch/server/src/middleware/security.js#L9-L62) (`buildCspDirectives` and `createHelmetMiddleware`), controlled by `CSP_REPORT_ONLY` (boolean, default `false`) in [server/src/config/env.js](file:///c:/Mugi/Projects/Pulsewatch/server/src/config/env.js#L46).

### 2.1 Active CSP Directives (`useDefaults: false`)

| Directive | Configured Value | Justification |
|---|---|---|
| `default-src` | `'self'` | Restrict default fallback for all unspecified fetch directives to same origin |
| `script-src` | `'self'` | Only Vite-bundled local scripts allowed; no `'unsafe-inline'`, no `'unsafe-eval'`, no CDNs |
| `script-src-attr` | `'none'` | Disallow inline HTML event handler attributes (e.g., `onclick`) |
| `style-src` | `'self'` | CSS stylesheets & bundled fonts only; React inline `style={{...}}` and Recharts SVG attributes work under CSP `'self'` without needing `'unsafe-inline'` |
| `img-src` | `'self'` | Same-origin icons/images only (no third-party images or `data:` URLs required) |
| `font-src` | `'self'` | Strictly self-hosted `@fontsource` `.woff`/`.woff2` files under `/assets/` |
| `connect-src` | `'self'` + exact parsed `config.allowedOrigins` + matching `ws://`/`wss://` host origins | Permits same-origin API, CORS-allowed split-origin frontend fetches, HTTP long-polling, and Socket.IO WebSocket upgrades only for configured `CLIENT_ORIGIN` entries |
| `object-src` | `'none'` | Disables Flash/Silverlight/plugin embeds (`<object>`, `<embed>`) |
| `base-uri` | `'self'` | Prevents base-tag URL hijacking |
| `frame-ancestors` | `'none'` | Prevents clickjacking / framing by any origin |
| `form-action` | `'self'` | Prevents form exfiltration to third-party domains |
| `upgrade-insecure-requests` | Enabled (`[]`) only when `NODE_ENV=production` and **all** `allowedOrigins` start with `https://`; omitted otherwise (`null`) | Automatically upgrades subresources on HTTPS production/staging deployments without breaking local HTTP `http://127.0.0.1` production-mode verification |

### 2.2 Complementary Security Headers Verified

Verified directly on live `NODE_ENV=production` server response headers (`GET http://127.0.0.1:5065/`):
- `Content-Security-Policy`: `default-src 'self';script-src 'self';script-src-attr 'none';style-src 'self';img-src 'self';font-src 'self';connect-src 'self' http://127.0.0.1:5065 ws://127.0.0.1:5065;object-src 'none';base-uri 'self';frame-ancestors 'none';form-action 'self'`
- `Strict-Transport-Security`: `max-age=31536000; includeSubDomains` (`isProduction === true` only)
- `X-Content-Type-Options`: `nosniff`
- `X-Frame-Options`: `DENY`
- `Referrer-Policy`: `no-referrer`
- `Cross-Origin-Opener-Policy`: `same-origin`
- `Cross-Origin-Resource-Policy`: `same-site` (allows same-site access without enabling full `Cross-Origin-Embedder-Policy` that can break third-party tooling)
- `Access-Control-Allow-Credentials`: `true`, `Vary`: `Origin`

---

## 3. Verification Evidence

### 3.1 Automated Integration & Unit Verification (`authAndMonitors.test.js` & `engineAndAnalytics.test.js`)
- `authAndMonitors.test.js` verifies enforcing `Content-Security-Policy` header (`default-src 'self'`, `script-src 'self'`, `font-src 'self'`, `object-src 'none'`, `frame-ancestors 'none'`), absence of `'unsafe-inline'`/`'unsafe-eval'`/`cdn.jsdelivr.net`/`fonts.googleapis.com`, HTTP vs HTTPS `connect-src` + `upgrade-insecure-requests` derivation, `CSP_REPORT_ONLY=true` toggling `Content-Security-Policy-Report-Only`, `X-Frame-Options: DENY`, `X-Content-Type-Options: nosniff`, `Referrer-Policy: no-referrer`, `Cross-Origin-Opener-Policy: same-origin`, `Cross-Origin-Resource-Policy: same-site`, and production `Strict-Transport-Security`.
- `engineAndAnalytics.test.js` verifies both Socket.IO `websocket` and `polling` upgrade behavior under the configured CORS/cookie middleware.

### 3.2 Production Build & Live Chromium Inspection (`chrome-devtools-mcp`)
After the final code and Vite production build edit (`610 modules` in `7.13s`), verified against live `NODE_ENV=production` server at `http://127.0.0.1:5065` with `CSP_REPORT_ONLY=false`:
- **`/login` Route:**
  - `FacetShardCanvas` Three.js `<canvas>` rendered at `570x698` from local `/assets/three.module-D5rf0S9N.js` (`200`).
  - Fonts loaded: `Inter:400`, `Inter:600`, `Inter:700`.
  - Authenticated cleanly via `POST /api/auth/login` (`200`), zero CSP errors.
- **`/` Dashboard Route:**
  - Rendered seeded monitor `Final Smoke Target`, `svgCount: 25` (Recharts charts + icons), Socket.IO real-time status badge `Live`.
  - Fonts loaded: `Inter:400`, `Inter:500`, `Inter:600`, `Inter:700`, `JetBrains Mono:400`.
  - `performance.getEntriesByType('resource')` origins: strictly `["http://127.0.0.1:5065"]` (no jsDelivr, no Google Fonts, no external CDN requests).
  - Console check: **0 CSP violations**, **0 uncaught JS errors** (only the expected pre-login `GET /api/auth/me -> 401` on the unauthenticated `/login` route).

---

## 4. Rollout Guidance for Staging & Production

1. Keep `CSP_REPORT_ONLY=false` in staging and production once deployed on the target domain; optionally toggle `CSP_REPORT_ONLY=true` temporarily during initial reverse-proxy bring-up (`server/src/index.js` logs a startup warning `config.csp_report_only_active` so report-only mode cannot remain silent).
2. Ensure `CLIENT_ORIGIN` uses exact `https://` origin(s) in staging/production (e.g., `https://staging.example.com`) so `buildCspDirectives()` automatically emits `wss://<host>` in `connect-src` and enables `upgrade-insecure-requests`.
