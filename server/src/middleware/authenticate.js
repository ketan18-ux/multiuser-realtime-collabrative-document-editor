import { HttpError } from '../utils/httpError.js';
import { sessionCookieOptions } from '../utils/cookies.js';

/**
 * Express middleware protecting private routes. Reads the JWT from the
 * HTTP-only session cookie, verifies signature + expiry + server-side session,
 * and exposes `req.user` and `req.session` to downstream handlers.
 */
export function createAuthenticate({ authService, config }) {
  return async function authenticate(req, res, next) {
    const token = req.cookies?.[config.auth.cookieName];
    if (!token) {
      return next(HttpError.unauthorized());
    }
    try {
      const { user, session } = await authService.verifyToken(token);
      req.user = user;
      req.session = session;
      return next();
    } catch (error) {
      if (error instanceof HttpError && error.status === 401) {
        // Remove the unusable cookie so the browser stops sending it.
        const { maxAge: _ignored, ...options } = sessionCookieOptions(config.auth);
        res.clearCookie(config.auth.cookieName, options);
      }
      return next(error);
    }
  };
}
