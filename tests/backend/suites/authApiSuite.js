import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import request from 'supertest';
import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import { randomUUID } from 'node:crypto';
import { VALID_PASSWORD, uniqueEmail, registerAndLogin, getSessionCookie } from '../helpers.js';

export function describeAuthApi(label, createContext) {
  describe(`Auth API (${label})`, () => {
    let ctx;
    beforeAll(async () => {
      ctx = await createContext();
    });
    afterAll(async () => {
      await ctx?.db.close();
    });

    describe('POST /api/auth/register', () => {
      it('creates a user, signs them in and never returns the password hash', async () => {
        const email = uniqueEmail('register');
        const response = await request(ctx.app).post('/api/auth/register').send({
          name: '  Ada   Lovelace ',
          email: email.toUpperCase(),
          password: VALID_PASSWORD,
        });

        expect(response.status).toBe(201);
        expect(response.body.user).toMatchObject({ name: 'Ada Lovelace', email });
        expect(response.body.user.id).toMatch(/^[0-9a-f-]{36}$/);
        expect(JSON.stringify(response.body)).not.toMatch(/password/i);

        const cookie = getSessionCookie(response);
        expect(cookie).toBeDefined();
        expect(cookie).toMatch(/HttpOnly/i);
        expect(cookie).toMatch(/SameSite=Lax/i);
      });

      it('stores a bcrypt hash instead of the plain-text password', async () => {
        const email = uniqueEmail('hash');
        await request(ctx.app)
          .post('/api/auth/register')
          .send({ name: 'Hash Check', email, password: VALID_PASSWORD });

        const stored = await ctx.db.users.findByEmail(email, { includePasswordHash: true });
        expect(stored.passwordHash).not.toBe(VALID_PASSWORD);
        expect(stored.passwordHash).toMatch(/^\$2[aby]\$/);
        expect(await bcrypt.compare(VALID_PASSWORD, stored.passwordHash)).toBe(true);
      });

      it('rejects duplicate emails case-insensitively', async () => {
        const email = uniqueEmail('dup');
        await request(ctx.app)
          .post('/api/auth/register')
          .send({ name: 'First', email, password: VALID_PASSWORD });
        const response = await request(ctx.app)
          .post('/api/auth/register')
          .send({ name: 'Second', email: email.toUpperCase(), password: VALID_PASSWORD });

        expect(response.status).toBe(409);
        expect(response.body.error.code).toBe('EMAIL_IN_USE');
        expect(response.body.error.fields.email).toBeDefined();
      });

      it('validates all fields', async () => {
        const response = await request(ctx.app).post('/api/auth/register').send({});
        expect(response.status).toBe(400);
        expect(response.body.error.code).toBe('VALIDATION_ERROR');
        expect(Object.keys(response.body.error.fields).sort()).toEqual([
          'email',
          'name',
          'password',
        ]);
      });

      it('rejects malformed emails and weak passwords', async () => {
        const response = await request(ctx.app)
          .post('/api/auth/register')
          .send({ name: 'Weak', email: 'not-an-email', password: 'password' });
        expect(response.status).toBe(400);
        expect(response.body.error.fields.email).toMatch(/valid email/i);
        expect(response.body.error.fields.password).toMatch(/uppercase/i);
      });

      it('rejects non-JSON bodies', async () => {
        const response = await request(ctx.app)
          .post('/api/auth/register')
          .set('Content-Type', 'application/json')
          .send('{"name": broken');
        expect(response.status).toBe(400);
      });
    });

    describe('POST /api/auth/login', () => {
      let email;
      beforeAll(async () => {
        email = uniqueEmail('login');
        await request(ctx.app)
          .post('/api/auth/register')
          .send({ name: 'Login User', email, password: VALID_PASSWORD });
      });

      it('authenticates valid credentials with a browser-session cookie', async () => {
        const response = await request(ctx.app)
          .post('/api/auth/login')
          .send({ email, password: VALID_PASSWORD });
        expect(response.status).toBe(200);
        expect(response.body.user.email).toBe(email);
        expect(response.body.session.remember).toBe(false);
        const cookie = getSessionCookie(response);
        expect(cookie).toMatch(/HttpOnly/i);
        expect(cookie).not.toMatch(/Max-Age/i);
      });

      it('issues a persistent cookie when "remember me" is selected', async () => {
        const response = await request(ctx.app)
          .post('/api/auth/login')
          .send({ email: email.toUpperCase(), password: VALID_PASSWORD, remember: true });
        expect(response.status).toBe(200);
        expect(response.body.session.remember).toBe(true);
        expect(getSessionCookie(response)).toMatch(/Max-Age=\d+/i);
      });

      it('rejects a wrong password and an unknown email with the same error', async () => {
        const wrongPassword = await request(ctx.app)
          .post('/api/auth/login')
          .send({ email, password: 'Wrong1Password' });
        const unknownEmail = await request(ctx.app)
          .post('/api/auth/login')
          .send({ email: uniqueEmail('nobody'), password: VALID_PASSWORD });

        for (const response of [wrongPassword, unknownEmail]) {
          expect(response.status).toBe(401);
          expect(response.body.error.code).toBe('INVALID_CREDENTIALS');
          expect(getSessionCookie(response)).toBeUndefined();
        }
        expect(wrongPassword.body.error.message).toBe(unknownEmail.body.error.message);
      });

      it('validates the request body', async () => {
        const response = await request(ctx.app).post('/api/auth/login').send({ email: 'bad' });
        expect(response.status).toBe(400);
        expect(response.body.error.fields).toHaveProperty('email');
        expect(response.body.error.fields).toHaveProperty('password');
      });
    });

    describe('session handling', () => {
      it('GET /api/auth/me requires authentication', async () => {
        const response = await request(ctx.app).get('/api/auth/me');
        expect(response.status).toBe(401);
        expect(response.body.error.code).toBe('UNAUTHENTICATED');
      });

      it('GET /api/auth/me returns the signed-in user', async () => {
        const { agent, user } = await registerAndLogin(ctx.app, { name: 'Me User' });
        const response = await agent.get('/api/auth/me');
        expect(response.status).toBe(200);
        expect(response.body.user).toEqual(user);
      });

      it('logout clears the cookie and revokes the token server-side', async () => {
        const email = uniqueEmail('logout');
        await request(ctx.app)
          .post('/api/auth/register')
          .send({ name: 'Logout', email, password: VALID_PASSWORD });
        const login = await request(ctx.app)
          .post('/api/auth/login')
          .send({ email, password: VALID_PASSWORD });
        const cookie = getSessionCookie(login).split(';')[0];

        expect((await request(ctx.app).get('/api/auth/me').set('Cookie', cookie)).status).toBe(200);

        const logout = await request(ctx.app).post('/api/auth/logout').set('Cookie', cookie);
        expect(logout.status).toBe(204);
        expect(getSessionCookie(logout)).toMatch(/ce_session=;/);

        const reuse = await request(ctx.app).get('/api/auth/me').set('Cookie', cookie);
        expect(reuse.status).toBe(401);
        expect(reuse.body.error.code).toBe('SESSION_EXPIRED');
      });

      it('logout without a session still succeeds', async () => {
        expect((await request(ctx.app).post('/api/auth/logout')).status).toBe(204);
      });

      it('rejects tampered, foreign-signed and expired tokens', async () => {
        const { user } = await registerAndLogin(ctx.app);
        const { auth } = ctx.config;

        const forged = jwt.sign({ sub: user.id }, 'some-other-secret-value-that-is-long', {
          issuer: auth.jwtIssuer,
          jwtid: randomUUID(),
          expiresIn: '1h',
        });
        const expired = jwt.sign({ sub: user.id }, auth.jwtSecret, {
          issuer: auth.jwtIssuer,
          jwtid: randomUUID(),
          expiresIn: -10,
        });
        const unknownSession = jwt.sign({ sub: user.id }, auth.jwtSecret, {
          issuer: auth.jwtIssuer,
          jwtid: randomUUID(),
          expiresIn: '1h',
        });

        const cases = [
          ['garbage', 'not-a-jwt', 'UNAUTHENTICATED'],
          ['forged', forged, 'UNAUTHENTICATED'],
          ['expired', expired, 'SESSION_EXPIRED'],
          ['unknown session', unknownSession, 'SESSION_EXPIRED'],
        ];
        for (const [, token, code] of cases) {
          const response = await request(ctx.app)
            .get('/api/auth/me')
            .set('Cookie', `ce_session=${token}`);
          expect(response.status).toBe(401);
          expect(response.body.error.code).toBe(code);
        }
      });

      it('exposes reusable token verification for non-HTTP transports', async () => {
        const email = uniqueEmail('ws');
        await request(ctx.app)
          .post('/api/auth/register')
          .send({ name: 'Socket', email, password: VALID_PASSWORD });
        const login = await request(ctx.app)
          .post('/api/auth/login')
          .send({ email, password: VALID_PASSWORD });
        const cookieHeader = `theme=dark; ${getSessionCookie(login).split(';')[0]}`;

        const { user } = await ctx.app.locals.services.auth.authenticateCookieHeader(cookieHeader);
        expect(user.email).toBe(email);
        await expect(
          ctx.app.locals.services.auth.authenticateCookieHeader('theme=dark'),
        ).rejects.toMatchObject({
          status: 401,
        });
      });
    });
  });
}
