import crypto from 'node:crypto';
import bcrypt from 'bcryptjs';
import { AUTH_POLICY } from '../config/constants.js';
import { getConfig } from '../config/env.js';
import { Session } from '../db/models/Session.js';
import { User } from '../db/models/User.js';
import { lockedError, unauthorizedError } from '../utils/errors.js';
import { logger } from '../utils/logger.js';

// Precomputed dummy hash to keep timing uniform when email does not exist
const DUMMY_PASSWORD_HASH = '$2a$12$R9h/cIPz0gi.URNNX3kh2OPST9/PgBkqquzi.Ss7KIUgO2t0jWMUW';

export function hashSessionId(rawSid) {
  return crypto.createHash('sha256').update(rawSid).digest('hex');
}

export function formatUser(userDoc) {
  return {
    id: userDoc._id.toString(),
    email: userDoc.email,
    role: userDoc.role,
    createdAt: userDoc.createdAt.toISOString(),
  };
}

export async function loginWithPassword({ email, password }) {
  const config = getConfig();
  const normalizedEmail = email.trim().toLowerCase();
  const user = await User.findOne({ email: normalizedEmail });

  if (!user) {
    await bcrypt.compare(password, DUMMY_PASSWORD_HASH);
    logger.warn('auth.login.failed', { reason: 'unknown_user' });
    throw unauthorizedError('Invalid email or password');
  }

  const now = new Date();
  if (user.lockedUntil && user.lockedUntil > now) {
    const remainingSeconds = Math.ceil((user.lockedUntil.getTime() - now.getTime()) / 1000);
    logger.warn('auth.login.locked', { userId: user._id.toString() });
    throw lockedError('Account temporarily locked due to failed login attempts', remainingSeconds);
  }

  const passwordValid = await bcrypt.compare(password, user.passwordHash);
  if (!passwordValid) {
    const failNow = new Date();
    const candidateLockUntil = new Date(failNow.getTime() + AUTH_POLICY.LOCKOUT_DURATION_MS);
    const updatedUser = await User.findOneAndUpdate(
      {
        _id: user._id,
        $or: [{ lockedUntil: null }, { lockedUntil: { $lte: failNow } }],
      },
      [
        {
          $set: {
            failedLoginCount: {
              $add: [
                {
                  $cond: [
                    {
                      $and: [
                        { $ne: ['$lockedUntil', null] },
                        { $lte: ['$lockedUntil', failNow] },
                      ],
                    },
                    0,
                    '$failedLoginCount',
                  ],
                },
                1,
              ],
            },
            updatedAt: failNow,
          },
        },
        {
          $set: {
            lockedUntil: {
              $cond: [
                { $gte: ['$failedLoginCount', AUTH_POLICY.LOCKOUT_THRESHOLD] },
                candidateLockUntil,
                null,
              ],
            },
          },
        },
      ],
      { returnDocument: 'after', lean: true, updatePipeline: true }
    );

    if (!updatedUser) {
      const fresh = await User.findById(user._id).select('lockedUntil').lean();
      const lockExpiry = fresh?.lockedUntil ? new Date(fresh.lockedUntil) : candidateLockUntil;
      const remainingSeconds = Math.max(
        1,
        Math.ceil((lockExpiry.getTime() - failNow.getTime()) / 1000)
      );
      logger.warn('auth.login.locked', { userId: user._id.toString() });
      throw lockedError(
        'Account temporarily locked due to failed login attempts',
        remainingSeconds
      );
    }

    const failCount = updatedUser.failedLoginCount;
    const isNowLocked = Boolean(updatedUser.lockedUntil && updatedUser.lockedUntil > failNow);

    logger.warn('auth.login.failed', {
      userId: user._id.toString(),
      failedLoginCount: failCount,
      locked: isNowLocked,
    });

    if (isNowLocked) {
      const remainingSeconds = Math.max(
        1,
        Math.ceil((new Date(updatedUser.lockedUntil).getTime() - failNow.getTime()) / 1000)
      );
      throw lockedError(
        'Account temporarily locked due to failed login attempts',
        remainingSeconds
      );
    }
    throw unauthorizedError('Invalid email or password');
  }

  const loginNow = new Date();
  const clearedLock = await User.findOneAndUpdate(
    {
      _id: user._id,
      $or: [
        {
          lockedUntil: null,
          failedLoginCount: { $lt: AUTH_POLICY.LOCKOUT_THRESHOLD },
        },
        {
          lockedUntil: { $ne: null, $lte: loginNow },
        },
      ],
    },
    {
      $set: {
        failedLoginCount: 0,
        lockedUntil: null,
        updatedAt: loginNow,
      },
    },
    { returnDocument: 'after', lean: true }
  );

  if (!clearedLock) {
    const fresh = await User.findById(user._id).select('lockedUntil').lean();
    const remainingSeconds = fresh?.lockedUntil
      ? Math.max(1, Math.ceil((fresh.lockedUntil.getTime() - loginNow.getTime()) / 1000))
      : Math.ceil(AUTH_POLICY.LOCKOUT_DURATION_MS / 1000);
    logger.warn('auth.login.locked', { userId: user._id.toString() });
    throw lockedError('Account temporarily locked due to failed login attempts', remainingSeconds);
  }

  const rawSid = crypto.randomBytes(32).toString('hex');
  const sidHash = hashSessionId(rawSid);
  const expiresAt = new Date(loginNow.getTime() + config.SESSION_TTL_MS);

  const session = await Session.create({
    sidHash,
    userId: user._id,
    ownerId: user._id,
    expiresAt,
    createdAt: loginNow,
    lastActivityAt: loginNow,
  });

  logger.info('auth.login.success', {
    userId: user._id.toString(),
    sessionId: session._id.toString(),
  });

  return {
    rawSid,
    expiresAt,
    sessionId: session._id.toString(),
    user: formatUser(user),
  };
}

export async function validateSessionToken(rawSid) {
  if (typeof rawSid !== 'string' || rawSid.length < 32) {
    return null;
  }

  const config = getConfig();
  const sidHash = hashSessionId(rawSid);
  const now = new Date();
  const session = await Session.findOne({ sidHash, expiresAt: { $gt: now } });

  if (!session) {
    return null;
  }

  const user = await User.findById(session.userId);
  if (!user) {
    await Session.deleteOne({ _id: session._id }).catch(() => {});
    return null;
  }

  // Sliding session renewal when > 25% of TTL has elapsed since lastActivityAt
  const elapsedMs = now.getTime() - session.lastActivityAt.getTime();
  let nextExpiresAt = session.expiresAt;
  let renewed = false;
  if (elapsedMs > config.SESSION_TTL_MS * 0.25) {
    nextExpiresAt = new Date(now.getTime() + config.SESSION_TTL_MS);
    renewed = true;
    await Session.updateOne(
      { _id: session._id },
      { $set: { expiresAt: nextExpiresAt, lastActivityAt: now } }
    ).catch(() => {});
  }

  return {
    sessionId: session._id.toString(),
    userId: user._id,
    ownerId: session.ownerId,
    expiresAt: nextExpiresAt,
    renewed,
    user: formatUser(user),
  };
}

export async function destroySessionToken(rawSid) {
  if (typeof rawSid !== 'string' || rawSid.length === 0) {
    return null;
  }
  const sidHash = hashSessionId(rawSid);
  const deleted = await Session.findOneAndDelete({ sidHash });
  if (deleted) {
    logger.info('auth.logout', {
      userId: deleted.userId.toString(),
      sessionId: deleted._id.toString(),
    });
    return deleted._id.toString();
  }
  return null;
}

export async function changeUserPassword({ userId, currentSessionId, currentPassword, newPassword }) {
  const user = await User.findById(userId);
  if (!user) {
    throw unauthorizedError('Authentication required');
  }

  const match = await bcrypt.compare(currentPassword, user.passwordHash);
  if (!match) {
    logger.warn('auth.password_change.failed', { userId: user._id.toString() });
    throw unauthorizedError('Current password is incorrect');
  }

  const now = new Date();
  user.passwordHash = await bcrypt.hash(newPassword, AUTH_POLICY.BCRYPT_ROUNDS);
  user.updatedAt = now;
  await user.save();

  // Revoke all other sessions for this user
  await Session.deleteMany({
    userId: user._id,
    _id: { $ne: currentSessionId },
  });

  logger.info('auth.password_change.success', { userId: user._id.toString() });
}
