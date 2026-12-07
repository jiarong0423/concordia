/**
 * Test Suite: Minimum Signoff Window Guarantee on Replan (replan / yield-replan)
 *
 * Verifies that when a proposal replans (due to lead-time slip, timeout, or yielding
 * to a higher-priority release under shared department capacity), the new plan's
 * earliest feasible work start time strictly respects the minimum sign-off window
 * (at least 30 minutes, or the configured signoffMinutes window), guaranteeing that
 * Legal or other human deciders have ample time on the Jira UI panel for manual confirmation
 * and signoffDueAt is never prematurely expired.
 */
import assert from 'node:assert/strict';
import { createApp } from '../src/app.js';
import { createGroupDirectory } from '../src/adapters/groupDirectory.js';
import { MemoryRepo } from '../src/adapters/memoryRepo.js';
import { JsArbiter } from '../src/adapters/jsArbiter.js';
import { States } from '../src/core/stateMachine.js';

for (const l of ['log', 'info']) console[l] = () => {};
let n = 0;
const ok = (m) => process.stdout.write(`  ok ${++n} ${m}\n`);

const H = 3600_000;
const MINUTE = 60_000;
const GROUPS = {
  eng: ['concordia-eng'],
  legal: ['concordia-legal'],
  all: ['concordia-eng', 'concordia-legal'],
};

function createTestContext(initialClock = Date.parse('2026-11-04T08:00:00Z'), config = {}) {
  let currentClock = initialClock;
  const repo = new MemoryRepo();
  const directory = createGroupDirectory({
    lookupGroups: async (id) => GROUPS[id] ?? [],
    lookupMembers: async () => [],
  });
  const arbiter = new JsArbiter();
  const jira = {
    comment: async () => {},
    notify: async () => {},
    onCommitted: async () => {},
    onEscalated: async () => {},
  };
  const app = createApp({
    repo,
    directory,
    arbiter,
    jira,
    clock: () => currentClock,
    config: {
      collectMinutes: 30,
      signoffMinutes: 15,
      ...config,
    },
  });

  const act = (k, i, w) => app.handleAction({ action: k, inputs: i, context: { accountId: w } });
  const ui = (call, payload, as) => app.handleUiResolver({ call: { functionKey: call, payload }, context: { accountId: as } });
  const st = (id) => act('get-status-action', { proposalId: id }, 'all');
  const iso = (ms) => new Date(ms).toISOString();

  return {
    repo,
    app,
    act,
    ui,
    st,
    iso,
    getClock: () => currentClock,
    setClock: (t) => { currentClock = t; },
    advanceClock: (ms) => { currentClock += ms; },
  };
}

console.log('--- REPLAN MINIMUM SIGNOFF WINDOW GUARANTEE SUITE ---');

// 1. In-place replan on late signoff enforces minimum 30-min window guarantee
{
  const ctx = createTestContext(Date.parse('2026-11-04T08:00:00Z'));
  const c = await ctx.act('create-proposal-action', {
    issueKey: 'WIN-1',
    title: 'Late Signoff Replan Window',
    requiredDepts: 'engineering,legal',
  }, 'eng');

  let r1 = await ctx.act('submit-release-window-action', {
    proposalId: c.proposalId,
    expectedVersion: c.version,
    urgency: 'normal',
    earliestIso: ctx.iso(ctx.getClock() + 1 * H),
    latestIso: ctx.iso(ctx.getClock() + 48 * H),
  }, 'eng');

  let r2 = await ctx.act('submit-review-requirement-action', {
    proposalId: c.proposalId,
    expectedVersion: r1.version,
    minReviewHours: 4,
    preferredReviewHours: 4,
  }, 'legal');

  let s = await ctx.st(c.proposalId);
  assert.equal(s.state, States.PENDING_SIGNOFF);
  const initialPlan = s.arbitration.chosen;
  const initialWorkStart = (initialPlan.release_at - initialPlan.lead_hours * 60) * MINUTE;

  // Engineering signs off
  await ctx.ui('signOff', {
    proposalId: c.proposalId,
    solutionId: initialPlan.id,
    dept: 'engineering',
    decision: 'ack',
    expectedVersion: s.version,
  }, 'eng');

  // Direct invocation of _replanInPlace (e.g. triggered by lead time slip or timeout recovery)
  const pBeforeReplan = await ctx.repo.getProposal(c.proposalId);
  const doneReplan = await ctx.app.service._replanInPlace(pBeforeReplan, 'the approvals came after the work had to start for the agreed time');

  const sAfter = await ctx.st(c.proposalId);
  assert.equal(sAfter.state, States.PENDING_SIGNOFF, 'Proposal remains in PENDING_SIGNOFF after replan');
  const newPlan = sAfter.arbitration.chosen;
  const newWorkStartMs = (newPlan.release_at - newPlan.lead_hours * 60) * MINUTE;

  // Default signoffMinutes is 15, but replan guarantees at least 30 minutes
  const minGuaranteedWindowMs = 30 * MINUTE;
  assert.ok(
    newWorkStartMs >= ctx.getClock() + minGuaranteedWindowMs,
    `New plan work start (${new Date(newWorkStartMs).toISOString()}) must be >= now + 30m (${new Date(ctx.getClock() + minGuaranteedWindowMs).toISOString()})`
  );

  const proposalRow = await ctx.repo.getProposal(c.proposalId);
  assert.ok(proposalRow.signoffDueAt != null, 'signoffDueAt must be defined');
  assert.ok(
    proposalRow.signoffDueAt >= ctx.getClock() + minGuaranteedWindowMs,
    `signoffDueAt (${new Date(proposalRow.signoffDueAt).toISOString()}) must retain at least the 30-min window from now`
  );
  assert.ok(
    proposalRow.signoffDueAt <= newWorkStartMs,
    `signoffDueAt must never exceed the new plan's work start time threshold`
  );

  ok('1. in-place replan guarantees earliest feasible start >= clock() + 30m and signoffDueAt retention');
}

// 2. Drafted Legal approval awaiting human confirmation replans with minimum window when work start passes
{
  const ctx = createTestContext(Date.parse('2026-11-04T09:00:00Z'));
  const c = await ctx.act('create-proposal-action', {
    issueKey: 'WIN-2',
    title: 'Legal Human Confirm Replan Window',
    requiredDepts: 'engineering,legal',
  }, 'eng');

  let r1 = await ctx.act('submit-release-window-action', {
    proposalId: c.proposalId,
    expectedVersion: c.version,
    urgency: 'normal',
    earliestIso: ctx.iso(ctx.getClock() + 1 * H),
    latestIso: ctx.iso(ctx.getClock() + 48 * H),
  }, 'eng');

  let r2 = await ctx.act('submit-review-requirement-action', {
    proposalId: c.proposalId,
    expectedVersion: r1.version,
    minReviewHours: 4,
  }, 'legal');

  let s = await ctx.st(c.proposalId);
  const plan1 = s.arbitration.chosen;
  const plan1StartMs = (plan1.release_at - plan1.lead_hours * 60) * MINUTE;

  // Engineering signs off
  let s1 = await ctx.act('sign-off-action', {
    proposalId: c.proposalId,
    solutionId: plan1.id,
    dept: 'engineering',
    decision: 'ack',
    expectedVersion: s.version,
  }, 'eng');

  // Legal agent drafts sign-off (human confirmation required in panel)
  let s2 = await ctx.act('draft-signoff-action', {
    proposalId: c.proposalId,
    solutionId: plan1.id,
    dept: 'legal',
    expectedVersion: s1.version,
  }, 'legal');
  assert.ok(s2.drafted, 'Legal sign-off drafted');

  // Clock drifts past plan work start
  ctx.setClock(plan1StartMs + 5 * MINUTE);

  // Sweeper runs: detects human confirmation is pending and work start passed
  const sweep = await ctx.app.handleSweeper();
  assert.equal(sweep.escalated, 0, 'Does not escalate prematurely');

  const pAfterSweep = await ctx.repo.getProposal(c.proposalId);
  assert.equal(pAfterSweep.state, States.PENDING_SIGNOFF, 'Healed and replanned in PENDING_SIGNOFF');

  const latestArb = await ctx.repo.getLatestArbitration(c.proposalId);
  const replannedChosen = latestArb.result.chosen;
  const replannedStartMs = (replannedChosen.release_at - replannedChosen.lead_hours * 60) * MINUTE;

  assert.ok(
    replannedStartMs >= ctx.getClock() + 30 * MINUTE,
    `Replanned work start must be >= current clock + 30m window guarantee`
  );
  assert.ok(
    pAfterSweep.signoffDueAt >= ctx.getClock() + 30 * MINUTE,
    `signoffDueAt must provide at least 30 minutes for Legal human to review and confirm`
  );
  assert.ok(
    pAfterSweep.signoffDueAt <= replannedStartMs,
    `signoffDueAt must not exceed the start time lead threshold`
  );

  // Engineering signs off for the newly replanned plan
  const sEng = await ctx.ui('signOff', {
    proposalId: c.proposalId,
    solutionId: replannedChosen.id,
    dept: 'engineering',
    decision: 'ack',
    expectedVersion: pAfterSweep.version,
  }, 'eng');
  assert.equal(sEng.state, States.PENDING_SIGNOFF);

  // Legal human confirms in panel UI -> commits successfully with sufficient window
  const finalCommit = await ctx.ui('signOff', {
    proposalId: c.proposalId,
    solutionId: replannedChosen.id,
    dept: 'legal',
    decision: 'ack',
    expectedVersion: sEng.version,
  }, 'legal');
  assert.equal(finalCommit.state, States.COMMITTED, 'Legal human confirms cleanly on the panel UI');

  ok('2. legal human confirmation grace period self-heals with >= 30m signoff window and cleanly commits');
}

// 3. Preemption / Yield-replan under shared capacity guarantees minimum signoff window
{
  const ctx = createTestContext(Date.parse('2026-11-04T10:00:00Z'), {
    departmentCapacity: { legal: 1 },
    signoffMinutes: 15,
  });

  // Proposal 1 (LATE): deadline far away (200 h)
  const late = await ctx.act('create-proposal-action', {
    issueKey: 'LATE-1',
    title: 'Late proposal sharing Legal',
    requiredDepts: 'engineering,legal',
  }, 'eng');
  let lr1 = await ctx.act('submit-release-window-action', {
    proposalId: late.proposalId,
    expectedVersion: late.version,
    urgency: 'normal',
    earliestIso: ctx.iso(ctx.getClock() + 1 * H),
    latestIso: ctx.iso(ctx.getClock() + 200 * H),
  }, 'eng');
  await ctx.act('submit-review-requirement-action', {
    proposalId: late.proposalId,
    expectedVersion: lr1.version,
    minReviewHours: 8,
  }, 'legal');

  const lateSt = await ctx.st(late.proposalId);
  const lateInitial = lateSt.arbitration.chosen;

  // Proposal 2 (EARLY): urgent deadline (12 h) that preempts LATE
  const early = await ctx.act('create-proposal-action', {
    issueKey: 'EARLY-1',
    title: 'Urgent proposal preempting Legal',
    requiredDepts: 'engineering,legal',
  }, 'eng');
  let er1 = await ctx.act('submit-release-window-action', {
    proposalId: early.proposalId,
    expectedVersion: early.version,
    urgency: 'hotfix',
    earliestIso: ctx.iso(ctx.getClock() + 1 * H),
    latestIso: ctx.iso(ctx.getClock() + 24 * H),
  }, 'eng');
  await ctx.act('submit-review-requirement-action', {
    proposalId: early.proposalId,
    expectedVersion: er1.version,
    minReviewHours: 4,
  }, 'legal');

  // LATE must have yielded and been replanned via _replanYielded
  const lateAfterYield = await ctx.st(late.proposalId);
  assert.equal(lateAfterYield.state, States.PENDING_SIGNOFF);
  const lateReplanned = lateAfterYield.arbitration.chosen;
  assert.notEqual(lateReplanned.id, lateInitial.id, 'Plan was replanned to a new solution');

  const lateStartMs = (lateReplanned.release_at - lateReplanned.lead_hours * 60) * MINUTE;
  assert.ok(
    lateStartMs >= ctx.getClock() + 30 * MINUTE,
    `Yield-replanned plan start (${new Date(lateStartMs).toISOString()}) must be >= now + 30m`
  );

  const lateRow = await ctx.repo.getProposal(late.proposalId);
  assert.ok(
    lateRow.signoffDueAt >= ctx.getClock() + 30 * MINUTE,
    `Yield-replanned signoffDueAt (${new Date(lateRow.signoffDueAt).toISOString()}) must retain at least 30m guarantee`
  );
  assert.ok(
    lateRow.signoffDueAt <= lateStartMs,
    `Yield-replanned signoffDueAt must not exceed the start time lead threshold`
  );

  ok('3. yield-replan under shared capacity preserves >= 30m minimum signoff window and valid signoffDueAt');
}

// 4. Configured larger signoffMinutes (e.g. 60m) is preserved on replan
{
  const ctx = createTestContext(Date.parse('2026-11-04T12:00:00Z'), {
    signoffMinutes: 60,
  });

  const c = await ctx.act('create-proposal-action', {
    issueKey: 'CFG-60',
    title: '60 Minute Signoff Window',
    requiredDepts: 'engineering,legal',
  }, 'eng');

  let r1 = await ctx.act('submit-release-window-action', {
    proposalId: c.proposalId,
    expectedVersion: c.version,
    urgency: 'normal',
    earliestIso: ctx.iso(ctx.getClock() + 1 * H),
    latestIso: ctx.iso(ctx.getClock() + 48 * H),
  }, 'eng');

  let r2 = await ctx.act('submit-review-requirement-action', {
    proposalId: c.proposalId,
    expectedVersion: r1.version,
    minReviewHours: 4,
  }, 'legal');

  let s = await ctx.st(c.proposalId);
  const plan = s.arbitration.chosen;
  const workStart = (plan.release_at - plan.lead_hours * 60) * MINUTE;

  await ctx.ui('signOff', {
    proposalId: c.proposalId,
    solutionId: plan.id,
    dept: 'engineering',
    decision: 'ack',
    expectedVersion: s.version,
  }, 'eng');

  // Move clock past work start
  ctx.setClock(workStart + 15 * MINUTE);

  const pBeforeReplan = await ctx.repo.getProposal(c.proposalId);
  await ctx.app.service._replanInPlace(pBeforeReplan, 'lead time slip');

  const sAfter = await ctx.st(c.proposalId);
  const newPlan = sAfter.arbitration.chosen;
  const newStartMs = (newPlan.release_at - newPlan.lead_hours * 60) * MINUTE;

  // Since configured signoffMinutes is 60m, it must guarantee at least 60m (Math.max(60, 30) = 60)
  assert.ok(
    newStartMs >= ctx.getClock() + 60 * MINUTE,
    `New plan work start must honor configured 60m signoff window (>= now + 60m)`
  );

  const row = await ctx.repo.getProposal(c.proposalId);
  assert.ok(
    row.signoffDueAt >= ctx.getClock() + 60 * MINUTE,
    `signoffDueAt must retain configured 60m window`
  );
  assert.ok(
    row.signoffDueAt <= newStartMs,
    `signoffDueAt must not exceed the start time lead threshold`
  );

  ok('4. configured signoffMinutes (60m) takes precedence over 30m default floor during replan');
}

// 5. Configured custom minReplanSignoffMinutes (e.g. 45m) is respected
{
  const ctx = createTestContext(Date.parse('2026-11-04T14:00:00Z'), {
    signoffMinutes: 15,
    minReplanSignoffMinutes: 45,
  });

  const c = await ctx.act('create-proposal-action', {
    issueKey: 'CFG-45',
    title: 'Custom minReplanSignoffMinutes Window',
    requiredDepts: 'engineering,legal',
  }, 'eng');

  let r1 = await ctx.act('submit-release-window-action', {
    proposalId: c.proposalId,
    expectedVersion: c.version,
    urgency: 'normal',
    earliestIso: ctx.iso(ctx.getClock() + 1 * H),
    latestIso: ctx.iso(ctx.getClock() + 48 * H),
  }, 'eng');

  let r2 = await ctx.act('submit-review-requirement-action', {
    proposalId: c.proposalId,
    expectedVersion: r1.version,
    minReviewHours: 4,
  }, 'legal');

  let s = await ctx.st(c.proposalId);
  const plan = s.arbitration.chosen;
  const workStart = (plan.release_at - plan.lead_hours * 60) * MINUTE;

  await ctx.ui('signOff', {
    proposalId: c.proposalId,
    solutionId: plan.id,
    dept: 'engineering',
    decision: 'ack',
    expectedVersion: s.version,
  }, 'eng');

  ctx.setClock(workStart + 5 * MINUTE);

  const pBeforeReplan = await ctx.repo.getProposal(c.proposalId);
  await ctx.app.service._replanInPlace(pBeforeReplan, 'lead time slip');

  const sAfter = await ctx.st(c.proposalId);
  const newPlan = sAfter.arbitration.chosen;
  const newStartMs = (newPlan.release_at - newPlan.lead_hours * 60) * MINUTE;

  assert.ok(
    newStartMs >= ctx.getClock() + 45 * MINUTE,
    `New plan work start must honor custom minReplanSignoffMinutes (45m)`
  );

  const row = await ctx.repo.getProposal(c.proposalId);
  assert.ok(
    row.signoffDueAt >= ctx.getClock() + 45 * MINUTE,
    `signoffDueAt must retain custom 45m window`
  );
  assert.ok(
    row.signoffDueAt <= newStartMs,
    `signoffDueAt must not exceed the start time lead threshold`
  );

  ok('5. custom minReplanSignoffMinutes (45m) is honored on replan');
}

console.log('--- ALL REPLAN WINDOW GUARANTEE CHECKS PASSED ---');
