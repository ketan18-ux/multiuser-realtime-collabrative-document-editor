import { loadConfig } from '../config/env.js';
import { createDatabase } from './database.js';

/** CLI entry point: `npm run db:migrate` applies pending migrations to the configured database. */
const config = loadConfig();
const db = createDatabase(config.database);

try {
  const applied = await db.migrate();
  const target =
    config.database.client === 'sqlite' ? config.database.sqlitePath : 'PostgreSQL (DATABASE_URL)';
  if (applied.length === 0) {
    console.log(`[migrate] ${target} is up to date.`);
  } else {
    console.log(`[migrate] Applied ${applied.length} migration(s) to ${target}: ${applied.join(', ')}`);
  }
} catch (error) {
  console.error('[migrate] Migration failed:', error.message);
  process.exitCode = 1;
} finally {
  await db.close();
}
