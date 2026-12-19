import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll } from 'vitest';
import Database from 'better-sqlite3';
import { describeAuthApi } from './suites/authApiSuite.js';
import { describeDocumentApi } from './suites/documentApiSuite.js';
import { describeUserApi } from './suites/userApiSuite.js';
import { describeAdapterContract } from './suites/adapterContractSuite.js';
import { describeSyncSchema } from './suites/syncSchemaSuite.js';
import { createTestContext, createTestConfig } from './helpers.js';
import { connectDatabase, createDatabase } from '../../server/src/database/database.js';

// Every suite gets its own in-memory SQLite database.
const createContext = () => createTestContext();

describeAuthApi('sqlite', createContext);
describeDocumentApi('sqlite', createContext);
describeUserApi('sqlite', createContext);
describeAdapterContract('sqlite', () => connectDatabase(createTestConfig().database));

// Schema tests need a file so the adapter and a raw connection can share it.
const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'collab-schema-'));
afterAll(() => fs.rmSync(tempDir, { recursive: true, force: true }));
let currentFile = null;
let fileCounter = 0;

function openRaw(file) {
  const db = new Database(file);
  db.pragma('foreign_keys = ON');
  const bind = (params) => params.map((v) => (typeof v === 'boolean' ? Number(v) : v));
  return {
    async query(sql, params = []) {
      const statement = db.prepare(sql);
      if (statement.reader) return { rows: statement.all(bind(params)), rowCount: null };
      return { rows: [], rowCount: statement.run(bind(params)).changes };
    },
    async exec(sql) {
      db.exec(sql);
    },
    async close() {
      db.close();
    },
  };
}

describeSyncSchema('sqlite', {
  dialect: 'sqlite',
  migrationsTableSql: 'CREATE TABLE IF NOT EXISTS schema_migrations (version TEXT PRIMARY KEY, applied_at TEXT NOT NULL)',
  count: (n) => n,
  async freshRaw() {
    fileCounter += 1;
    currentFile = path.join(tempDir, `schema-${fileCounter}.sqlite`);
    return openRaw(currentFile);
  },
  async migrate() {
    const db = createDatabase({ client: 'sqlite', sqlitePath: currentFile });
    try {
      return await db.migrate();
    } finally {
      await db.close();
    }
  },
  async reopenRaw() {
    return openRaw(currentFile);
  },
});
