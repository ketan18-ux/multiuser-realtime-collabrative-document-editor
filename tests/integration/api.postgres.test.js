import { beforeAll, afterAll, describe, it, expect } from 'vitest';
import pg from 'pg';
import request from 'supertest';
import { describeAuthApi } from '../backend/suites/authApiSuite.js';
import { describeDocumentApi } from '../backend/suites/documentApiSuite.js';
import { describeUserApi } from '../backend/suites/userApiSuite.js';
import { describeAdapterContract } from '../backend/suites/adapterContractSuite.js';
import { describeSyncSchema } from '../backend/suites/syncSchemaSuite.js';
import { createTestContext, createTestConfig } from '../backend/helpers.js';
import { connectDatabase, createDatabase } from '../../server/src/database/database.js';
import { startPostgres, resetSchema } from './postgresHarness.js';

/**
 * Runs the complete API + adapter contract + schema suites with DB_CLIENT=postgres.
 * Same tests as tests/backend/api.sqlite.test.js -> both configurations are verified.
 */
let postgres;

beforeAll(async () => {
  postgres = await startPostgres();
});
afterAll(async () => {
  await postgres?.stop();
});

function postgresDatabaseConfig() {
  // The embedded engine multiplexes a single session, so keep the pool small.
  return {
    client: 'postgres',
    postgresUrl: postgres.url,
    postgresSsl: false,
    postgresPoolMax: postgres.embedded ? 1 : 5,
  };
}

async function createPostgresContext() {
  await resetSchema(postgres.url);
  return createTestContext({ database: postgresDatabaseConfig() });
}

describe('PostgreSQL configuration', () => {
  it('serves the health check from PostgreSQL', async () => {
    const ctx = await createPostgresContext();
    try {
      const response = await request(ctx.app).get('/api/health');
      expect(response.status).toBe(200);
      expect(response.body.database).toBe('postgres');
    } finally {
      await ctx.db.close();
    }
  });
});

describeAuthApi('postgres', createPostgresContext);
describeDocumentApi('postgres', createPostgresContext);
describeUserApi('postgres', createPostgresContext);
describeAdapterContract('postgres', async () => {
  await resetSchema(postgres.url);
  return connectDatabase({ ...createTestConfig().database, ...postgresDatabaseConfig() });
});

async function openRaw() {
  const client = new pg.Client({ connectionString: postgres.url });
  await client.connect();
  return {
    async query(sql, params = []) {
      let index = 0;
      const text = sql.replace(/\?/g, () => `$${++index}`);
      const result = await client.query(text, params);
      return { rows: result.rows, rowCount: result.rowCount };
    },
    async exec(sql) {
      await client.query(sql);
    },
    async close() {
      await client.end();
    },
  };
}

describeSyncSchema('postgres', {
  dialect: 'postgres',
  migrationsTableSql:
    'CREATE TABLE IF NOT EXISTS schema_migrations (version TEXT PRIMARY KEY, applied_at TIMESTAMPTZ NOT NULL)',
  count: (n) => String(n), // pg returns bigint counts as strings
  async freshRaw() {
    await resetSchema(postgres.url);
    return openRaw();
  },
  async migrate() {
    const db = createDatabase(postgresDatabaseConfig());
    try {
      return await db.migrate();
    } finally {
      await db.close();
    }
  },
  reopenRaw: openRaw,
});
