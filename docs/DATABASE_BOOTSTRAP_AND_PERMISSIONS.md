# PulseWatch Database Bootstrap & Least-Privilege Permissions Runbook

**Date:** 2026-12-12  
**Related Finding:** `PW-P0-02`

---

## 1. Architectural Separation (Bootstrap vs. Runtime)

Ordinary runtime startup (`npm start` -> `server/src/index.js`) **no longer executes** administrative DDL/schema operations (`createCollection`, `collMod`, `createIndexes`).

| Phase | Entrypoint | Database Operations Executed | Required DB Privilege |
|---|---|---|---|
| **Schema & Index Bootstrap** | `npm run db:bootstrap` (`server/src/scripts/bootstrapDb.js`) | `listCollections`, `createCollection`, `collMod` (`$jsonSchema` strict), `createIndexes` across `users`, `sessions`, `monitors`, `pinglogs` | Elevated single-DB admin (`dbAdmin` + `readWrite` on target DB, or temporary Atlas admin during setup) |
| **Admin Account Seed** | `npm run seed:admin` (`server/src/scripts/seedAdmin.js`) | `verifyDatabaseReady()` + `User` query/insert/update (`--bootstrap` optional if running with admin creds) | `readWrite` on target DB (after `db:bootstrap`) |
| **Runtime Server** | `npm start` (`server/src/index.js`) | `verifyDatabaseReady()` (`listCollections`, `listIndexes`) + normal CRUD/queries/TTLs | **Least-privilege `readWrite` strictly on the target DB only** |

If `npm start` is launched against an uninitialized database (missing collection, missing `$jsonSchema` validator, or missing required index), startup fails fast with `DB_NOT_INITIALIZED` and instructs the operator to run `npm run db:bootstrap`.

---

## 2. Preserved Collections, Validators, and Indexes

`bootstrapDatabase()` (`server/src/db/bootstrap.js`) is deterministic and idempotent:
- **`users`**: `$jsonSchema` (`strict`/`error`), index `users_email_unique`
- **`sessions`**: `$jsonSchema` (`strict`/`error`), indexes `sessions_sid_unique`, `sessions_ttl` (`expireAfterSeconds: 0`), `sessions_user_id`
- **`monitors`**: `$jsonSchema` (`strict`/`error`), indexes `M2_active_live`, `M3_created_desc`, `M4_owner_url_method_unique`, `M5_owner_active_created`, `M6_owner_deleted_created`
- **`pinglogs`**: `$jsonSchema` (`strict`/`error`), indexes `P1_monitor_checked_id_desc`, `P2_checkedAt_ttl` (`3024000`s = 35 days), `P3_checkId_unique`, `P4_owner_checked_id_desc`

---

## 3. Operator Bootstrap & Least-Privilege Migration Procedure

**External Status:** **OPERATOR ACTION REQUIRED** on live MongoDB Atlas and Render.

### Step 1 — Create Two Scoped Atlas Database Users
In **MongoDB Atlas -> Security -> Database Access**:
1. **Bootstrap/Migration User** (e.g., `pulsewatch_staging_admin`):
   - Built-in roles scoped **strictly** to the target database (`pulsewatch_staging` or `pulsewatch_prod`): `readWrite` + `dbAdmin`.
   - **Never** grant `atlasAdmin`, `readWriteAnyDatabase`, or cluster-wide `root` to application credentials.
2. **Runtime Application User** (e.g., `pulsewatch_staging_app`):
   - Built-in role scoped **strictly** to the target database (`pulsewatch_staging` or `pulsewatch_prod`): **`readWrite` ONLY**.

### Step 2 — Run Deterministic Schema Bootstrap (With Bootstrap User)
From an allowlisted operator workstation or maintenance shell using the **bootstrap** `MONGODB_URI` (never commit or log the URI):
```bash
MONGODB_URI="<bootstrap-user-srv-uri>" npm run db:bootstrap
```
Expected log: `db.bootstrap.complete` listing `["users","sessions","monitors","pinglogs"]`, exiting `0`.

### Step 3 — Seed Initial Admin (One-Time)
```bash
MONGODB_URI="<runtime-or-bootstrap-uri>" ADMIN_EMAIL="admin@example.com" ADMIN_PASSWORD="<strong-password>" npm run seed:admin
```
Unset `ADMIN_EMAIL` and `ADMIN_PASSWORD` immediately afterward.

### Step 4 — Configure Runtime with Least-Privilege Credentials
1. Set Render `MONGODB_URI` to the **`readWrite`-only** runtime user (`pulsewatch_staging_app` / `pulsewatch_prod_app`) targeting the isolated database (`/pulsewatch_staging` or `/pulsewatch_prod`).
2. Confirm `ADMIN_PASSWORD` is absent from Render runtime environment variables.
3. Start/restart the service (`npm start`). Startup executes `verifyDatabaseReady()` (`db.schema.verified`) without invoking `collMod` or `createCollection`.
4. Rotate/delete any legacy `atlasAdmin` runtime credentials and remove local `server/atlas-credentials.env` once rotated.

---

## 4. Permission Failure Verification

- Calling `bootstrapDatabase()` with a `readWrite`-only user fails safely with `DB_BOOTSTRAP_UNAUTHORIZED` and instructs the operator to run `npm run db:bootstrap` with elevated privileges.
- Calling `verifyDatabaseReady()` when collections or indexes are absent fails fast with `DB_NOT_INITIALIZED` and zero secret leakage.
