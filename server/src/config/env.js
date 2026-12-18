import path from 'node:path';
import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';

const here = path.dirname(fileURLToPath(import.meta.url));
export const SERVER_ROOT = path.resolve(here, '../..');
export const PROJECT_ROOT = path.resolve(SERVER_ROOT, '..');

// The single .env file lives at the repository root. Values already present in
// process.env (e.g. set by the shell or the test runner) take precedence.
dotenv.config({ path: path.join(PROJECT_ROOT, '.env'), quiet: true });

const DEV_DEFAULT_SECRET = 'development-only-insecure-secret-change-me-please-0000';

function readString(name, fallback) {
  const value = process.env[name];
  return value === undefined || value === '' ? fallback : value;
}

function readInt(name, fallback) {
  const raw = process.env[name];
  if (raw === undefined || raw === '') return fallback;
  const value = Number.parseInt(raw, 10);
  if (Number.isNaN(value)) {
    throw new Error(`Environment variable ${name} must be an integer (received "${raw}").`);
  }
  return value;
}

function readBool(name, fallback) {
  const raw = process.env[name];
  if (raw === undefined || raw === '') return fallback;
  return ['1', 'true', 'yes', 'on'].includes(raw.toLowerCase());
}

/**
 * Builds the configuration object from environment variables.
 * Exported as a function so tests can construct isolated configurations.
 */
export function loadConfig(overrides = {}) {
  const nodeEnv = readString('NODE_ENV', 'development');
  const isProduction = nodeEnv === 'production';
  const isTest = nodeEnv === 'test';

  let jwtSecret = readString('JWT_SECRET', '');
  if (!jwtSecret) {
    if (isProduction) {
      throw new Error('JWT_SECRET must be set in production. Run "npm run setup" or edit .env.');
    }
    jwtSecret = DEV_DEFAULT_SECRET;
    if (!isTest) {
      console.warn('[config] JWT_SECRET is not set - using an insecure development secret.');
    }
  }
  if (jwtSecret.length < 32 && isProduction) {
    throw new Error('JWT_SECRET must be at least 32 characters long in production.');
  }

  const dbClient = readString('DB_CLIENT', readString('DB_DRIVER', 'sqlite')).toLowerCase();
  if (!['sqlite', 'postgres'].includes(dbClient)) {
    throw new Error(`DB_CLIENT must be "sqlite" or "postgres" (received "${dbClient}").`);
  }

  const cookieSecureSetting = readString('COOKIE_SECURE', 'auto').toLowerCase();
  const cookieSecure =
    cookieSecureSetting === 'auto' ? isProduction : ['1', 'true', 'yes'].includes(cookieSecureSetting);

  const sameSite = readString('COOKIE_SAMESITE', 'lax').toLowerCase();
  if (!['lax', 'strict', 'none'].includes(sameSite)) {
    throw new Error('COOKIE_SAMESITE must be one of lax, strict, none.');
  }
  if (sameSite === 'none' && !cookieSecure) {
    throw new Error('COOKIE_SAMESITE=none requires COOKIE_SECURE=true.');
  }

  const sqlitePath = readString('SQLITE_PATH', './data/collab-editor.sqlite');

  const config = {
    env: nodeEnv,
    isProduction,
    isTest,
    port: readInt('PORT', 4000),
    host: readString('HOST', '0.0.0.0'),
    clientOrigins: readString('CLIENT_ORIGIN', 'http://localhost:5173,http://127.0.0.1:5173')
      .split(',')
      .map((origin) => origin.trim())
      .filter(Boolean),
    trustProxy: readString('TRUST_PROXY', 'false'),
    serveClient: readBool('SERVE_CLIENT', isProduction),
    clientDistPath: path.resolve(PROJECT_ROOT, readString('CLIENT_DIST_PATH', 'client/dist')),
    database: {
      client: dbClient,
      sqlitePath: sqlitePath === ':memory:' ? sqlitePath : path.resolve(PROJECT_ROOT, sqlitePath),
      postgresUrl: readString('DATABASE_URL', ''),
      postgresSsl: readBool('PG_SSL', false),
      postgresPoolMax: readInt('PG_POOL_MAX', 10),
    },
    auth: {
      jwtSecret,
      jwtIssuer: readString('JWT_ISSUER', 'collab-editor'),
      sessionTtl: readString('JWT_EXPIRES_IN', '12h'),
      rememberTtl: readString('JWT_REMEMBER_EXPIRES_IN', '30d'),
      bcryptRounds: readInt('BCRYPT_ROUNDS', isTest ? 4 : 12),
      cookieName: readString('COOKIE_NAME', 'ce_session'),
      cookieSecure,
      cookieSameSite: sameSite,
      allowedEmails: readString('ALLOWED_EMAILS', '')
        .split(',')
        .map((email) => email.trim().toLowerCase())
        .filter(Boolean),
    },
    rateLimit: {
      windowMs: readInt('LOGIN_RATE_LIMIT_WINDOW_MS', 15 * 60 * 1000),
      max: readInt('LOGIN_RATE_LIMIT_MAX', 10),
    },
    jsonBodyLimit: readString('JSON_BODY_LIMIT', '2mb'),
  };

  return mergeDeep(config, overrides);
}

function mergeDeep(target, source) {
  for (const [key, value] of Object.entries(source)) {
    if (value && typeof value === 'object' && !Array.isArray(value) && typeof target[key] === 'object') {
      target[key] = mergeDeep({ ...target[key] }, value);
    } else {
      target[key] = value;
    }
  }
  return target;
}
