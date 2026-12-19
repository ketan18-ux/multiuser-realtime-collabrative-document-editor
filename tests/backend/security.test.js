import { describe, it, expect, afterEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import request from 'supertest';
import { createTestContext, createTestConfig, VALID_PASSWORD, uniqueEmail } from './helpers.js';
import { loadConfig } from '../../server/src/config/env.js';
import { connectDatabase, createDatabase } from '../../server/src/database/database.js';

describe('Security middleware', () => {
  const contexts = [];
  const make = async (overrides) => {
    const ctx = await createTestContext(overrides);
    contexts.push(ctx);
    return ctx;
  };
  afterEach(async () => {
    while (contexts.length) await contexts.pop().db.close();
  });

  it('sets Helmet security headers and disables caching of API responses', async () => {
    const { app } = await make();
    const response = await request(app).get('/api/health');
    expect(response.status).toBe(200);
    expect(response.body).toMatchObject({ status: 'ok', database: 'sqlite' });
    expect(response.headers['x-content-type-options']).toBe('nosniff');
    expect(response.headers['x-frame-options']).toBeDefined();
    expect(response.headers['content-security-policy']).toContain("default-src 'self'");
    expect(response.headers['cache-control']).toBe('no-store');
    expect(response.headers['x-powered-by']).toBeUndefined();
  });

  it('allows configured origins with credentials and rejects others', async () => {
    const { app } = await make();
    const allowed = await request(app).get('/api/health').set('Origin', 'http://localhost:5173');
    expect(allowed.headers['access-control-allow-origin']).toBe('http://localhost:5173');
    expect(allowed.headers['access-control-allow-credentials']).toBe('true');

    const blocked = await request(app).get('/api/health').set('Origin', 'https://evil.example.com');
    expect(blocked.status).toBe(403);
    expect(blocked.headers['access-control-allow-origin']).toBeUndefined();
  });

  it('rate limits repeated failed login attempts', async () => {
    const { app } = await make({ rateLimit: { windowMs: 60_000, max: 3 } });
    const email = uniqueEmail('limited');
    for (let attempt = 0; attempt < 3; attempt += 1) {
      const response = await request(app)
        .post('/api/auth/login')
        .send({ email, password: 'Wrong1Password' });
      expect(response.status).toBe(401);
    }
    const blocked = await request(app)
      .post('/api/auth/login')
      .send({ email, password: 'Wrong1Password' });
    expect(blocked.status).toBe(429);
    expect(blocked.body.error.code).toBe('RATE_LIMITED');
  });

  it('marks cookies Secure when configured for HTTPS', async () => {
    const { app } = await make({
      auth: { ...createTestConfig().auth, cookieSecure: true, cookieSameSite: 'strict' },
    });
    const response = await request(app)
      .post('/api/auth/register')
      .send({ name: 'Secure Cookie', email: uniqueEmail('secure'), password: VALID_PASSWORD });
    const cookie = response.headers['set-cookie'][0];
    expect(cookie).toMatch(/; Secure/i);
    expect(cookie).toMatch(/SameSite=Strict/i);
  });

  it('rejects oversized request bodies', async () => {
    const { app } = await make({ jsonBodyLimit: '1kb' });
    const response = await request(app)
      .post('/api/auth/login')
      .send({ email: 'a@b.co', password: 'x'.repeat(5000) });
    expect(response.status).toBe(413);
    expect(response.body.error.code).toBe('PAYLOAD_TOO_LARGE');
  });

  it('returns JSON 404s for unknown API routes', async () => {
    const { app } = await make();
    const response = await request(app).get('/api/does-not-exist');
    expect(response.status).toBe(404);
    expect(response.body.error.code).toBe('NOT_FOUND');
  });

  it('enforces ALLOWED_EMAILS allowlist when configured', async () => {
    const baseAuth = createTestConfig().auth;
    const { app } = await make({
      auth: { ...baseAuth, allowedEmails: ['alice@example.com', 'bob@example.com'] },
    });

    const allowed = await request(app)
      .post('/api/auth/register')
      .send({ name: 'Alice', email: 'alice@example.com', password: VALID_PASSWORD });
    expect(allowed.status).toBe(201);

    const blocked = await request(app)
      .post('/api/auth/register')
      .send({ name: 'Eve', email: 'eve@example.com', password: VALID_PASSWORD });
    expect(blocked.status).toBe(403);
    expect(blocked.body.error.code).toBe('FORBIDDEN');
  });
});

describe('Configuration', () => {
  const original = { ...process.env };
  afterEach(() => {
    process.env = { ...original };
  });

  it('selects the database adapter from DB_CLIENT', () => {
    process.env.DB_CLIENT = 'postgres';
    process.env.DATABASE_URL = 'postgres://user:pass@localhost:5432/db';
    expect(loadConfig().database).toMatchObject({
      client: 'postgres',
      postgresUrl: process.env.DATABASE_URL,
    });

    process.env.DB_CLIENT = 'sqlite';
    expect(loadConfig().database.client).toBe('sqlite');

    process.env.DB_CLIENT = 'mongodb';
    expect(() => loadConfig()).toThrow(/DB_CLIENT/);
  });

  it('requires JWT_SECRET in production', () => {
    process.env.NODE_ENV = 'production';
    process.env.JWT_SECRET = '';
    expect(() => loadConfig()).toThrow(/JWT_SECRET/);
    process.env.JWT_SECRET = 'short';
    expect(() => loadConfig()).toThrow(/32 characters/);
  });

  it('refuses SameSite=None without Secure cookies', () => {
    process.env.COOKIE_SAMESITE = 'none';
    process.env.COOKIE_SECURE = 'false';
    expect(() => loadConfig()).toThrow(/COOKIE_SECURE/);
  });

  it('requires DATABASE_URL for the PostgreSQL adapter', () => {
    expect(() => createDatabase({ client: 'postgres', postgresUrl: '' })).toThrow(/DATABASE_URL/);
  });

  it('persists data in a SQLite file across connections', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'collab-editor-'));
    const sqlitePath = path.join(dir, 'nested', 'test.sqlite');
    try {
      const first = await connectDatabase({ client: 'sqlite', sqlitePath });
      const user = await first.users.create({
        id: crypto.randomUUID(),
        name: 'Persisted',
        email: 'persisted@example.com',
        passwordHash: 'hash',
      });
      await first.close();

      const second = await connectDatabase({ client: 'sqlite', sqlitePath });
      expect(await second.users.findById(user.id)).toMatchObject({ name: 'Persisted' });
      await second.close();
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
