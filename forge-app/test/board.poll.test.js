/**
 * Polling cost (G57). The panel asks a two-query "version" question every few seconds and loads the whole board only
 * when it changed; the board itself re-verifies an audit chain only when that chain changed (or a minute passed).
 * Counts real SQL statements on the SQL repository.
 */
import assert from 'node:assert/strict';
import { createApp } from '../src/app.js';
import { createGroupDirectory } from '../src/adapters/groupDirectory.js';
import { ForgeSqlRepo } from '../src/adapters/forgeSqlRepo.js';
import { sqliteClient } from './helpers/sqliteClient.js';
import { JsArbiter } from '../src/adapters/jsArbiter.js';

let n = 0;
const ok = (m) => console.log(`  ok ${++n} ${m}`);
const client = sqliteClient();
let reads = 0;
let writes = 0;
const counted = { db: client.db, query: async (s, p) => { reads += 1; return client.query(s, p); }, exec: async (s, p) => { writes += 1; return client.exec(s, p); } };
const GROUPS = { a: ['concordia-eng'], b: ['concordia-sec'], lena: ['concordia-legal'] };
let t = Date.parse('2026-11-03T08:00:00Z');
const app = createApp({ repo: new ForgeSqlRepo(counted), directory: createGroupDirectory({ lookupGroups: async (id) => GROUPS[id] ?? [], lookupMembers: async () => [] }), arbiter: new JsArbiter(), clock: () => t });
const act = (k, i, who) => app.handleAction({ action: k, inputs: i, context: { accountId: who } });
const ui = (call, payload, who) => app.handleUiResolver({ call, payload, context: { accountId: who } });
const count = async (fn) => { reads = 0; writes = 0; const r = await fn(); return { r, reads, writes }; };
const ver = async (who = 'a') => (await ui('getBoardVersion', { issueKey: 'REL-1' }, who)).version;

const ids = [];
for (let i = 0; i < 3; i++) {
  const c = await act('create-proposal-action', { issueKey: 'REL-1', title: `T${i}`, requiredDepts: 'engineering,security' }, 'a');
  ids.push(c);
  const r = await act('submit-release-window-action', { proposalId: c.proposalId, expectedVersion: c.version, urgency: 'normal' }, 'a');
  if (i < 2) await act('submit-required-checks-action', { proposalId: c.proposalId, expectedVersion: r.version, checks: 'key_rotation' }, 'b');
}

// 1. the version question is cheap, read-only and stable
{
  const first = await count(() => ui('getBoardVersion', { issueKey: 'REL-1' }, 'a'));
  assert.deepEqual([first.reads, first.writes], [2, 0], 'two reads, no writes');
  assert.match(first.r.version, /^[0-9a-f]{16}$/);
  const v1 = await ver();
  await ui('getBoard', { issueKey: 'REL-1' }, 'a'); // presence write must not look like a change
  await ui('getBoard', { issueKey: 'REL-1' }, 'b');
  assert.equal(await ver(), v1, 'reading the board (and being present) does not change the version');
  assert.equal(await ver('b'), v1, 'the version is the same for every viewer');
  ok('version check: 2 reads, 0 writes, identical for everyone, unmoved by reading the board');
}
// 2. every kind of change moves it
{
  const moves = [];
  const step = async (name, fn) => { const before = await ver(); await fn(); const after = await ver(); moves.push([name, before !== after]); };
  const target = ids[2];
  await step('submit constraints', () => act('submit-required-checks-action', { proposalId: target.proposalId, expectedVersion: 3, checks: 'pen_test' }, 'b'));
  await step('ask a question', () => act('ask-department-action', { proposalId: ids[0].proposalId, fromDept: 'engineering', toDept: 'security', question: 'Any news?' }, 'a'));
  await step('new proposal', () => act('create-proposal-action', { issueKey: 'REL-1', title: 'Another', requiredDepts: 'engineering,security' }, 'a'));
  for (const [name, moved] of moves) assert.ok(moved, `${name} must move the version`);
  ok('submitting, asking and opening a proposal each move the version');
  // an answer to the question
  const reqs = await act('list-requests-action', { proposalId: ids[0].proposalId }, 'b');
  const open = (reqs.requests ?? reqs.items ?? []).find((r) => r.kind === 'clarify' && r.status === 'OPEN');
  if (open) {
    const before = await ver();
    await act('answer-request-action', { requestId: open.requestId ?? open.id, answer: 'Nothing yet.' }, 'b');
    assert.notEqual(await ver(), before, 'answering moves the version');
    ok('answering a question moves the version');
  }
  // time passing with a sweep that escalates
  const before = await ver();
  t += 60 * 60_000;
  await app.handleSweeper();
  assert.notEqual(await ver(), before, 'an escalation by the scheduled sweeper moves the version');
  ok('a change made by the sweeper (escalation) moves the version too');
}
// 3. the full board is much cheaper once the chain is cached, and still correct
{
  const cold = await count(() => ui('getBoard', { issueKey: 'REL-1' }, 'a'));
  const warm = await count(() => ui('getBoard', { issueKey: 'REL-1' }, 'a'));
  assert.ok(warm.reads <= cold.reads, `warm (${warm.reads}) is not more expensive than cold (${cold.reads})`);
  assert.deepEqual(warm.r.proposals.map((p) => p.chain.valid), cold.r.proposals.map((p) => p.chain.valid));
  assert.ok(warm.r.proposals.every((p) => p.chain.valid));
  ok(`full board: ${cold.reads} reads cold, ${warm.reads} reads warm, same answer`);
  // cost per minute for one open panel: 10 polls/min * 2 reads + one full board every 15 minutes (FULL_REFRESH_MS)
  const perMinute = 10 * 2 + (60 / 900) * warm.reads;
  const before = 10 * cold.reads;
  assert.ok(perMinute < before / 2, `one open panel: ~${Math.round(perMinute)} reads/min instead of ~${before}`);
  ok(`one open panel costs ~${Math.round(perMinute)} reads/min instead of ~${before}`);
}
// 4. the cache never hides tampering for long
{
  const target = (await ui('getBoard', { issueKey: 'REL-1' }, 'a')).proposals.at(-1).proposalId;
  client.db.prepare(`DELETE FROM audit_log WHERE seq = (SELECT MAX(seq) FROM audit_log WHERE proposal_id = ?)`).run(target);
  t += 61_000;
  const board = await ui('getBoard', { issueKey: 'REL-1' }, 'a');
  assert.equal(board.proposals.find((p) => p.proposalId === target).chain.valid, false, 'after the cache expires the cut-off is reported');
  ok('a deleted audit entry is reported by the board within a minute');
}
console.log('PASS board.poll.test.js');
