/**
 * "The same inputs always give the same plan" - tested, not just claimed.
 * 1. Seeded random scenarios: the plan does not depend on the order departments or constraints arrive in.
 * 2. The arbiter does not mutate its input and a JSON round trip changes nothing.
 * 3. Replay: the stored arbitration input, run again, gives the stored result (memory and SQL repositories).
 */
import assert from 'node:assert/strict';
import { JsArbiter } from '../src/adapters/jsArbiter.js';
import { createApp } from '../src/app.js';
import { createGroupDirectory } from '../src/adapters/groupDirectory.js';
import { MemoryRepo } from '../src/adapters/memoryRepo.js';
import { ForgeSqlRepo } from '../src/adapters/forgeSqlRepo.js';
import { sqliteClient } from './helpers/sqliteClient.js';

let n = 0;
const ok = (m) => console.log(`  ok ${++n} ${m}`);
const arb = new JsArbiter();

// small deterministic generator
let seed = 20261103;
const rnd = () => { seed = (seed * 1664525 + 1013904223) % 4294967296; return seed / 4294967296; };
const pick = (xs) => xs[Math.floor(rnd() * xs.length)];
const int = (a, b) => a + Math.floor(rnd() * (b - a + 1));
const shuffle = (xs) => { const a = [...xs]; for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(rnd() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; } return a; };

const CHECKS = [{ key: 'key_rotation', duration_hours: 2 }, { key: 'gdpr_impact_review', duration_hours: 2 }, { key: 'dpia', duration_hours: 8 }, { key: 'pen_test', duration_hours: 24 }];
const DEPTS = ['engineering', 'security', 'legal', 'product', 'qa', 'marketing', 'support'];

function scenario() {
  const k = int(2, 5);
  const depts = shuffle(DEPTS).slice(0, k);
  const submissions = depts.map((dept) => {
    const cs = [];
    if (rnd() < 0.6) cs.push({ kind: 'soft', type: 'release_asap', horizon_hours: int(6, 96), weight: pick([0.3, 0.6, 1]) });
    if (rnd() < 0.4) cs.push({ kind: 'hard', type: 'required_check', key: pick(CHECKS).key });
    if (rnd() < 0.3) cs.push({ kind: 'hard', type: 'review_duration', min_hours: int(0, 24), preferred_hours: int(0, 24) });
    if (rnd() < 0.2) cs.push({ kind: 'soft', type: 'review_duration', min_hours: 0, preferred_hours: int(1, 72), weight: 1 });
    if (rnd() < 0.25) { const e = 1000 + int(0, 72) * 60; cs.push({ kind: pick(['hard', 'soft']), type: 'release_window', earliest: e, latest: e + int(24, 120) * 60, ...(rnd() < 0.5 ? { weight: 0.8 } : {}) }); }
    return { dept, constraints: cs.length ? cs : [{ kind: 'soft', type: 'release_asap', horizon_hours: 48, weight: 1 }] };
  });
  const input = {
    proposal_id: 'prp_det', version: 1, now: 1000,
    slots: Array.from({ length: 80 }, (_, i) => 1000 + 60 + i * 120),
    review_options_hours: [0, 4, 24, 72], checks: CHECKS, submissions,
    org_weights: Object.fromEntries(DEPTS.map((d) => [d, pick([1, 1, 2])])),
  };
  if (rnd() < 0.4) input.context_constraints = [{ type: 'release_by', source: 'jira_issue', from: 'due date', date: '2026-11-20', latest_minute: 1000 + int(1, 80) * 60, weight: 2 }];
  return input;
}
const strip = (r) => (r.status === 'resolved'
  ? { status: r.status, chosen: r.chosen.id, release_at: r.chosen.release_at, review_hours: r.chosen.review_hours, checks: r.chosen.checks, total: r.chosen.total, front: [...r.pareto_front].sort() }
  : { status: r.status, conflicts: r.conflicts?.length });

// 1. order independence
{
  let resolved = 0;
  let conflicts = 0;
  for (let i = 0; i < 300; i++) {
    const input = scenario();
    const base = strip(await arb.arbitrate(input));
    if (base.status === 'resolved') resolved += 1; else conflicts += 1;
    for (let t = 0; t < 3; t++) {
      const permuted = { ...input, submissions: shuffle(input.submissions).map((s) => ({ ...s, constraints: shuffle(s.constraints) })), slots: shuffle(input.slots), review_options_hours: shuffle(input.review_options_hours) };
      assert.deepEqual(strip(await arb.arbitrate(permuted)), base, `scenario ${i} changes with input order: ${JSON.stringify(input)}`);
    }
  }
  assert.ok(resolved >= 100 && conflicts >= 1, `the generator exercises both outcomes (resolved ${resolved}, conflicts ${conflicts})`);
  ok(`300 random scenarios x 3 shuffles: same plan regardless of order (${resolved} resolved, ${conflicts} conflicts)`);
}

// 2. no mutation, JSON round trip, repeat
{
  for (let i = 0; i < 50; i++) {
    const input = scenario();
    const copy = JSON.parse(JSON.stringify(input));
    const a = await arb.arbitrate(input);
    assert.deepEqual(input, copy, 'the arbiter must not change its input');
    assert.deepEqual(await arb.arbitrate(copy), a);
    assert.deepEqual(await arb.arbitrate(JSON.parse(JSON.stringify(input))), a);
  }
  ok('the input is never mutated; repeated and JSON-round-tripped runs are identical');
}

// 3. replay of a stored arbitration
for (const [impl, mk] of [['memory', () => new MemoryRepo()], ['sql', () => new ForgeSqlRepo(sqliteClient())]]) {
  const repo = mk();
  const GROUPS = { a: ['concordia-eng'], b: ['concordia-sec'], c: ['concordia-legal'] };
  const app = createApp({ repo, directory: createGroupDirectory({ lookupGroups: async (id) => GROUPS[id] ?? [], lookupMembers: async () => [] }), arbiter: arb });
  const act = (key, inputs, who) => app.handleAction({ action: key, inputs, context: { accountId: who } });
  const c = await act('create-proposal-action', { issueKey: 'REL-1', title: 'T', requiredDepts: 'engineering,security,legal' }, 'a');
  let r = await act('submit-release-window-action', { proposalId: c.proposalId, expectedVersion: c.version, urgency: 'hotfix' }, 'a');
  r = await act('submit-required-checks-action', { proposalId: c.proposalId, expectedVersion: r.version, checks: 'key_rotation,pen_test' }, 'b');
  r = await act('submit-review-requirement-action', { proposalId: c.proposalId, expectedVersion: r.version, minReviewHours: 4, preferredReviewHours: 24, gdprImpact: true }, 'c');
  const stored = await repo.getLatestArbitration(c.proposalId);
  const replay = await arb.arbitrate(JSON.parse(JSON.stringify(stored.input)));
  assert.deepEqual(replay, stored.result, `${impl}: replaying the stored input reproduces the stored result`);
  const adv = await arb.advance({ arbitration: stored.input, signoffs: [] });
  assert.equal(adv.stage, 'awaiting_signoffs');
  assert.equal(adv.solution_id, stored.result.chosen.id, 'advance replays to the same solution');
  ok(`[${impl}] a stored arbitration replays to exactly the stored result and the same solution id`);
}
console.log('PASS determinism.test.js');
