import { Router } from 'express';
import { z } from 'zod';
import { AUTH_POLICY } from '../config/constants.js';
import { getConfig } from '../config/env.js';
import { buildCookieOptions, requireAuth } from '../middleware/auth.js';
import {
  changeUserPassword,
  destroySessionToken,
  loginWithPassword,
} from '../services/authService.js';
import { parseWithSchema } from '../utils/validation.js';

const loginSchema = z
  .object({
    email: z.string().trim().email('Valid email is required').max(320),
    password: z.string().min(1, 'Password is required').max(AUTH_POLICY.PASSWORD_MAX_LENGTH),
  })
  .strict();

const changePasswordSchema = z
  .object({
    currentPassword: z
      .string()
      .min(1, 'Current password is required')
      .max(AUTH_POLICY.PASSWORD_MAX_LENGTH),
    newPassword: z
      .string()
      .min(
        AUTH_POLICY.PASSWORD_MIN_LENGTH,
        `New password must be at least ${AUTH_POLICY.PASSWORD_MIN_LENGTH} characters`
      )
      .max(AUTH_POLICY.PASSWORD_MAX_LENGTH),
  })
  .strict();

export function createAuthRouter({ loginLimiter, onSessionRevoked = null }) {
  const router = Router();

  router.post('/login', loginLimiter, async (req, res, next) => {
    try {
      const config = getConfig();
      const input = parseWithSchema(loginSchema, req.body || {});
      const result = await loginWithPassword(input);
      res.cookie(
        config.SESSION_COOKIE_NAME,
        result.rawSid,
        buildCookieOptions(result.expiresAt)
      );
      res.status(200).json({ user: result.user });
    } catch (err) {
      next(err);
    }
  });

  router.post('/logout', requireAuth, async (req, res, next) => {
    try {
      const config = getConfig();
      const rawSid = req.cookies?.[config.SESSION_COOKIE_NAME];
      const sessionId = await destroySessionToken(rawSid);
      const revokedId = sessionId || req.principal?.sessionId;
      if (revokedId && onSessionRevoked) {
        onSessionRevoked(revokedId);
      }
      res.clearCookie(config.SESSION_COOKIE_NAME, buildCookieOptions());
      res.status(204).send();
    } catch (err) {
      next(err);
    }
  });

  router.get('/me', requireAuth, (req, res) => {
    res.status(200).json({ user: req.principal.user });
  });

  router.post('/change-password', requireAuth, loginLimiter, async (req, res, next) => {
    try {
      const input = parseWithSchema(changePasswordSchema, req.body || {});
      await changeUserPassword({
        userId: req.principal.userId,
        currentSessionId: req.principal.sessionId,
        currentPassword: input.currentPassword,
        newPassword: input.newPassword,
      });
      if (onSessionRevoked) {
        onSessionRevoked(null, req.principal.userId.toString(), req.principal.sessionId);
      }
      res.status(204).send();
    } catch (err) {
      next(err);
    }
  });

  return router;
}
