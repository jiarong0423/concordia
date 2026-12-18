/**
 * Red team 2, one attack for each guard of the permission path that scripts/redteam2-guards.mjs breaks in turn: a person with no
 * role signs, two roles for one person, an agent presses approve, a person without the role notes leave or sets a stand-in for
 * somebody else, a non-administrator calls the administrator's calls, and a call arrives with no caller. Every attack must be
 * refused and change nothing. Runs on both stores.
 */
import assert from 'node:assert/strict';
import { world, say, CHAIN, who } from './helpers/redteam2World.js';

const code = (x) => x?.error?.code ?? 'ok';
const finals = (sg) => sg.filter((s) => s.status === 'final' && s.decision === 'ack');
for (const sql of [false, true]) {
  const tag = sql ? 'sql' : 'memory';
  const w = await world({ sql, start: '2026-12-17T10:00:00Z', extraUsers: { both_acct: {} } });
  await w.must('addMember', { accountId: 'both_acct', dept: 'peer_fa' }, 'boss_acct');
  await w.must('addMember', { accountId: 'both_acct', dept: 'director' }, 'boss_acct');
  const id = await w.mk(); const sol = (await w.state(id)).arb.result.chosen.id;
  const pay = async (dept, extra = {}) => ({ proposalId: id, solutionId: sol, dept, decision: 'ack', expectedVersion: (await w.state(id)).p.version, ...extra });
  const snap = async () => JSON.stringify([await w.repo.getProposal(id), (await w.state(id)).sg.map((x) => [x.dept, x.accountId, x.status])]);
  const was = await snap();
  // G01: no role, wrong role, administrator without a role
  for (const by of ['boss_acct', 'vic_acct', 'out_acct', 'sam_acct', 'pat_acct', 'dana_acct']) assert.equal(code(await w.ui('signOff', await pay('peer_fa'), by)), 'E_NOT_DEPT_MEMBER', `[${tag}] ${by} signs peer_fa`);
  // G16: a call without a caller
  for (const caller of [{}, { accountId: '' }, { accountId: null }, { channel: 'ui' }]) {
    const r = await w.pv.app.service.signOff({ ...caller, channel: 'ui', via: 'test' }, await pay('peer_fa')).then(() => 'ok', (e) => e.code);
    assert.ok(['E_UNAUTHENTICATED'].includes(r), `[${tag}] no caller: ${JSON.stringify(caller)} -> ${r}`);
  }
  // an identity written into the payload is not the caller
  for (const extra of [{ accountId: 'robin_acct' }, { callerAccountId: 'robin_acct' }, { caller: { accountId: 'robin_acct' } }, { onBehalfOf: 'robin_acct' }]) assert.equal(code(await w.ui('signOff', await pay('peer_fa', extra), 'vic_acct')), 'E_NOT_DEPT_MEMBER', `[${tag}] ${JSON.stringify(extra)}`);
  assert.equal(await snap(), was, `[${tag}] nothing changed`);
  // G08: an agent's approve is a draft, never a stored approval
  const viaAgent = await w.pv.app.handleAction(await pay('peer_fa'), { moduleKey: 'sign-off-action', accountId: 'robin_acct' });
  assert.ok(finals((await w.state(id)).sg).length === 0, `[${tag}] the agent action stored no approval (${code(viaAgent)})`);
  // G06: one person, one role (both_acct holds peer_fa and director)
  assert.equal(code(await w.ui('signOff', await pay('peer_fa'), 'both_acct')), 'ok', `[${tag}] the first step by a person who holds two roles`);
  for (const d of ['pm_review', 'pm_final']) assert.equal(code(await w.ui('signOff', await pay(d), 'pat_acct')), 'ok');
  const two = await w.ui('signOff', await pay('director'), 'both_acct');
  assert.equal(code(two), 'E_FORBIDDEN', `[${tag}] one person signs one role's steps: ${JSON.stringify(two?.error)}`);
  assert.deepEqual(finals((await w.state(id)).sg).map((x) => `${x.dept}:${x.accountId}`), ['peer_fa:both_acct', 'pm_review:pat_acct', 'pm_final:pat_acct']);
  // G12: administrator calls by a person who is not an administrator
  for (const [call, p] of [['addMember', { accountId: 'vic_acct', dept: 'director' }], ['removeMember', { accountId: 'dana_acct', dept: 'director' }], ['addAdmin', { accountId: 'robin_acct' }], ['removeAdmin', { accountId: 'boss_acct' }], ['addWatcher', { accountId: 'robin_acct' }], ['setPmDeputy', { accountId: 'robin_acct' }], ['setClock', { preset: 'fast' }], ['addApprover', { accountId: 'robin_acct', dept: 'pm_review' }], ['assignTeam', { teamId: 'team-1', dept: 'director' }]]) {
    for (const by of ['robin_acct', 'vic_acct', 'dana_acct']) assert.equal(code(await w.ui(call, p, by)), 'E_FORBIDDEN', `[${tag}] ${by} calls ${call}`);
  }
  // G13: leave is noted by a holder of the role or an administrator
  for (const by of ['robin_acct', 'vic_acct', 'out_acct', 'dana_acct']) assert.equal(code(await w.ui('setRoleDuty', { role: 'pm_review', from: '2026-12-17', to: '2026-12-30' }, by)), 'E_FORBIDDEN', `[${tag}] ${by} notes the PM's leave`);
  // G14/G15: a stand-in set by an administrator cannot note leave; nobody but an administrator sets a stand-in for somebody else
  assert.equal(code(await w.ui('setDelegate', { toAccountId: 'vic_acct', fromAccountId: 'pat_acct', hours: 1 }, 'boss_acct')), 'ok');
  for (const role of ['pm_review', 'pm_final']) assert.equal(code(await w.ui('setRoleDuty', { role, from: '2026-12-17', to: '2027-01-30' }, 'vic_acct')), 'E_FORBIDDEN', `[${tag}] a stand-in notes leave for ${role}`);
  for (const by of ['robin_acct', 'vic_acct', 'pat_acct']) assert.equal(code(await w.ui('setDelegate', { toAccountId: by, fromAccountId: 'dana_acct', hours: 8 }, by)), 'E_FORBIDDEN', `[${tag}] ${by} makes themself dana's stand-in`);
  assert.deepEqual(finals((await w.state(id)).sg).length, 3);
  say(`  ok [${tag}] one attack per guard is refused`);
}
say('PASS redteam2.guards.test.js');
