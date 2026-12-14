import { rateLimit } from 'express-rate-limit';
import { ERROR_CODES } from '@collab-editor/shared/constants';

function limiter({ windowMs, limit, skipSuccessfulRequests, message }) {
  return rateLimit({
    windowMs,
    limit,
    skipSuccessfulRequests,
    standardHeaders: 'draft-7',
    legacyHeaders: false,
    handler: (_req, res) => {
      res.status(429).json({ error: { code: ERROR_CODES.RATE_LIMITED, message } });
    },
  });
}

/** Limits failed login attempts per IP. Successful logins are not counted. */
export function createLoginRateLimiter(rateLimitConfig) {
  return limiter({
    windowMs: rateLimitConfig.windowMs,
    limit: rateLimitConfig.max,
    skipSuccessfulRequests: true,
    message: 'Too many login attempts. Please wait a few minutes and try again.',
  });
}

/** Limits account creation per IP. */
export function createRegisterRateLimiter(rateLimitConfig) {
  return limiter({
    windowMs: rateLimitConfig.windowMs,
    limit: rateLimitConfig.max,
    skipSuccessfulRequests: false,
    message: 'Too many registration attempts. Please try again later.',
  });
}
