/**
 * Hot reads in key-value storage, cold records in Forge SQL (11-04: the five-minute sweeper alone was about 8,640 runs
 * and 26k-43k SQL requests a month per environment; the free tier is one hour and 100,000 requests a month per app).
 *   - the panel's "anything new?" question costs no SQL while nothing on the site changed;
 *   - the sweeper costs no SQL on a quiet site (no open proposal, nothing changed since);
 *   - a request that loads a proposal past its deadline settles it at once (the sweeper is now an hourly safety net),
 *     and two requests doing so at the same moment escalate it once;
 *   - a key-value storage failure only means SQL is read as before.
 */
import assert from 'node:assert/strict';
import { createApp } from '../src/app.js';
import { createGroupDirectory } from '../src/adapters/groupDirectory.js';
import { ForgeSqlRepo } from '../src/adapters/forgeSqlRepo.js';
import { sqliteClient } from './helpers/sqliteClient.js';
import { JsArbiter } from '../src/adapters/jsArbiter.js';
import { createMemoryHotStore, createHotStore, HOT_KEYS } from '../src/adapters/hotStore.js';

for (const l of ['log', 'info', 'warn', 'error']) console[l] = () => {};
let n = 0;
const ok = (m) => process.stdout.write(`  ok ${++n} ${m}\n`);
const client = sqliteClient();
let sql = 0;
const counted = { db: client.db, query: async (s, p) => { sql += 1; return client.query(s, p); }, exec: async (s, p) => { sql += 1; return client.exec(s, p); } };
const G = { a: ['concordia-eng'], b: ['concordia-sec'] };
let t = Date.parse('2026-11-04T08:00:00Z');
const directory = createGroupDirectory({ lookupGroups: async (id) => G[id] ?? [], lookupMembers: async () => [] });
const repo = new ForgeSqlRepo(counted);
const hot = createMemoryHotStore();
const app = createApp({ repo, directory, arbiter: new JsArbiter(), hot, clock: () => t });
const act = (k, i, w) => app.handleAction({ action: k, inputs: i, context: { accountId: w } });
const ui = (call, payload, who = 'a') => app.handleUiResolver({ call, payload, context: { accountId: who } });
const sqlOf = async (fn) => { sql = 0; const r = await fn(); return { r, sql }; };

// 1. the sweeper on a quiet site
await app.handleSweeper(); // nothing marked yet: reads SQL once
await act('who-am-i-action', {}, 'a');
assert.equal(await hot.get(HOT_KEYS.change), null, 'reads do not move the change marker');
const c0 = await act('create-proposal-action', { issueKey: 'HOT-1', title: 'x', requiredDepts: 'engineering,security' }, 'a');
assert.ok(await hot.get(HOT_KEYS.change), 'an audited change sets the marker');
let r = await act('submit-release-window-action', { proposalId: c0.proposalId, expectedVersion: c0.version, urgency: 'normal' }, 'a');
r = await act('submit-required-checks-action', { proposalId: c0.proposalId, expectedVersion: r.version, checks: 'key_rotation' }, 'b');
const sol = r.arbitration.chosen.id;
for (const [dept, who] of [['engineering', 'a'], ['security', 'b']]) r = await act('sign-off-action', { proposalId: c0.proposalId, solutionId: sol, dept, decision: 'ack', expectedVersion: r.version }, who);
assert.equal(r.state, 'COMMITTED');
const busy = await sqlOf(() => app.handleSweeper());
assert.ok(busy.sql > 0, 'after a change the sweeper reads SQL');
const quiet = await sqlOf(() => app.handleSweeper());
assert.equal(quiet.sql, 0, `nothing open and nothing changed: the sweeper reads no SQL (read ${quiet.sql})`);
ok(`quiet site: the sweeper reads ${quiet.sql} SQL statements (it read ${busy.sql} right after a change)`);

// 2. the panel's version question
const v1 = await ui('getBoardVersion', { issueKey: 'HOT-1' });
const again = await sqlOf(() => ui('getBoardVersion', { issueKey: 'HOT-1', change: v1.change, version: v1.version }));
assert.deepEqual([again.sql, again.r.version, again.r.hot], [0, v1.version, true]);
const forged = await sqlOf(() => ui('getBoardVersion', { issueKey: 'HOT-1', change: v1.change, version: 'not-a-version' }));
assert.ok(forged.sql > 0 && forged.r.version === v1.version, 'an echoed value that is not a version is ignored');
const c1 = await act('create-proposal-action', { issueKey: 'HOT-1', title: 'y', requiredDepts: 'engineering,security' }, 'a');
const after = await sqlOf(() => ui('getBoardVersion', { issueKey: 'HOT-1', change: v1.change, version: v1.version }));
assert.ok(after.sql > 0 && after.r.version !== v1.version, 'a change anywhere sends it back to SQL, which sees the new proposal');
ok('version check: 0 SQL statements while nothing changed; a change sends it back to SQL and the panel sees it');

// 3. a request settles an overdue proposal; two at once escalate it once
await act('submit-release-window-action', { proposalId: c1.proposalId, expectedVersion: c1.version, urgency: 'normal' }, 'a');
t += 2 * 3600_000; // past the 30-minute collection window, no sweeper ran
const [s1, s2] = await Promise.all([
  act('get-status-action', { proposalId: c1.proposalId }, 'a'),
  ui('getBoard', { issueKey: 'HOT-1' }, 'b'),
]);
assert.equal(s1.state, 'ESCALATED', JSON.stringify(s1).slice(0, 200));
assert.equal(s2.proposals.find((p) => p.proposalId === c1.proposalId)?.state, 'ESCALATED');
const trail = await act('get-audit-action', { proposalId: c1.proposalId }, 'a');
const escalations = trail.events.filter((e) => /→ESCALATED/.test(e.result));
assert.equal(escalations.length, 1, `escalated once, not twice: ${escalations.map((e) => e.result).join(' | ')}`);
assert.equal(trail.chain.valid, true);
ok('a status read and a board read at the same moment both see the overdue proposal escalated, once, with a valid chain');

// 4. key-value storage down: SQL as before
const broken = createHotStore({ get: async () => { throw new Error('kvs down'); }, set: async () => { throw new Error('kvs down'); } });
const app2 = createApp({ repo, directory, arbiter: new JsArbiter(), hot: broken, clock: () => t });
const v = await app2.handleUiResolver({ call: 'getBoardVersion', payload: { issueKey: 'HOT-1' }, context: { accountId: 'a' } });
assert.match(v.version, /^[0-9a-f]{16}$/);
const c2 = await app2.handleAction({ action: 'create-proposal-action', inputs: { issueKey: 'HOT-2', title: 'z', requiredDepts: 'engineering,security' }, context: { accountId: 'a' } });
assert.ok(c2.proposalId, `writes still work: ${JSON.stringify(c2)}`);
assert.ok((await app2.handleSweeper()).skipped !== true, 'the sweeper reads SQL');
ok('with key-value storage failing, versions, writes and the sweeper all fall back to SQL');
process.stdout.write('PASS hot.cold.test.js\n');
