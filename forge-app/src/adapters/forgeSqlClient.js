/**
 * Thin adapter over `@forge/sql` exposing the two calls ForgeSqlRepo needs:
 *   query(sql, params) -> Promise<Array<row>>
 *   exec(sql, params)  -> Promise<{ affectedRows: number }>
 * `@forge/sql` is imported lazily so tests never load it.
 */
import { MIGRATIONS } from './sqlSchema.js';
import { noteSql } from '../core/trace.js';

/** A query or Jira call slower than this is written to the logs (the Forge function limit is 25 s, so slow steps must be findable). */
const SLOW_MS = 700;

export function createForgeSqlClient() {
  let mod;
  const load = async () => (mod ??= await import('@forge/sql'));
  const prepared = async (q, params) => {
    const m = await load();
    const sql = m.sql ?? m.default;
    return sql.prepare(q).bindParams(...params);
  };
  const timed = async (q, params, shape, opts = {}) => {
    const t0 = Date.now();
    try {
      return shape(await (await prepared(q, params)).execute());
    } catch (e) {
      // A write whose caller expects (and handles) a key clash, such as two parallel syncs creating the same request, is not an error.
      if (opts.expectConflict) console.log(`INFO sql conflict (handled by the caller) | ${String(q).replace(/\s+/g, ' ').slice(0, 80)}`);
      else console.error(`ERROR sql failed: ${e?.message ?? e} | ${String(q).replace(/\s+/g, ' ').slice(0, 220)}`);
      throw e;
    } finally {
      const ms = Date.now() - t0;
      noteSql(ms);
      if (ms >= SLOW_MS) console.warn(`WARN slow sql ${ms}ms ${String(q).replace(/\s+/g, ' ').slice(0, 70)}`);
    }
  };
  return {
    query: (q, params = []) => timed(q, params, (res) => (Array.isArray(res.rows) ? res.rows : [])),
    exec: (q, params = [], opts = {}) => timed(q, params, (res) => ({ affectedRows: Number(res.rows?.affectedRows ?? 0) }), opts),
  };
}

/** Enqueue every shipped migration and run the pending ones (idempotent). */
export async function runMigrations() {
  const m = await import('@forge/sql');
  const runner = m.migrationRunner ?? m.default?.migrationRunner ?? m.default;
  let chain = runner;
  for (const { name, sql } of MIGRATIONS) chain = chain.enqueue(name, sql);
  const done = await chain.run();
  console.log(`migrations ok: ${MIGRATIONS.length} known, ${Array.isArray(done) ? done.length : 'n/a'} applied now`);
  return done;
}
