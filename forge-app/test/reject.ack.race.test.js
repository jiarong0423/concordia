/**
 * Reject and approve at the same moment (found in review, 2026-11-09). Engineering rejects with revised conditions while
 * Security approves the same plan. Whichever call reopens the proposal, Security's conditions must stay as filed and
 * Engineering's revision must be on file; the proposal must not get stuck in COLLECTING with blank conditions.
 */
import assert from 'node:assert/strict';
import { ConcordiaService } from '../src/core/service.js';
import { MemoryRepo } from '../src/adapters/memoryRepo.js';
import { JsArbiter } from '../src/adapters/jsArbiter.js';

const C = (a) => JSON.stringify(a);
let gate = null; let release;
class Paused extends MemoryRepo {
  async addSignoff(s) { const r = await super.addSignoff(s); if (s.decision === 'reject' && gate) await gate; return r; }
}
const repo = new Paused();
const service = new ConcordiaService({
  repo,
  directory: { deptsOf: async () => new Set(['engineering', 'security', 'legal']), isDecider: async () => true, isAdmin: async () => false },
  arbiter: new JsArbiter(),
  clock: () => Date.parse('2026-11-09T08:00:00Z'),
});
const eng = { accountId: 'alice', via: 'test' };
const p = await service.createProposal(eng, { issueKey: 'OPS-1', title: 'T', requiredDepts: 'engineering,security,legal' });
await service.submitConstraints(eng, { proposalId: p.proposalId, dept: 'engineering', expectedVersion: 1, constraintsJson: C([{ kind: 'soft', type: 'release_asap', horizon_hours: 24, weight: 1 }]) });
await service.submitConstraints(eng, { proposalId: p.proposalId, dept: 'security', expectedVersion: 2, constraintsJson: C([{ kind: 'hard', type: 'required_check', key: 'key_rotation' }]) });
const r = await service.submitConstraints(eng, { proposalId: p.proposalId, dept: 'legal', expectedVersion: 3, constraintsJson: C([{ kind: 'hard', type: 'review_duration', min_hours: 24, preferred_hours: 24 }]) });
const sol = r.arbitration.solutionId;
const securityBefore = (await repo.listConstraints(p.proposalId)).find((x) => x.dept === 'security').constraints;

gate = new Promise((res) => { release = res; });
const rej = service.signOff(eng, { proposalId: p.proposalId, solutionId: sol, dept: 'engineering', decision: 'reject', reason: 'later', expectedVersion: r.version, newConstraintsJson: C([{ kind: 'soft', type: 'release_asap', horizon_hours: 72, weight: 1 }]) });
await new Promise((x) => setTimeout(x, 20)); // engineering's reject is on file, its call paused before the state change
const now = await repo.getProposal(p.proposalId);
const ack = await service.signOff(eng, { proposalId: p.proposalId, solutionId: sol, dept: 'security', decision: 'ack', expectedVersion: now.version }).catch((e) => ({ error: e.code }));
release(); gate = null;
await rej.catch(() => null); // may lose the race with a version conflict: the other call already reopened the proposal

const subs = await repo.listConstraints(p.proposalId);
const security = subs.find((x) => x.dept === 'security').constraints;
const engineering = subs.find((x) => x.dept === 'engineering').constraints;
assert.ok(Array.isArray(security) && security.length > 0, `security's conditions are not blanked: ${JSON.stringify(security)}`);
assert.deepEqual(security, securityBefore, 'security keeps exactly what it filed');
assert.ok(engineering.some((c) => c.horizon_hours === 72), `engineering's revision is on file: ${JSON.stringify(engineering)}`);
const after = await repo.getProposal(p.proposalId);
assert.notEqual(ack?.error, 'E_ARBITER', JSON.stringify(ack));
assert.ok(['PENDING_SIGNOFF', 'COLLECTING'].includes(after.state));
// the proposal can move on: a fresh arbitration exists for the new round and it is not stuck on blank conditions
const latest = await repo.getLatestArbitration(p.proposalId);
assert.equal(latest.result.status, 'resolved', `re-arbitrated after the reject: ${JSON.stringify(latest.result).slice(0, 200)}`);
console.log('  ok 1 reject + approve at once: no blank conditions, the revision is kept, the proposal re-plans');

// a repository never stores a non-list as a department's conditions
await assert.rejects(() => repo.upsertConstraints({ proposalId: p.proposalId, dept: 'qa', constraints: undefined, version: 1 }), /non-list/);
console.log('  ok 2 storing blank conditions is refused');
console.log('PASS reject.ack.race.test.js');
