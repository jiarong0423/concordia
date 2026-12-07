/**
 * get-progress Forge SQL cost (2026-11-22: the free monthly SQL quota reached 75 %; one agent call of get-progress on an
 * issue with many old proposals took ~39 s of SQL time, because every listed proposal was read one query at a time).
 *   - one batched read for all listed proposals: the statement count does not grow with the number of proposals;
 *   - only open proposals and the last 3 finished ones are listed (like the board);
 *   - asked again while nothing changed on the site (key-value change marker), it answers from memory;
 *   - the batched answer equals the per-proposal answer.
 */
import assert from 'node:assert/strict';
import { createApp } from '../src/app.js';
import { createGroupDirectory } from '../src/adapters/groupDirectory.js';
import { ForgeSqlRepo } from '../src/adapters/forgeSqlRepo.js';
import { createMemoryHotStore } from '../src/adapters/hotStore.js';
import { sqliteClient } from './helpers/sqliteClient.js';
import { JsArbiter } from '../src/adapters/jsArbiter.js';

for (const l of ['log', 'info']) console[l] = () => {};
let n = 0;
const ok = (m) => process.stdout.write(`  ok ${++n} ${m}\n`);
const client = sqliteClient();
const stmts = [];
const counted = { db: client.db, query: async (s, p) => { stmts.push(s); return client.query(s, p); }, exec: async (s, p) => { stmts.push(`W ${s}`); return client.exec(s, p); } };
const GROUPS = { a: ['concordia-eng'], b: ['concordia-sec'] };
let t = Date.parse('2026-11-22T08:00:00Z');
const repo = new ForgeSqlRepo(counted);
const directory = createGroupDirectory({ lookupGroups: async (id) => GROUPS[id] ?? [], lookupMembers: async () => [] });
const hot = createMemoryHotStore();
const app = createApp({ repo, directory, arbiter: new JsArbiter(), hot, clock: () => t });
const plain = Object.create(repo);
plain.boardBundle = undefined;
plain.listSettingsPrefixes = undefined;
const ref = createApp({ repo: plain, directory, arbiter: new JsArbiter(), clock: () => t });
const act = (a, k, i, w) => a.handleAction({ action: k, inputs: i, context: { accountId: w } });

async function open(i, { withdraw = false } = {}) {
  const c = await act(app, 'create-proposal-action', { issueKey: 'REL-2', title: `P${i}`, requiredDepts: 'engineering,security' }, 'a');
  await act(app, 'submit-release-window-action', { proposalId: c.proposalId, expectedVersion: c.version, urgency: 'normal' }, 'a');
  if (withdraw) await app.handleUiResolver({ call: 'withdrawProposal', payload: { proposalId: c.proposalId, reason: 'old' }, context: { accountId: 'a' } });
  return c.proposalId;
}
const cost = async (who = 'a') => { stmts.length = 0; const r = await act(app, 'get-progress-action', { issueKey: 'REL-2' }, who); return { r, n: stmts.length }; };

for (let i = 0; i < 4; i++) await open(i, { withdraw: true });
await open(4);
const five = await cost();
assert.ok(!five.r.error, JSON.stringify(five.r));
assert.equal(five.r.proposals.length, 4, 'the open proposal and the last 3 finished ones');
for (let i = 5; i < 11; i++) await open(i, { withdraw: true });
await open(11);
const twelve = await cost();
assert.equal(twelve.r.proposals.length, 5, 'two open proposals and the last 3 finished ones');
assert.equal(five.n, twelve.n, `statements do not grow with the number of proposals (${five.n} vs ${twelve.n})`);
assert.ok(twelve.n <= 16, `get-progress is at most 16 statements, got ${twelve.n}:\n${stmts.join('\n')}`);
ok(`get-progress reads ${twelve.n} statements whether the issue has 5 or 12 proposals`);

const again = await cost();
assert.deepEqual(again.r, twelve.r, 'the same answer');
assert.ok(again.n <= 4, `nothing changed: answered from memory after the access checks, ${again.n} statements`);
ok(`asked again while nothing changed: ${again.n} statements (access checks only)`);

await act(app, 'submit-required-checks-action', { proposalId: twelve.r.proposals.at(-1).proposalId, expectedVersion: twelve.r.proposals.at(-1).version, checks: 'key_rotation' }, 'b');
const after = await cost();
assert.ok(after.n > again.n, 'a change on the site is read again');
assert.notDeepEqual(after.r.proposals.at(-1), twelve.r.proposals.at(-1));
ok('after a change the answer is read again');

const strip = (r) => JSON.parse(JSON.stringify(r));
const viaRef = await act(ref, 'get-progress-action', { issueKey: 'REL-2' }, 'a');
assert.deepEqual(strip(after.r), strip(viaRef), 'batched and per-proposal answers are equal');
ok('the batched answer equals the per-proposal answer');

// The board: a person's last board is kept while nothing changed (2026-11-22, owner: fewer reads, state kept)
{
  const board = async (who) => { stmts.length = 0; const r = await app.handleUiResolver({ call: 'getBoard', payload: { issueKey: 'REL-2' }, context: { accountId: who } }); return { r, n: stmts.length, w: stmts.filter((x) => x.startsWith('W ')).length }; };
  const first = await board('a');
  assert.ok(!first.r.error && first.n > 5, JSON.stringify(first.r).slice(0, 200));
  const second = await board('a');
  assert.deepEqual([second.n, second.r.cached], [0, true], 'nothing changed: no SQL at all');
  assert.deepEqual({ ...second.r, serverTime: null, cached: null }, { ...first.r, serverTime: null, cached: null }, 'the same board');
  const other = await board('b');
  assert.ok(other.n > 0 && !other.r.cached, 'another person never gets someone else\'s board');
  assert.equal(other.r.me.accountId, 'b');
  const target = first.r.proposals.find((p) => p.state === 'COLLECTING');
  await act(app, 'submit-required-checks-action', { proposalId: target.proposalId, expectedVersion: target.version, checks: 'pen_test' }, 'b');
  const changed = await board('a');
  assert.ok(changed.n > 0 && !changed.r.cached, 'after a change the board is read again');
  assert.notEqual(changed.r.version, first.r.version);
  const warm = await board('a');
  assert.equal(warm.n, 0);
  // a draft is not audited, yet a cached board must not show the old one
  const fresh = await open(99);
  await board('a');
  const saved = await act(app, 'save-draft-action', { proposalId: fresh, kind: 'required_checks', checks: 'pen_test' }, 'b');
  assert.equal(saved.saved, true, JSON.stringify(saved));
  const afterDraft = await board('b');
  const again = await board('b');
  assert.equal(again.n, 0, 'cached again once read');
  const saved2 = await act(app, 'save-draft-action', { proposalId: fresh, kind: 'required_checks', checks: 'key_rotation' }, 'b');
  assert.equal(saved2.saved, true);
  const afterDraft2 = await board('b');
  assert.ok(!afterDraft2.r.cached, 'saving a draft moves the change marker');
  assert.equal(afterDraft2.r.proposals.find((p) => p.proposalId === fresh)?.drafts?.security?.required_checks?.fields?.checks, 'key_rotation');
  assert.ok(afterDraft.r);
  await board('a');
  t += 16 * 60_000;
  const late = await board('a');
  assert.ok(late.n > 0 && !late.r.cached, 'past a shown deadline (or 15 minutes) the board is read again and settles overdue proposals');
  ok(`board: ${first.n} statements, then 0 while nothing changed; per person; re-read after a change, a deadline or 15 minutes`);
}

process.stdout.write('PASS progress.cost.test.js\n');
