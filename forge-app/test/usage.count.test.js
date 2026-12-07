/**
 * The monthly database-use count an administrator sees (2026-12-03): it grows with real work, only an administrator
 * reads it, counting runs no database query, and a storage read that fails never overwrites the total.
 */
import assert from 'node:assert/strict';
import { createApp, UI_CALLS } from '../src/app.js';
import { noteSql } from '../src/core/trace.js';
import { createGroupDirectory } from '../src/adapters/groupDirectory.js';
import { ForgeSqlRepo } from '../src/adapters/forgeSqlRepo.js';
import { JsArbiter } from '../src/adapters/jsArbiter.js';
import { createHotStore, createMemoryHotStore, usageKey } from '../src/adapters/hotStore.js';
import { sqliteClient } from './helpers/sqliteClient.js';

let n = 0;
const ok = (name) => console.log(`  ok ${++n} ${name}`);
const now = Date.parse('2026-12-03T08:00:00Z');
let statements = 0;
const client = sqliteClient();
// The production client notes every statement (adapters/forgeSqlClient.js); this stand-in does the same.
const note = () => { statements += 1; noteSql(2); };
const counted = { db: client.db, query: async (s, p) => { note(); return client.query(s, p); }, exec: async (s, p, o) => { note(); return client.exec(s, p, o); } };
const dir = {
  ...createGroupDirectory({ lookupGroups: async (id) => (id === 'a' ? ['concordia-eng'] : []), lookupMembers: async () => [] }),
  isAdmin: async (id) => id === 'admin', accountExists: async () => true,
};
const hot = createMemoryHotStore();
const app = createApp({ repo: new ForgeSqlRepo(counted), directory: dir, arbiter: new JsArbiter(), hot, clock: () => now });
const ui = (call, accountId, payload = {}) => app.handleUiResolver({ call, payload: { issueKey: 'REL-1', ...payload }, context: { accountId } });

assert.ok(UI_CALLS.includes('getUsage'));
await ui('getBoard', 'a');
await ui('getBoard', 'a');
const total = hot._map.get(usageKey(now));
assert.equal(total.boardLoads, 2);
assert.ok(total.queries > 0 && total.queries <= statements, `${total.queries} counted of ${statements}`);
assert.equal(usageKey(now), 'usage:2026-12');
ok('board loads and their queries add up under this month');

const refused = await ui('getUsage', 'a');
assert.equal(refused.ok, false);
await assert.rejects(app.service.getUsage({ accountId: 'admin', channel: 'api' }, {}), (e) => e.code === 'E_FORBIDDEN');
ok('only an administrator in the panel reads it');

const before = statements;
const seen = await ui('getUsage', 'admin');
assert.equal(seen.available, true);
assert.equal(seen.boardLoads, 2);
assert.ok(seen.queries >= total.queries);
assert.deepEqual(seen.free, { queries: 100000, querySeconds: 3600 });
await app.service.noteUsage({ boardLoads: 1, queries: 0, queryMs: 0 });
assert.equal(statements - before, 0, 'reading and writing the count runs no database query in this setup');
ok('the administrator sees the totals and the free monthly amounts');

let stored = { since: 1, boardLoads: 40, queries: 900, queryMs: 5000 };
let broken = true;
const kv = { get: async () => { if (broken) throw new Error('kv down'); return stored; }, set: async (k, v) => { stored = v; } };
const real = createHotStore(kv);
const errors = [];
const realError = console.error;
console.error = (m) => errors.push(String(m));
await real.add('usage:2026-12', { queries: 5 }, now);
console.error = realError;
assert.equal(stored.queries, 900, 'a failed read must not reset the total');
assert.ok(errors.some((m) => m.startsWith('ERROR hot store add failed')));
broken = false;
await real.add('usage:2026-12', { queries: 5 }, now);
assert.deepEqual(stored, { since: 1, boardLoads: 40, queries: 905, queryMs: 5000 });
ok('a failed read keeps the stored total and logs ERROR');

console.log(`${n} usage count checks passed`);
process.exit(0);
