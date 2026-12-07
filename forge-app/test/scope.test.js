/**
 * G8: scope renegotiation. Same scenarios on MemoryRepo and ForgeSqlRepo.
 */
import assert from 'node:assert/strict';
import { MemoryRepo } from '../src/adapters/memoryRepo.js';
import { ForgeSqlRepo } from '../src/adapters/forgeSqlRepo.js';
import { sqliteClient } from './helpers/sqliteClient.js';
import { ConcordiaService } from '../src/core/service.js';
import { JsArbiter } from '../src/adapters/jsArbiter.js';
import { verifyChain } from '../src/core/auditChain.js';
import { planScope } from '../src/core/scope.js';
import { DEFAULT_REGISTRY } from '../src/core/departments.js';

const people = { pam: 'product', alice: 'engineering', quinn: 'qa', bob: 'security', carol: 'legal', sam: 'support', maya: 'marketing' };
const caller = (id, channel) => ({ accountId: id, via: id, ...(channel ? { channel } : {}) });
const j = (x) => JSON.stringify(x);
const SEC2 = j([{ kind: 'hard', type: 'required_check', key: 'pen_test' }, { kind: 'hard', type: 'required_check', key: 'key_rotation' }]);
const ENG = j([{ kind: 'soft', type: 'release_asap', horizon_hours: 24, weight: 1 }]);
const LEG = j([{ kind: 'hard', type: 'required_check', key: 'gdpr_impact_review' }, { kind: 'hard', type: 'review_duration', min_hours: 4, preferred_hours: 4 }]);

let n = 0;
const ok = (impl, name) => console.log(`  ok ${++n} [${impl}] ${name}`);
const code = async (p) => {
  try {
    await p;
  } catch (e) {
    return e.code;
  }
  return 'NO_ERROR';
};

// --- pure planning rules
{
  const subs = [{ dept: 'security', constraints: [{ kind: 'hard', type: 'required_check', key: 'pen_test' }] }];
  const base = { current: ['engineering', 'security', 'qa'], add: [], remove: [], handover: [], submissions: subs, registry: DEFAULT_REGISTRY, catalogue: ['pen_test', 'dpia'] };
  const bad = (over, re) => assert.throws(() => planScope({ ...base, ...over }), (e) => e.code === 'E_SCHEMA' && re.test(e.message), `expected /${re}/`);
  bad({}, /must add, remove or hand over/);
  bad({ add: ['qa'] }, /already part/);
  bad({ remove: ['legal'] }, /not part of this proposal/);
  bad({ add: ['support'], remove: ['support'] }, /both added and removed/);
  bad({ remove: ['engineering', 'security'] }, /at least two/);
  bad({ add: ['finance'] }, /unknown department/);
  bad({ handover: [{ check: 'nuke', from: 'security', to: 'qa' }] }, /unknown check/);
  bad({ handover: [{ check: 'pen_test', from: 'security', to: 'security' }] }, /two different/);
  bad({ handover: [{ check: 'pen_test', from: 'qa', to: 'security' }] }, /has not required/);
  bad({ handover: [{ check: 'pen_test', from: 'security', to: 'marketing' }] }, /must be part of the proposal/);
  bad({ handover: [{ check: 'pen_test', from: 'security', to: 'engineering' }] }, /not allowed to own required checks/); // engineering sets timing only (marketing may own checks since 2026-11-09)
  const good = planScope({ ...base, add: ['support'], handover: [{ check: 'pen_test', from: 'security', to: 'qa' }] });
  assert.deepEqual(good.newDepts, ['engineering', 'qa', 'security', 'support']);
  assert.deepEqual(good.affected, ['qa', 'security', 'support']);
  ok('pure', 'planScope refuses every invalid change and reports who is affected');
}

async function run(impl, makeRepo) {
  let now = 1_700_000_000_000;
  const repo = makeRepo();
  const svc = new ConcordiaService({
    repo,
    directory: { deptsOf: async (a) => new Set(people[a] ? [people[a]] : []), isDecider: async () => false },
    arbiter: new JsArbiter(),
    clock: () => now,
  });
  const create = async (depts, issueKey = 'OPS-1') => svc.createProposal(caller('alice'), { issueKey, title: 'T', requiredDepts: depts });
  const submit = (who, pid, version, constraintsJson) => svc.submitConstraints(caller(who), { proposalId: pid, dept: people[who], expectedVersion: version, constraintsJson });
  const status = async (pid) => (await repo.getProposal(pid));

  // --- add a department: pending state, blocked submissions, ack applies
  {
    const c = await create('engineering,security');
    const prop = await svc.proposeScope(caller('alice'), { proposalId: c.proposalId, expectedVersion: c.version, addDepts: 'support', reason: 'Support must prepare for the launch' });
    assert.equal(prop.state, 'SCOPE_PENDING');
    assert.deepEqual(prop.needAckFrom, ['support']);
    assert.equal(await code(submit('bob', c.proposalId, prop.version, SEC2)), 'E_STATE_INVALID', 'submissions pause while a scope change waits');
    const pend = await svc.listPendingRequests(caller('sam'), { dept: 'support' });
    const item = pend.items.find((i) => i.proposalId === c.proposalId);
    assert.equal(item.action, 'ANSWER_SCOPE');
    assert.equal(item.from, 'engineering');
    assert.match(item.change, /add Support & Ops/);
    const wf = (await repo.listRequests({ proposalId: c.proposalId, kind: 'submit_constraints', status: 'OPEN' })).map((r) => r.toDept).sort();
    assert.deepEqual(wf, ['engineering', 'security'], 'collection requests stay open while paused');
    ok(impl, 'proposal pauses in SCOPE_PENDING; affected department sees ANSWER_SCOPE; submissions blocked');

    assert.equal(await code(svc.ackScope(caller('bob'), { proposalId: c.proposalId, decision: 'ack' })), 'E_NOT_DEPT_MEMBER', 'only affected departments answer');
    const done = await svc.ackScope(caller('sam'), { proposalId: c.proposalId, decision: 'ack' });
    assert.equal(done.outcome, 'APPLIED');
    assert.deepEqual(done.requiredDepts, ['engineering', 'security', 'support']);
    const p = await status(c.proposalId);
    assert.deepEqual([p.state, p.scopeRev], ['COLLECTING', 1]);
    const sup = (await repo.listRequests({ proposalId: c.proposalId, toDept: 'support', status: 'OPEN' })).map((r) => r.kind);
    assert.deepEqual(sup, ['submit_constraints']);
    assert.equal(await code(svc.ackScope(caller('sam'), { proposalId: c.proposalId, decision: 'ack' })), 'E_STATE_INVALID', 'cannot answer twice');
    const sc = await svc.getScope(caller('alice'), { proposalId: c.proposalId });
    assert.deepEqual(sc.revisions.map((r) => [r.rev, r.status]), [[1, 'ACTIVE']]);
    ok(impl, 'ack applies: new department on the proposal, owes constraints, scope history shows ACTIVE');

    // the new department can now take part and the proposal reaches sign-off
    const e = await submit('alice', c.proposalId, p.version, ENG);
    const s = await submit('bob', c.proposalId, e.version, SEC2);
    const r = await svc.submitConstraints(caller('sam'), { proposalId: c.proposalId, dept: 'support', expectedVersion: s.version, constraintsJson: j([{ kind: 'soft', type: 'release_asap', horizon_hours: 72, weight: 0.5 }]) });
    assert.ok(r.arbitration, j(r));
    ok(impl, 'added department submits and the proposal arbitrates with three departments');
  }

  // --- a refusal leaves the scope as it was
  {
    const c = await create('engineering,security', 'OPS-2');
    await svc.proposeScope(caller('bob'), { proposalId: c.proposalId, expectedVersion: c.version, addDepts: 'qa', reason: 'QA should gate this' });
    const rej = await svc.ackScope(caller('quinn'), { proposalId: c.proposalId, decision: 'reject', reason: 'No capacity this week' });
    assert.equal(rej.outcome, 'REJECTED');
    assert.equal(await code(svc.ackScope(caller('quinn'), { proposalId: c.proposalId, decision: 'reject' })), 'E_SCHEMA', 'a refusal needs a reason');
    const p = await status(c.proposalId);
    assert.deepEqual([p.state, p.requiredDepts, p.scopeRev], ['COLLECTING', ['engineering', 'security'], 0]);
    const sc = await svc.getScope(caller('alice'), { proposalId: c.proposalId });
    assert.equal(sc.revisions[0].status, 'REJECTED');
    assert.equal((await repo.listRequests({ proposalId: c.proposalId, kind: 'scope_ack', status: 'OPEN' })).length, 0);
    ok(impl, 'reject -> back to COLLECTING, scope unchanged, open answers cancelled');
  }

  // --- hand a check from security to QA; arbitration follows immediately
  {
    const c = await create('engineering,security,qa', 'OPS-3');
    const e = await submit('alice', c.proposalId, c.version, ENG);
    const s = await submit('bob', c.proposalId, e.version, SEC2);
    const prop = await svc.proposeScope(caller('alice'), { proposalId: c.proposalId, expectedVersion: s.version, handover: 'pen_test:security>qa', reason: 'QA owns penetration testing' });
    assert.deepEqual(prop.needAckFrom, ['qa', 'security']);
    const a1 = await svc.ackScope(caller('bob'), { proposalId: c.proposalId, decision: 'ack' });
    assert.deepEqual(a1.stillWaitingFor, ['qa']);
    const a2 = await svc.ackScope(caller('quinn'), { proposalId: c.proposalId, decision: 'ack' });
    assert.equal(a2.outcome, 'APPLIED');
    const subs = await repo.listConstraints(c.proposalId);
    const keys = (d) => subs.find((x) => x.dept === d).constraints.filter((x) => x.type === 'required_check').map((x) => x.key);
    assert.deepEqual(keys('security'), ['key_rotation']);
    assert.deepEqual(keys('qa'), ['pen_test']);
    assert.ok(a2.arbitration?.chosen?.checks.includes('pen_test'), j(a2));
    assert.equal((await status(c.proposalId)).state, 'PENDING_SIGNOFF');
    const rev = (await repo.listScopeRevisions(c.proposalId))[0];
    assert.deepEqual(rev.archive.security.map((x) => x.key), ['pen_test']);
    ok(impl, 'handover: check moves from security to QA, both agreed, arbitration runs, old constraint archived');
  }

  // --- remove a department that already submitted; its constraints are archived
  {
    const c = await create('engineering,security,legal', 'OPS-4');
    const e = await submit('alice', c.proposalId, c.version, ENG);
    const l = await submit('carol', c.proposalId, e.version, LEG);
    const prop = await svc.proposeScope(caller('bob'), { proposalId: c.proposalId, expectedVersion: l.version, removeDepts: 'legal', reason: 'Legal review is out of scope for this change' });
    assert.deepEqual(prop.needAckFrom, ['legal']);
    const viaAgent = await svc.ackScope(caller('carol'), { proposalId: c.proposalId, decision: 'ack' });
    assert.equal(viaAgent.pendingHuman, true, 'legal must confirm in the panel');
    assert.equal((await status(c.proposalId)).state, 'SCOPE_PENDING');
    const viaUi = await svc.ackScope(caller('carol', 'ui'), { proposalId: c.proposalId, decision: 'ack' });
    assert.equal(viaUi.outcome, 'APPLIED');
    assert.deepEqual((await status(c.proposalId)).requiredDepts, ['engineering', 'security']);
    assert.equal((await repo.listConstraints(c.proposalId)).some((x) => x.dept === 'legal'), false);
    const rev = (await repo.listScopeRevisions(c.proposalId))[0];
    assert.equal(rev.archive.legal.length, 2);
    ok(impl, 'removal: legal confirms only through the panel; constraints archived, not lost');
  }

  // --- proposer removing their own department needs nobody else
  {
    const c = await create('engineering,security,legal', 'OPS-5');
    const r = await svc.proposeScope(caller('alice'), { proposalId: c.proposalId, expectedVersion: c.version, removeDepts: 'engineering', reason: 'Engineering is done' });
    assert.equal(r.outcome, 'APPLIED', j(r));
    assert.deepEqual((await status(c.proposalId)).requiredDepts, ['security', 'legal']);
    ok(impl, 'a change affecting only the proposer applies at once');
  }

  // --- guards
  {
    const c = await create('engineering,security', 'OPS-6');
    const base = { proposalId: c.proposalId, expectedVersion: c.version, reason: 'because' };
    assert.equal(await code(svc.proposeScope(caller('sam'), { ...base, addDepts: 'qa' })), 'E_NOT_DEPT_MEMBER', 'proposer must be on the proposal');
    assert.equal(await code(svc.proposeScope(caller('alice'), { ...base, addDepts: 'security' })), 'E_SCHEMA');
    assert.equal(await code(svc.proposeScope(caller('alice'), { ...base, handover: 'pen_test:security>qa' })), 'E_SCHEMA', 'qa is not on the proposal');
    assert.equal(await code(svc.proposeScope(caller('alice'), { ...base, addDepts: 'qa', reason: `use ${'ghp_' + 'e'.repeat(36)}` })), 'E_ADMISSION');
    assert.equal(await code(svc.proposeScope(caller('alice'), { ...base, expectedVersion: 99, addDepts: 'qa' })), 'E_VERSION_CONFLICT');
    assert.equal((await status(c.proposalId)).state, 'COLLECTING', 'a refused proposal changes nothing');
    ok(impl, 'guards: outsider, duplicates, impossible handover, secrets, stale version');

    // limit of three changes
    let v = c.version;
    for (const d of ['pam-not-used']) void d;
    const seq = ['support', 'marketing', 'product'];
    for (const dept of seq) {
      const who = { support: 'sam', marketing: 'maya', product: 'pam' }[dept];
      const prop = await svc.proposeScope(caller('alice'), { proposalId: c.proposalId, expectedVersion: v, addDepts: dept, reason: `add ${dept}` });
      const done = await svc.ackScope(caller(who), { proposalId: c.proposalId, decision: 'ack' });
      assert.equal(done.outcome, 'APPLIED', j(done));
      v = (await status(c.proposalId)).version;
      void prop;
    }
    assert.equal((await status(c.proposalId)).scopeRev, 3);
    assert.equal(await code(svc.proposeScope(caller('alice'), { proposalId: c.proposalId, expectedVersion: v, addDepts: 'qa', reason: 'one more' })), 'E_ROUND_LIMIT');
    ok(impl, 'at most three scope changes per proposal, then escalate');
  }

  // --- nobody answers: the sweeper reopens collection
  {
    const c = await create('engineering,security', 'OPS-7');
    await svc.proposeScope(caller('alice'), { proposalId: c.proposalId, expectedVersion: c.version, addDepts: 'qa', reason: 'QA' });
    now += 16 * 60_000;
    const swept = await svc.sweepTimeouts();
    assert.ok(swept.scopeExpired >= 1, j(swept));
    const p = await status(c.proposalId);
    assert.deepEqual([p.state, p.requiredDepts], ['COLLECTING', ['engineering', 'security']]);
    assert.equal((await svc.getScope(caller('alice'), { proposalId: c.proposalId })).revisions[0].status, 'EXPIRED');
    assert.equal((await repo.listRequests({ proposalId: c.proposalId, kind: 'scope_ack', status: 'OPEN' })).length, 0);
    ok(impl, 'unanswered scope change expires; collection reopens with the old scope');
  }

  // --- the audit chain stays intact through all of it
  {
    const ids = [...new Set((await repo.listProposalsByState(['COLLECTING', 'PENDING_SIGNOFF', 'SCOPE_PENDING'])).map((p) => p.id))];
    assert.ok(ids.length >= 3);
    for (const id of ids) assert.equal(verifyChain(await repo.listAudit(id)).valid, true, `chain broken for ${id}`);
    ok(impl, 'audit chains valid after propose, ack, apply, reject, expire');
  }
}

await run('MemoryRepo', () => new MemoryRepo());
await run('ForgeSqlRepo', () => new ForgeSqlRepo(sqliteClient()));
console.log(`\nPASS scope.test.js (${n} checks)`);
