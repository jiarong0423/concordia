/**
 * Regression tests for what an independent review found (2026-11-03; the review notes are internal). Each one failed before its fix.
 * Interleaved flows use a repository whose every call yields, so concurrent requests really do overlap.
 */
import assert from 'node:assert/strict';
import { MemoryRepo } from '../src/adapters/memoryRepo.js';
import { ForgeSqlRepo } from '../src/adapters/forgeSqlRepo.js';
import { sqliteClient } from './helpers/sqliteClient.js';
import { ConcordiaService } from '../src/core/service.js';
import { JsArbiter } from '../src/adapters/jsArbiter.js';
import { verifyChain } from '../src/core/auditChain.js';

const people = { alice: ['engineering'], bob: ['security'], carol: ['legal'], pam: ['product'], mallory: ['marketing'], admin: ['engineering', 'security', 'legal', 'product', 'qa', 'marketing', 'support'] };
const directory = { deptsOf: async (a) => new Set(people[a] ?? []), isDecider: async () => false, isAdmin: async (a) => a === 'admin' };
const c = (id, channel = 'ui') => ({ accountId: id, via: id, channel });
const j = JSON.stringify;
const tick = () => new Promise((r) => setImmediate(r));
const slow = (repo) => new Proxy(repo, { get: (t, k) => (typeof t[k] === 'function' ? async (...a) => { await tick(); return t[k](...a); } : t[k]) });
const code = async (p) => { try { await p; } catch (e) { return e.code; } return 'NO_ERROR'; };
let n = 0;
const ok = (name) => console.log(`  ok ${++n} ${name}`);

const make = ({ repo = new MemoryRepo(), jira, clock } = {}) => {
  const svc = new ConcordiaService({ repo, directory, arbiter: new JsArbiter(), jira, ...(clock ? { clock } : {}) });
  return { svc, repo };
};
const SEC = j([{ kind: 'hard', type: 'required_check', key: 'key_rotation' }, { kind: 'hard', type: 'required_check', key: 'pen_test' }]);
const ENG = j([{ kind: 'soft', type: 'release_asap', horizon_hours: 24, weight: 1 }]);
const open2 = async (svc, depts = 'engineering,security') => svc.createProposal(c('alice'), { issueKey: 'OPS-1', title: 'T', requiredDepts: depts });
async function toSignoff(svc) {
  const p = await open2(svc);
  const e = await svc.submitConstraints(c('alice'), { proposalId: p.proposalId, dept: 'engineering', expectedVersion: p.version, constraintsJson: ENG });
  const s = await svc.submitConstraints(c('bob'), { proposalId: p.proposalId, dept: 'security', expectedVersion: e.version, constraintsJson: SEC });
  return { pid: p.proposalId, version: s.version, sol: s.arbitration.chosen.id, checks: s.arbitration.chosen.checks };
}

// 1. a reject must not delete the rejecting department's hard checks
{
  const { svc, repo } = make();
  const f = await toSignoff(svc);
  assert.deepEqual([...f.checks].sort(), ['key_rotation', 'pen_test']);
  const r = await svc.signOff(c('bob'), { proposalId: f.pid, solutionId: f.sol, dept: 'security', decision: 'reject', reason: 'too slow', expectedVersion: f.version, newConstraintsJson: j([{ kind: 'soft', type: 'release_asap', horizon_hours: 96, weight: 0.5 }]) });
  const mine = (await repo.listConstraints(f.pid)).find((x) => x.dept === 'security').constraints;
  assert.equal(mine.filter((x) => x.type === 'required_check' && x.kind === 'hard').length, 2, 'hard checks survive a reject');
  assert.ok(mine.some((x) => x.type === 'release_asap' && x.horizon_hours === 96), 'the revision is added');
  assert.deepEqual([...r.arbitration.chosen.checks].sort(), ['key_rotation', 'pen_test'], 'the next plan still includes the checks');
  ok('reject revises timing without dropping the department\'s hard checks');
}

// 2. two departments submitting at the same moment: someone must still arbitrate
{
  let stuck = 0;
  for (let i = 0; i < 25; i++) {
    const { svc, repo } = make({ repo: slow(new MemoryRepo()) });
    const p = await open2(svc);
    const run = (who, dept, version, cj) => svc.submitConstraints(c(who), { proposalId: p.proposalId, dept, expectedVersion: version, constraintsJson: cj }).catch((e) => ({ error: e.code }));
    await Promise.all([run('alice', 'engineering', 1, ENG), run('bob', 'security', 2, SEC)]);
    const st = (await repo.getProposal(p.proposalId)).state;
    if (st === 'COLLECTING' && (await repo.listConstraints(p.proposalId)).length === 2) stuck += 1;
  }
  assert.equal(stuck, 0, `${stuck} of 25 interleaved runs left both constraints on file with nobody arbitrating`);
  // and if a wake-up is ever lost, the sweeper repairs it
  const { svc, repo } = make();
  const p = await open2(svc);
  for (const [dept, cj] of [['engineering', ENG], ['security', SEC]]) await repo.upsertConstraints({ proposalId: p.proposalId, dept, constraints: JSON.parse(cj), rationale: '', submittedBy: 'x', version: 1 });
  const swept = await svc.sweepTimeouts();
  assert.equal(swept.healed, 1);
  assert.equal((await repo.getProposal(p.proposalId)).state, 'PENDING_SIGNOFF');
  ok('simultaneous submissions always end in an arbitration; the sweeper heals a lost wake-up instead of escalating');
}

// 3. nobody can grow another proposal's audit chain, and reads are not audit events
{
  const { svc, repo } = make();
  const p = await open2(svc);
  const before = (await repo.listAudit(p.proposalId)).length;
  for (let i = 0; i < 10; i++) {
    await code(svc.submitConstraints(c('mallory'), { proposalId: p.proposalId, dept: 'engineering', expectedVersion: 1, constraintsJson: ENG })); // not in engineering
    await code(svc.getAuditTrail(c('mallory'), { proposalId: p.proposalId }));
    await code(svc.submitConstraints(c('mallory'), { proposalId: 'prp_does-not-exist-1', dept: 'engineering', expectedVersion: 1, constraintsJson: ENG }));
  }
  assert.equal((await repo.listAudit(p.proposalId)).length, before, 'a stranger leaves no trace on the chain');
  assert.equal((await repo.listAudit('prp_does-not-exist-1')).length, 0, 'an invented id does not create a chain');
  const global = (await repo.listAudit(null)).length;
  for (let i = 0; i < 10; i++) await svc.getBoard(c('alice'), { issueKey: 'OPS-1' });
  assert.equal((await repo.listAudit(null)).length, global, 'polling the board writes nothing to the audit log');
  const mine = await svc.getBoard(c('alice'), { issueKey: 'OPS-1' });
  assert.equal(mine.proposals[0].chain.valid, true);
  ok('denied callers and invented ids leave no audit rows; read-only tools are not audited');
}

// 4. the global audit chain (no proposal) cannot fork under concurrency
{
  const repo = new ForgeSqlRepo(sqliteClient());
  await Promise.all(Array.from({ length: 12 }, (_, i) => repo.appendAudit({ id: `evt_g${String(i).padStart(3, '0')}`, proposalId: null, at: 5, actor: 'u', via: 'v', tool: 't', result: 'ok', version: null })));
  const list = await repo.listAudit(null);
  assert.equal(list.length, 12);
  assert.equal(verifyChain(list).valid, true, 'one linear chain');
  ok('12 concurrent appends to the global audit chain stay one valid chain');
}

// 5. a sign-off is recorded before it counts: with the audit store down it is refused, nothing commits and Jira is not told
//    (2026-12-14, red team R4 G03: a sign-off whose record could not be written still counted). Other actions stay best-effort.
{
  const repo = new MemoryRepo();
  const realAppend = repo.appendAudit.bind(repo);
  let down = false;
  repo.appendAudit = async (e) => { if (down) throw new Error('audit store down'); return realAppend(e); };
  let committed = 0;
  const { svc } = make({ repo, jira: { comment: async () => {}, onCommitted: async () => { committed += 1; }, onEscalated: async () => {} } });
  const f = await toSignoff(svc);
  const a = await svc.signOff(c('alice'), { proposalId: f.pid, solutionId: f.sol, dept: 'engineering', decision: 'ack', expectedVersion: f.version });
  down = true;
  const keepErr = console.error; console.error = () => {};
  let refused = null;
  try {
    await svc.signOff(c('bob'), { proposalId: f.pid, solutionId: f.sol, dept: 'security', decision: 'ack', expectedVersion: a.version });
  } catch (e) { refused = e; } finally { console.error = keepErr; }
  assert.ok(refused, 'a sign-off whose record could not be written was accepted');
  assert.notEqual((await repo.getProposal(f.pid)).state, 'COMMITTED');
  assert.equal(committed, 0, 'Jira was told about a commit that is not on record');
  down = false;
  const b = await svc.signOff(c('bob'), { proposalId: f.pid, solutionId: f.sol, dept: 'security', decision: 'ack', expectedVersion: (await repo.getProposal(f.pid)).version });
  assert.equal(b.state, 'COMMITTED');
  assert.equal(committed, 1, 'Jira is told once');
  ok('a sign-off is refused while its record cannot be written, and commits once it can');
}

// 6. sign-offs that overlap still commit
{
  let stuck = 0;
  for (let i = 0; i < 25; i++) {
    const { svc, repo } = make({ repo: slow(new MemoryRepo()) });
    const f = await toSignoff(svc);
    const ack = (who, dept, v) => svc.signOff(c(who), { proposalId: f.pid, solutionId: f.sol, dept, decision: 'ack', expectedVersion: v }).catch((e) => ({ error: e.code }));
    await Promise.all([ack('alice', 'engineering', f.version), ack('bob', 'security', f.version + 1)]);
    await svc.sweepTimeouts();
    if ((await repo.getProposal(f.pid)).state !== 'COMMITTED') stuck += 1;
  }
  assert.equal(stuck, 0, `${stuck} of 25 overlapping sign-off runs never committed`);
  ok('overlapping sign-offs always end COMMITTED (directly or by the sweeper)');
}

// 7. a stale version must not half-apply a scope change
{
  const { svc, repo } = make();
  const p = await open2(svc, 'engineering,security,legal');
  const s = await svc.submitConstraints(c('bob'), { proposalId: p.proposalId, dept: 'security', expectedVersion: 1, constraintsJson: SEC });
  void s;
  const before = JSON.stringify((await repo.listConstraints(p.proposalId)).map((x) => [x.dept, x.constraints]));
  assert.equal(await code(svc.proposeScope(c('bob'), { proposalId: p.proposalId, expectedVersion: 1, removeDepts: 'security', reason: 'we are done' })), 'E_VERSION_CONFLICT');
  const prop = await repo.getProposal(p.proposalId);
  assert.deepEqual([prop.requiredDepts, prop.scopeRev, prop.state], [['engineering', 'security', 'legal'], 0, 'COLLECTING']);
  assert.equal(JSON.stringify((await repo.listConstraints(p.proposalId)).map((x) => [x.dept, x.constraints])), before, 'constraints untouched');
  assert.ok((await repo.listScopeRevisions(p.proposalId)).every((r) => r.status !== 'ACTIVE'), 'no revision left active');
  ok('a stale version leaves the scope, the constraints and the revision history exactly as they were');
}

// 8. a reject that would make the proposal impossible is refused, not stored
{
  const { svc, repo } = make();
  const f = await toSignoff(svc);
  const past = (h) => new Date(Date.now() - h * 3600_000).toISOString();
  const err = await code(svc.signOff(c('alice'), { proposalId: f.pid, solutionId: f.sol, dept: 'engineering', decision: 'reject', reason: 'impossible window', expectedVersion: f.version, newConstraintsJson: j([{ kind: 'hard', type: 'release_window', earliest: past(48), latest: past(24) }]) }));
  assert.equal(err, 'E_HARD_CONFLICT');
  assert.equal((await repo.getProposal(f.pid)).state, 'PENDING_SIGNOFF', 'the proposal lives on');
  const arb = await repo.getLatestArbitration(f.pid);
  assert.equal((await repo.listSignoffs(arb.id)).filter((x) => x.decision === 'reject').length, 0, 'no reject is on file');
  ok('an impossible revision is refused before it can end the proposal');
}

// 9. personal data that gets longer when masked cannot overflow a column
{
  const { svc } = make();
  const mails = Array.from({ length: 17 }, (_, i) => `a${i}@b.co`).join(" ");
  assert.ok(mails.length < 200, `input is ${mails.length} chars`);
  assert.equal(await code(svc.createProposal(c('alice'), { issueKey: 'OPS-1', title: mails, requiredDepts: 'engineering,security' })), 'E_SCHEMA');
  assert.ok((await svc.createProposal(c('alice'), { issueKey: 'OPS-1', title: 'a normal title', requiredDepts: 'engineering,security' })).proposalId);
  ok('a title that grows past the column limit once emails are masked is refused with a clear error');
}

// 10. look-alike letters do not slip past the secret scan
{
  const { svc } = make();
  const full = (t) => [...t].map((ch) => (ch.charCodeAt(0) >= 33 && ch.charCodeAt(0) <= 126 ? String.fromCharCode(ch.charCodeAt(0) + 0xfee0) : ch)).join('');
  const p = await open2(svc);
  const secret = full(`ghp_${'a'.repeat(36)}`);
  assert.equal(await code(svc.submitConstraints(c('alice'), { proposalId: p.proposalId, dept: 'engineering', expectedVersion: 1, constraintsJson: ENG, rationale: `use ${secret}` })), 'E_ADMISSION');
  ok('a secret typed with full-width letters is refused');
}

// 11. people-only steps and bounded drafts
{
  const { svc, repo } = make();
  const p = await svc.createProposal(c('admin'), { issueKey: 'OPS-2', title: 'T', requiredDepts: 'engineering,security,legal' });
  const e = await svc.submitConstraints(c('alice'), { proposalId: p.proposalId, dept: 'engineering', expectedVersion: p.version, constraintsJson: ENG });
  const s = await svc.submitConstraints(c('bob'), { proposalId: p.proposalId, dept: 'security', expectedVersion: e.version, constraintsJson: SEC });
  const l = await svc.submitConstraints(c('carol'), { proposalId: p.proposalId, dept: 'legal', expectedVersion: s.version, constraintsJson: j([{ kind: 'hard', type: 'review_duration', min_hours: 4, preferred_hours: 4 }]) });
  const sol = l.arbitration.chosen.id;
  const agent = { accountId: 'carol', via: 'agent', channel: 'api' };
  for (let i = 0; i < 6; i++) await svc.signOff(agent, { proposalId: p.proposalId, solutionId: sol, dept: 'legal', decision: 'ack', expectedVersion: l.version });
  const arb = await repo.getLatestArbitration(p.proposalId);
  assert.equal((await repo.listSignoffs(arb.id)).filter((x) => x.status === 'draft').length, 1, 'repeated drafts are one draft');
  assert.equal(await code(svc.signOff(agent, { proposalId: p.proposalId, solutionId: sol, dept: 'legal', decision: 'reject', reason: 'no', expectedVersion: l.version, newConstraintsJson: ENG })), 'E_FORBIDDEN');
  ok('an agent cannot reject for a department that needs a person, and repeated drafts do not pile up');
}

// 12. a department only sets the kinds of constraint its role allows
{
  const { svc } = make();
  const p = await open2(svc, 'engineering,security,legal');
  const err = await code(svc.submitConstraints(c('carol'), { proposalId: p.proposalId, dept: 'legal', expectedVersion: 1, constraintsJson: ENG }));
  assert.equal(err, 'E_NOT_DEPT_MEMBER', 'legal cannot set release timing through the generic path');
  ok('the generic submit path enforces the same role boundaries as the typed actions');
}

// 13. who can open proposals, and how many
{
  const { svc } = make();
  assert.equal(await code(svc.createProposal(c('pam'), { issueKey: 'OPS-3', title: 'spam', requiredDepts: 'security,legal' })), 'E_NOT_DEPT_MEMBER', 'must include your own department');
  for (let i = 0; i < 5; i++) await svc.createProposal(c('alice'), { issueKey: 'OPS-3', title: `p${i}`, requiredDepts: 'engineering,security' });
  assert.equal(await code(svc.createProposal(c('alice'), { issueKey: 'OPS-3', title: 'p6', requiredDepts: 'engineering,security' })), 'E_STATE_INVALID', 'at most five open ones');
  ok('a proposal must include its creator\'s department, and one person cannot flood an issue');
}

// 14. the live proposal is never pushed off the board
{
  const { svc } = make();
  const real = await svc.createProposal(c('alice'), { issueKey: 'OPS-4', title: 'the real one', requiredDepts: 'engineering,security' });
  for (const who of ['alice', 'bob', 'admin']) for (let i = 0; i < (who === 'alice' ? 4 : 5); i++) await svc.createProposal(c(who), { issueKey: 'OPS-4', title: `junk ${who} ${i}`, requiredDepts: who === 'bob' ? 'security,legal' : 'engineering,security' });
  const board = await svc.getBoard(c('alice'), { issueKey: 'OPS-4' });
  assert.ok(board.proposals.some((p) => p.proposalId === real.proposalId), 'the real proposal is still shown');
  assert.deepEqual([board.proposals.length, board.hidden], [10, 5], 'every open proposal the viewer is part of is shown; the others are only counted');
  assert.ok(board.proposals.every((p, i, a) => i === 0 || a[i - 1].createdAt <= p.createdAt));
  ok('every open proposal is on the board, so nothing live can be pushed off');
}

// 15. one broken proposal does not stop the sweeper
{
  let now = 1_700_000_000_000;
  const repo = new MemoryRepo();
  const { svc } = make({ repo, clock: () => now });
  const a = await open2(svc), b = await open2(svc);
  const real = repo.updateProposal.bind(repo);
  repo.updateProposal = async (id, v, u) => { if (id === a.proposalId && u.state === 'ESCALATED') throw new Error('boom'); return real(id, v, u); };
  now += 31 * 60_000;
  const out = await svc.sweepTimeouts();
  assert.equal(out.failed, 1);
  assert.equal((await repo.getProposal(b.proposalId)).state, 'ESCALATED', 'the other proposal was still handled');
  ok('the sweeper reports a failure and carries on with the rest');
}

// 16. audit order comes from the chain, not from the row counter
{
  const client = sqliteClient();
  const repo = new ForgeSqlRepo(client);
  for (let i = 0; i < 6; i++) await repo.appendAudit({ id: `evt_o${i}`, proposalId: 'prp_ordertest1', at: 1, actor: 'u', via: 'v', tool: `t${i}`, result: 'ok', version: i });
  client.db.exec('UPDATE audit_log SET seq = 1000 - seq');
  const list = await repo.listAudit('prp_ordertest1');
  assert.deepEqual(list.map((e) => e.tool), ['t0', 't1', 't2', 't3', 't4', 't5']);
  assert.equal(verifyChain(list).valid, true);
  ok('audit events are read back in chain order even if the row counter is not monotonic');
}

console.log(`\nPASS hardening.test.js (${n} checks)`);
