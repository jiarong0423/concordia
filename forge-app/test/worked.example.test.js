/**
 * The worked example quoted in the project description, so every number there is a tested number.
 * A launch needs five departments; their conditions look compatible until you add them up.
 */
import assert from 'node:assert/strict';
import { createApp } from '../src/app.js';
import { createGroupDirectory } from '../src/adapters/groupDirectory.js';
import { MemoryRepo } from '../src/adapters/memoryRepo.js';
import { JsArbiter } from '../src/adapters/jsArbiter.js';

let n = 0;
const ok = (m) => console.log(`  ok ${++n} ${m}`);
const MONDAY = Date.parse('2026-11-02T09:00:00Z');
const G = { eng: ['concordia-eng'], sec: ['concordia-sec'], legal: ['concordia-legal'], mkt: ['concordia-marketing'], sup: ['concordia-support'] };

function world() {
  let actions = 0;
  const app = createApp({ repo: new MemoryRepo(), directory: createGroupDirectory({ lookupGroups: async (id) => G[id] ?? [], lookupMembers: async () => [] }), arbiter: new JsArbiter(), clock: () => MONDAY });
  const act = (k, i, w) => { actions += 1; return app.handleAction({ action: k, inputs: i, context: { accountId: w } }); };
  return { act, count: () => actions };
}
const day = (d) => `2026-11-0${d}T09:00:00Z`;

// 1. the compatible case
{
  const { act, count } = world();
  const c = await act('create-proposal-action', { issueKey: 'REL-1', title: 'EU payments launch', requiredDepts: 'engineering,security,legal,marketing,support' }, 'eng');
  let v = c.version;
  const step = async (key, extra, who) => { const r = await act(key, { proposalId: c.proposalId, expectedVersion: v, ...extra }, who); assert.ok(!r.error, `${who}: ${JSON.stringify(r)}`); v = r.version; return r; };
  await step('submit-release-window-action', { urgency: 'hotfix' }, 'eng');
  await step('submit-required-checks-action', { checks: 'key_rotation,pen_test' }, 'sec');
  await step('submit-review-requirement-action', { minReviewHours: 24, preferredReviewHours: 72, gdprImpact: true, dpia: true }, 'legal');
  await step('submit-release-window-action', { urgency: 'normal', earliestIso: day(5), latestIso: day(8) }, 'mkt');
  const last = await step('submit-release-window-action', { urgency: 'low' }, 'sup');
  const a = last.arbitration;
  assert.equal(a.status, 'resolved');
  assert.equal(new Date(a.chosen.release_at * 60000).toISOString(), '2026-11-05T10:00:00.000Z', 'Thursday 10:00 UTC, the first moment marketing\'s window opens after the work is done');
  assert.equal(a.chosen.release_at * 60 / 60 - MONDAY / 60000, 73 * 60, '73 hours after Monday 09:00');
  assert.equal(a.chosen.review_hours, 24);
  assert.deepEqual([...a.chosen.checks].sort(), ['dpia', 'gdpr_impact_review', 'key_rotation', 'pen_test']);
  assert.equal(a.chosen.lead_hours, 60, '24 h review + 2 + 24 + 2 + 8 h of checks');
  assert.deepEqual([a.chosen.penalties.security, a.chosen.penalties.engineering], [0, 1], 'security fully satisfied; engineering, who wanted it at once, pays the most');
  assert.match(a.explanation, /Release \d{4}-\d\d-\d\d 10:00 UTC \(about 3 days after planning\), with a 24h review/);
  assert.doesNotMatch(a.explanation, /Chosen|penalty|\bs\d+-r\d+\b|_/, 'plain words: no candidate id, score or check keys');
  const sol = a.chosen.id;
  for (const [dept, who] of [['engineering', 'eng'], ['security', 'sec'], ['marketing', 'mkt'], ['support', 'sup']]) await step('sign-off-action', { solutionId: sol, dept, decision: 'ack' }, who);
  const draft = await step('draft-signoff-action', { solutionId: sol }, 'legal');
  assert.equal(draft.drafted, true);
  assert.equal(count(), 1 + 5 + 4 + 1, '11 actions by five people from opening to waiting only for the legal person\'s confirmation');
  ok('five departments, one plan: Thursday 10:00 UTC, 24 h review, four checks, 60 h of lead time; eleven actions, no meeting');
}

// 2. the incompatible case is reported at the moment it is made
{
  const { act } = world();
  const c = await act('create-proposal-action', { issueKey: 'REL-2', title: 'EU payments launch', requiredDepts: 'engineering,security,legal,marketing' }, 'eng');
  let v = c.version;
  let r = await act('submit-required-checks-action', { proposalId: c.proposalId, expectedVersion: v, checks: 'key_rotation,pen_test' }, 'sec'); v = r.version;
  r = await act('submit-release-window-action', { proposalId: c.proposalId, expectedVersion: v, urgency: 'normal', earliestIso: day(3), latestIso: day(4) }, 'mkt');
  assert.ok(!r.error, 'security\'s 26 h of checks still fit before marketing\'s Wednesday cut-off: accepted');
  v = r.version;
  r = await act('submit-review-requirement-action', { proposalId: c.proposalId, expectedVersion: v, minReviewHours: 24, gdprImpact: true, dpia: true }, 'legal');
  assert.equal(r.error?.code, 'E_HARD_CONFLICT', JSON.stringify(r));
  assert.match(r.error.message, /No plan satisfies every hard constraint/);
  assert.ok(r.error.details.conflicts[0].depts.includes('legal'), 'the refusal names legal as part of the conflict');
  assert.deepEqual(r.error.details.conflicts[0].depts, ['legal', 'marketing'], 'D1: only the departments that truly conflict are named; security and engineering are not part of it');
  // D1: the two cheapest single changes, 13 h each: legal reviews 11 h instead of 24 h, or marketing moves 13 h later
  // (the review hint used to know only the 4/24/72 h steps and offered legal 4 h, a 20 h change).
  // (the plan also leaves the departments their sign-off window before the review starts, so the hours depend on it)
  const texts = r.error.details.relaxations.map((x) => x.text);
  const offered = Number(texts.map((t) => t.match(/^Legal accepts a (\d+) h review instead of 24 h$/)?.[1]).find(Boolean));
  assert.ok(offered > 4 && offered < 24, JSON.stringify(texts));
  assert.ok(texts.some((t) => /^Marketing accepts a release up to \d+ h later/.test(t)), JSON.stringify(texts));
  assert.equal((await act('get-status-action', { proposalId: c.proposalId }, 'eng')).state, 'COLLECTING', 'nothing was stored: the proposal is still collecting');
  const eleven = await act('submit-review-requirement-action', { proposalId: c.proposalId, expectedVersion: v, minReviewHours: offered, gdprImpact: true, dpia: true }, 'legal');
  assert.ok(!eleven.error, `the review length the hint offered really fits: ${JSON.stringify(eleven)}`);
  assert.equal(eleven.accepted, true, 'accepted: it passed the same hard-conflict check that refused 24 h');
  ok('legal\'s 24 h review plus DPIA cannot fit before marketing\'s Wednesday cut-off: refused when legal submits it, nothing stored; the refusal names only legal and marketing and the smallest fixes (a shorter legal review, or marketing later), and the review length offered is then accepted');
}

// 3. a review length a department asks for is used as asked (it used to be rounded up to 4/24/72 h)
{
  const { act } = world();
  const c = await act('create-proposal-action', { issueKey: 'REL-3', title: 'x', requiredDepts: 'security,legal' }, 'sec');
  let r = await act('submit-required-checks-action', { proposalId: c.proposalId, expectedVersion: c.version, checks: 'key_rotation,pen_test' }, 'sec');
  r = await act('submit-review-requirement-action', { proposalId: c.proposalId, expectedVersion: r.version, minReviewHours: 48, gdprImpact: true, dpia: true }, 'legal');
  assert.ok(!r.error, JSON.stringify(r));
  assert.equal(r.arbitration.chosen.review_hours, 48, 'legal asked for 48 h and gets 48 h, not 72 h');
  ok('a 48 h minimum review is planned as 48 h (no silent rounding up), so 48 h + 36 h of checks now fits');
}
console.log('PASS worked.example.test.js');
