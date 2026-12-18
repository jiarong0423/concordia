/**
 * Records one course video's way through Concordia for the replay page (build-replay.mjs).
 * Every board, refusal and assistant reply comes from the app's own code (panel resolver, MCP action handler, workflow
 * validator) running in memory with made-up people and a fixed clock. Nothing is read from or written to Jira.
 * A step that does not do what its caption says stops the recording, so the page cannot show something the code no longer does.
 */
import { buildPreview } from './preview-server.mjs';

export const PEOPLE = {
  robin: { groups: ['concordia-peer-fa'], label: 'Robin', role: 'Peer Instructor' },
  pat: { groups: ['concordia-pm-review', 'concordia-pm-final'], label: 'Pat', role: 'PM', siteAdmin: true },
  sam: { groups: [], label: 'Sam', role: 'PM’s deputy' },
  alex: { groups: ['concordia-director'], label: 'Alex', role: 'Director' },
  morgan: { groups: ['concordia-manager-two'], label: 'Morgan', role: 'Second Manager' },
};
export const ISSUE = 'VID-12';
const ORDER = ['peer_fa', 'pm_review', 'pm_final', 'director', 'manager_two'];
const READS = ['getBoard', 'getIssueContext', 'getAuditReport', 'getProgress', 'getHistory', 'listUpcoming', 'getUsage', 'listMembers', 'getBlockers'];

const need = (ok, what) => { if (!ok) throw new Error(`replay: ${what}`); };

export async function recordReplay() {
  let now = Date.parse('2026-12-14T09:00:00Z');
  const pv = buildPreview({ seed: false, courseTeam: true, clock: () => now });
  for (const k of Object.keys(pv.users)) delete pv.users[k];
  Object.assign(pv.users, PEOPLE);
  await pv.ready;
  const at = (iso) => { const t = Date.parse(iso); need(t > now, `the clock goes back at ${iso}`); now = t; };
  const later = (minutes) => { now += minutes * 60_000; };
  const ui = async (call, payload, who) => { const r = await pv.ui(call, payload, who, ISSUE); if (r?.error) throw new Error(`replay: ${who} ${call}: ${r.error.message}`); return r; };
  const mcp = async (tool, payload, who) => pv.app.handleAction(payload, { moduleKey: `${tool}-action`, accountId: who, extension: { issue: { key: ISSUE } } });
  const moveToDone = () => pv.app.gates.committed({ issue: { key: ISSUE, id: '10012' } });
  let id = null;
  const board = async (who = 'pat') => (await ui('getBoard', {}, who)).proposals.find((p) => p.proposalId === id);
  const sign = async (dept, who) => { const p = await board(who); return ui('signOff', { proposalId: id, dept, decision: 'ack', solutionId: p.arbitration.chosen.id, expectedVersion: p.version }, who); };
  const isNow = async (state, dept) => { const p = await board(); need(p.state === state && (p.signoffChain?.currentDept ?? null) === (dept ?? null), `expected ${state} ${dept ?? ''}, got ${p.state} ${p.signoffChain?.currentDept ?? ''}`); };

  const scenes = [];
  /** One scene: whose screen it is, what is said about it, and everything the panel would have read at that moment. */
  const scene = async (who, s) => {
    const responses = {};
    for (const call of READS) responses[call] = await pv.ui(call, { proposalId: id }, who, ISSUE);
    need(!responses.getBoard.error, `${s.key}: the board could not be read`);
    const c = (await board(who)).signoffChain;
    scenes.push({ ...s, who, at: now, signed: (c?.steps ?? []).filter((x) => x.signedBy).map((x) => ({ dept: x.dept, deputy: Boolean(x.viaStandIn) })), current: c?.currentDept ?? null, responses });
  };

  // Before the replay starts: the team is set, the request is open and the five requirements are in.
  await ui('setPmDeputy', { accountId: 'sam' }, 'pat');
  id = (await ui('createProposal', { title: 'Weekly Market Video #12', summary: 'One course video, five sign-offs in a fixed order.', requiredDepts: ORDER.join(','), sequential: true }, 'pat')).proposalId;
  for (const [call, payload, who] of [
    ['submitRequiredChecks', { dept: 'peer_fa', checks: 'content_review' }, 'robin'],
    ['submitReleaseWindow', { dept: 'pm_review', urgency: 'normal' }, 'pat'],
    ['submitRequiredChecks', { dept: 'pm_final', checks: 'final_cut_review,subtitle_proofread' }, 'pat'],
    ['submitReviewRequirement', { dept: 'director', minReviewHours: 2, preferredReviewHours: 4 }, 'alex'],
    ['submitReviewRequirement', { dept: 'manager_two', minReviewHours: 2, preferredReviewHours: 4 }, 'morgan'],
  ]) { later(4); await ui(call, { proposalId: id, expectedVersion: (await board(who)).version, ...payload }, who); }
  await isNow('PENDING_SIGNOFF', 'peer_fa');

  later(5);
  await scene('robin', { key: 'open', title: 'One video, five sign-offs, one order', say: 'The request sits on the Jira issue. Robin is first: the panel names whose turn it is and who comes next.' });

  later(6);
  const refused = await moveToDone();
  need(refused.result === false && /Peer Instructor/.test(refused.errorMessage), `the gate did not refuse: ${refused.errorMessage}`);
  await scene('robin', { key: 'refused', title: 'Somebody tries to close the issue early', say: 'Concordia’s workflow validator answers no, and says who the issue is waiting for.', jira: { from: 'In Review', to: 'Done', allowed: false, message: refused.errorMessage } });

  later(8);
  const seat = await mcp('take-seat', { proposalId: id, dept: 'peer_fa', agentLabel: 'review-helper' }, 'robin');
  need(seat.state === 'seated', `the assistant was not seated: ${JSON.stringify(seat).slice(0, 200)}`);
  const draft = async () => { const p = await board('robin'); return mcp('draft-signoff', { proposalId: id, dept: 'peer_fa', solutionId: p.arbitration.chosen.id, expectedVersion: p.version, requireVerified: true }, 'robin'); };
  const blocked = await draft();
  need(blocked.drafted === false, 'the assistant was not stopped without evidence');
  await scene('robin', { key: 'blocked', title: 'Robin’s assistant checks first, and is stopped', say: 'An assistant can prepare a sign-off. With no video version and no evidence it gets nothing but a list of what is missing.', mcp: { tool: 'draft-signoff', input: { dept: 'peer_fa', requireVerified: true }, reply: blocked } });

  later(20);
  await ui('setDeliverableVersion', { proposalId: id, label: '課程1-1', url: 'https://example.com/course-1-1', expectedVersion: (await board()).version }, 'pat');
  later(10);
  const attached = await mcp('attach-evidence', { proposalId: id, dept: 'peer_fa', check: 'content_review', url: 'https://example.com/review-notes', note: 'Checked against the review notes.' }, 'robin');
  need(!attached.error, `evidence: ${JSON.stringify(attached.error)}`);
  const ready = await draft();
  need(ready.drafted === true, `the assistant could not draft: ${JSON.stringify(ready).slice(0, 300)}`);
  await scene('robin', { key: 'drafted', title: 'With evidence, it drafts. Only Robin can sign', say: 'The version and the evidence are in, so the draft is ready. It is not an approval until Robin presses the button.', mcp: { tool: 'draft-signoff', input: { dept: 'peer_fa', requireVerified: true }, reply: ready }, press: 'Confirm approval' });

  later(5);
  await sign('peer_fa', 'robin');
  await isNow('PENDING_SIGNOFF', 'pm_review');
  later(30);
  await ui('setRoleDuty', { role: 'pm_review', from: '2026-12-15', to: '2026-12-15' }, 'pat');
  await scene('pat', { key: 'leave', title: 'Tomorrow the PM travels to a customer', say: 'The customer is bringing in an AI system, and Pat is the one who explains it on site. Pat notes the day under Leave, the panel’s word for any day away. With nobody named to cover, the video would wait here.', stuck: true });

  at('2026-12-15T09:10:00Z');
  await scene('sam', { key: 'deputy', title: 'The deputy has the turn. Nobody reassigned anything', say: 'Pat is at the customer’s site, explaining the AI system. Sam, named in advance, sees the same card and may sign for the PM steps only.', press: 'Approve plan', stuck: true });
  const byDeputy = await sign('pm_review', 'sam');
  need(byDeputy.state === 'PENDING_SIGNOFF', 'the deputy could not sign');
  await isNow('PENDING_SIGNOFF', 'pm_final');

  later(50);
  const reason = 'Subtitles drift after 04:20. Please sync them again.';
  const p3 = await board('sam');
  await ui('signOff', { proposalId: id, dept: 'pm_final', decision: 'reject', reason, solutionId: p3.arbitration.chosen.id, expectedVersion: p3.version,
    newConstraintsJson: JSON.stringify([{ kind: 'soft', type: 'release_asap', horizon_hours: 96, weight: 0.1 }]) }, 'sam');
  const back = await board('sam');
  need(back.signoffChain?.rework?.reason === reason && back.signoffChain.voided.length === 2, `the send-back did not cancel two approvals: ${JSON.stringify(back.signoffChain?.rework)}`);
  await scene('sam', { key: 'sentback', title: 'The cut has a fault, so it goes back', say: 'Sam sends it back with a reason. Both approvals are cancelled, and the new cut will start again at step 1.', stuck: true, sentBack: { by: 'pm_final', cancelled: back.signoffChain.voided.map((x) => x.dept) } });

  later(180);
  await ui('setDeliverableVersion', { proposalId: id, label: '課程1-2', url: 'https://example.com/course-1-2', expectedVersion: (await board('sam')).version }, 'sam');
  if ((await board('sam')).signoffChain?.rework) await ui('readyForReview', { proposalId: id }, 'sam');
  await isNow('PENDING_SIGNOFF', 'peer_fa');
  later(25); await sign('peer_fa', 'robin');
  later(15); await sign('pm_review', 'sam');
  later(15); await sign('pm_final', 'sam');
  await isNow('PENDING_SIGNOFF', 'director');
  later(10);
  await scene('alex', { key: 'director', title: 'New cut, signed again in order', say: '課程1-2 went through steps 1 to 3 on the same day, with the PM still away. Now it is Alex’s turn, and only Alex’s.', press: 'Approve plan', stuck: true });
  await sign('director', 'alex');

  later(40);
  await scene('morgan', { key: 'last', title: 'The last signature', say: 'Morgan sees four approvals, two of them given by Sam for Pat, and signs step 5.', press: 'Approve plan', stuck: true });
  const final = await sign('manager_two', 'morgan');
  need(final.state === 'COMMITTED', `the decision was not committed: ${final.state}`);

  at('2026-12-16T08:30:00Z');
  const allowed = await moveToDone();
  need(allowed.result === true, `the gate still refuses: ${allowed.errorMessage}`);
  await scene('pat', { key: 'allowed', title: 'Pat is back from the trip. The issue can close now', say: 'The same move, the same validator. Five approvals on 課程1-2 and an unbroken record, so it lets the issue through.', jira: { from: 'In Review', to: 'Done', allowed: true, message: '' } });

  const report = scenes.at(-1).responses.getAuditReport;
  need(report.chain.valid === true, 'the record is not intact');
  need(report.entries.some((e) => e.who === 'Sam' && /deputy/i.test(e.what)), 'the record does not name the deputy');
  later(5);
  await scene('pat', { key: 'record', title: 'Who signed, for whom, and when', say: 'Every step is in the record, including the send-back and the approvals Sam gave for Pat.', tab: 'record', record: report.entries.map((e) => ({ at: e.at, who: e.who, via: e.via, what: e.what })), chain: { valid: report.chain.valid, length: report.chain.length, head: report.chain.head } });
  return { issue: ISSUE, order: ORDER, people: Object.fromEntries(Object.entries(PEOPLE).map(([k, v]) => [k, { name: v.label, role: v.role }])), scenes };
}
