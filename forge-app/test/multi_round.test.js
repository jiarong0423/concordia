/**
 * Multi-round negotiation: round 1 produces a slow plan, Engineering rejects with a relaxed condition, round 2
 * re-arbitrates, everyone signs, and Legal is confirmed by a person. Asserts what changes between the rounds.
 */
import assert from 'node:assert/strict';
import { ConcordiaService } from '../src/core/service.js';
import { MemoryRepo } from '../src/adapters/memoryRepo.js';
import { JsArbiter } from '../src/adapters/jsArbiter.js';
import { createIssueContext } from '../src/adapters/issueContext.js';

let n = 0;
const ok = (m) => console.log(`  ok ${++n} ${m}`);
const repo = new MemoryRepo();
const service = new ConcordiaService({
  repo,
  directory: { deptsOf: async () => new Set(['engineering', 'security', 'legal']), isDecider: async () => true },
  arbiter: new JsArbiter(),
  context: createIssueContext({ request: async () => ({ status: 200, json: async () => ({ fields: { summary: 'x', issuetype: { name: 'Task' } } }) }) }),
  clock: () => 1700000000000,
});
const eng = { accountId: 'alice-eng', via: 'Engineering-Agent' };
const sec = { accountId: 'bob-sec', via: 'Security-Agent' };
const legalAgent = { accountId: 'carol-legal', via: 'Legal-Agent' };
const legalHuman = { accountId: 'carol-legal', via: 'Carol-Lawyer', channel: 'ui' };

const p = await service.createProposal(eng, { issueKey: 'OPS-142', title: 'Payment API hotfix', requiredDepts: 'engineering,security,legal' });
await service.submitConstraints(eng, { proposalId: p.proposalId, dept: 'engineering', expectedVersion: 1, constraintsJson: JSON.stringify([{ kind: 'soft', type: 'release_asap', horizon_hours: 24, weight: 1.0 }]) });
await service.submitConstraints(sec, { proposalId: p.proposalId, dept: 'security', expectedVersion: 2, constraintsJson: JSON.stringify([{ kind: 'hard', type: 'required_check', key: 'key_rotation' }]) });
const r1 = await service.submitConstraints(legalAgent, {
  proposalId: p.proposalId, dept: 'legal', expectedVersion: 3,
  constraintsJson: JSON.stringify([
    { kind: 'hard', type: 'required_check', key: 'gdpr_impact_review' },
    { kind: 'hard', type: 'review_duration', min_hours: 24, preferred_hours: 72 },
  ]),
});
const first = r1.arbitration.chosen;
assert.ok(first.review_hours >= 24, `round 1 honours legal's 24 h minimum (got ${first.review_hours})`);
const before = await repo.getProposal(p.proposalId);
assert.equal(before.round, 0);
assert.equal(before.state, 'PENDING_SIGNOFF');
ok('round 1: a plan with at least 24 h of review, waiting for sign-off');

const r2 = await service.signOff(eng, {
  proposalId: p.proposalId, solutionId: r1.arbitration.solutionId, dept: 'engineering', decision: 'reject',
  reason: 'Release is later than our 24 h floor', expectedVersion: r1.version,
  newConstraintsJson: JSON.stringify([{ kind: 'soft', type: 'release_asap', horizon_hours: 36, weight: 1.0 }]),
});
assert.equal(r2.round, 1, 'the round counter goes up');
assert.equal(r2.rejectedBy, 'engineering');
assert.ok(r2.arbitration.chosen.review_hours >= 24, 'a relaxed timing wish does not cancel legal\'s hard minimum');
assert.notEqual(r2.arbitration.solutionId, undefined);
const after = await repo.getProposal(p.proposalId);
assert.equal(after.round, 1);
assert.equal(after.state, 'PENDING_SIGNOFF', 're-arbitrated at once and asking for sign-off again');
const eConstraints = (await repo.listConstraints(p.proposalId)).find((x) => x.dept === 'engineering').constraints;
assert.ok(eConstraints.some((c) => c.type === 'release_asap' && c.horizon_hours === 36), 'the revised condition replaced the old one');
ok('round 2: engineering\'s reject re-arbitrates; its revised condition is stored; hard minimums still hold');

const final = r2.arbitration.chosen.id;
const s1 = await service.signOff(eng, { proposalId: p.proposalId, solutionId: final, dept: 'engineering', decision: 'ack', expectedVersion: r2.version });
assert.deepEqual([...s1.missing].sort(), ['legal', 'security']);
const s2 = await service.signOff(sec, { proposalId: p.proposalId, solutionId: final, dept: 'security', decision: 'ack', expectedVersion: s1.version });
assert.deepEqual(s2.missing, ['legal']);
const s3 = await service.signOff(legalHuman, { proposalId: p.proposalId, solutionId: final, dept: 'legal', decision: 'ack', expectedVersion: s2.version });
assert.equal(s3.state, 'COMMITTED');
assert.equal(s3.plan.solution_id, final);
assert.deepEqual(Object.keys(s3.plan.approvals).sort(), ['engineering', 'legal', 'security']);
ok('round 3: three acknowledgements on the new plan, legal confirmed by a person, COMMITTED');

// acknowledgements of the OLD plan do not count towards the new one
const sigs = await repo.listSignoffs((await repo.getLatestArbitration(p.proposalId)).id);
assert.ok(sigs.every((s) => s.solutionId === final), 'only the final plan\'s sign-offs are on the final arbitration');
ok('sign-offs are tied to the arbitration they were given for');
console.log('PASS multi_round.test.js');
