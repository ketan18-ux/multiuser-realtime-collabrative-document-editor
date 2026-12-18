import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import { ERROR_CODES } from '@collab-editor/shared/constants';
import { HttpError } from '../utils/httpError.js';
import { newId, isUuid } from '../utils/ids.js';
import { parseCookieHeader } from '../utils/cookies.js';
import { DatabaseConflictError } from '../database/databaseUtils.js';

const JWT_ALGORITHM = 'HS256';

/**
 * Authentication service: registration, credential verification and session
 * tokens. Independent of Express so the same token verification can be reused
 * by other transports (e.g. the WebSocket server planned for E4).
 */
export function createAuthService({ db, config }) {
  const { auth } = config;
  const allowedEmailSet = Array.isArray(auth.allowedEmails) && auth.allowedEmails.length > 0
    ? new Set(auth.allowedEmails.map((e) => String(e).trim().toLowerCase()).filter(Boolean))
    : null;

  function assertEmailAllowed(email) {
    if (!allowedEmailSet) return;
    const normalized = typeof email === 'string' ? email.trim().toLowerCase() : '';
    if (!allowedEmailSet.has(normalized)) {
      throw HttpError.forbidden('This email address is not on the approved collaborator allowlist.');
    }
  }

  // Hash used to keep response times similar when the email does not exist,
  // which prevents account enumeration through timing.
  const dummyHashPromise = bcrypt.hash('timing-equaliser-password', auth.bcryptRounds);

  async function register({ name, email, password }) {
    assertEmailAllowed(email);
    const existing = await db.users.findByEmail(email);
    if (existing) {
      throw emailInUseError();
    }
    const passwordHash = await bcrypt.hash(password, auth.bcryptRounds);
    try {
      return await db.users.create({ id: newId(), name, email, passwordHash });
    } catch (error) {
      // Two concurrent registrations with the same email: the unique index wins.
      if (error instanceof DatabaseConflictError) throw emailInUseError();
      throw error;
    }
  }

  async function verifyCredentials({ email, password }) {
    assertEmailAllowed(email);
    const user = await db.users.findByEmail(email, { includePasswordHash: true });
    const hash = user?.passwordHash ?? (await dummyHashPromise);
    const matches = await bcrypt.compare(password, hash);
    if (!user || !matches) {
      throw HttpError.unauthorized('Invalid email or password.', ERROR_CODES.INVALID_CREDENTIALS);
    }
    const { passwordHash: _omit, ...publicUser } = user;
    return publicUser;
  }

  /**
   * Issues a signed JWT bound to a new server-side session.
   * `remember` selects the long-lived TTL and a persistent cookie.
   */
  async function createSession(user, { remember = false } = {}) {
    const sessionId = newId();
    const token = jwt.sign({ sub: user.id }, auth.jwtSecret, {
      algorithm: JWT_ALGORITHM,
      expiresIn: remember ? auth.rememberTtl : auth.sessionTtl,
      issuer: auth.jwtIssuer,
      jwtid: sessionId,
    });
    const { exp } = jwt.decode(token);
    const expiresAt = new Date(exp * 1000);
    await db.sessions.create({ id: sessionId, userId: user.id, expiresAt: expiresAt.toISOString() });
    return { token, sessionId, expiresAt, remember };
  }

  async function login({ email, password, remember }) {
    const user = await verifyCredentials({ email, password });
    const session = await createSession(user, { remember });
    return { user, session };
  }

  async function logout(sessionId) {
    if (sessionId) await db.sessions.revoke(sessionId);
  }

  /**
   * Verifies a token's signature, expiry and server-side session state.
   * Returns `{ user, session }` or throws a 401 HttpError.
   */
  async function verifyToken(token) {
    if (!token || typeof token !== 'string') {
      throw HttpError.unauthorized();
    }
    let payload;
    try {
      payload = jwt.verify(token, auth.jwtSecret, {
        algorithms: [JWT_ALGORITHM],
        issuer: auth.jwtIssuer,
      });
    } catch (error) {
      if (error instanceof jwt.TokenExpiredError) {
        throw HttpError.unauthorized('Your session has expired. Please sign in again.', ERROR_CODES.SESSION_EXPIRED);
      }
      throw HttpError.unauthorized('Invalid authentication token.');
    }

    if (!isUuid(payload.sub) || !isUuid(payload.jti)) {
      throw HttpError.unauthorized('Invalid authentication token.');
    }

    const [session, user] = await Promise.all([
      db.sessions.findById(payload.jti),
      db.users.findById(payload.sub),
    ]);
    if (
      !session ||
      session.userId !== payload.sub ||
      session.revokedAt ||
      new Date(session.expiresAt).getTime() <= Date.now()
    ) {
      throw HttpError.unauthorized('Your session has ended. Please sign in again.', ERROR_CODES.SESSION_EXPIRED);
    }

    if (!user) {
      throw HttpError.unauthorized('Account no longer exists.');
    }
    return { user, session };
  }

  /** Authenticates a raw Cookie header (for non-Express transports such as WebSocket upgrades). */
  async function authenticateCookieHeader(cookieHeader) {
    const token = parseCookieHeader(cookieHeader)[auth.cookieName];
    return verifyToken(token);
  }

  return {
    register,
    login,
    logout,
    createSession,
    verifyCredentials,
    verifyToken,
    authenticateCookieHeader,
  };
}

function emailInUseError() {
  return HttpError.conflict('An account with this email already exists.', ERROR_CODES.EMAIL_IN_USE, {
    email: 'An account with this email already exists.',
  });
}
