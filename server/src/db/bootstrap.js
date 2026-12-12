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
  { name: 'users', model: User, schema: usersJsonSchema },
  { name: 'sessions', model: Session, schema: sessionsJsonSchema },
  { name: 'monitors', model: Monitor, schema: monitorsJsonSchema },
  { name: 'pinglogs', model: PingLog, schema: pingLogsJsonSchema },
];

async function ensureCollectionValidator(db, collectionName, jsonSchema) {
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
}

export async function bootstrapDatabase() {
  const db = mongoose.connection.db;
  if (!db) {
    throw new Error('Database connection is not ready for bootstrap');
  }

  for (const { name, model, schema } of COLLECTIONS) {
    await ensureCollectionValidator(db, name, schema);
    await model.createIndexes();
  }

  logger.info('db.bootstrap.complete', {
    collections: COLLECTIONS.map((c) => c.name),
  });
}
