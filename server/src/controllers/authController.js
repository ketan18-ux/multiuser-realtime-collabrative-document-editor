import { sessionCookieOptions } from '../utils/cookies.js';

export function createAuthController({ authService, config }) {
  function setSessionCookie(res, session) {
    const maxAgeMs = session.remember ? session.expiresAt.getTime() - Date.now() : undefined;
    res.cookie(
      config.auth.cookieName,
      session.token,
      sessionCookieOptions(config.auth, { maxAgeMs }),
    );
  }

  function clearSessionCookie(res) {
    res.clearCookie(config.auth.cookieName, sessionCookieOptions(config.auth));
  }

  return {
    async register(req, res) {
      const user = await authService.register(req.validated.body);
      const session = await authService.createSession(user, { remember: false });
      setSessionCookie(res, session);
      res.status(201).json({ user, session: { expiresAt: session.expiresAt.toISOString() } });
    },

    async login(req, res) {
      const { user, session } = await authService.login(req.validated.body);
      setSessionCookie(res, session);
      res.json({
        user,
        session: { expiresAt: session.expiresAt.toISOString(), remember: session.remember },
      });
    },

    async logout(req, res) {
      const token = req.cookies?.[config.auth.cookieName];
      if (token) {
        try {
          const { session } = await authService.verifyToken(token);
          await authService.logout(session.id);
        } catch {}
      }
      clearSessionCookie(res);
      res.status(204).end();
    },

    me(req, res) {
      res.json({ user: req.user, session: { expiresAt: req.session.expiresAt } });
    },
  };
}
