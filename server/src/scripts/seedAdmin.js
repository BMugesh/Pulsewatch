import path from 'node:path';
import { pathToFileURL } from 'node:url';
import bcrypt from 'bcryptjs';
import { AUTH_POLICY } from '../config/constants.js';
import { getConfig } from '../config/env.js';
import { connectDatabase, disconnectDatabase } from '../db/connection.js';
import { bootstrapDatabase, verifyDatabaseReady } from '../db/bootstrap.js';
import { User } from '../db/models/User.js';
import { logger } from '../utils/logger.js';

export async function seedAdmin({ email, password, resetPassword = false } = {}) {
  const adminEmail = (email || process.env.ADMIN_EMAIL || '').trim().toLowerCase();
  const adminPassword = password || process.env.ADMIN_PASSWORD || '';

  if (!adminEmail || !adminEmail.includes('@')) {
    throw new Error('ADMIN_EMAIL must be a valid email address');
  }
  if (
    adminPassword.length < AUTH_POLICY.PASSWORD_MIN_LENGTH ||
    adminPassword.length > AUTH_POLICY.PASSWORD_MAX_LENGTH
  ) {
    throw new Error(
      `ADMIN_PASSWORD must be between ${AUTH_POLICY.PASSWORD_MIN_LENGTH} and ${AUTH_POLICY.PASSWORD_MAX_LENGTH} characters`
    );
  }

  const existing = await User.findOne({ email: adminEmail });
  if (existing) {
    if (resetPassword) {
      existing.passwordHash = await bcrypt.hash(adminPassword, AUTH_POLICY.BCRYPT_ROUNDS);
      existing.failedLoginCount = 0;
      existing.lockedUntil = null;
      existing.updatedAt = new Date();
      await existing.save();
      logger.info('seed.admin.password_updated', { userId: existing._id.toString() });
    } else {
      logger.info('seed.admin.exists', { userId: existing._id.toString() });
    }
    return existing;
  }

  const existingAny = await User.countDocuments();
  if (existingAny > 0) {
    throw new Error('MVP single-admin constraint: an admin account already exists');
  }

  const passwordHash = await bcrypt.hash(adminPassword, AUTH_POLICY.BCRYPT_ROUNDS);
  const now = new Date();
  const user = await User.create({
    email: adminEmail,
    passwordHash,
    role: 'admin',
    failedLoginCount: 0,
    lockedUntil: null,
    createdAt: now,
    updatedAt: now,
  });

  logger.info('seed.admin.created', { userId: user._id.toString() });
  return user;
}

const isCli =
  process.argv[1] &&
  import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;

if (isCli) {
  (async () => {
    try {
      getConfig();
      await connectDatabase();
      if (process.argv.includes('--bootstrap')) {
        await bootstrapDatabase();
      } else {
        await verifyDatabaseReady();
      }
      const resetFlag = process.argv.includes('--reset-password');
      await seedAdmin({ resetPassword: resetFlag });
      await disconnectDatabase();
      process.exit(0);
    } catch (err) {
      console.error(`Admin seed failed: ${err.message}`);
      await disconnectDatabase().catch(() => {});
      process.exit(1);
    }
  })();
}
