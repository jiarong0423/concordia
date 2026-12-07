/**
 * Marketing prepHours: cross-proposal capacity allocation & post-release task generation.
 *
 * 1. Marketing's prepHours ([release_at, release_at + prepHours]) occupies department capacity
 *    across proposals, preventing marketing collision according to departmentCapacity limits.
 * 2. buildTasks generates post-release prep subtask:
 *    task: "Marketing launch & post-release preparation (<N> h)"
 */
import assert from 'node:assert/strict';
import { createApp } from '../src/app.js';
import { createGroupDirectory } from '../src/adapters/groupDirectory.js';
import { MemoryRepo } from '../src/adapters/memoryRepo.js';
import { JsArbiter } from '../src/adapters/jsArbiter.js';
import { buildTasks } from '../src/core/tasks.js';

let n = 0;
const ok = (m) => console.log(`  ok ${++n} ${m}`);
const NOW = Date.parse('2026-11-04T08:00:00Z');
const H = 3600_000;
const GROUPS = {
  eng: ['concordia-eng'],
  mkt: ['concordia-marketing'],
  legal: ['concordia-legal'],
};

const dueOf = {};
const context = {
  forIssue: async (k) => ({
    source: 'jira',
    nodes: [],
    edges: [],
    suggestedDepts: [],
    deadlineHint: dueOf[k] ? { date: dueOf[k], from: 'due date' } : null,
  }),
};

function createTestApp(capacity = { marketing: 1 }) {
  const repo = new MemoryRepo();
  const app = createApp({
    repo,
    directory: createGroupDirectory({
      lookupGroups: async (id) => GROUPS[id] ?? [],
      lookupMembers: async (g) => Object.entries(GROUPS).filter(([, gs]) => gs.includes(g)).map(([id]) => id),
    }),
    arbiter: new JsArbiter(),
    context,
    jira: { comment: async () => {}, notify: async () => {}, onCommitted: async () => {}, onEscalated: async () => {} },
    clock: () => NOW,
    config: {
      collectMinutes: 2880,
      signoffMinutes: 60,
      ...(capacity ? { departmentCapacity: capacity } : {}),
    },
  });
  const act = (k, i, w) => app.handleAction({ action: k, inputs: i, context: { accountId: w } });
  return { app, repo, act };
}

const day = (d) => new Date(NOW + d * 24 * H).toISOString().slice(0, 10);

// =========================================================================
// 1. buildTasks generates post-release prep subtask for marketing
// =========================================================================
{
  const plan = {
    release_at: 1000,
    review_hours: 4,
    checks: [],
    approvals: { marketing: 'maya', engineering: 'eli' },
  };
  const requiredDepts = ['engineering', 'marketing'];
  const constraintsByDept = [
    { dept: 'engineering', constraints: [] },
    { dept: 'marketing', constraints: [{ kind: 'hard', type: 'prep_after_release', prep_hours: 72 }] },
  ];

  const tasks = buildTasks(plan, requiredDepts, constraintsByDept, { proposalId: 'PROP-1' });

  const prepTask = tasks.find((t) => t.dept === 'marketing' && t.kind === 'prep');
  assert.ok(prepTask, 'buildTasks must generate a prep subtask for marketing');
  assert.equal(prepTask.title, 'Marketing launch & post-release preparation (72 h)');
  assert.equal(prepTask.task, 'Marketing launch & post-release preparation (72 h)');
  assert.equal(prepTask.ownerAccountId, 'maya');
  assert.equal(prepTask.status, 'OPEN');
  assert.equal(prepTask.dueAt, new Date((1000 + 72 * 60) * 60000).toISOString());
  assert.equal(prepTask.id, 'PROP-1:marketing:prep');

  ok('buildTasks correctly generates post-release preparation subtask: "Marketing launch & post-release preparation (72 h)"');
}

// =========================================================================
// 2. Full proposal workflow commits and includes marketing prep subtask
// =========================================================================
{
  const { act } = createTestApp(null);
  dueOf['MKTP-1'] = day(10);
  const c = await act('create-proposal-action', { issueKey: 'MKTP-1', title: 'MKTP-1', requiredDepts: 'engineering,marketing' }, 'eng');
  assert.ok(c.proposalId, JSON.stringify(c));
  let r = await act('submit-release-window-action', { proposalId: c.proposalId, expectedVersion: c.version, urgency: 'normal' }, 'eng');
  r = await act('submit-release-window-action', { proposalId: c.proposalId, expectedVersion: r.version, urgency: 'normal', prepHours: 48 }, 'mkt');
  assert.ok(!r.error, JSON.stringify(r));

  const sol = r.arbitration.chosen.id;
  let v = r.version;
  const sEng = await act('sign-off-action', { proposalId: c.proposalId, solutionId: sol, dept: 'engineering', decision: 'ack', expectedVersion: v }, 'eng');
  v = sEng.version;
  const sMkt = await act('sign-off-action', { proposalId: c.proposalId, solutionId: sol, dept: 'marketing', decision: 'ack', expectedVersion: v }, 'mkt');

  assert.equal(sMkt.state, 'COMMITTED');
  const committedTasks = sMkt.plan.tasks;
  const mktTask = committedTasks.find((t) => t.dept === 'marketing' && t.kind === 'prep');
  assert.ok(mktTask, 'committed plan must include marketing prep task');
  assert.equal(mktTask.title, 'Marketing launch & post-release preparation (48 h)');
  assert.equal(mktTask.ownerAccountId, 'mkt');
  assert.equal(mktTask.dueAt, new Date((sMkt.plan.release_at + 48 * 60) * 60000).toISOString());
  ok('end-to-end proposal commitment includes marketing post-release preparation task in plan.tasks');
}

// =========================================================================
// 3. Cross-proposal scheduling: Marketing prepHours occupies department capacity
// =========================================================================
{
  const { act, app } = createTestApp({ marketing: 1 });
  dueOf['PRPA-1'] = day(10);
  dueOf['PRPB-1'] = day(20);

  // Proposal A: committed with prepHours: 48
  const a = await act('create-proposal-action', { issueKey: 'PRPA-1', title: 'PRPA-1', requiredDepts: 'engineering,marketing' }, 'eng');
  assert.ok(a.proposalId, JSON.stringify(a));
  let rA = await act('submit-release-window-action', { proposalId: a.proposalId, expectedVersion: a.version, urgency: 'normal' }, 'eng');
  rA = await act('submit-release-window-action', { proposalId: a.proposalId, expectedVersion: rA.version, urgency: 'normal', prepHours: 48 }, 'mkt');
  assert.ok(!rA.error, JSON.stringify(rA));

  const solA = rA.arbitration.chosen.id;
  let vA = rA.version;
  const sAEng = await act('sign-off-action', { proposalId: a.proposalId, solutionId: solA, dept: 'engineering', decision: 'ack', expectedVersion: vA }, 'eng');
  vA = sAEng.version;
  const sAMkt = await act('sign-off-action', { proposalId: a.proposalId, solutionId: solA, dept: 'marketing', decision: 'ack', expectedVersion: vA }, 'mkt');
  assert.equal(sAMkt.state, 'COMMITTED');

  const releaseA = sAMkt.plan.release_at;
  const prepEndA = releaseA + 48 * 60; // in epoch minutes

  // Verify _busyWindows records marketing prep window
  const busy = await app.service._busyWindows({ id: 'dummy', requiredDepts: ['marketing'] });
  const mktPrepBusy = busy.find((b) => b.dept === 'marketing' && b.from === releaseA && b.to === prepEndA);
  assert.ok(mktPrepBusy, `_busyWindows must contain marketing prep window [${releaseA}, ${prepEndA}], got: ${JSON.stringify(busy)}`);
  assert.equal(mktPrepBusy.issue_key, 'PRPA-1');
  ok(`_busyWindows contains marketing prep window [${releaseA}, ${prepEndA}] for PRPA-1`);

  // Proposal B: also requires engineering & marketing (capacity = 1)
  const b = await act('create-proposal-action', { issueKey: 'PRPB-1', title: 'PRPB-1', requiredDepts: 'engineering,marketing' }, 'eng');
  assert.ok(b.proposalId, JSON.stringify(b));
  let rB = await act('submit-release-window-action', { proposalId: b.proposalId, expectedVersion: b.version, urgency: 'normal' }, 'eng');
  rB = await act('submit-release-window-action', { proposalId: b.proposalId, expectedVersion: rB.version, urgency: 'normal' }, 'mkt');
  assert.ok(!rB.error, JSON.stringify(rB));

  const releaseB = rB.arbitration.chosen.release_at;
  const leadB = rB.arbitration.chosen.lead_hours;
  const startB = releaseB - leadB * 60;

  // With marketing capacity = 1, Proposal B cannot overlap with Proposal A's prep window [releaseA, prepEndA]
  assert.ok(
    startB >= prepEndA,
    `Proposal B start time (${startB}) must be at or after Proposal A prep end (${prepEndA}). Release A: ${releaseA}, Release B: ${releaseB}`,
  );
  assert.match(rB.arbitration.explanation, /another release holds Marketing/);
  ok(`Proposal B is pushed past PRPA-1's 48h prep window (start ${startB} >= prepEnd ${prepEndA}) due to marketing capacity limit`);
}

// =========================================================================
// 4. Marketing capacity = 2 allows concurrent marketing prep
// =========================================================================
{
  const { act } = createTestApp({ marketing: 2 });
  dueOf['PRPC-1'] = day(10);
  dueOf['PRPC-2'] = day(10);

  const c1 = await act('create-proposal-action', { issueKey: 'PRPC-1', title: 'PRPC-1', requiredDepts: 'engineering,marketing' }, 'eng');
  assert.ok(c1.proposalId, JSON.stringify(c1));
  let r1 = await act('submit-release-window-action', { proposalId: c1.proposalId, expectedVersion: c1.version, urgency: 'normal' }, 'eng');
  r1 = await act('submit-release-window-action', { proposalId: c1.proposalId, expectedVersion: r1.version, urgency: 'normal', prepHours: 48 }, 'mkt');

  const sol1 = r1.arbitration.chosen.id;
  let v1 = r1.version;
  const s1Eng = await act('sign-off-action', { proposalId: c1.proposalId, solutionId: sol1, dept: 'engineering', decision: 'ack', expectedVersion: v1 }, 'eng');
  v1 = s1Eng.version;
  await act('sign-off-action', { proposalId: c1.proposalId, solutionId: sol1, dept: 'marketing', decision: 'ack', expectedVersion: v1 }, 'mkt');

  // Second proposal with capacity = 2 can release at earliest possible slot without being blocked by marketing
  const c2 = await act('create-proposal-action', { issueKey: 'PRPC-2', title: 'PRPC-2', requiredDepts: 'engineering,marketing' }, 'eng');
  assert.ok(c2.proposalId, JSON.stringify(c2));
  let r2 = await act('submit-release-window-action', { proposalId: c2.proposalId, expectedVersion: c2.version, urgency: 'normal' }, 'eng');
  r2 = await act('submit-release-window-action', { proposalId: c2.proposalId, expectedVersion: r2.version, urgency: 'normal' }, 'mkt');

  assert.ok(!r2.error, JSON.stringify(r2));
  assert.doesNotMatch(r2.arbitration.explanation, /another release holds Marketing/);
  ok('marketing capacity = 2 permits concurrent marketing operations across proposals');
}

// =========================================================================
// 5. Uncommitted pending proposal with marketing prep holds capacity against later deadline
// =========================================================================
{
  const { act } = createTestApp({ marketing: 1 });
  dueOf['EMKT-1'] = day(5);
  dueOf['LMKT-1'] = day(15);

  // Early deadline proposal
  const pEarly = await act('create-proposal-action', { issueKey: 'EMKT-1', title: 'EMKT-1', requiredDepts: 'engineering,marketing' }, 'eng');
  assert.ok(pEarly.proposalId, JSON.stringify(pEarly));
  let rE = await act('submit-release-window-action', { proposalId: pEarly.proposalId, expectedVersion: pEarly.version, urgency: 'normal' }, 'eng');
  rE = await act('submit-release-window-action', { proposalId: pEarly.proposalId, expectedVersion: rE.version, urgency: 'normal', prepHours: 24 }, 'mkt');

  // Late deadline proposal
  const pLate = await act('create-proposal-action', { issueKey: 'LMKT-1', title: 'LMKT-1', requiredDepts: 'engineering,marketing' }, 'eng');
  assert.ok(pLate.proposalId, JSON.stringify(pLate));
  let rL = await act('submit-release-window-action', { proposalId: pLate.proposalId, expectedVersion: pLate.version, urgency: 'normal' }, 'eng');
  rL = await act('submit-release-window-action', { proposalId: pLate.proposalId, expectedVersion: rL.version, urgency: 'normal' }, 'mkt');

  const releaseE = rE.arbitration.chosen.release_at;
  const prepEndE = releaseE + 24 * 60;
  const releaseL = rL.arbitration.chosen.release_at;
  const leadL = rL.arbitration.chosen.lead_hours;
  const startL = releaseL - leadL * 60;

  assert.ok(startL >= prepEndE, `LMKT-1 (${startL}) must not start during EMKT-1 prep window (${prepEndE})`);
  ok('pending uncommitted plan with prepHours correctly holds capacity against later deadline proposal');
}

console.log('PASS marketing.prep.capacity.test.js');
