/**
 * Test-only SQL client over node:sqlite, shaped like the client ForgeSqlRepo expects.
 * It rewrites only the AUTO_INCREMENT column definition and drops IF NOT EXISTS from ADD COLUMN (SQLite has neither); all other SQL runs as written.
 * It proves logic, not MySQL acceptance by Forge SQL.
 */
import { createRequire } from 'node:module';
import { MIGRATIONS } from '../../src/adapters/sqlSchema.js';

const require = createRequire(import.meta.url);
const { DatabaseSync } = require('node:sqlite');

export function sqliteClient() {
  const db = new DatabaseSync(':memory:');
  for (const m of MIGRATIONS) {
    db.exec(m.sql.replace('BIGINT AUTO_INCREMENT PRIMARY KEY', 'INTEGER PRIMARY KEY AUTOINCREMENT').replace('ADD COLUMN IF NOT EXISTS', 'ADD COLUMN'));
  }
  return {
    db,
    async query(sql, params = []) {
      return db.prepare(sql).all(...params).map((r) => ({ ...r }));
    },
    async exec(sql, params = []) {
      return { affectedRows: Number(db.prepare(sql).run(...params).changes) };
    },
  };
}
