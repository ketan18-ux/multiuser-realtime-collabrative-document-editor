import { createSqliteAdapter } from './adapters/sqliteAdapter.js';
import { createPostgresAdapter } from './adapters/postgresAdapter.js';

/**
 * Common database interface.
 *
 * Every adapter must expose the methods listed below with identical semantics
 * and return shapes (plain camelCase objects, ISO-8601 timestamps). Services
 * depend only on this interface, never on a specific driver, so the server can
 * run on SQLite (local server) or PostgreSQL (cloud server) by changing
 * DB_CLIENT.
 */
export const DATABASE_INTERFACE = Object.freeze({
  root: ['migrate', 'healthCheck', 'close'],
  users: ['create', 'findByEmail', 'findById', 'updateName'],
  sessions: ['create', 'findById', 'revoke', 'deleteExpired'],
  documents: ['create', 'listForUser', 'findByIdForUser', 'update', 'delete'],
  members: ['add', 'listForDocument'],
  ops: ['appendBatch', 'listForDocument', 'listMissingForVersionVector'],
  versionVectors: ['getForDocument', 'upsert'],
  metrics: ['record', 'listForDocument'],
});

export function assertDatabaseInterface(adapter) {
  const missing = [];
  for (const [group, methods] of Object.entries(DATABASE_INTERFACE)) {
    const target = group === 'root' ? adapter : adapter?.[group];
    for (const method of methods) {
      if (typeof target?.[method] !== 'function') {
        missing.push(group === 'root' ? method : `${group}.${method}`);
      }
    }
  }
  if (missing.length > 0) {
    throw new Error(`Database adapter is missing methods: ${missing.join(', ')}`);
  }
  return adapter;
}

/**
 * Creates the adapter selected by configuration (config.database.client).
 * Call `await db.migrate()` before use.
 */
export function createDatabase(databaseConfig) {
  let adapter;
  switch (databaseConfig.client) {
    case 'sqlite':
      adapter = createSqliteAdapter({ filename: databaseConfig.sqlitePath });
      break;
    case 'postgres':
      adapter = createPostgresAdapter({
        connectionString: databaseConfig.postgresUrl,
        ssl: databaseConfig.postgresSsl,
        max: databaseConfig.postgresPoolMax,
      });
      break;
    default:
      throw new Error(`Unsupported database client "${databaseConfig.client}".`);
  }
  return assertDatabaseInterface(adapter);
}

/** Creates the configured adapter and applies pending migrations. */
export async function connectDatabase(databaseConfig) {
  const db = createDatabase(databaseConfig);
  await db.migrate();
  return db;
}
