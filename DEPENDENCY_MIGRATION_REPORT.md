# PulseWatch Dependency Security & Migration Report

**Date:** 2026-12-12  
**Runtime Verified:** Windows, Node.js `v24.12.0`, npm `11.6.2`  
**Status Summary:**
- Code-level remediation: `[PASS]`
- Local verification: `[PASS]`
- Staging deployment verification: `[BLOCKED]` (staging environment not yet deployed)
- Production verification: `[BLOCKED]` (production environment not yet deployed)

---

## 1. Investigation Summary

At baseline (see [SECURITY_HARDENING_BASELINE.md](file:///c:/Mugi/Projects/Pulsewatch/SECURITY_HARDENING_BASELINE.md)), `package.json` specs (`mongoose@^8.9.5`, `zod@^3.24.1`) had resolved via `package-lock.json` to `mongoose@8.24.13` (transitively `mongodb@6.20.0`) and `zod@3.25.76`.

Baseline audits returned:
- `npm audit --omit=dev` (Exit 1): **3 production vulnerabilities (2 critical, 1 high)**
- `npm audit` (Exit 1): **11 total vulnerabilities (6 critical, 2 high, 3 moderate)**

### Why Major Upgrades Were Necessary
1. **`mongoose` (`8.x` -> `9.13.4`):** `mongoose@8.24.13` was the latest release on the 8.x train and pinned `mongodb@~6.20.0`. The reported `mongodb` advisories (`GHSA-qmhq-mh7j-xr7c`, `GHSA-77w5-j825-v4qm`, `GHSA-c5cf-gf4q-92vj`) required `mongodb >=7.9.0`, which is only shipped in `mongoose@9.x`. No non-breaking 8.x patch existed.
2. **`zod` (`3.x` -> `4.6.7`):** `zod@3.25.76` was affected by `GHSA-mrhx-c7xc-m3w5` requiring `zod >=4.6.6`. No 3.x patch existed.
3. **Dev Dependencies (`mongodb-memory-server`, `vitest`):** `mongodb-memory-server@10.4.3` pulled `mongodb@6.22.0` (`12.0.0` uses `mongodb@7.10.0`), and `vitest@2.1.9` pulled vulnerable `@vitest/mocker`, `tinypool`, `vite-node`, `vite@<=6.4.3`, and `esbuild@<=0.24.2` chains (`vitest@4.1.12` eliminated all 8 dev advisories).
4. **Frontend Local Bundle Dependencies (Phase 2):** Installed `three@^0.169.0` (`0.169.0`), `@fontsource/inter@^5.3.1` (`5.3.1`), and `@fontsource/jetbrains-mono@^5.3.1` (`5.3.1`) to remove runtime CDN dependencies without introducing any advisories.

---

## 2. Package Version Changes

| Package | Workspace | Role | Before (`package.json` / Installed) | After (`package.json` / Installed) | Advisories Resolved |
|---|---|---|---|---|---|
| `mongoose` | `@pulsewatch/server` | prod | `^8.9.5` / `8.24.13` (`mongodb@6.20.0`) | `^9.13.4` / `9.13.4` (`mongodb@7.9.1`) | `GHSA-qmhq-mh7j-xr7c`, `GHSA-77w5-j825-v4qm`, `GHSA-c5cf-gf4q-92vj` |
| `zod` | `@pulsewatch/server` | prod | `^3.24.1` / `3.25.76` | `^4.6.7` / `4.6.7` | `GHSA-mrhx-c7xc-m3w5` |
| `mongodb-memory-server` | `@pulsewatch/server` | dev | `^10.1.4` / `10.4.3` (`mongodb@6.22.0`) | `^12.0.0` / `12.0.0` (`mongodb@7.10.0`) | Dev `mongodb` chain |
| `vitest` | `@pulsewatch/server` | dev | `^2.1.8` / `2.1.9` | `^4.1.12` / `4.1.12` | Dev `esbuild`/`vite`/`vitest` chain |
| `vitest` | `@pulsewatch/client` | dev | `^2.1.8` / `2.1.9` | `^4.1.12` / `4.1.12` | Dev `esbuild`/`vite`/`vitest` chain |
| `three` | `@pulsewatch/client` | prod | Not installed (CDN `0.169.0`) | `^0.169.0` / `0.169.0` | Eliminates external jsDelivr CDN dependency |
| `@fontsource/inter` | `@pulsewatch/client` | prod | Not installed (Google Fonts CDN) | `^5.3.1` / `5.3.1` | Eliminates external Google Fonts CDN dependency |
| `@fontsource/jetbrains-mono` | `@pulsewatch/client` | prod | Not installed (Google Fonts CDN) | `^5.3.1` / `5.3.1` | Eliminates external Google Fonts CDN dependency |

---

## 3. Code Compatibility Remediation

### 3.1 Mongoose 9 (`server`)
Reviewed connection handling, schemas (`User`, `Session`, `Monitor`, `PingLog`), middleware/hooks, `$jsonSchema` bootstrap validators, indexes, atomic `findOneAndUpdate`, pagination, and aggregations:
- **Deprecated Option Fix:** Mongoose 9 logs deprecation warnings when `{ new: true }` is passed to `findOneAndUpdate`. Updated all 4 call sites to `{ returnDocument: 'after', lean: true }` with zero change to return values or query semantics:
  - [persistenceWriter.js](file:///c:/Mugi/Projects/Pulsewatch/server/src/engine/persistenceWriter.js#L136-L153) (line 152)
  - [monitorService.js](file:///c:/Mugi/Projects/Pulsewatch/server/src/services/monitorService.js#L214-L352) (lines 227, 302, 351)
- **Schema & Database Compatibility:** Existing schemas (`strict: 'throw'`, `timestamps`, compound indexes, `P2_checkedAt_ttl` TTL index) and MongoDB `$jsonSchema` collection validators remain intact and backward-compatible with stored documents.
- **Test Harness (`mongodb-memory-server@12.0.0`):** Pinned `"config": { "mongodbMemoryServer": { "version": "7.0.24" } }` in root [package.json](file:///c:/Mugi/Projects/Pulsewatch/package.json#L29-L33) and [server/package.json](file:///c:/Mugi/Projects/Pulsewatch/server/package.json#L35-L39), and added an `EPERM` fallback in [testDb.js](file:///c:/Mugi/Projects/Pulsewatch/server/tests/helpers/testDb.js) for Windows hosts holding a lock on cached `7.0.24` binaries (using local cached `mongod-7.0.16.exe` only when `EPERM` prevents extracting `7.0.24`).

### 3.2 Zod 4 (`server`)
Reviewed all Zod schemas across environment config, auth routes, and monitor validation:
- **Transform Exception Behavior ([env.js](file:///c:/Mugi/Projects/Pulsewatch/server/src/config/env.js#L13-L25)):** In Zod 4, throwing a plain `Error` inside `.transform()` escapes `safeParse()` as an uncaught exception rather than producing a `ZodError` validation issue. Updated `booleanFlagSchema` to record `ctx.addIssue({ code: 'custom', message: ... })` and return `z.NEVER`, and replaced deprecated `z.ZodIssueCode.custom` with `'custom'`.
- **Removed `{ invalid_type_error }` Parameter ([monitorValidator.js](file:///c:/Mugi/Projects/Pulsewatch/server/src/validators/monitorValidator.js#L26-L59)):** Zod 4 ignores the removed Zod 3 `{ invalid_type_error }` option on `z.number()` / `z.boolean()`, reverting to generic type errors. Added helper `typedError(message)` using Zod 4's `{ error: (issue) => (issue.input === undefined ? 'Required' : message) }` and replaced `z.ZodIssueCode.custom` with `'custom'`.
- **Regression Tests Added:** Added explicit Zod 4 regression tests in [configAndDb.test.js](file:///c:/Mugi/Projects/Pulsewatch/server/tests/configAndDb.test.js) (invalid boolean strings throwing clean config validation error instead of raw transform error) and [authAndMonitors.test.js](file:///c:/Mugi/Projects/Pulsewatch/server/tests/authAndMonitors.test.js) (verifying custom field messages `'interval must be an integer'`, `'timeout must be an integer'`, `'expectedStatus must be an integer'`, `'isActive must be a boolean'`).

---

## 4. Verification Results (Post-Final Edit)

| Check | Command | Exit Code | Result |
|---|---|---|---|
| Production Vulnerability Audit | `npm audit --omit=dev` | `0` | `found 0 vulnerabilities` |
| Full Vulnerability Audit | `npm audit` | `0` | `found 0 vulnerabilities` |
| Dependency Tree Check | `npm ls mongoose mongodb zod three @fontsource/inter @fontsource/jetbrains-mono mongodb-memory-server vitest` | `0` | Clean resolved tree (`mongoose@9.13.4` -> `mongodb@7.9.1`, `zod@4.6.7`, `three@0.169.0`, `vitest@4.1.12`) |
| Server Test Suite | `npm --workspace=server test` (via `npm test`) | `0` | **5 files, 25/25 tests passed** (`50.24s`), 0 deprecation warnings |
| Client Test Suite | `npm --workspace=client test` (via `npm test`) | `0` | **1 file, 9/9 tests passed** (`12.43s`) |
| ESLint | `npm run lint` | `0` | 0 errors, 0 warnings |
| Production Frontend Build | `npm run build` | `0` | 610 modules transformed in `7.13s` |

---

## 5. Remaining Advisories & Actions

- **Unresolved Critical/High Production Vulnerabilities:** `0` (`npm audit --omit=dev` clean).
- **Unresolved Total Vulnerabilities:** `0` (`npm audit` clean).
- **Operational Action:** Re-run `npm ci` cleanly in CI/CD and staging build pipelines using the updated [package-lock.json](file:///c:/Mugi/Projects/Pulsewatch/package-lock.json).
