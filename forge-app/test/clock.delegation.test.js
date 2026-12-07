/**
 * Response windows are set by an administrator (human-scale presets), and a person who is away can hand
 * their departments to someone for a limited time. Same scenarios on both repositories.
 */
import assert from 'node:assert/strict';
import { createApp } from '../src/app.js';
import { createAccessDirectory } from '../src/adapters/accessDirectory.js';
import { MemoryRepo } from '../src/adapters/memoryRepo.js';
import { ForgeSqlRepo } from '../src/adapters/forgeSqlRepo.js';
import { sqliteClient } from './helpers/sqliteClient.js';
import { JsArbiter } from '../src/adapters/jsArbiter.js';

let n = 0;
const ok = (impl, m) => console.log(`  ok ${++n} [${impl}] ${m}`);
const H = 3_600_000;

async function run(impl, makeRepo) {
  let t = Date.parse('2026-11-03T08:00:00Z');
  const clock = () => t;
  const repo = makeRepo();
  const mentions = [];
  const directory = createAccessDirectory({ repo, lookupGroups: async () => [], lookupMembers: async () => [], siteAdmin: async (id) => id === 'judge', ttlMs: 0, clock });
  const jira = { comment: async () => {}, onCommitted: async () => {}, onEscalated: async () => {}, notify: async (k, ids, text) => { mentions.push({ ids: [...ids].sort(), text }); } };
  const app = createApp({ repo, directory, arbiter: new JsArbiter(), jira, clock });
  const act = (key, inputs, who) => app.handleAction({ action: key, inputs, context: { accountId: who } });
  const ui = (call, payload, who) => app.handleUiResolver({ call, payload: payload ?? {}, context: { accountId: who } });
  const A = (x) => `acct-${x}-000000`;
  const [lena, ben, eli, raj, rando] = ['lena', 'ben', 'eli', 'raj', 'rando'].map(A);

  for (const [who, dept] of [[lena, 'legal'], [eli, 'engineering'], [raj, 'security']]) assert.ok((await ui('addMember', { accountId: who, dept }, 'judge')).ok !== false);

  // --- windows
  assert.equal((await ui('getBoard', { issueKey: 'REL-1' }, eli)).config.clock.collectMinutes, 30, 'default is the short demo window');
  assert.ok((await ui('setClock', { preset: 'business' }, eli)).error, 'a non-administrator cannot change the windows');
  assert.ok((await ui('setClock', { collectMinutes: 1, signoffMinutes: 60, scopeMinutes: 60 }, 'judge')).error, 'out-of-range window refused');
  const set = await ui('setClock', { preset: 'business' }, 'judge');
  assert.deepEqual([set.collectMinutes, set.signoffMinutes], [2880, 1440]);
  const c = await act('create-proposal-action', { issueKey: 'REL-1', title: 'T', requiredDepts: 'engineering,security,legal' }, eli);
  assert.ok(!c.error, JSON.stringify(c));
  const board = await ui('getBoard', { issueKey: 'REL-1' }, eli);
  assert.equal(board.config.clock.preset, 'business');
  assert.equal(Date.parse(board.proposals[0].dueAt) - t, 48 * H, 'new proposal gets the 48 h collection window');
  ok(impl, 'administrator sets business windows; new proposals get 48 h; others refused; range checked');

  // --- delegation
  assert.equal(((await act('who-am-i-action', {}, ben)).departments).length, 0);
  assert.ok((await ui('setDelegate', { toAccountId: ben }, rando)).error, 'a person with no department has nothing to hand over');
  assert.ok((await ui('setDelegate', { toAccountId: lena }, lena)).error, 'cannot delegate to yourself');
  assert.ok((await ui('setDelegate', { toAccountId: ben, fromAccountId: lena }, raj)).error, 'only an administrator may delegate for someone else');
  // Legal's approvals must come from a person in Legal: handing it over is an administrator's decision.
  const self = await ui('setDelegate', { toAccountId: ben, hours: 48 }, lena);
  assert.equal(self.error?.code, 'E_FORBIDDEN', JSON.stringify(self));
  const d = await ui('setDelegate', { toAccountId: ben, fromAccountId: lena, hours: 48 }, 'judge');
  assert.ok(!d.error, JSON.stringify(d));
  assert.deepEqual((await act('who-am-i-action', {}, ben)).departments, ['legal'], 'the delegate now acts for legal');
  assert.deepEqual((await act('who-am-i-action', {}, lena)).departments, ['legal'], 'the delegator keeps their own role');
  const me = (await ui('getBoard', { issueKey: 'REL-1' }, ben)).me;
  assert.equal(me.actingFor[0].from, lena);
  assert.equal((await ui('getBoard', { issueKey: 'REL-1' }, lena)).me.delegate.to, ben);
  ok(impl, 'delegation: legal cannot hand itself over, an administrator can; the delegate acts for legal, the delegator keeps the role, both see it; abuse refused');

  // notifications reach the delegate too
  mentions.length = 0;
  await act('ask-department-action', { proposalId: c.proposalId, fromDept: 'security', toDept: 'legal', question: 'DPIA needed?' }, raj);
  assert.deepEqual(mentions.at(-1).ids, [ben, lena].sort(), 'a question for legal mentions legal and the delegate');
  ok(impl, 'notifications include the delegate');

  // the delegate can really do legal work
  const v = (await act('get-status-action', { proposalId: c.proposalId }, ben)).version;
  const sub = await act('submit-review-requirement-action', { proposalId: c.proposalId, expectedVersion: v, minReviewHours: 4 }, ben);
  assert.ok(!sub.error, JSON.stringify(sub));
  ok(impl, 'delegate submits legal\'s review requirement');

  // expiry
  t += 49 * H;
  assert.deepEqual((await act('who-am-i-action', {}, ben)).departments, [], 'delegation expired');
  assert.equal((await ui('getBoard', { issueKey: 'REL-1' }, lena)).me.delegate, null);
  ok(impl, 'delegation expires on its own');

  // clear + admin on behalf
  assert.ok(!(await ui('setDelegate', { toAccountId: ben, fromAccountId: lena, hours: 24 }, 'judge')).error);
  assert.deepEqual((await act('who-am-i-action', {}, ben)).departments, ['legal']);
  assert.ok(!(await ui('clearDelegate', { fromAccountId: lena }, 'judge')).error);
  assert.deepEqual((await act('who-am-i-action', {}, ben)).departments, []);
  ok(impl, 'administrator can set and clear it for someone else');

  // both are on record
  const org = (await repo.listAudit(null)).map((e) => e.tool);
  for (const tool of ['clock_set', 'delegate_set', 'delegate_clear']) assert.ok(org.includes(tool), `${tool} is in the audit chain`);
  ok(impl, 'clock and delegation changes are in the audit chain');
}

await run('memory', () => new MemoryRepo());
await run('sql', () => new ForgeSqlRepo(sqliteClient()));
console.log('PASS clock.delegation.test.js');
