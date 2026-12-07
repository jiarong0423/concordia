/**
 * A new round's plan record fails to save (2026-11-09). The proposal used to stay in PENDING_SIGNOFF on the previous,
 * already rejected plan forever ("the sweeper will recover it" did not hold). Now the sweeper rebuilds the plan.
 */
import assert from 'node:assert/strict';
import { ConcordiaService } from '../src/core/service.js';
import { MemoryRepo } from '../src/adapters/memoryRepo.js';
import { JsArbiter } from '../src/adapters/jsArbiter.js';

const C = (a) => JSON.stringify(a);
class Flaky extends MemoryRepo { fail = false; async saveArbitration(a) { if (this.fail) throw new Error('SQL blip'); return super.saveArbitration(a); } }
const repo = new Flaky();
const service = new ConcordiaService({ repo, directory: { deptsOf: async () => new Set(['engineering', 'security', 'legal']), isDecider: async () => true, isAdmin: async () => false }, arbiter: new JsArbiter(), clock: () => Date.parse('2026-11-09T08:00:00Z') });
const eng = { accountId: 'alice', via: 'test' };
const p = await service.createProposal(eng, { issueKey: 'OPS-1', title: 'T', requiredDepts: 'engineering,security,legal' });
await service.submitConstraints(eng, { proposalId: p.proposalId, dept: 'engineering', expectedVersion: 1, constraintsJson: C([{ kind: 'soft', type: 'release_asap', horizon_hours: 24, weight: 1 }]) });
await service.submitConstraints(eng, { proposalId: p.proposalId, dept: 'security', expectedVersion: 2, constraintsJson: C([{ kind: 'hard', type: 'required_check', key: 'key_rotation' }]) });
const r = await service.submitConstraints(eng, { proposalId: p.proposalId, dept: 'legal', expectedVersion: 3, constraintsJson: C([{ kind: 'hard', type: 'review_duration', min_hours: 24, preferred_hours: 24 }]) });
const first = await repo.getLatestArbitration(p.proposalId);

const origError = console.error; console.error = () => {};
repo.fail = true;
try {
  await service.signOff(eng, { proposalId: p.proposalId, solutionId: r.arbitration.solutionId, dept: 'engineering', decision: 'reject', reason: 'later', expectedVersion: r.version, newConstraintsJson: C([{ kind: 'soft', type: 'release_asap', horizon_hours: 72, weight: 1 }]) });
} finally { repo.fail = false; console.error = origError; }
assert.equal((await repo.getLatestArbitration(p.proposalId)).id, first.id, 'setup: the new round\'s plan was not saved');

const sweep = await service.sweepTimeouts();
assert.equal(sweep.healed, 1, `the sweeper rebuilds the plan: ${JSON.stringify(sweep)}`);
const rebuilt = await repo.getLatestArbitration(p.proposalId);
assert.notEqual(rebuilt.id, first.id, 'a new plan record replaces the rejected one');
const signs = await repo.listSignoffs(rebuilt.id);
assert.ok(!signs.some((x) => x.decision === 'reject'), 'the new plan carries no rejection');
console.log('  ok 1 a rejected plan left behind by a failed save is rebuilt by the sweeper');
console.log('PASS stale.plan.test.js');
