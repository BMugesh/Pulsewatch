import { getConfig } from '../config/env.js';
import { validateSessionToken } from '../services/authService.js';
import { unauthorizedError } from '../utils/errors.js';

export function buildCookieOptions(expiresAt = null) {
  const config = getConfig();
  const options = {
    httpOnly: true,
    secure: config.isProduction,
    sameSite: 'lax',
    path: '/',
  };
  if (expiresAt) {
    options.expires = expiresAt;
  }
  return options;
}

export async function requireAuth(req, res, next) {
  try {
    const config = getConfig();
    const rawSid = req.cookies?.[config.SESSION_COOKIE_NAME];
    if (!rawSid) {
      throw unauthorizedError('Authentication required');
    }

    const principal = await validateSessionToken(rawSid);
    if (!principal) {
      res.clearCookie(config.SESSION_COOKIE_NAME, buildCookieOptions());
      throw unauthorizedError('Session expired or invalid');
    }

    if (principal.renewed) {
      res.cookie(config.SESSION_COOKIE_NAME, rawSid, buildCookieOptions(principal.expiresAt));
    }

    req.principal = principal;
    next();
  } catch (err) {
    next(err);
  }
}
