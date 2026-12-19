import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const MIGRATIONS_ROOT = path.dirname(fileURLToPath(import.meta.url));

/**
 * Returns the ordered list of migrations for a dialect ("sqlite" | "postgres").
 * Migration files are named NNN_description.sql and applied in lexical order.
 */
export function loadMigrations(dialect) {
  const directory = path.join(MIGRATIONS_ROOT, dialect);
  return fs
    .readdirSync(directory)
    .filter((file) => /^\d+_.+\.sql$/.test(file))
    .sort()
    .map((file) => ({
      version: file.replace(/\.sql$/, ''),
      sql: fs.readFileSync(path.join(directory, file), 'utf8'),
    }));
}
