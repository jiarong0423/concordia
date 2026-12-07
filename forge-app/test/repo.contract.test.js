/**
 * G3: one contract suite, two implementations.
 *   - MemoryRepo (reference)
 *   - ForgeSqlRepo over node:sqlite through a small test-only dialect shim
 *
 * What this proves: parameter order, row mapping, optimistic locking, ordering
 * and the full service flow on top of the SQL repo.
 * What it does NOT prove: MySQL syntax acceptance by Forge SQL. The shim only
 * rewrites the AUTO_INCREMENT column; everything else runs as written, but run
 * `forge tunnel`/deploy to confirm on a real site.
 */
import assert from 'node:assert/strict';
import { MemoryRepo } from '../src/adapters/memoryRepo.js';
import { ForgeSqlRepo } from '../src/adapters/forgeSqlRepo.js';
import { sqliteClient } from './helpers/sqliteClient.js';
import { ConcordiaService } from '../src/core/service.js';
import { JsArbiter } from '../src/adapters/jsArbiter.js';

const FACTORIES = { MemoryRepo: () => new MemoryRepo(), ForgeSqlRepo: () => new ForgeSqlRepo(sqliteClient()) };

const baseProposal = (id, over = {}) => ({
  id,
  issueKey: 'OPS-1',
  title: 'T',
  summary: '',
  requiredDepts: ['engineering', 'security', 'legal'],
  state: 'COLLECTING',
  version: 1,
  round: 0,
  createdBy: 'alice',
  createdAt: 1000,
  collectDueAt: 5000,
  signoffDueAt: null,
  outcome: null,
  scopeRev: 0,
  ...over,
});

const rejects = async (fn, code) => {
  try {
    await fn();
  } catch (e) {
    assert.equal(e.code, code, `expected ${code}, got ${e.code ?? e}`);
    return;
  }
  assert.fail(`expected ${code}`);
};

let checks = 0;
const ok = (impl, name) => console.log(`  ok ${++checks} [${impl}] ${name}`);

async function contract(impl, make) {
  // create / get / null handling
  {
    const r = make();
    await r.createProposal(baseProposal('prp_a'));
    const got = await r.getProposal('prp_a');
    assert.deepEqual(got, baseProposal('prp_a'));
    assert.equal(await r.getProposal('prp_missing'), null);
    ok(impl, 'create/get round-trips every field, missing id -> null');
  }
  // update bumps version, merges, keeps untouched fields
  {
    const r = make();
    await r.createProposal(baseProposal('prp_a'));
    const u = await r.updateProposal('prp_a', 1, { state: 'ARBITRATED', outcome: { plan: { x: 1 } } });
    assert.equal(u.version, 2);
    const got = await r.getProposal('prp_a');
    assert.equal(got.state, 'ARBITRATED');
    assert.equal(got.round, 0);
    assert.equal(got.collectDueAt, 5000);
    assert.deepEqual(got.outcome, { plan: { x: 1 } });
    const cleared = await r.updateProposal('prp_a', 2, { signoffDueAt: null, collectDueAt: null });
    assert.equal(cleared.collectDueAt, null);
    ok(impl, 'update merges, bumps version, can null a due date');
  }
  // OCC: stale version and not-found
  {
    const r = make();
    await r.createProposal(baseProposal('prp_a'));
    await r.updateProposal('prp_a', 1, { round: 1 });
    await rejects(() => r.updateProposal('prp_a', 1, { round: 2 }), 'E_VERSION_CONFLICT');
    await rejects(() => r.updateProposal('prp_zzz', 1, {}), 'E_NOT_FOUND');
    ok(impl, 'stale version -> VERSION_CONFLICT, unknown id -> NOT_FOUND');
  }
  // OCC under concurrency: exactly one winner
  {
    const r = make();
    await r.createProposal(baseProposal('prp_a'));
    const results = await Promise.allSettled([
      r.updateProposal('prp_a', 1, { round: 1 }),
      r.updateProposal('prp_a', 1, { round: 2 }),
    ]);
    const won = results.filter((x) => x.status === 'fulfilled');
    const lost = results.filter((x) => x.status === 'rejected');
    assert.equal(won.length, 1);
    assert.equal(lost.length, 1);
    assert.equal(lost[0].reason.code, 'E_VERSION_CONFLICT');
    assert.equal((await r.getProposal('prp_a')).version, 2);
    ok(impl, 'two concurrent writers: one wins, one gets VERSION_CONFLICT');
  }
  // list by state
  {
    const r = make();
    await r.createProposal(baseProposal('prp_1', { state: 'COLLECTING' }));
    await r.createProposal(baseProposal('prp_2', { state: 'PENDING_SIGNOFF' }));
    await r.createProposal(baseProposal('prp_3', { state: 'COMMITTED' }));
    const open = await r.listProposalsByState(['COLLECTING', 'PENDING_SIGNOFF']);
    assert.deepEqual(open.map((p) => p.id).sort(), ['prp_1', 'prp_2']);
    assert.deepEqual(await r.listProposalsByState([]), []);
    ok(impl, 'listProposalsByState filters; empty list -> []');
  }
  // constraints upsert replaces per (proposal, dept)
  {
    const r = make();
    const c1 = [{ kind: 'hard', type: 'required_check', key: 'dpia', weight: 1 }];
    const c2 = [{ kind: 'soft', type: 'release_asap', horizon_hours: 24, weight: 1 }];
    await r.upsertConstraints({ proposalId: 'prp_a', dept: 'legal', constraints: c1, rationale: 'x', submittedBy: 'carol', version: 2 });
    await r.upsertConstraints({ proposalId: 'prp_a', dept: 'engineering', constraints: c2, rationale: '', submittedBy: 'alice', version: 3 });
    await r.upsertConstraints({ proposalId: 'prp_a', dept: 'legal', constraints: c2, rationale: 'y', submittedBy: 'carol', version: 4 });
    const list = (await r.listConstraints('prp_a')).sort((a, b) => a.dept.localeCompare(b.dept));
    assert.equal(list.length, 2);
    assert.deepEqual(list[1].constraints, c2);
    assert.equal(list[1].rationale, 'y');
    assert.equal(list[1].version, 4);
    assert.deepEqual(await r.listConstraints('prp_none'), []);
    ok(impl, 'upsertConstraints replaces same dept, keeps others');
  }
  // arbitrations: latest = last saved; signoffs and audit keep insertion order even with equal timestamps
  {
    const r = make();
    assert.equal(await r.getLatestArbitration('prp_a'), null);
    await r.saveArbitration({ id: 'arb_1', proposalId: 'prp_a', version: 3, input: { n: 1 }, result: { chosen: { id: 's001-r1' } }, createdAt: 10 });
    await r.saveArbitration({ id: 'arb_2', proposalId: 'prp_a', version: 3, input: { n: 2 }, result: { chosen: { id: 's002-r1' } }, createdAt: 10 });
    const latest = await r.getLatestArbitration('prp_a');
    assert.equal(latest.id, 'arb_2');
    assert.deepEqual(latest.input, { n: 2 });
    ok(impl, 'latest arbitration = last saved, even at same version and time');

    for (const [i, dept] of ['engineering', 'security', 'legal'].entries()) {
      await r.addSignoff({ id: `sig_${i}`, arbitrationId: 'arb_2', proposalId: 'prp_a', dept, solutionId: 's002-r1', decision: 'ack', accountId: dept, reason: '', status: 'final', createdAt: 77 });
    }
    assert.deepEqual((await r.listSignoffs('arb_2')).map((s) => s.dept), ['engineering', 'security', 'legal']);
    assert.deepEqual(await r.listSignoffs('arb_none'), []);
    ok(impl, 'signoffs keep insertion order at equal timestamps');

    for (let i = 0; i < 12; i++) {
      await r.appendAudit({ id: `evt_${i}`, proposalId: 'prp_a', at: 99, actor: 'u', via: 'v', tool: `t${i}`, result: 'ok', version: i % 2 ? null : i });
    }
    const audit = await r.listAudit('prp_a');
    assert.deepEqual(audit.map((e) => e.tool), Array.from({ length: 12 }, (_, i) => `t${i}`));
    assert.equal(audit[1].version, null);
    assert.equal(audit[2].version, 2);
    assert.deepEqual(await r.listAudit('prp_none'), []);
    ok(impl, 'audit keeps insertion order at equal timestamps; null version preserved');
  }
}

// --- full service flow on the SQL repo (mirrors e2e.test.js)
async function serviceFlow(impl, make) {
  const users = {
    'alice-eng': new Set(['engineering']),
    'bob-sec': new Set(['security']),
    'carol-legal': new Set(['legal']),
  };
  const directory = { deptsOf: async (a) => users[a] ?? new Set(), isDecider: async () => false };
  const svc = new ConcordiaService({ repo: make(), directory, arbiter: new JsArbiter() });
  const A = { accountId: 'alice-eng', via: 'a' };
  const B = { accountId: 'bob-sec', via: 'b' };
  const C = { accountId: 'carol-legal', via: 'c', channel: 'ui' };

  const p = await svc.createProposal(A, { issueKey: 'OPS-142', title: 'Hotfix', requiredDepts: 'engineering,security,legal' });
  const e = await svc.submitConstraints(A, {
    proposalId: p.proposalId, dept: 'engineering', expectedVersion: p.version,
    constraintsJson: JSON.stringify([{ kind: 'soft', type: 'release_asap', horizon_hours: 24, weight: 1.0 }]),
  });
  const s = await svc.submitConstraints(B, {
    proposalId: p.proposalId, dept: 'security', expectedVersion: e.version,
    constraintsJson: JSON.stringify([{ kind: 'hard', type: 'required_check', key: 'key_rotation' }]),
  });
  const l = await svc.submitConstraints(C, {
    proposalId: p.proposalId, dept: 'legal', expectedVersion: s.version,
    constraintsJson: JSON.stringify([
      { kind: 'hard', type: 'required_check', key: 'gdpr_impact_review' },
      { kind: 'hard', type: 'review_duration', min_hours: 4, preferred_hours: 4 },
      { kind: 'soft', type: 'review_duration', min_hours: 4, preferred_hours: 24, weight: 1.0 },
    ]),
  });
  const sol = l.arbitration.chosen.id;
  const a1 = await svc.signOff(A, { proposalId: p.proposalId, solutionId: sol, dept: 'engineering', decision: 'ack', expectedVersion: l.version });
  const a2 = await svc.signOff(B, { proposalId: p.proposalId, solutionId: sol, dept: 'security', decision: 'ack', expectedVersion: a1.version });
  const a3 = await svc.signOff(C, { proposalId: p.proposalId, solutionId: sol, dept: 'legal', decision: 'ack', expectedVersion: a2.version });
  assert.equal(a3.state, 'COMMITTED', JSON.stringify(a3));
  assert.deepEqual(Object.keys(a3.plan.approvals).sort(), ['engineering', 'legal', 'security']);
  const st = await svc.getArbitrationStatus(A, { proposalId: p.proposalId });
  assert.equal(st.state, 'COMMITTED');
  const audit = await svc.getAuditTrail(A, { proposalId: p.proposalId });
  assert.ok(audit.events.length >= 9, `audit events: ${audit.events.length}`);
  ok(impl, `service flow create -> arbitrate -> 3 sign-offs -> COMMITTED (${audit.events.length} audit events)`);
}

for (const [impl, make] of Object.entries(FACTORIES)) {
  await contract(impl, make);
  await serviceFlow(impl, make);
}
console.log(`\nPASS repo.contract.test.js (${checks} checks)`);
