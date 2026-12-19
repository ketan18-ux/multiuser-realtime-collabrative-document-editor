import request from 'supertest';
import { loadConfig } from '../../server/src/config/env.js';
import { connectDatabase } from '../../server/src/database/database.js';
import { createApp } from '../../server/src/app.js';

export const VALID_PASSWORD = 'Str0ngPassw0rd';

/** Builds an isolated config; individual tests may override any section. */
export function createTestConfig(overrides = {}) {
  return loadConfig({
    // Tests must never pick up the developer's .env database (e.g. Supabase).
    database: { client: 'sqlite', sqlitePath: ':memory:', postgresUrl: '', postgresSsl: false, postgresPoolMax: 5 },
    auth: {
      jwtSecret: 'test-secret-that-is-long-enough-for-hs256-signing',
      bcryptRounds: 4,
      cookieName: 'ce_session',
      cookieSecure: false,
      cookieSameSite: 'lax',
      sessionTtl: '12h',
      rememberTtl: '30d',
    },
    rateLimit: { windowMs: 60_000, max: 1000 },
    clientOrigins: ['http://localhost:5173'],
    serveClient: false,
    ...overrides,
  });
}

/** Starts the real Express app on a fresh database. */
export async function createTestContext(overrides = {}) {
  const config = createTestConfig(overrides);
  const db = await connectDatabase(config.database);
  const app = createApp({ config, db });
  return { app, db, config };
}

let counter = 0;
export function uniqueEmail(prefix = 'user') {
  counter += 1;
  return `${prefix}.${Date.now()}.${counter}@example.com`;
}

/** Registers a user and returns a supertest agent that carries the session cookie. */
export async function registerAndLogin(app, { name = 'Test User', email = uniqueEmail(), password = VALID_PASSWORD } = {}) {
  const agent = request.agent(app);
  const response = await agent.post('/api/auth/register').send({ name, email, password });
  if (response.status !== 201) {
    throw new Error(`Registration failed: ${response.status} ${JSON.stringify(response.body)}`);
  }
  return { agent, user: response.body.user, email, password };
}

export function getSessionCookie(response, name = 'ce_session') {
  const cookies = response.headers['set-cookie'] ?? [];
  return cookies.find((cookie) => cookie.startsWith(`${name}=`));
}
