/**
 * G5: department-typed actions. Native-typed inputs -> constraints, department
 * boundaries enforced by identity, legal sign-off stays a human step.
 */
import assert from 'node:assert/strict';
import { createApp } from '../src/app.js';
import { createGroupDirectory } from '../src/adapters/groupDirectory.js';
import { MemoryRepo } from '../src/adapters/memoryRepo.js';
import { JsArbiter } from '../src/adapters/jsArbiter.js';
import { buildReleaseWindow, buildRequiredChecks, buildReviewRequirement } from '../src/core/typedActions.js';

const GROUPS = { alice: ['concordia-eng'], bob: ['concordia-sec'], carol: ['concordia-legal'] };
const repo = new MemoryRepo();
const app = createApp({
  repo,
  directory: createGroupDirectory({ lookupGroups: async (id) => GROUPS[id] ?? [] }),
  arbiter: new JsArbiter(),
});
const act = (key, payload, accountId) => app.handleAction(payload, { moduleKey: key, accountId });
const CAT = ['key_rotation', 'gdpr_impact_review', 'dpia', 'pen_test', 'backup_verification', 'dependency_scan', 'secret_leak_check', 'brand_review', 'pricing_approval', 'launch_announcement', 'support_readiness'];
const PID = 'prp_abcdef12';
let n = 0;
const ok = (name) => console.log(`  ok ${++n} ${name}`);
const throwsSchema = (fn, re) => assert.throws(fn, (e) => e.code === 'E_SCHEMA' && re.test(e.message), `expected E_SCHEMA ${re}`);

// --- builders
{
  const hot = buildReleaseWindow({ proposalId: PID, expectedVersion: 1, urgency: 'hotfix' });
  assert.deepEqual(hot.constraints, [{ kind: 'soft', type: 'release_asap', horizon_hours: 24, weight: 1 }]);
  const win = buildReleaseWindow({ proposalId: PID, expectedVersion: 1, earliestIso: '2026-12-01T00:00:00Z', latestIso: '2026-12-03T00:00:00Z', urgency: 'low', horizonHours: 100 });
  assert.equal(win.constraints[0].type, 'release_window');
  assert.equal(win.constraints[1].horizon_hours, 100);
  throwsSchema(() => buildReleaseWindow({ proposalId: PID, expectedVersion: 1, earliestIso: '2026-12-03T00:00:00Z', latestIso: '2026-12-01T00:00:00Z' }), /before/);
  throwsSchema(() => buildReleaseWindow({ proposalId: PID, expectedVersion: 1, earliestIso: '2026-12-03T00:00:00Z' }), /both/);
  throwsSchema(() => buildReleaseWindow({ proposalId: PID, expectedVersion: 1, urgency: 'asap-now' }), /urgency/);
  ok('release window: urgency presets, window ordering, both-or-neither');
}
{
  const hard = buildRequiredChecks({ proposalId: PID, expectedVersion: 1, checks: 'Key_Rotation, pen_test, key_rotation' }, CAT);
  assert.deepEqual(hard.constraints.map((c) => [c.kind, c.key]), [['hard', 'key_rotation'], ['hard', 'pen_test']]);
  const soft = buildRequiredChecks({ proposalId: PID, expectedVersion: 1, checks: 'dpia', blocking: 'false' }, CAT);
  assert.equal(soft.constraints[0].kind, 'soft');
  throwsSchema(() => buildRequiredChecks({ proposalId: PID, expectedVersion: 1, checks: 'nuke_everything' }, CAT), /unknown check/);
  throwsSchema(() => buildRequiredChecks({ proposalId: PID, expectedVersion: 1, checks: ' , ' }, CAT), /at least one/);
  ok('required checks: dedupe, case-fold, blocking flag, unknown keys refused');
}
{
  const r = buildReviewRequirement({ proposalId: PID, expectedVersion: 1, minReviewHours: 4, preferredReviewHours: 24, gdprImpact: 'true', dpia: false });
  assert.deepEqual(r.constraints.map((c) => `${c.kind}:${c.type}${c.key ? ':' + c.key : ''}`), ['hard:review_duration', 'soft:review_duration', 'hard:required_check:gdpr_impact_review']);
  throwsSchema(() => buildReviewRequirement({ proposalId: PID, expectedVersion: 1, minReviewHours: 24, preferredReviewHours: 4 }), /at least/);
  ok('review requirement: hard minimum, soft preference, GDPR/DPIA flags');
}

// --- department boundaries
{
  const created = await act('create-proposal-action', { issueKey: 'OPS-7', title: 'Rotate and ship', requiredDepts: 'engineering,security,legal' }, 'alice');
  const wrong = await act('submit-required-checks-action', { proposalId: created.proposalId, expectedVersion: created.version, checks: 'key_rotation' }, 'alice');
  assert.equal(wrong.error.code, 'E_NOT_DEPT_MEMBER');
  const wrong2 = await act('submit-review-requirement-action', { proposalId: created.proposalId, expectedVersion: created.version, minReviewHours: 4 }, 'bob');
  assert.equal(wrong2.error.code, 'E_NOT_DEPT_MEMBER');
  const noGroup = await act('list-check-catalogue-action', {}, 'mallory');
  assert.equal(noGroup.error.code, 'E_NOT_DEPT_MEMBER');
  const cat = await act('list-check-catalogue-action', {}, 'bob');
  assert.deepEqual(cat.checks.map((c) => c.key).sort(), [...CAT].sort());
  ok('engineering cannot submit security checks, security cannot submit legal review, outsiders get no catalogue');

  // --- admission still guards the typed rationale
  const leaky = await act('submit-release-window-action', { proposalId: created.proposalId, expectedVersion: created.version, rationale: `use ${'ghp_' + 'c'.repeat(36)}` }, 'alice');
  assert.equal(leaky.error.code, 'E_ADMISSION');
  ok('typed actions go through the admission gate');
}

// --- full flow with only typed actions; legal agent can only draft, human confirms
{
  const c = await act('create-proposal-action', { issueKey: 'OPS-8', title: 'Typed flow', requiredDepts: 'engineering,security,legal' }, 'alice');
  const e = await act('submit-release-window-action', { proposalId: c.proposalId, expectedVersion: c.version, urgency: 'hotfix', rationale: 'customer-facing outage' }, 'alice');
  assert.deepEqual(e.pendingDepts, ['security', 'legal'], JSON.stringify(e));
  const s = await act('submit-required-checks-action', { proposalId: c.proposalId, expectedVersion: e.version, checks: 'key_rotation' }, 'bob');
  const l = await act('submit-review-requirement-action', { proposalId: c.proposalId, expectedVersion: s.version, minReviewHours: 4, preferredReviewHours: 24, gdprImpact: true }, 'carol');
  assert.ok(l.arbitration?.chosen?.id, JSON.stringify(l));
  const sol = l.arbitration.chosen.id;

  const a1 = await act('sign-off-action', { proposalId: c.proposalId, solutionId: sol, dept: 'engineering', decision: 'ack', expectedVersion: l.version }, 'alice');
  const a2 = await act('sign-off-action', { proposalId: c.proposalId, solutionId: sol, dept: 'security', decision: 'ack', expectedVersion: a1.version }, 'bob');
  const draft = await act('draft-signoff-action', { proposalId: c.proposalId, solutionId: sol, expectedVersion: a2.version }, 'carol');
  assert.equal(draft.drafted, true, JSON.stringify(draft));
  const st = await act('get-status-action', { proposalId: c.proposalId }, 'carol');
  assert.equal(st.state, 'PENDING_SIGNOFF', 'a draft must not commit');
  const byAgent = await act('sign-off-action', { proposalId: c.proposalId, solutionId: sol, dept: 'legal', decision: 'ack', expectedVersion: draft.version }, 'carol');
  assert.equal(byAgent.drafted, true, 'legal ACK through an action is still only a draft');

  const human = await app.handleUiResolver({ call: 'signOff', payload: { proposalId: c.proposalId, solutionId: sol, dept: 'legal', decision: 'ack', expectedVersion: draft.version }, context: { accountId: 'carol' } });
  assert.equal(human.state, 'COMMITTED', JSON.stringify(human));
  ok('typed flow: Eng -> Sec -> Legal -> arbitration -> eng/sec ACK -> legal draft stays PENDING -> human UI sign-off COMMITTED');
}

console.log(`\nPASS typed.test.js (${n} checks)`);
