/**
 * G9: department registry. Six departments in one proposal, capability checks,
 * human-confirmation departments, and registry validation.
 */
import assert from 'node:assert/strict';
import { createApp } from '../src/app.js';
import { createRegistry, DEFAULT_DEPARTMENTS } from '../src/core/departments.js';
import { createGroupDirectory } from '../src/adapters/groupDirectory.js';
import { MemoryRepo } from '../src/adapters/memoryRepo.js';
import { JsArbiter } from '../src/adapters/jsArbiter.js';

let n = 0;
const ok = (name) => console.log(`  ok ${++n} ${name}`);

// --- registry validation
{
  const reg = createRegistry();
  assert.deepEqual(reg.keys, DEFAULT_DEPARTMENTS.map((d) => d.key));
  assert.equal(reg.humanConfirm('legal'), true);
  assert.equal(reg.humanConfirm('marketing'), false);
  assert.equal(reg.can('qa', 'required_checks'), true);
  assert.equal(reg.can('marketing', 'required_checks'), true); // business checks (brand review, launch announcement), 2026-11-09
  assert.equal(reg.can('legal', 'required_checks'), false);
  assert.equal(reg.groupMap()['concordia-marketing'], 'marketing');
  assert.deepEqual(reg.sortKeys(['legal', 'product', 'qa']), ['product', 'qa', 'legal']);
  const bad = (list, re) => assert.throws(() => createRegistry(list), (e) => e.code === 'E_SCHEMA' && re.test(e.message));
  bad([{ key: 'a', group: 'g1' }], /at least two/);
  bad([{ key: 'ok1', group: 'g1' }, { key: 'ok1', group: 'g2' }], /duplicate key/);
  bad([{ key: 'ok1', group: 'g1' }, { key: 'ok2', group: 'g1' }], /mapped twice/);
  bad([{ key: 'Bad Key', group: 'g1' }, { key: 'ok2', group: 'g2' }], /must match/);
  bad([{ key: 'ok1', group: 'g1', can: ['fly'] }, { key: 'ok2', group: 'g2' }], /unknown capability/);
  bad([{ key: 'ok1', group: 'g1', weight: 0 }, { key: 'ok2', group: 'g2' }], /weight/);
  ok('registry: defaults, lookups, and every kind of invalid list is refused');
}

const GROUPS = {
  pam: ['concordia-product'], alice: ['concordia-eng'], quinn: ['concordia-qa'], bob: ['concordia-sec'],
  carol: ['concordia-legal'], maya: ['concordia-marketing'], sam: ['concordia-support'],
  multi: ['concordia-qa', 'concordia-sec'], nobody: ['unrelated'],
};
const repo = new MemoryRepo();
const app = createApp({ repo, directory: createGroupDirectory({ lookupGroups: async (id) => GROUPS[id] ?? [] }), arbiter: new JsArbiter() });
const act = (key, payload, accountId) => app.handleAction(payload, { moduleKey: key, accountId });
const ui = (payload, accountId) => app.handleUiResolver({ call: 'signOff', payload, context: { accountId } });

// --- groups map to the right departments
{
  const dir = createGroupDirectory({ lookupGroups: async (id) => GROUPS[id] ?? [] });
  assert.deepEqual([...(await dir.deptsOf('maya'))], ['marketing']);
  assert.deepEqual([...(await dir.deptsOf('multi'))].sort(), ['qa', 'security']);
  assert.equal((await dir.deptsOf('nobody')).size, 0);
  ok('Jira groups map to the registry departments; unknown groups map to nothing');
}

// --- six departments reach COMMITTED with typed actions only
{
  const depts = 'product,engineering,qa,security,legal,marketing';
  const c = await act('create-proposal-action', { issueKey: 'OPS-20', title: 'Launch', requiredDepts: depts }, 'pam');
  assert.deepEqual(c.requiredDepts, ['product', 'engineering', 'qa', 'security', 'legal', 'marketing']);
  let v = c.version;
  const steps = [
    ['submit-release-window-action', { urgency: 'normal' }, 'pam'],
    ['submit-release-window-action', { urgency: 'hotfix' }, 'alice'],
    ['submit-required-checks-action', { checks: 'pen_test' }, 'quinn'],
    ['submit-required-checks-action', { checks: 'key_rotation' }, 'bob'],
    ['submit-review-requirement-action', { minReviewHours: 4, preferredReviewHours: 24, gdprImpact: true }, 'carol'],
    ['submit-release-window-action', { urgency: 'low', earliestIso: new Date(Date.now() - 3_600_000).toISOString(), latestIso: new Date(Date.now() + 60 * 3_600_000).toISOString() }, 'maya'],
  ];
  let last;
  for (const [key, extra, who] of steps) {
    last = await act(key, { proposalId: c.proposalId, expectedVersion: v, ...extra }, who);
    assert.ok(!last.error, `${key} by ${who}: ${JSON.stringify(last)}`);
    v = last.version;
  }
  assert.deepEqual(last.pendingDepts, [], JSON.stringify(last));
  const sol = last.arbitration.chosen.id;
  for (const [dept, who] of [['product', 'pam'], ['engineering', 'alice'], ['qa', 'quinn'], ['security', 'bob'], ['marketing', 'maya']]) {
    const r = await act('sign-off-action', { proposalId: c.proposalId, solutionId: sol, dept, decision: 'ack', expectedVersion: v }, who);
    assert.ok(!r.error, JSON.stringify(r));
    v = r.version;
  }
  const draft = await act('draft-signoff-action', { proposalId: c.proposalId, solutionId: sol, expectedVersion: v }, 'carol');
  assert.equal(draft.drafted, true, JSON.stringify(draft));
  const done = await ui({ proposalId: c.proposalId, solutionId: sol, dept: 'legal', decision: 'ack', expectedVersion: draft.version }, 'carol');
  assert.equal(done.state, 'COMMITTED', JSON.stringify(done));
  assert.equal(Object.keys(done.plan.approvals).length, 6);
  const trail = await act('get-audit-action', { proposalId: c.proposalId }, 'pam');
  assert.equal(trail.chain.valid, true);
  ok('six departments: typed constraints -> arbitration -> 5 direct ACKs + legal draft -> human sign-off -> COMMITTED');
}

// --- capabilities and identity
{
  const c = await act('create-proposal-action', { issueKey: 'OPS-21', title: 'T', requiredDepts: 'engineering,qa,marketing' }, 'alice');
  const base = { proposalId: c.proposalId, expectedVersion: c.version };
  assert.equal((await act('submit-required-checks-action', { ...base, checks: 'pen_test' }, 'alice')).error.code, 'E_NOT_DEPT_MEMBER', 'engineering has no required_checks capability (marketing does since 2026-11-09: brand review, launch announcement)');
  assert.equal((await act('submit-release-window-action', { ...base }, 'quinn')).error.code, 'E_NOT_DEPT_MEMBER', 'qa has no release_window capability');
  assert.equal((await act('submit-review-requirement-action', { ...base, minReviewHours: 4 }, 'bob')).error.code, 'E_NOT_DEPT_MEMBER');
  assert.equal((await act('submit-release-window-action', { ...base }, 'nobody')).error.code, 'E_NOT_DEPT_MEMBER');
  const amb = await act('submit-required-checks-action', { ...base, checks: 'pen_test' }, 'multi');
  assert.equal(amb.error.code, 'E_SCHEMA');
  assert.match(amb.error.message, /pass `dept`/);
  const picked = await act('submit-required-checks-action', { ...base, checks: 'pen_test', dept: 'qa' }, 'multi');
  assert.ok(!picked.error, JSON.stringify(picked));
  assert.equal((await act('submit-required-checks-action', { ...base, checks: 'pen_test', dept: 'legal' }, 'multi')).error.code, 'E_NOT_DEPT_MEMBER');
  assert.equal((await act('draft-signoff-action', { proposalId: c.proposalId, solutionId: 's001-r1', expectedVersion: 1 }, 'alice')).error.code, 'E_NOT_DEPT_MEMBER', 'only human-confirmation departments draft');
  assert.equal((await act('create-proposal-action', { issueKey: 'OPS-22', title: 'T', requiredDepts: 'engineering,finance' }, 'alice')).error.code, 'E_SCHEMA', 'unknown department');
  ok('capabilities: wrong department refused, several matching departments need `dept`, unknown department refused');
}

// --- a custom registry works end to end without touching code
{
  const departments = [
    { key: 'ops', group: 'g-ops', can: ['release_window'] },
    { key: 'risk', group: 'g-risk', can: ['required_checks'], weight: 2, humanConfirm: true },
  ];
  const map = { oscar: ['g-ops'], rita: ['g-risk'] };
  const a2 = createApp({ repo: new MemoryRepo(), departments, directory: createGroupDirectory({ registry: createRegistry(departments), lookupGroups: async (id) => map[id] ?? [] }), arbiter: new JsArbiter() });
  const x = (key, payload, who) => a2.handleAction(payload, { moduleKey: key, accountId: who });
  const c = await x('create-proposal-action', { issueKey: 'OPS-30', title: 'T', requiredDepts: 'ops,risk' }, 'oscar');
  assert.ok(c.proposalId, JSON.stringify(c));
  const e = await x('submit-release-window-action', { proposalId: c.proposalId, expectedVersion: c.version }, 'oscar');
  const r = await x('submit-required-checks-action', { proposalId: c.proposalId, expectedVersion: e.version, checks: 'dpia' }, 'rita');
  const sol = r.arbitration.chosen.id;
  const d = await x('draft-signoff-action', { proposalId: c.proposalId, solutionId: sol, expectedVersion: r.version }, 'rita');
  assert.equal(d.drafted, true, JSON.stringify(d));
  ok('custom registry (ops, risk) works with no code change; risk is human-confirm');
}

console.log(`\nPASS departments.test.js (${n} checks)`);
