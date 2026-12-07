/**
 * G56: the state change and the arbitration record are separate writes. If the record cannot be saved,
 * the proposal must not stay in PENDING_SIGNOFF with nothing to sign: a transient failure is retried, a
 * lasting one is repaired by the sweeper (and a plan that cannot be rebuilt is escalated).
 */
import assert from 'node:assert/strict';
import { createApp } from '../src/app.js';
import { createGroupDirectory } from '../src/adapters/groupDirectory.js';
import { MemoryRepo } from '../src/adapters/memoryRepo.js';
import { JsArbiter } from '../src/adapters/jsArbiter.js';

let n = 0;
const ok = (m) => console.log(`  ok ${++n} ${m}`);
const GROUPS = { a: ['concordia-eng'], b: ['concordia-sec'] };

async function setup(failSaves) {
  const repo = new MemoryRepo();
  let left = failSaves;
  const orig = repo.saveArbitration.bind(repo);
  repo.saveArbitration = async (rec) => { if (left > 0) { left -= 1; throw new Error('simulated write failure'); } return orig(rec); };
  let t = Date.parse('2026-11-03T08:00:00Z');
  const app = createApp({ repo, directory: createGroupDirectory({ lookupGroups: async (id) => GROUPS[id] ?? [], lookupMembers: async () => [] }), arbiter: new JsArbiter(), clock: () => t });
  const act = (key, inputs, who) => app.handleAction({ action: key, inputs, context: { accountId: who } });
  const c = await act('create-proposal-action', { issueKey: 'REL-6', title: 'T', requiredDepts: 'engineering,security' }, 'a');
  let r = await act('submit-release-window-action', { proposalId: c.proposalId, expectedVersion: c.version, urgency: 'normal' }, 'a');
  r = await act('submit-required-checks-action', { proposalId: c.proposalId, expectedVersion: r.version, checks: 'key_rotation' }, 'b');
  return { repo, app, act, pid: c.proposalId, submit: r, advance: (m) => { t += m * 60_000; } };
}

// 1. one failed write: retried, nothing visible
{
  const s = await setup(1);
  assert.equal(s.submit.arbitration.status, 'resolved');
  assert.ok(await s.repo.getLatestArbitration(s.pid), 'record saved by the retry');
  ok('a single failed write is retried; the record exists');
}
// 2. the write keeps failing: PENDING_SIGNOFF without a record, the caller still gets a result, the sweeper repairs it
{
  const s = await setup(3);
  const p = await s.repo.getProposal(s.pid);
  assert.equal(p.state, 'PENDING_SIGNOFF');
  assert.equal(await s.repo.getLatestArbitration(s.pid), null, 'precondition: the record really is missing');
  assert.equal(s.submit.arbitration.status, 'resolved', 'the submitter still sees the plan');
  const sweep = await s.app.handleSweeper();
  assert.equal(sweep.healed, 1, JSON.stringify(sweep));
  const arb = await s.repo.getLatestArbitration(s.pid);
  assert.ok(arb?.result?.chosen, 'record rebuilt');
  const audit = await s.act('get-audit-action', { proposalId: s.pid }, 'a');
  assert.ok(audit.events.some((e) => e.tool === 'arbitration_recovered'));
  assert.equal(audit.chain.valid, true);
  // and the proposal can now be finished
  const sol = arb.result.chosen.id;
  let v = (await s.act('get-status-action', { proposalId: s.pid }, 'a')).version;
  let r;
  for (const [dept, who] of [['engineering', 'a'], ['security', 'b']]) { r = await s.act('sign-off-action', { proposalId: s.pid, solutionId: sol, dept, decision: 'ack', expectedVersion: v }, who); assert.ok(!r.error, JSON.stringify(r)); v = r.version; }
  assert.equal(r.state, 'COMMITTED');
  ok('lasting failure: sweeper rebuilds the record from stored constraints, audits it, and sign-off completes to COMMITTED');
}
// 3. a second sweep does nothing
{
  const s = await setup(3);
  await s.app.handleSweeper();
  const again = await s.app.handleSweeper();
  assert.equal(again.healed, 0);
  ok('recovery happens once');
}
console.log('PASS arbitration.recovery.test.js');
