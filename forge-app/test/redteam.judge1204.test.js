/**
 * Judge-view review and external attack of 2026-12-04 (its ledger is an internal note): one check per
 * confirmed defect, on both stores, through the same resolver the panel uses.
 */
import assert from 'node:assert/strict';
import { buildPreview } from '../scripts/preview-server.mjs';
import { mountLive } from './helpers/fakeDom.js';

console.log = ((log) => (...a) => { if (!String(a[0]).startsWith('INFO')) log(...a); })(console.log);
console.warn = () => {};

let n = 0;
const ok = (name) => console.log(`  ok ${++n} ${name}`);
const HOUR = 3_600_000;
const REDO = JSON.stringify([{ kind: 'soft', type: 'release_asap', horizon_hours: 96, weight: 0.1 }]);
const ROLES = 'peer_fa,pm_review,pm_final,director,manager_two';
const ANSWERS = [
  ['submitRequiredChecks', 'peer_fa', 'fa_peer', { checks: 'content_review' }],
  ['submitReleaseWindow', 'pm_review', 'pm_lead', { urgency: 'normal' }],
  ['submitRequiredChecks', 'pm_final', 'pm_lead', { checks: 'final_cut_review,subtitle_proofread' }],
  ['submitReviewRequirement', 'director', 'director', { minReviewHours: 2, preferredReviewHours: 4 }],
  ['submitReviewRequirement', 'manager_two', 'mgr2', { minReviewHours: 2, preferredReviewHours: 4 }],
];

async function world(likeSite, extra = {}) {
  const w = { now: Date.parse('2026-12-04T08:00:00Z'), mentions: [] };
  w.pv = buildPreview({ courseTeam: true, likeSite, clock: () => w.now, onNotify: (m) => w.mentions.push(m), ...extra });
  w.seeded = await w.pv.ready;
  // Every approval needs a file to review: the opener names one before anyone signs (the preview's seeded request names none).
  const nameFile = async (id, issue) => { const r = await w.pv.ui('setDeliverableVersion', { proposalId: id, label: 'cut-v1' }, 'pm_lead', issue); assert.ok(!r?.error, `setDeliverableVersion: ${r?.error?.message}`); };
  if (w.seeded) await nameFile(w.seeded.proposalId);
  w.ui = (call, payload, as, issue) => w.pv.ui(call, payload, as, issue);
  w.must = async (call, payload, as, issue) => {
    const r = await w.ui(call, payload, as, issue);
    assert.ok(!r?.error, `${call} as ${as}: ${r?.error?.message}`);
    return r;
  };
  w.denied = async (call, payload, as, message, issue) => {
    const r = await w.ui(call, payload, as, issue);
    assert.ok(r?.error, `${call} as ${as} should be refused`);
    assert.match(r.error.message, message);
    return r.error;
  };
  w.card = async (id = w.seeded.proposalId, as = 'pm_lead', issue) => (await w.must('getBoard', { heartbeat: false }, as, issue)).proposals.find((p) => p.proposalId === id);
  w.sign = async (as, dept, decision = 'ack', more = {}, id = w.seeded.proposalId, issue) => {
    const p = await w.pv.repo.getProposal(id);
    const solutionId = (await w.pv.repo.getLatestArbitration(id)).result.chosen.id;
    return w.ui('signOff', { proposalId: id, solutionId, dept, decision, expectedVersion: p.version, ...more }, as, issue);
  };
  w.signed = async (...args) => { const r = await w.sign(...args); assert.ok(!r.error, `signOff: ${r.error?.message}`); return r; };
  w.decide = async () => { for (const [as, dept] of [['fa_peer', 'peer_fa'], ['pm_lead', 'pm_review'], ['pm_lead', 'pm_final'], ['director', 'director'], ['mgr2', 'manager_two']]) await w.signed(as, dept); };
  w.open = async (as, issue, title = 'Weekly Market Video #2') => {
    const c = await w.must('createProposal', { issueKey: issue, title, summary: 'one video', requiredDepts: ROLES, sequential: true }, as, issue);
    return c.proposalId;
  };
  w.answer = async (id, issue, as = null) => {
    for (const [call, dept, who, fields] of ANSWERS) {
      const p = await w.pv.repo.getProposal(id);
      await w.must(call, { proposalId: id, expectedVersion: p.version, dept, ...fields }, as ?? who, issue);
    }
    await nameFile(id, issue);
  };
  return w;
}

for (const likeSite of [false, true]) {
  const store = likeSite ? 'sql' : 'memory';

  // the sign-off chain stays open until the release work has to start, not one day.
  {
    const w = await world(likeSite);
    w.now += 30 * HOUR;
    await w.signed('fa_peer', 'peer_fa');
    assert.equal((await w.card()).state, 'PENDING_SIGNOFF');
    ok(`${store} J02: the first step can still be approved 30 hours after the plan`);
  }

  // J03 and J06: after five approvals only the publish task is left, and an early publish can be recorded (never "late").
  {
    const w = await world(likeSite);
    await w.decide();
    const p = await w.card();
    assert.equal(p.state, 'COMMITTED');
    assert.deepEqual((p.outcome.plan.tasks ?? []).map((t) => t.dept), ['pm_review']);
    await w.denied('recordResult', { proposalId: p.proposalId, result: 'late' }, 'pm_lead', /cannot be late/);
    const r = await w.must('recordResult', { proposalId: p.proposalId, result: 'as_planned' }, 'pm_lead');
    assert.equal(r.early, true);
    if (!likeSite) {
      const page = await mountLive({ user: 'pm_lead', pv: w.pv });
      assert.match(page.root.textContent, /Published early/);
      assert.match(page.root.textContent, /1 follow-up task(?!s)/);
      assert.ok(!page.root.textContent.includes('Released as planned'), 'an early publish is never called as planned');
    }
    ok(`${store} J03/J06: one publish task; an early publish is recorded as early`);
  }

  // J04 and K01: a send-back holds approvals; only those who may say "Ready for review" can add the new version.
  {
    const w = await world(likeSite);
    await w.signed('fa_peer', 'peer_fa');
    w.mentions.length = 0;
    await w.signed('pm_lead', 'pm_review', 'reject', { reason: 'cut the second example', newConstraintsJson: REDO });
    const told = w.mentions.find((m) => /was sent back/.test(m.text))?.text ?? '';
    assert.match(told, /add it as the deliverable under "Who signs off", or press Ready for review/, 'the notice names controls the panel has');
    const held = await w.sign('fa_peer', 'peer_fa');
    assert.match(held.error?.message ?? '', /sent back/);
    await w.denied('setDeliverableVersion', { proposalId: w.seeded.proposalId, label: 'v2' }, 'director', /sent back: only/);
    await w.denied('readyForReview', { proposalId: w.seeded.proposalId }, 'director', /can say it is ready/);
    assert.ok((await w.card()).signoffChain.rework, 'still waiting for the new work');
    await w.must('setDeliverableVersion', { proposalId: w.seeded.proposalId, label: 'v2' }, 'pm_lead');
    assert.ok(!(await w.card()).signoffChain.rework);
    await w.signed('fa_peer', 'peer_fa');
    ok(`${store} J04/K01: approvals wait after a send-back; another role cannot lift it by naming a file`);
  }

  // J31: once someone approved, replacing the file is for the opener, the PM or an administrator.
  {
    const w = await world(likeSite);
    await w.must('setDeliverableVersion', { proposalId: w.seeded.proposalId, label: 'v1' }, 'pm_lead');
    await w.signed('fa_peer', 'peer_fa');
    await w.denied('setDeliverableVersion', { proposalId: w.seeded.proposalId, label: 'v2' }, 'director', /removes 1 approval/);
    ok(`${store} J31: another role cannot void approvals by replacing the file`);
  }

  // whoever is added to the role whose turn it is gets the turn notice.
  {
    const w = await world(likeSite);
    w.mentions.length = 0;
    await w.must('addMember', { accountId: 'visitor', dept: 'peer_fa' }, 'admin');
    assert.ok(w.mentions.some((m) => m.to.includes('visitor') && /Your turn/.test(m.text)), 'the new member is told');
    ok(`${store} J08: a member added during the turn is mentioned`);
  }

  // J14: a new video starts from what the role sent last time.
  {
    const w = await world(likeSite);
    const id = await w.open('pm_lead', 'DEMO-2');
    const p = await w.card(id, 'director', 'DEMO-2');
    assert.ok(p.lastSent?.director, 'the director sees their last requirement');
    ok(`${store} J14: the form of a new video carries the last requirement`);
  }

  // J21 and K03: the opener does not cross-review their own video while another instructor exists, even holding all roles.
  {
    const w = await world(likeSite);
    for (const dept of ROLES.split(',')) await w.must('addMember', { accountId: 'director', dept }, 'admin').catch((e) => { if (dept !== 'director') throw e; });
    const id = await w.open('director', 'DEMO-3');
    await w.answer(id, 'DEMO-3', 'director');
    const r = await w.sign('director', 'peer_fa', 'ack', {}, id, 'DEMO-3');
    assert.match(r.error?.message ?? '', /you opened this request/);
    await w.signed('fa_peer', 'peer_fa', 'ack', {}, id, 'DEMO-3');
    ok(`${store} J21/K03: self cross-review is refused even for a person who holds every role`);
  }

  // J22 and K02: a person with no part here gets no member, approver or leave data.
  {
    const w = await world(likeSite);
    await w.must('setRoleDuty', { role: 'pm_review', from: '2026-12-04', to: '2026-12-08' }, 'pm_lead');
    const b = await w.must('getBoard', { heartbeat: false }, 'visitor');
    assert.equal(b.people, undefined);
    assert.deepEqual(b.dutyRoster, {});
    for (const d of b.config.departments) assert.deepEqual([d.approver?.ids ?? [], d.approver?.standIns ?? []], [[], []]);
    assert.ok(!Object.keys(b.names).some((id) => ['pm_lead', 'pm_proxy', 'fa_peer', 'director', 'mgr2'].includes(id)), 'no member names');
    const member = await w.must('getBoard', { heartbeat: false }, 'director');
    assert.deepEqual(member.config.departments.find((d) => d.key === 'pm_review').approver.ids, ['pm_lead']);
    ok(`${store} J22/K02: an unrelated visitor receives no role holders, approvers or leave dates`);
  }

  // The setup card names the people it counts (it once printed "[object HTMLSpanElement]").
  if (!likeSite) {
    const w = await world(likeSite);
    const page = await mountLive({ user: 'admin', pv: w.pv });
    await page.click('People & access');
    const text = page.root.textContent;
    assert.match(text, /Course team setup/);
    assert.ok(!text.includes('[object'), 'no object is printed as text');
    assert.match(text, /Peer Instructor:\s+Robin/);
    ok(`${store} setup card: each role shows its person's name`);
  }

  // J37: demo roles can be given up in one step.
  {
    const w = await world(likeSite);
    await w.must('assignMeAll', {}, 'admin');
    await w.must('leaveAllRoles', {}, 'admin');
    assert.deepEqual((await w.must('getBoard', { heartbeat: false }, 'admin')).me.departments, []);
    ok(`${store} J37: an administrator removes every role they took`);
  }

  // J19: the PM can re-open, reject or withdraw a request someone else opened, never approve over it; the panel offers that.
  {
    const w = await world(likeSite);
    await w.must('withdrawProposal', { proposalId: w.seeded.proposalId, reason: 'replaced' }, 'pm_lead');
    const id = await w.open('director', 'DEMO-1');
    await w.answer(id, 'DEMO-1');
    await w.must('requestEscalation', { proposalId: id, reason: 'cannot agree' }, 'fa_peer');
    if (!likeSite) {
      const page = await mountLive({ user: 'pm_lead', pv: w.pv });
      const labels = page.buttons().map((x) => x.textContent.trim());
      assert.ok(labels.includes('Reopen') && labels.includes('Reject request'), `PM decide buttons: ${labels.join(' | ')}`);
      assert.ok(!labels.includes('Approve anyway'));
      assert.match(page.root.textContent, /Withdraw request/);
    }
    await w.denied('resolveEscalation', { proposalId: id, decision: 'approve', reason: 'go' }, 'pm_lead', /only a decision-maker/);
    await w.must('resolveEscalation', { proposalId: id, decision: 'reopen', reason: 'try again' }, 'pm_lead');
    ok(`${store} J19: the PM closes a stuck request without approving over the others`);
  }

  // J17: the reporter or assignee follows read-only, is told so, and is mentioned on a send-back.
  {
    const w = await world(likeSite, { issuePeople: ['visitor'] });
    const b = await w.must('getBoard', { heartbeat: false }, 'visitor');
    assert.equal(b.me.follows, true);
    assert.equal(b.proposals.length, 1);
    if (!likeSite) {
      const page = await mountLive({ user: 'visitor', pv: w.pv });
      assert.match(page.root.textContent, /reporter or assignee of this work item/);
      assert.ok(!page.root.textContent.includes('You do not have a role yet'));
    }
    w.mentions.length = 0;
    await w.signed('fa_peer', 'peer_fa', 'reject', { reason: 'redo the intro', newConstraintsJson: REDO });
    assert.ok(w.mentions.some((m) => m.to.includes('visitor') && /redo the intro/.test(m.text)), 'told of the send-back');
    ok(`${store} J17: the people on the issue follow it and learn why it was sent back`);
  }
}

console.log(`PASS redteam.judge1204.test.js (${n} checks)`);
