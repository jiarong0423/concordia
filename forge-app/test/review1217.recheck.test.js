/**
 * The four problems found in the review of the previous batch (2026-12-17), checked here on the current code. They are
 * fixed in this repository; production 2.6.0 was not re-checked (see the README).
 *  1: a request opened by an assistant and never viewed in the panel still blocks its issue after the issue moves.
 *  2: approving on an out-of-date screen is refused, and the message says so (it used to announce the other approval).
 *  3: a failed call inside Jira says the connection did not answer (it used to say "open this panel from a Jira issue").
 *  4: a deputy covering the PM is not offered the leave form (the server refuses them).
 * Each one failed on the code before the fix (the code at the parent commit of the fix, run with this file).
 */
import assert from 'node:assert/strict';
import { build, quietly } from './helpers/courseWorld.js';

let n = 0;
const ok = (name) => console.log(`  ok ${++n} ${name}`);
const ids = { 'VID-1': '10130' };
const context = {
  forIssue: async () => ({ source: 'unavailable', nodes: [], edges: [], suggestedDepts: [], deadlineHint: null, note: 'test' }),
  idOf: async (key) => ids[key] ?? null,
};
for (const kind of ['memory', 'sql']) {
  const w = build(kind, { context });
  const made = await w.act('create-proposal-action', { issueKey: 'VID-1', title: 'Weekly Market Video #10', requiredDepts: 'peer_fa,pm_review,pm_final,director,manager_two', sequential: true }, 'pm_lead');
  assert.equal(made?.error, undefined, JSON.stringify(made?.error));
  const [gate] = await quietly(() => w.app.gates.open({ issue: w.issue('MED-4', '10130') }));
  assert.equal(gate.result, false, `${kind}: a request opened by an assistant, never viewed, still blocks its issue after the move`);
  ok(`1 ${kind}: an assistant's request follows its issue without a panel view`);
}

// 2-4 on the panel itself (the preview server and the fake DOM the click-through tests use)
{
  const { buildPreview } = await import('../scripts/preview-server.mjs');
  const { mountLive, all } = await import('./helpers/fakeDom.js');
  const t = (el) => el.textContent.replace(/\s+/g, ' ').trim();
  const mk = async () => {
    let now = Date.parse('2026-12-17T02:00:00Z');
    const pv = buildPreview({ seed: false, courseTeam: true, clock: () => (now += 1000) });
    for (const k of Object.keys(pv.users)) delete pv.users[k];
    Object.assign(pv.users, { pat: { groups: [], siteAdmin: true, label: 'Pat' }, alex: { groups: [], label: 'Alex' } });
    await pv.ready;
    return pv;
  };
  await quietly(async () => {
    // 2: approving on a screen that is out of date is refused, and the message says so instead of announcing the other approval
    const pv = await mk();
    await (await mountLive({ user: 'pat', pv })).click('Try sample');
    for (let i = 0; i < 4; i++) {
      const p = await mountLive({ user: 'pat', pv });
      if (!all(p.root, 'button').map(t).includes('Use draft')) break;
      await p.click('Use draft');
      const labels = ['Submit checks', 'Submit review'];
      const card = all(p.root, 'div').find((q) => /^(Peer Instructor|PM Cut & Subtitles|Director) input/.test(t(q)) && all(q, 'button').some((z) => labels.includes(t(z))));
      if (card) await p.click(labels.find((y) => all(card, 'button').some((z) => t(z) === y)), { where: card });
    }
    const one = await mountLive({ user: 'pat', pv });
    const two = await mountLive({ user: 'pat', pv });
    assert.ok(all(one.root, 'button').map(t).includes('Approve plan'), 'the sample reached the approvals');
    await one.click('Approve plan');
    const calls = await two.click('Approve plan');
    assert.equal(calls[0]?.res?.error?.code, 'E_STATE_INVALID', 'the second press is refused');
    assert.match(two.toast(), /^Not done: this request changed on another screen/, `the old screen says the press did not work: ${two.toast()}`);
    assert.doesNotMatch(two.toast(), /approved the plan/);
  });
  ok('2 a press on an out-of-date screen says it was not done, not that someone approved');
  await quietly(async () => {
    // 3: a call that fails inside Jira says the connection, not "open this panel from a Jira issue"
    const pv = await mk();
    pv.ui = async () => { throw new Error('Network down'); };
    const text = t((await mountLive({ user: 'pat', pv })).root);
    assert.match(text, /Could not reach Concordia — Check your connection, then press Retry\./, text.slice(0, 200));
    assert.doesNotMatch(text, /Open this panel from a Jira issue/);
  });
  ok('3 a dropped connection says so and offers Retry');
  await quietly(async () => {
    // 4: a deputy covering the PM is not offered the leave form the server refuses them; the PM still is
    const pv = await mk();
    for (const [call, payload] of [['assignMeAll', {}], ['setPmDeputy', { accountId: 'alex' }], ['setRoleDuty', { role: 'pm_review', from: '2026-12-17', to: '2026-12-19' }]]) {
      assert.equal((await pv.ui(call, payload, 'pat'))?.error, undefined, call);
    }
    const b = await pv.ui('getBoard', {}, 'alex');
    assert.ok(b.me.departments.includes('pm_review') && !b.me.ownDepartments.includes('pm_review'), 'the deputy covers the PM but does not hold the role');
    for (const [who, sees] of [['alex', false], ['pat', true]]) {
      const p = await mountLive({ user: who, pv });
      await p.click('People & access');
      assert.equal(all(p.root, 'button').map(t).includes('Note leave'), sees, `${who} ${sees ? 'is' : 'is not'} offered the leave form`);
    }
    assert.equal((await pv.ui('setRoleDuty', { role: 'pm_review', clear: true }, 'alex'))?.error?.code, 'E_FORBIDDEN', 'the server still refuses it');
  });
  ok('4 the leave form is offered to the people who hold the role, not to the deputy covering it');
  await quietly(async () => {
    // 5: an approval with no file chosen is refused in the words of the real cause, not "changed on another screen"; once a file is chosen it goes through
    const pv = await mk();
    const must = async (call, payload, as) => { const r = await pv.ui(call, payload, as); assert.equal(r?.error, undefined, `${call}: ${JSON.stringify(r?.error)}`); return r; };
    await must('addMember', { accountId: 'alex', dept: 'peer_fa' }, 'pat');
    for (const d of ['pm_review', 'pm_final', 'director', 'manager_two']) await must('addMember', { accountId: 'pat', dept: d }, 'pat');
    const made = await must('createProposal', { title: 'Weekly Market Video #5', summary: 'One course video.', requiredDepts: 'peer_fa,pm_review,pm_final,director,manager_two' }, 'pat');
    for (const [fn, dept, who, extra] of [['submitRequiredChecks', 'peer_fa', 'alex', { checks: 'content_review' }], ['submitReleaseWindow', 'pm_review', 'pat', { urgency: 'normal' }], ['submitRequiredChecks', 'pm_final', 'pat', { checks: 'final_cut_review' }], ['submitReviewRequirement', 'director', 'pat', { minReviewHours: 2, preferredReviewHours: 4 }], ['submitReviewRequirement', 'manager_two', 'pat', { minReviewHours: 2, preferredReviewHours: 4 }]]) {
      const p = await pv.repo.getProposal(made.proposalId);
      await must(fn, { proposalId: made.proposalId, expectedVersion: p.version, dept, ...extra }, who);
    }
    const early = await mountLive({ user: 'alex', pv });
    const calls = await early.click('Approve plan');
    assert.equal(calls[0]?.res?.error?.code, 'E_STATE_INVALID', 'refused with no file chosen');
    assert.match(early.toast(), /^Not approved yet: choose the file to review first/, early.toast());
    assert.doesNotMatch(early.toast(), /another screen/);
    await must('setDeliverableVersion', { proposalId: made.proposalId, label: 'cut-v1' }, 'pat');
    const later = await mountLive({ user: 'alex', pv });
    const done = await later.click('Approve plan');
    assert.equal(done[0]?.res?.error, undefined, JSON.stringify(done[0]?.res?.error));
  });
  ok('5 approving with no file chosen says to choose the file first, and works once one is chosen');
}
