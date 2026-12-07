/**
 * Fixes from a role-play run and the second random run (scripts/fuzz-decisions.mjs, 2026-11-04):
 * a sign-off that arrives after the work had to start re-plans instead of committing; approving an escalation is
 * refused while a department never submitted conditions; approving re-plans the later-deadline plans it displaces.
 */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { createApp } from '../src/app.js';
import { createGroupDirectory } from '../src/adapters/groupDirectory.js';
import { MemoryRepo } from '../src/adapters/memoryRepo.js';
import { JsArbiter } from '../src/adapters/jsArbiter.js';

let n = 0;
const ok = (m) => console.log(`  ok ${++n} ${m}`);
let NOW = Date.parse('2026-11-04T05:00:00Z');
const ALL = ['concordia-eng', 'concordia-legal'];
const jira = { comment: async () => {}, notify: async () => {}, onCommitted: async () => {}, onEscalated: async () => {} };
const app = createApp({ repo: new MemoryRepo(), directory: createGroupDirectory({ lookupGroups: async (id) => (id === 'owner' ? ALL : []), lookupMembers: async () => [] }), arbiter: new JsArbiter(), jira, clock: () => NOW, config: { collectMinutes: 2880, signoffMinutes: 24 * 60 } });
const act = (k, i, w) => app.handleAction({ action: k, inputs: i, context: { accountId: w } });
const ui = (call, payload, as) => app.handleUiResolver({ call: { functionKey: call, payload }, context: { accountId: as } });
const st = (id) => act('get-status-action', { proposalId: id }, 'owner');
const iso = (h) => new Date(NOW + h * 3600_000).toISOString();

// 1. the last sign-off arrives after the plan's start (release - lead): planned again, not committed
{
  const c = await act('create-proposal-action', { issueKey: 'LATE-1', title: 'late', requiredDepts: 'engineering,legal' }, 'owner');
  let r = await act('submit-release-window-action', { proposalId: c.proposalId, expectedVersion: c.version, dept: 'engineering', urgency: 'hotfix', earliestIso: iso(1), latestIso: iso(200) }, 'owner');
  r = await act('submit-review-requirement-action', { proposalId: c.proposalId, expectedVersion: r.version, dept: 'legal', minReviewHours: 8, preferredReviewHours: 8, gdprImpact: false, dpia: false }, 'owner');
  let s = await st(c.proposalId);
  assert.equal(s.state, 'PENDING_SIGNOFF');
  const first = s.arbitration.chosen;
  await ui('signOff', { proposalId: c.proposalId, solutionId: first.id, dept: 'engineering', decision: 'ack', expectedVersion: s.version }, 'owner');
  s = await st(c.proposalId);
  NOW = (first.release_at - first.lead_hours * 60) * 60000 + 30 * 60000; // half an hour past the start, before any sweep
  const last = await ui('signOff', { proposalId: c.proposalId, solutionId: first.id, dept: 'legal', decision: 'ack', expectedVersion: s.version }, 'owner');
  // Past the start is also past the sign-off deadline (the plan leaves the sign-off window before its start), so the
  // request that loads it settles the timeout first: escalated to a person, or planned again; never committed.
  s = await st(c.proposalId);
  assert.notEqual(s.state, 'COMMITTED', `a plan whose start has passed is not committed: ${JSON.stringify(last).slice(0, 160)}`);
  assert.ok(['ESCALATED', 'PENDING_SIGNOFF'].includes(s.state), s.state);
  if (s.state === 'PENDING_SIGNOFF') assert.ok((s.arbitration.chosen.release_at - s.arbitration.chosen.lead_hours * 60) * 60000 >= NOW, 'the new plan starts in the future');
  ok(`a sign-off after the start time does not commit the infeasible plan (now ${s.state})`);
}

// 2. approving an escalation where a department never submitted conditions is refused
{
  const c = await act('create-proposal-action', { issueKey: 'MUTE-1', title: 'mute', requiredDepts: 'engineering,legal' }, 'owner');
  await act('submit-release-window-action', { proposalId: c.proposalId, expectedVersion: c.version, dept: 'engineering', urgency: 'normal', earliestIso: iso(1), latestIso: iso(300) }, 'owner');
  NOW += 49 * 3600_000; await app.handleSweeper();
  assert.equal((await st(c.proposalId)).state, 'ESCALATED');
  const r = await ui('resolveEscalation', { proposalId: c.proposalId, decision: 'approve', reason: 'ship' }, 'owner');
  assert.equal(r.error?.code ?? r.code ?? r.error, 'E_STATE_INVALID', JSON.stringify(r));
  assert.match(JSON.stringify(r), /Legal never submitted conditions/);
  assert.equal((await st(c.proposalId)).state, 'ESCALATED');
  ok('approve is refused while legal never submitted conditions (re-open instead), so no default review is committed');
}

// 3. the refusal hint names the longest review that fits, and that review length then plans ("4 h instead of 8 h"
//    while 5 h fitted; the hint only knew the offered lengths 4/24/72)
{
  const c = await act('create-proposal-action', { issueKey: 'HINT-1', title: 'hint', requiredDepts: 'engineering,legal' }, 'owner');
  const r = await act('submit-release-window-action', { proposalId: c.proposalId, expectedVersion: c.version, dept: 'engineering', urgency: 'hotfix', earliestIso: iso(1), latestIso: iso(40) }, 'owner');
  assert.ok(!r.error, JSON.stringify(r));
  const refused = await act('submit-review-requirement-action', { proposalId: c.proposalId, expectedVersion: r.version, dept: 'legal', minReviewHours: 60, preferredReviewHours: 60, gdprImpact: false, dpia: false }, 'owner');
  const legalHint = (refused.error?.details ?? refused.details)?.relaxations?.find((x) => x.dept === 'legal')?.text ?? '';
  const m = legalHint.match(/accepts a (\d+) h review instead of 60 h/);
  assert.ok(m, JSON.stringify(refused));
  assert.ok(Number(m[1]) > 4, `the hint offers more than the 4 h ladder step: ${legalHint}`);
  const fits = await act('submit-review-requirement-action', { proposalId: c.proposalId, expectedVersion: r.version, dept: 'legal', minReviewHours: Number(m[1]), preferredReviewHours: Number(m[1]), gdprImpact: false, dpia: false }, 'owner');
  assert.ok(!fits.error, JSON.stringify(fits));
  const s = await st(c.proposalId);
  assert.equal(s.arbitration.chosen.review_hours, Number(m[1]), 'the review length the hint offered is the one planned');
  ok(`the refusal hint says "${legalHint}", and that review then plans`);
}

// 4. the random-run seeds that broke a rule before these fixes keep passing
const script = fileURLToPath(new URL('../scripts/fuzz-decisions.mjs', import.meta.url));
for (const seed of [1006, 1010]) {
  const out = execFileSync(process.execPath, ['--no-warnings', script, '1', String(seed)], { encoding: 'utf8' });
  assert.match(out, /all rules held/, `seed ${seed}:\n${out}`);
}
ok('fuzz-decisions seeds 1006 (approve without Legal) and 1010 (approve displaced a pending plan) hold every rule');
console.log('PASS commit.idempotency.test.js');
