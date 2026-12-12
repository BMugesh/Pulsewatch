import mongoose from 'mongoose';
import {
  monitorsJsonSchema,
  pingLogsJsonSchema,
  sessionsJsonSchema,
  usersJsonSchema,
} from './jsonSchemas.js';
import { User } from './models/User.js';
import { Session } from './models/Session.js';
import { Monitor } from './models/Monitor.js';
import { PingLog } from './models/PingLog.js';
import { logger } from '../utils/logger.js';

const COLLECTIONS = [
  {
    name: 'users',
    model: User,
    schema: usersJsonSchema,
    requiredIndexes: ['users_email_unique'],
  },
  {
    name: 'sessions',
    model: Session,
    schema: sessionsJsonSchema,
    requiredIndexes: ['sessions_sid_unique', 'sessions_ttl', 'sessions_user_id'],
  },
  {
    name: 'monitors',
    model: Monitor,
    schema: monitorsJsonSchema,
    requiredIndexes: [
      'M2_active_live',
      'M3_created_desc',
      'M4_owner_url_method_unique',
      'M5_owner_active_created',
      'M6_owner_deleted_created',
    ],
  },
  {
    name: 'pinglogs',
    model: PingLog,
    schema: pingLogsJsonSchema,
    requiredIndexes: [
      'P1_monitor_checked_id_desc',
      'P2_checkedAt_ttl',
      'P3_checkId_unique',
      'P4_owner_checked_id_desc',
    ],
  },
];

function isPermissionError(err) {
  return err?.code === 13 || err?.codeName === 'Unauthorized';
}

function wrapDbAdminError(err, actionLabel) {
  if (isPermissionError(err)) {
    const wrapped = new Error(
      `Database authorization failed during ${actionLabel}: database bootstrap requires collection/index admin privileges on the target database. Run "npm run db:bootstrap" with elevated privileges before starting runtime with a readWrite-only user.`
    );
    wrapped.code = 'DB_BOOTSTRAP_UNAUTHORIZED';
    wrapped.cause = err;
    return wrapped;
  }
  return err;
}

async function ensureCollectionValidator(db, collectionName, jsonSchema) {
  try {
    const existing = await db.listCollections({ name: collectionName }).toArray();
    if (existing.length === 0) {
      try {
        await db.createCollection(collectionName, {
          validator: { $jsonSchema: jsonSchema },
          validationLevel: 'strict',
          validationAction: 'error',
        });
        return;
      } catch (err) {
        if (err?.code !== 48) {
          throw err;
        }
      }
    }
    await db.command({
      collMod: collectionName,
      validator: { $jsonSchema: jsonSchema },
      validationLevel: 'strict',
      validationAction: 'error',
    });
  } catch (err) {
    throw wrapDbAdminError(err, `schema validation setup on "${collectionName}"`);
  }
}

export async function bootstrapDatabase() {
  const db = mongoose.connection.db;
  if (!db) {
    throw new Error('Database connection is not ready for bootstrap');
  }

  for (const { name, model, schema } of COLLECTIONS) {
    await ensureCollectionValidator(db, name, schema);
    try {
      await model.createIndexes();
    } catch (err) {
      throw wrapDbAdminError(err, `index creation on "${name}"`);
    }
  }

  logger.info('db.bootstrap.complete', {
    collections: COLLECTIONS.map((c) => c.name),
  });
}

/**
 * Read-only startup verification requiring only readWrite/list privileges.
 * Fails fast with actionable guidance if collections, validators, or indexes are missing.
 */
export async function verifyDatabaseReady() {
  const db = mongoose.connection.db;
  if (!db) {
    throw new Error('Database connection is not ready for schema verification');
  }

  let existingInfos;
  try {
    existingInfos = await db.listCollections().toArray();
  } catch (err) {
    if (isPermissionError(err)) {
      const wrapped = new Error(
        'Database authorization failed while verifying schema readiness: ensure the runtime user has readWrite permissions on the target database.'
      );
      wrapped.code = 'DB_RUNTIME_UNAUTHORIZED';
      throw wrapped;
    }
    throw err;
  }

  const infoByName = new Map(existingInfos.map((info) => [info.name, info]));
  const missingCollections = [];
  const missingValidators = [];
  const missingIndexes = [];

  for (const { name, model, requiredIndexes } of COLLECTIONS) {
    const info = infoByName.get(name);
    if (!info) {
      missingCollections.push(name);
      continue;
    }
    if (!info.options?.validator?.$jsonSchema) {
      missingValidators.push(name);
    }

    let indexes;
    try {
      indexes = await model.collection.indexes();
    } catch (err) {
      if (isPermissionError(err)) {
        const wrapped = new Error(
          `Database authorization failed while inspecting indexes on "${name}": ensure the runtime user has readWrite permissions on the target database.`
        );
        wrapped.code = 'DB_RUNTIME_UNAUTHORIZED';
        throw wrapped;
      }
      throw err;
    }

    const indexNames = new Set(indexes.map((idx) => idx.name));
    for (const reqIdx of requiredIndexes) {
      if (!indexNames.has(reqIdx)) {
        missingIndexes.push(`${name}.${reqIdx}`);
      }
    }
  }

  if (
    missingCollections.length > 0 ||
    missingValidators.length > 0 ||
    missingIndexes.length > 0
  ) {
    const parts = [];
    if (missingCollections.length > 0) {
      parts.push(`missing collections [${missingCollections.join(', ')}]`);
    }
    if (missingValidators.length > 0) {
      parts.push(`missing $jsonSchema validators on [${missingValidators.join(', ')}]`);
    }
    if (missingIndexes.length > 0) {
      parts.push(`missing indexes [${missingIndexes.join(', ')}]`);
    }
    const err = new Error(
      `Database schema is not initialized (${parts.join('; ')}). Run "npm run db:bootstrap" with database admin privileges before starting the server.`
    );
    err.code = 'DB_NOT_INITIALIZED';
    throw err;
  }

  logger.info('db.schema.verified', {
    collections: COLLECTIONS.map((c) => c.name),
  });
}
