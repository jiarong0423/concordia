/**
 * Board reads in one batch (11-04 on development: a board read took 29-48 Forge SQL queries and 7-18 s of query time;
 * the free tier is one hour and 100,000 requests a month, and development usage counts).
 *   - the batched board is exactly the board the per-proposal reads give;
 *   - a board read costs a fixed number of statements, however many proposals the issue has;
 *   - reading the board writes only presence (old presence rows are removed by the sweeper).
 */
import assert from 'node:assert/strict';
import { createApp } from '../src/app.js';
import { createGroupDirectory } from '../src/adapters/groupDirectory.js';
import { ForgeSqlRepo } from '../src/adapters/forgeSqlRepo.js';
import { sqliteClient } from './helpers/sqliteClient.js';
import { JsArbiter } from '../src/adapters/jsArbiter.js';

for (const l of ['log', 'info']) console[l] = () => {};
let n = 0;
const ok = (m) => process.stdout.write(`  ok ${++n} ${m}\n`);
const client = sqliteClient();
const stmts = [];
const counted = { db: client.db, query: async (s, p) => { stmts.push(s); return client.query(s, p); }, exec: async (s, p) => { stmts.push(`W ${s}`); return client.exec(s, p); } };
const GROUPS = { a: ['concordia-eng'], b: ['concordia-sec'], l: ['concordia-legal'] };
let t = Date.parse('2026-11-04T08:00:00Z');
const repo = new ForgeSqlRepo(counted);
const directory = createGroupDirectory({ lookupGroups: async (id) => GROUPS[id] ?? [], lookupMembers: async () => [] });
const app = createApp({ repo, directory, arbiter: new JsArbiter(), clock: () => t });
// the same database read one proposal at a time (no boardBundle): the reference
const plain = Object.create(repo);
plain.boardBundle = undefined;
const ref = createApp({ repo: plain, directory, arbiter: new JsArbiter(), clock: () => t });
const act = (k, i, w) => app.handleAction({ action: k, inputs: i, context: { accountId: w } });
const board = (a, who) => a.handleUiResolver({ call: 'getBoard', payload: { issueKey: 'REL-1', heartbeat: false }, context: { accountId: who } });

async function open(i, { sign = false, draft = false } = {}) {
  const c = await act('create-proposal-action', { issueKey: 'REL-1', title: `T${i}`, requiredDepts: 'engineering,security' }, 'a');
  let r = await act('submit-release-window-action', { proposalId: c.proposalId, expectedVersion: c.version, urgency: 'normal' }, 'a');
  if (draft) { await act('save-draft-action', { proposalId: c.proposalId, kind: 'required_checks', checks: 'pen_test' }, 'b'); return c.proposalId; }
  r = await act('submit-required-checks-action', { proposalId: c.proposalId, expectedVersion: r.version, checks: 'key_rotation' }, 'b');
  if (sign) {
    const sol = r.arbitration.chosen.id;
    for (const [dept, who] of [['engineering', 'a'], ['security', 'b']]) r = await act('sign-off-action', { proposalId: c.proposalId, solutionId: sol, dept, decision: 'ack', expectedVersion: r.version }, who);
    assert.equal(r.state, 'COMMITTED');
  }
  return c.proposalId;
}
await open(0, { sign: true });
await open(1);
await open(2, { draft: true });
await act('ask-department-action', { proposalId: await open(3), fromDept: 'engineering', toDept: 'security', question: 'Ready?' }, 'a');

// 1. same board, batched or not, for every viewer
const strip = (x) => JSON.parse(JSON.stringify(x, (k, v) => (k === 'serverTime' || k === 'secondsAgo' ? undefined : v)));
for (const who of ['a', 'b', 'l']) {
  const [x, y] = [await board(app, who), await board(ref, who)];
  assert.ok(x.proposals?.length >= 1 || who === 'l', JSON.stringify(x).slice(0, 200));
  assert.deepEqual(strip(x), strip(y), `viewer ${who}: the batched board differs from the per-proposal board`);
  if (who === 'b') {
    assert.ok(x.proposals.some((p) => Object.keys(p.drafts ?? {}).length), 'the draft is on the board');
    assert.ok(x.proposals.some((p) => p.state === 'COMMITTED' && p.chain?.valid), 'the committed proposal and its verified chain are on the board');
    assert.ok(x.proposals.some((p) => p.requests.some((r) => r.kind === 'clarify')), 'the question is on the board');
  }
}
ok('the batched board equals the board read one proposal at a time (committed, pending, draft, question; three viewers)');

// 2. a fixed number of statements, whatever the number of proposals
const cost = async () => { stmts.length = 0; await app.handleUiResolver({ call: 'getBoard', payload: { issueKey: 'REL-1' }, context: { accountId: 'a' } }); return [...stmts]; };
const four = await cost();
for (let i = 4; i < 8; i++) await open(i);
const eight = await cost();
assert.equal(four.length, eight.length, `4 proposals: ${four.length} statements, 8 proposals: ${eight.length}`);
assert.ok(eight.length <= 15, `at most 15 statements per board read, got ${eight.length}:\n${eight.join('\n')}`);
ok(`a board read is ${eight.length} statements with 4 or 8 proposals (was 35-55 locally, 29-48 on development)`);

// 3. the only write is presence, and at most once a minute per person and issue (Forge SQL quota, 2026-11-22); old
// presence rows go in the sweeper
const writes = eight.filter((s) => s.startsWith('W '));
assert.ok(writes.every((s) => s.split(' ').slice(1, 4).join(' ') === 'REPLACE INTO presence'), `only presence is written: ${writes.join(' | ')}`);
const again = (await cost()).filter((s) => s.startsWith('W '));
assert.deepEqual(again, [], 'a second read within a minute writes nothing');
stmts.length = 0;
await app.handleSweeper();
assert.ok(stmts.some((s) => /DELETE FROM presence/.test(s)), 'the sweeper removes old presence rows');
ok('reading the board writes only "who is here"; old presence rows are removed by the sweeper');
process.stdout.write('PASS board.batch.test.js\n');
