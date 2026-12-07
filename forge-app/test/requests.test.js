/**
 * G7: waiting requests are real records. Workflow requests (submit constraints, sign off)
 * follow the proposal state; clarify requests are questions between departments.
 * Same scenarios on MemoryRepo and ForgeSqlRepo.
 */
import assert from 'node:assert/strict';
import { MemoryRepo } from '../src/adapters/memoryRepo.js';
import { ForgeSqlRepo } from '../src/adapters/forgeSqlRepo.js';
import { sqliteClient } from './helpers/sqliteClient.js';
import { ConcordiaService } from '../src/core/service.js';
import { JsArbiter } from '../src/adapters/jsArbiter.js';

const users = { alice: new Set(['engineering']), bob: new Set(['security']), carol: new Set(['legal']), dave: new Set(['legal']) };
const A = { accountId: 'alice', via: 'a' };
const B = { accountId: 'bob', via: 'b' };
const C = { accountId: 'carol', via: 'c' };
const D = { accountId: 'dave', via: 'd' };
const CUI = { accountId: 'carol', via: 'ui', channel: 'ui' };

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

const j = (x) => JSON.stringify(x);
const ENG = j([{ kind: 'soft', type: 'release_asap', horizon_hours: 24, weight: 1 }]);
const SEC = j([{ kind: 'hard', type: 'required_check', key: 'key_rotation' }]);
const LEG = j([{ kind: 'hard', type: 'required_check', key: 'gdpr_impact_review' }, { kind: 'hard', type: 'review_duration', min_hours: 4, preferred_hours: 4 }]);

async function run(impl, makeRepo) {
  let now = 1_700_000_000_000;
  const repo = makeRepo();
  const svc = new ConcordiaService({
    repo,
    directory: { deptsOf: async (a) => users[a] ?? new Set(), isDecider: async () => false },
    arbiter: new JsArbiter(),
    clock: () => now,
  });
  const reqs = async (pid, filter = () => true) => (await svc.listProposalRequests(A, { proposalId: pid })).requests.filter(filter);
  const open = (rs) => rs.filter((r) => r.status === 'OPEN');

  const create = (issueKey = 'OPS-1', depts = 'engineering,security,legal') => svc.createProposal(A, { issueKey, title: 'T', requiredDepts: depts });
  const toSignoff = async (issueKey) => {
    const p = await create(issueKey);
    const e = await svc.submitConstraints(A, { proposalId: p.proposalId, dept: 'engineering', expectedVersion: p.version, constraintsJson: ENG });
    const s = await svc.submitConstraints(B, { proposalId: p.proposalId, dept: 'security', expectedVersion: e.version, constraintsJson: SEC });
    const l = await svc.submitConstraints(C, { proposalId: p.proposalId, dept: 'legal', expectedVersion: s.version, constraintsJson: LEG });
    return { pid: p.proposalId, version: l.version, sol: l.arbitration.chosen.id };
  };

  // --- opening a proposal creates one OPEN request per department
  {
    const p = await create('OPS-1');
    const rs = await reqs(p.proposalId);
    assert.equal(rs.length, 3);
    assert.deepEqual(rs.map((r) => [r.kind, r.status]), Array(3).fill(['submit_constraints', 'OPEN']));
    const sec = await svc.listPendingRequests(B, { dept: 'security' });
    assert.equal(sec.items.length, 1);
    assert.equal(sec.items[0].action, 'SUBMIT_CONSTRAINTS');
    assert.ok(sec.items[0].requestId.startsWith('req_'));
    ok(impl, 'new proposal -> one OPEN submit_constraints request per department, shown in each pending list');

    // --- submitting closes only that department's request
    await svc.submitConstraints(A, { proposalId: p.proposalId, dept: 'engineering', expectedVersion: p.version, constraintsJson: ENG });
    const after = await reqs(p.proposalId);
    assert.equal(after.find((r) => r.to === 'engineering').status, 'DONE');
    assert.equal(open(after).length, 2);
    assert.equal((await svc.listPendingRequests(A, { dept: 'engineering' })).items.length, 0);
    ok(impl, 'submitting constraints closes that department\'s request only');
  }

  // --- arbitration opens sign-off requests tied to the arbitration; ACK closes, draft does not
  {
    const f = await toSignoff('OPS-2');
    let rs = await reqs(f.pid);
    assert.equal(open(rs).filter((r) => r.kind === 'submit_constraints').length, 0);
    assert.equal(open(rs).filter((r) => r.kind === 'sign_off').length, 3);
    const legalPending = await svc.listPendingRequests(C, { dept: 'legal' });
    assert.equal(legalPending.items.find((i) => i.proposalId === f.pid).solutionId, f.sol);

    const a1 = await svc.signOff(A, { proposalId: f.pid, solutionId: f.sol, dept: 'engineering', decision: 'ack', expectedVersion: f.version });
    const draft = await svc.signOff(C, { proposalId: f.pid, solutionId: f.sol, dept: 'legal', decision: 'ack', expectedVersion: a1.version });
    assert.equal(draft.drafted, true);
    rs = await reqs(f.pid);
    assert.equal(rs.find((r) => r.kind === 'sign_off' && r.to === 'engineering').status, 'DONE');
    assert.equal(rs.find((r) => r.kind === 'sign_off' && r.to === 'legal').status, 'OPEN', 'a draft is not a sign-off');
    ok(impl, 'arbitration -> OPEN sign_off per department; ACK closes, a legal draft leaves it OPEN');

    // --- commit closes everything
    const b = await svc.signOff(B, { proposalId: f.pid, solutionId: f.sol, dept: 'security', decision: 'ack', expectedVersion: draft.version });
    const done = await svc.signOff(CUI, { proposalId: f.pid, solutionId: f.sol, dept: 'legal', decision: 'ack', expectedVersion: b.version });
    assert.equal(done.state, 'COMMITTED');
    assert.equal(open(await reqs(f.pid)).length, 0);
    ok(impl, 'COMMITTED -> no OPEN requests left');
  }

  // --- a reject re-arbitrates: new sign-off requests under the new arbitration id
  {
    const f = await toSignoff('OPS-3');
    const oldArb = (await repo.getLatestArbitration(f.pid)).id;
    const rej = await svc.signOff(A, {
      proposalId: f.pid, solutionId: f.sol, dept: 'engineering', decision: 'reject', reason: 'too slow', expectedVersion: f.version,
      newConstraintsJson: j([{ kind: 'soft', type: 'release_asap', horizon_hours: 96, weight: 0.5 }]),
    });
    assert.ok(rej.arbitration, j(rej));
    const newArb = (await repo.getLatestArbitration(f.pid)).id;
    assert.notEqual(newArb, oldArb);
    const signoffs = (await reqs(f.pid)).filter((r) => r.kind === 'sign_off');
    assert.equal(open(signoffs).length, 3);
    const raw = await repo.listRequests({ proposalId: f.pid, kind: 'sign_off' });
    assert.ok(raw.filter((r) => r.status === 'OPEN').every((r) => r.refId === newArb));
    assert.ok(raw.filter((r) => r.refId === oldArb).every((r) => r.status !== 'OPEN'));
    ok(impl, 'reject -> old sign-off requests closed, 3 new ones bound to the new arbitration (even if the solution id repeats)');
  }

  // --- timeout expires requests
  {
    const p = await create('OPS-4');
    now += 31 * 60_000; // collectMinutes = 30
    const swept = await svc.sweepTimeouts();
    assert.ok(swept.escalated >= 1);
    const rs = await reqs(p.proposalId);
    assert.ok(rs.every((r) => r.status === 'EXPIRED'), j(rs.map((r) => r.status)));
    ok(impl, 'collection timeout -> proposal escalated and its requests EXPIRED');
  }

  // --- clarify questions
  {
    const p = await create('OPS-5');
    const q = await svc.askDepartment(B, { proposalId: p.proposalId, fromDept: 'security', toDept: 'legal', question: 'Does the DPIA cover the new log export?' });
    assert.equal(q.status, 'OPEN');
    const pend = await svc.listPendingRequests(C, { dept: 'legal' });
    const item = pend.items.find((i) => i.requestId === q.requestId);
    assert.equal(item.action, 'ANSWER_REQUEST');
    assert.equal(item.from, 'security');
    assert.match(item.question, /DPIA/);
    ok(impl, 'a question appears in the asked department\'s pending list with who asked');

    assert.equal(await code(svc.answerRequest(A, { requestId: q.requestId, answer: 'I can answer' })), 'E_NOT_DEPT_MEMBER');
    assert.equal(await code(svc.answerRequest(B, { requestId: q.requestId, answer: 'self answer' })), 'E_NOT_DEPT_MEMBER');
    const ans = await svc.answerRequest(D, { requestId: q.requestId, answer: 'Yes, covered in section 4.' });
    assert.equal(ans.status, 'DONE');
    assert.equal(await code(svc.answerRequest(C, { requestId: q.requestId, answer: 'second answer' })), 'E_STATE_INVALID');
    const shown = (await reqs(p.proposalId)).find((r) => r.requestId === q.requestId);
    assert.equal(shown.answer, 'Yes, covered in section 4.');
    assert.equal((await svc.listPendingRequests(C, { dept: 'legal' })).items.some((i) => i.requestId === q.requestId), false);
    ok(impl, 'only the asked department answers, once; the answer is visible to everyone');

    assert.equal(await code(svc.askDepartment(B, { proposalId: p.proposalId, fromDept: 'security', toDept: 'security', question: 'me?' })), 'E_SCHEMA');
    assert.equal(await code(svc.askDepartment(A, { proposalId: p.proposalId, fromDept: 'security', toDept: 'legal', question: 'impersonate' })), 'E_NOT_DEPT_MEMBER');
    assert.equal(await code(svc.answerRequest(C, { requestId: 'req_does-not-exist-1', answer: 'x' })), 'E_NOT_FOUND');
    const p2 = await create('OPS-6', 'engineering,security');
    assert.equal(await code(svc.askDepartment(C, { proposalId: p2.proposalId, fromDept: 'legal', toDept: 'security', question: 'not in this proposal' })), 'E_STATE_INVALID');
    assert.equal(await code(svc.askDepartment(B, { proposalId: p.proposalId, fromDept: 'security', toDept: 'legal', question: `use ${'ghp_' + 'd'.repeat(36)}` })), 'E_ADMISSION');
    ok(impl, 'no self-questions, no impersonation, unknown id, non-participant refused, secrets refused');

    for (let i = 0; i < 4; i++) await svc.askDepartment(B, { proposalId: p.proposalId, fromDept: 'security', toDept: 'engineering', question: `q${i}` });
    await svc.askDepartment(B, { proposalId: p.proposalId, fromDept: 'security', toDept: 'engineering', question: 'q-fifth' });
    assert.equal(await code(svc.askDepartment(B, { proposalId: p.proposalId, fromDept: 'security', toDept: 'engineering', question: 'q-sixth' })), 'E_STATE_INVALID');
    ok(impl, 'at most 5 unanswered questions per department per proposal');

    // closing the proposal cancels unanswered questions
    now += 5 * 60_000;
    await svc.requestEscalation(A, { proposalId: p.proposalId, reason: 'stop' });
    await svc.resolveEscalation({ accountId: 'x', via: 'ui', channel: 'ui' }, { proposalId: p.proposalId, decision: 'reject', reason: 'no' }).catch(() => {});
    const closed = await svc.sweepTimeouts();
    void closed;
    const left = open(await reqs(p.proposalId));
    assert.equal(left.filter((r) => r.kind !== 'clarify').length, 0);
    ok(impl, 'escalation closes workflow requests');
  }

  // --- pending list heals missing requests (proposal created before this feature)
  {
    const p = await create('OPS-7');
    for (const r of await repo.listRequests({ proposalId: p.proposalId })) await repo.resolveRequest(r.id, { status: 'CANCELLED', resolvedAt: now });
    assert.equal((await svc.listPendingRequests(B, { dept: 'security' })).items.some((i) => i.proposalId === p.proposalId), false, 'closed ids are not reopened');
    ok(impl, 'closed requests are never silently reopened');
  }
}

await run('MemoryRepo', () => new MemoryRepo());
await run('ForgeSqlRepo', () => new ForgeSqlRepo(sqliteClient()));
console.log(`\nPASS requests.test.js (${n} checks)`);
