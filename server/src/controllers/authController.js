import { sessionCookieOptions } from '../utils/cookies.js';

/** HTTP layer for authentication. Business logic lives in services/authService.js. */
export function createAuthController({ authService, config }) {
  function setSessionCookie(res, session) {
    const maxAgeMs = session.remember ? session.expiresAt.getTime() - Date.now() : undefined;
    res.cookie(config.auth.cookieName, session.token, sessionCookieOptions(config.auth, { maxAgeMs }));
  }

  function clearSessionCookie(res) {
    res.clearCookie(config.auth.cookieName, sessionCookieOptions(config.auth));
  }

  return {
    /** POST /api/auth/register - creates the account and signs the user in. */
    async register(req, res) {
      const user = await authService.register(req.validated.body);
      const session = await authService.createSession(user, { remember: false });
      setSessionCookie(res, session);
      res.status(201).json({ user, session: { expiresAt: session.expiresAt.toISOString() } });
    },

    /** POST /api/auth/login */
    async login(req, res) {
      const { user, session } = await authService.login(req.validated.body);
      setSessionCookie(res, session);
      res.json({
        user,
        session: { expiresAt: session.expiresAt.toISOString(), remember: session.remember },
      });
    },

    /** POST /api/auth/logout - revokes the server-side session and clears the cookie. */
    async logout(req, res) {
      const token = req.cookies?.[config.auth.cookieName];
      if (token) {
        try {
          const { session } = await authService.verifyToken(token);
          await authService.logout(session.id);
        } catch {
          // Token already invalid or expired: nothing to revoke.
        }
      }
      clearSessionCookie(res);
      res.status(204).end();
    },

    /** GET /api/auth/me */
    me(req, res) {
      res.json({ user: req.user, session: { expiresAt: req.session.expiresAt } });
    },
  };
}
