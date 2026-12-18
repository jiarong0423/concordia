/**
 * Red team 2, across requests that are closed to each other: a request on an issue that only three people may open (PRIV-1) next
 * to one on an issue most may open (DEMO-1). A person with a role who may open only DEMO-1 holds ids from PRIV-1 and sends them
 * in every place that takes an id: every call must refuse, show nothing of PRIV-1 and change nothing in it. Runs on both stores.
 */
import assert from 'node:assert/strict';
import { buildPreview, } from '../scripts/preview-server.mjs';
import { say } from './helpers/redteam2World.js';

const code = (x) => x?.error?.code ?? 'ok';
for (const sql of [false, true]) {
  const tag = sql ? 'sql' : 'memory';
  let shut = false; const now = Date.parse('2026-12-17T02:00:00Z');
  const BROWSE = { 'DEMO-1': ['robin_acct', 'pat_acct', 'dana_acct', 'boss_acct'], 'PRIV-1': ['pat_acct', 'dana_acct', 'boss_acct'] };
  const issueAccess = { check: async (who, key) => { const may = !shut || Boolean(BROWSE[key]?.includes(who)); return { browse: may, comment: may, create: may, assign: may }; } };
  const pv = buildPreview({ seed: false, courseTeam: true, likeSite: sql, clock: () => now, issueAccess });
  for (const k of Object.keys(pv.users)) delete pv.users[k];
  for (const id of ['boss_acct', 'robin_acct', 'pat_acct', 'dana_acct']) pv.users[id] = { groups: [], siteAdmin: id === 'boss_acct', label: id };
  const ui = (n, p, w, i = 'DEMO-1') => pv.ui(n, p, w, i);
  for (const [w, d] of [['robin_acct', 'peer_fa'], ['pat_acct', 'pm_review'], ['pat_acct', 'pm_final'], ['dana_acct', 'director']]) assert.equal(code(await ui('addMember', { accountId: w, dept: d }, 'boss_acct')), 'ok');
  const ids = {};
  for (const i of ['DEMO-1', 'PRIV-1']) ids[i] = (await ui('createProposal', { title: `Canary ${i === 'PRIV-1' ? 'Axolotlpriv' : 'Quokkademo'}`, summary: 'One course video.', requiredDepts: 'peer_fa,pm_review,pm_final,director,manager_two' }, 'pat_acct', i)).proposalId;
  shut = true;
  assert.equal(code(await ui('askDepartment', { proposalId: ids['PRIV-1'], fromDept: 'pm_review', toDept: 'peer_fa', question: 'Axolotlpriv question?' }, 'pat_acct', 'PRIV-1')), 'ok');
  const rid = [...pv.repo._requests?.values?.() ?? []].find((r) => r.proposalId === ids['PRIV-1'])?.id ?? (await pv.repo.listRequests({ proposalId: ids['PRIV-1'] }))?.[0]?.id;
  assert.ok(rid, 'the request on PRIV-1 exists');
  const before = JSON.stringify(await pv.repo.getProposal(ids['PRIV-1']));
  const seen = [];
  const note = (r) => { const t = JSON.stringify(r); if (t.includes('Axolotl')) seen.push(t.slice(0, 80)); return code(r); };
  assert.equal(note(await ui('answerRequest', { proposalId: ids['DEMO-1'], requestId: rid, answer: 'x' }, 'robin_acct')), 'E_NO_ISSUE_ACCESS');
  assert.equal(note(await ui('answerRequest', { requestId: rid, answer: 'x' }, 'robin_acct')), 'E_NO_ISSUE_ACCESS');
  assert.equal(note(await pv.app.handleAction({ proposalId: ids['DEMO-1'], requestId: rid, answer: 'x' }, { moduleKey: 'answer-request-action', accountId: 'robin_acct' })), 'E_NO_ISSUE_ACCESS');
  for (const c of ['getStatus', 'getAuditReport', 'getHistory', 'getBlockers', 'getMeeting', 'getScope', 'getDrafts', 'getProgress', 'whatIf', 'getSeats', 'getIssueContext', 'signOff', 'withdrawProposal', 'requestEscalation', 'sendReminder', 'attachEvidence', 'saveDraft', 'setDeliverableVersion', 'openMeeting']) {
    for (const issue of ['DEMO-1', 'PRIV-1']) {
      const r = await ui(c, { proposalId: ids['PRIV-1'], dept: 'peer_fa', kind: 'release_window', urgency: 'normal', decision: 'ack', solutionId: 's040-r1-aaaaa', expectedVersion: 1, reason: 'x', message: 'x', check: 'content_review', url: 'https://example.com/x', label: 'cut-v9', topic: 'x' }, 'robin_acct', issue);
      assert.equal(note(r), 'E_NO_ISSUE_ACCESS', `[${tag}] ${c} with the issue context ${issue}`);
    }
  }
  const board = await ui('getBoard', { proposalId: ids['PRIV-1'] }, 'robin_acct'); note(board);
  for (const r of [await ui('listUpcoming', {}, 'robin_acct'), await pv.app.handleAction({}, { moduleKey: 'list-upcoming-action', accountId: 'robin_acct' }), await pv.app.handleAction({}, { moduleKey: 'list-pending-action', accountId: 'robin_acct' })]) note(r);
  assert.deepEqual(seen, [], `[${tag}] nothing of PRIV-1 was shown to a person who may not open it`);
  assert.equal(JSON.stringify(await pv.repo.getProposal(ids['PRIV-1'])), before, `[${tag}] PRIV-1 did not change`);
  assert.equal(code(await ui('getStatus', { proposalId: ids['PRIV-1'] }, 'pat_acct', 'PRIV-1')), 'ok', 'a person who may open it still can');
  say(`  ok [${tag}] ids of a closed request open nothing for a person who may not open its issue`);
}
say('PASS redteam2.tenant.test.js');
