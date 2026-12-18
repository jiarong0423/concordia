/**
 * The board brings "who owes" for the request the panel shows, worked out from rows it has already read (2026-12-03).
 * It must say exactly what getBlockers says, on both stores and in every open state, cost fewer statements than the two
 * calls apart, and never reach someone the board hides the request from.
 */
import assert from 'node:assert/strict';
import { createApp } from '../src/app.js';
import { createGroupDirectory } from '../src/adapters/groupDirectory.js';
import { MemoryRepo } from '../src/adapters/memoryRepo.js';
import { ForgeSqlRepo } from '../src/adapters/forgeSqlRepo.js';
import { JsArbiter } from '../src/adapters/jsArbiter.js';
import { createMemoryHotStore } from '../src/adapters/hotStore.js';
import { teamProfile } from '../src/core/profiles.js';
import { sqliteClient } from './helpers/sqliteClient.js';

let n = 0;
const ok = (name) => console.log(`  ok ${++n} ${name}`);
const GROUPS = { fa_peer: ['concordia-peer-fa'], pm_lead: ['concordia-pm-review', 'concordia-pm-final'], director: ['concordia-director'], mgr2: ['concordia-manager-two'], admin: [], visitor: [] };
const same = (x) => { const { asOf, ...rest } = x; return rest; };

// Only the SQL store reads a board in one batch (the production store); without a batch the board adds nothing.
for (const kind of ['memory', 'sql']) {
  const now = Date.parse('2026-12-03T08:00:00Z');
  const profile = teamProfile('course');
  let statements = 0;
  const client = sqliteClient();
  const counted = { db: client.db, query: async (s, p) => { statements += 1; return client.query(s, p); }, exec: async (s, p, o) => { statements += 1; return client.exec(s, p, o); } };
  const repo = kind === 'sql' ? new ForgeSqlRepo(counted) : new MemoryRepo();
  const dir = {
    ...createGroupDirectory({ registry: profile.registry, lookupGroups: async (id) => GROUPS[id] ?? [], lookupMembers: async (g) => Object.keys(GROUPS).filter((id) => GROUPS[id].includes(g)) }),
    isAdmin: async (id) => id === 'admin', accountExists: async (id) => id in GROUPS,
  };
  dir.groupMembersOf = (d) => dir.membersOf(d);
  const jira = { comment: async () => {}, notify: async () => {}, onEscalated: async () => {}, onCommitted: async () => ({}) };
  const app = createApp({ repo, jira, directory: dir, arbiter: new JsArbiter(), departments: profile.departments, config: profile.config, clock: () => now });
  const act = (key, payload, accountId) => app.handleAction(payload, { moduleKey: key, accountId });
  const ui = (call, payload, accountId) => app.handleUiResolver({ call, payload: { issueKey: 'VID-7', ...payload }, context: { accountId } });
  assert.equal((await ui('addApprover', { dept: 'pm_review', accountId: 'pm_lead' }, 'admin')).error, undefined);
  const made = await act('create-proposal-action', { issueKey: 'VID-7', title: 'Weekly Market Video #7', requiredDepts: 'peer_fa,pm_review,pm_final,director,manager_two', sequential: true }, 'pm_lead');
  assert.ok(!made.error, JSON.stringify(made));
  const pid = made.proposalId;

  const compare = async (stage, who) => {
    const board = await ui('getBoard', { owes: pid }, who);
    const alone = await ui('getBlockers', { proposalId: pid }, who);
    assert.equal(board.owes?.proposalId, pid, `${stage}: the board carries who owes`);
    assert.deepEqual(same(board.owes.data), same(alone.data ?? alone), `${stage} (${who}): same answer as getBlockers`);
    return board;
  };

  if (kind === 'memory') {
    assert.equal((await ui('getBoard', { owes: pid }, 'fa_peer')).owes, undefined);
    ok('[memory] no batch read, so nothing is added and the panel asks getBlockers as before');
    continue;
  }
  await compare('collecting', 'fa_peer');
  await compare('collecting, as the approver', 'pm_lead');
  assert.equal((await ui('getBoard', {}, 'pm_lead')).owes, undefined, 'nothing extra unless the panel asks');
  assert.equal((await ui('getBoard', { owes: true }, 'visitor')).owes, undefined, 'a request the board hides stays hidden');
  ok(`[${kind}] while collecting, the board says who owes exactly as getBlockers does`);

  let v = made.version;
  for (const [key, extra, who] of [
    ['submit-required-checks-action', { dept: 'peer_fa', checks: 'content_review' }, 'fa_peer'],
    ['submit-release-window-action', { dept: 'pm_review', urgency: 'normal' }, 'pm_lead'],
    ['submit-required-checks-action', { dept: 'pm_final', checks: 'subtitle_proofread' }, 'pm_lead'],
    ['submit-review-requirement-action', { dept: 'director', minReviewHours: 2, preferredReviewHours: 4 }, 'director'],
    ['submit-review-requirement-action', { dept: 'manager_two', minReviewHours: 2, preferredReviewHours: 4 }, 'mgr2'],
  ]) {
    const r = await act(key, { proposalId: pid, expectedVersion: v, ...extra }, who);
    assert.ok(!r.error, `${key}: ${JSON.stringify(r)}`);
    v = r.version;
  }
  const board = await compare('waiting for approval', 'fa_peer');
  assert.ok(board.owes.data.blockers.length >= 1);
  await compare('waiting for approval', 'director');
  ok(`[${kind}] while waiting for approval too`);

  if (kind === 'sql') {
    // Someone only invited to the team sees the request, but who owes what stays closed until they accept
    // (getBlockers refuses them; the board must not hand over the same answer).
    const gen = teamProfile('general');
    const genGroups = { eli: ['concordia-eng'], raj: ['concordia-sec'], lena: ['concordia-legal'] };
    const genDir = createGroupDirectory({ registry: gen.registry, lookupGroups: async (id) => genGroups[id] ?? [], lookupMembers: async (g) => Object.keys(genGroups).filter((id) => genGroups[id].includes(g)) });
    const genApp = createApp({ repo, jira, directory: genDir, arbiter: new JsArbiter(), departments: gen.departments, config: gen.config, clock: () => now });
    const small = await genApp.handleAction({ issueKey: 'VID-7', title: 'Two depts', requiredDepts: 'engineering,security' }, { moduleKey: 'create-proposal-action', accountId: 'eli' });
    const invite = await genApp.handleAction({ proposalId: small.proposalId, expectedVersion: small.version, addDepts: 'legal', reason: 'legal look', dept: 'engineering' }, { moduleKey: 'propose-scope-action', accountId: 'eli' });
    assert.ok(!invite.error, JSON.stringify(invite));
    const seen = await genApp.handleUiResolver({ call: 'getBoard', payload: { issueKey: 'VID-7', owes: small.proposalId }, context: { accountId: 'lena' } });
    assert.ok(seen.proposals.some((x) => x.id === small.proposalId || x.proposalId === small.proposalId), 'the invited person sees the request');
    assert.equal((await genApp.handleUiResolver({ call: 'getBlockers', payload: { issueKey: 'VID-7', proposalId: small.proposalId }, context: { accountId: 'lena' } })).error?.code, 'E_NOT_PARTICIPANT');
    const logged = [];
    const real = console.error;
    console.error = (...a) => logged.push(a.join(' '));
    try { assert.equal((await genApp.handleUiResolver({ call: 'getBoard', payload: { issueKey: 'VID-7', owes: small.proposalId }, context: { accountId: 'lena' } })).owes, undefined, 'who owes is not given to someone only invited'); } finally { console.error = real; }
    assert.deepEqual(logged.filter((l) => /who-owes/.test(l)), [], 'a permission answer is not logged as a fault');
    ok('someone only invited to the team gets no who-owes answer, and no fault is logged');
  }

  if (kind === 'sql') {
    statements = 0; await ui('getBoard', { heartbeat: false }, 'fa_peer'); const plain = statements;
    statements = 0; await ui('getBlockers', { proposalId: pid }, 'fa_peer'); const alone = statements;
    statements = 0; await ui('getBoard', { owes: pid, heartbeat: false }, 'fa_peer'); const together = statements;
    console.log(`  statements: board ${plain} + who owes ${alone} apart, ${together} together`);
    assert.ok(together <= plain + 5 && together <= plain + alone - 8, `who owes must add little to the board (${plain} + ${alone} apart, ${together} together)`);
    ok('together they cost at least eight statements fewer than apart');
  }
}
// With key-value storage (as in production) the board is also answered from memory: who owes must not come with it.
{
  const profile = teamProfile('course');
  let statements = 0;
  const client = sqliteClient();
  const counted = { db: client.db, query: async (s, p) => { statements += 1; return client.query(s, p); }, exec: async (s, p, o) => { statements += 1; return client.exec(s, p, o); } };
  const dir = {
    ...createGroupDirectory({ registry: profile.registry, lookupGroups: async (id) => GROUPS[id] ?? [], lookupMembers: async () => [] }),
    isAdmin: async (id) => id === 'admin', accountExists: async (id) => id in GROUPS,
  };
  dir.groupMembersOf = (d) => dir.membersOf(d);
  let now = Date.parse('2026-12-03T08:00:00Z');
  const app = createApp({ repo: new ForgeSqlRepo(counted), directory: dir, arbiter: new JsArbiter(), departments: profile.departments, config: profile.config, hot: createMemoryHotStore(), clock: () => now });
  const made = await app.handleAction({ issueKey: 'VID-8', title: 'Weekly Market Video #8', requiredDepts: 'peer_fa,pm_review,pm_final,director,manager_two', sequential: true }, { moduleKey: 'create-proposal-action', accountId: 'pm_lead' });
  const board = () => app.handleUiResolver({ call: 'getBoard', payload: { issueKey: 'VID-8', owes: made.proposalId }, context: { accountId: 'fa_peer' } });
  const first = await board();
  assert.ok(first.owes?.data, 'a board read from the database carries who owes');
  now += 10 * 60_000;
  statements = 0;
  const again = await board();
  assert.equal(again.cached, true);
  assert.ok(statements <= 2, `answered from memory: ${statements} statement(s)`);
  assert.equal(again.owes, undefined, 'a board answered from memory never repeats an old "who owes"');
  ok('[sql + key-value storage] who owes is never served from the board kept in memory');
}
console.log('PASS board.owes.test.js');
process.exit(0);
