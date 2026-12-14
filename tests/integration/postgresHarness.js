import pg from 'pg';

/**
 * Provides a PostgreSQL connection string for the integration tests.
 *
 * - If TEST_DATABASE_URL is set, that server is used (e.g. a local PostgreSQL
 *   or CI service container). WARNING: its public schema is reset.
 * - Otherwise an embedded PostgreSQL engine (PGlite, real Postgres compiled to
 *   WASM) is started and exposed over the PostgreSQL wire protocol, so the
 *   production `pg` driver and adapter are exercised unchanged.
 */
export async function startPostgres() {
  if (process.env.TEST_DATABASE_URL) {
    return { url: process.env.TEST_DATABASE_URL, embedded: false, stop: async () => {} };
  }

  const { PGlite } = await import('@electric-sql/pglite');
  const { PGLiteSocketServer } = await import('@electric-sql/pglite-socket');
  const db = await PGlite.create();
  const server = new PGLiteSocketServer({ db, port: 0, host: '127.0.0.1', maxConnections: 10 });
  await server.start();
  const address = server.getServerConn ? server.getServerConn() : null;
  const port = address ? Number(String(address).split(':').pop()) : server.server.address().port;

  return {
    url: `postgres://postgres:postgres@127.0.0.1:${port}/postgres`,
    embedded: true,
    async stop() {
      await server.stop();
      await db.close();
    },
  };
}

/** Drops every table so each suite starts from an empty, freshly migrated schema. */
export async function resetSchema(url) {
  const client = new pg.Client({ connectionString: url });
  await client.connect();
  try {
    await client.query('DROP SCHEMA IF EXISTS public CASCADE');
    await client.query('CREATE SCHEMA public');
  } finally {
    await client.end();
  }
}
