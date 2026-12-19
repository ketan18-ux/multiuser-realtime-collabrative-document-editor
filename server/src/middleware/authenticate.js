import { HttpError } from '../utils/httpError.js';
import { sessionCookieOptions } from '../utils/cookies.js';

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
        const { maxAge: _ignored, ...options } = sessionCookieOptions(config.auth);
        res.clearCookie(config.auth.cookieName, options);
      }
      return next(error);
    }
  };
}
