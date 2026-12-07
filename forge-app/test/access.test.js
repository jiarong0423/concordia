/**
 * G24: access without pre-made Jira groups. A fresh site works: the site administrator
 * assigns people (or takes every role in demo mode) from the panel; agents cannot.
 * Same scenarios on both repositories.
 */
import assert from 'node:assert/strict';
import { createApp } from '../src/app.js';
import { createAccessDirectory } from '../src/adapters/accessDirectory.js';
import { MemoryRepo } from '../src/adapters/memoryRepo.js';
import { ForgeSqlRepo } from '../src/adapters/forgeSqlRepo.js';
import { sqliteClient } from './helpers/sqliteClient.js';
import { JsArbiter } from '../src/adapters/jsArbiter.js';
import { verifyChain } from '../src/core/auditChain.js';

let n = 0;
const ok = (impl, name) => console.log(`  ok ${++n} [${impl}] ${name}`);

async function run(impl, makeRepo) {
  const errors = [];
  const repo = makeRepo();
  let groups = {};
  let siteAdmins = new Set(['judge']);
  const directory = createAccessDirectory({
    repo,
    lookupGroups: async (id) => groups[id] ?? [],
    siteAdmin: async (id) => siteAdmins.has(id),
    ttlMs: 0,
    onError: (e) => errors.push(String(e?.message ?? e)),
  });
  const app = createApp({ repo, directory, arbiter: new JsArbiter() });
  const act = (key, payload, accountId) => app.handleAction(payload, { moduleKey: key, accountId });
  const ui = (call, payload, accountId) => app.handleUiResolver({ call, payload: payload ?? {}, context: { accountId } });
  const ACC = (x) => `acct-${x}-000000`; // valid account id shape

  // --- a fresh site: nobody has a department, only the site administrator can fix that
  {
    const j = await act('who-am-i-action', {}, 'judge');
    assert.deepEqual([j.departments, j.isAdministrator], [[], true]);
    assert.ok(j.availableDepartments.some((d) => d.key === 'legal' && d.humanConfirm));
    const m = await act('who-am-i-action', {}, 'mallory');
    assert.deepEqual([m.departments, m.isAdministrator], [[], false]);
    const early = await act('create-proposal-action', { issueKey: 'OPS-1', title: 'T', requiredDepts: 'engineering,security' }, 'judge');
    assert.equal(early.error.code, 'E_NOT_DEPT_MEMBER');
    ok(impl, 'fresh site: nobody has a department yet; the site administrator is recognised');
  }

  // --- only a person in the panel, and only an administrator
  {
    assert.equal((await ui('addMember', { accountId: ACC('alice'), dept: 'engineering' }, 'mallory')).error.code, 'E_FORBIDDEN');
    assert.equal((await ui('listMembers', {}, 'mallory')).error.code, 'E_FORBIDDEN');
    assert.equal((await ui('assignMeAll', {}, 'mallory')).error.code, 'E_FORBIDDEN');
    const viaAgent = await assertRejects(() => app.service.addMember({ accountId: 'judge', via: 'agent', channel: 'api' }, { accountId: ACC('alice'), dept: 'engineering' }));
    assert.equal(viaAgent, 'E_FORBIDDEN', 'even the administrator cannot assign members through an agent');
    assert.equal((await repo.listMembers()).length, 0);
    ok(impl, 'non-administrators and agents cannot change membership');
  }

  // --- assign, use, revoke
  {
    const alice = ACC('alice');
    const r = await ui('addMember', { accountId: alice, dept: 'engineering' }, 'judge');
    assert.deepEqual([r.added, r.dept], [true, 'engineering']);
    assert.equal((await ui('addMember', { accountId: alice, dept: 'engineering' }, 'judge')).added, false, 'adding twice is harmless');
    const me = await act('who-am-i-action', {}, alice);
    assert.deepEqual(me.departments, ['engineering']);
    const bob = ACC('bob');
    await ui('addMember', { accountId: bob, dept: 'security' }, 'judge');
    const c = await act('create-proposal-action', { issueKey: 'OPS-2', title: 'T', requiredDepts: 'engineering,security' }, alice);
    assert.ok(c.proposalId, JSON.stringify(c));
    const list = await ui('listMembers', {}, 'judge');
    assert.deepEqual(list.members.map((m) => `${m.accountId}:${m.dept}`).sort(), [`${alice}:engineering`, `${bob}:security`].sort());
    const gone = await ui('removeMember', { accountId: alice, dept: 'engineering' }, 'judge');
    assert.equal(gone.removed, true);
    const after = await act('submit-release-window-action', { proposalId: c.proposalId, expectedVersion: c.version }, alice);
    assert.equal(after.error.code, 'E_NOT_DEPT_MEMBER', 'revocation takes effect at once');
    assert.equal((await ui('removeMember', { accountId: alice, dept: 'engineering' }, 'judge')).removed, false);
    ok(impl, 'assigned member can act; removal takes effect immediately; repeat calls are harmless');
  }

  // --- validation
  {
    assert.equal((await ui('addMember', { accountId: 'x', dept: 'engineering' }, 'judge')).error.code, 'E_SCHEMA');
    assert.equal((await ui('addMember', { accountId: ACC('zed'), dept: 'finance' }, 'judge')).error.code, 'E_SCHEMA');
    assert.equal((await ui('addMember', { accountId: 'bad id with spaces', dept: 'qa' }, 'judge')).error.code, 'E_SCHEMA');
    ok(impl, 'bad account ids and unknown departments are refused');
  }

  // --- demo mode: one person walks the whole flow
  {
    const all = await ui('assignMeAll', {}, 'judge');
    assert.equal(all.departments.length, 7);
    assert.match(all.notice, /Demo mode/);
    const me = await act('who-am-i-action', {}, 'judge');
    assert.equal(me.departments.length, 7);

    const c = await act('create-proposal-action', { issueKey: 'OPS-3', title: 'Solo demo', requiredDepts: 'product,engineering,security,legal' }, 'judge');
    assert.ok(c.proposalId, JSON.stringify(c));
    const amb = await act('submit-release-window-action', { proposalId: c.proposalId, expectedVersion: c.version }, 'judge');
    assert.equal(amb.error.code, 'E_SCHEMA', 'several matching departments: dept is required');
    let v = c.version;
    const steps = [
      ['submit-release-window-action', { dept: 'product', urgency: 'normal' }],
      ['submit-release-window-action', { dept: 'engineering', urgency: 'hotfix' }],
      ['submit-required-checks-action', { dept: 'security', checks: 'key_rotation' }],
      ['submit-review-requirement-action', { dept: 'legal', minReviewHours: 4, preferredReviewHours: 24, gdprImpact: true }],
    ];
    let last;
    for (const [key, extra] of steps) {
      last = await act(key, { proposalId: c.proposalId, expectedVersion: v, ...extra }, 'judge');
      assert.ok(!last.error, `${key}: ${JSON.stringify(last)}`);
      v = last.version;
    }
    const sol = last.arbitration.chosen.id;
    for (const dept of ['product', 'engineering', 'security']) {
      const r = await act('sign-off-action', { proposalId: c.proposalId, solutionId: sol, dept, decision: 'ack', expectedVersion: v }, 'judge');
      assert.ok(!r.error, JSON.stringify(r));
      v = r.version;
    }
    const draft = await act('draft-signoff-action', { proposalId: c.proposalId, solutionId: sol, dept: 'legal', expectedVersion: v }, 'judge');
    assert.equal(draft.drafted, true, JSON.stringify(draft));
    const done = await ui('signOff', { proposalId: c.proposalId, solutionId: sol, dept: 'legal', decision: 'ack', expectedVersion: draft.version }, 'judge');
    assert.equal(done.state, 'COMMITTED', JSON.stringify(done));
    ok(impl, 'demo mode: one administrator holding every role takes a proposal from creation to COMMITTED');
  }

  // --- delegated administrators
  {
    const helper = ACC('helper');
    assert.equal((await ui('addMember', { accountId: ACC('quinn'), dept: 'qa' }, helper)).error.code, 'E_FORBIDDEN');
    assert.equal((await ui('addAdmin', { accountId: helper }, 'judge')).added, true);
    assert.equal((await ui('addMember', { accountId: ACC('quinn'), dept: 'qa' }, helper)).added, true);
    assert.equal((await ui('removeAdmin', { accountId: helper }, 'judge')).removed, true);
    assert.equal((await ui('addMember', { accountId: ACC('quinn'), dept: 'support' }, helper)).error.code, 'E_FORBIDDEN');
    ok(impl, 'an administrator can delegate and withdraw administration');
  }

  // --- Jira groups and assigned members add up
  {
    groups = { [ACC('bob')]: ['concordia-sec'] };
    await ui('addMember', { accountId: ACC('bob'), dept: 'qa' }, 'judge');
    const me = await act('who-am-i-action', {}, ACC('bob'));
    assert.deepEqual(me.departments, ['qa', 'security']);
    groups = {};
    ok(impl, 'Jira groups and assigned departments are combined');
  }

  // --- fail closed
  {
    const broken = createAccessDirectory({
      repo: { listMemberDepts: async () => { throw new Error('db down'); }, isTableAdmin: async () => { throw new Error('db down'); } },
      lookupGroups: async () => ['concordia-eng'],
      siteAdmin: async () => { throw new Error('permissions api down'); },
      ttlMs: 0,
      onError: (e) => errors.push(String(e?.message ?? e)),
    });
    assert.deepEqual([...(await broken.deptsOf('someone-1'))], ['engineering'], 'group part still counts');
    assert.equal(await broken.isAdmin('someone-1'), false);
    assert.equal(await broken.isDecider('someone-1'), false);
    assert.ok(errors.some((e) => e.includes('db down')) && errors.some((e) => e.includes('permissions api down')), 'failures leave a trace');
    ok(impl, 'lookup failures grant nothing and are logged');
  }

  // --- limits
  {
    for (let i = 0; i < 50; i++) await ui('addMember', { accountId: `acct-lim-${String(i).padStart(4, '0')}`, dept: 'marketing' }, 'judge');
    assert.equal((await ui('addMember', { accountId: 'acct-lim-overflow', dept: 'marketing' }, 'judge')).error.code, 'E_STATE_INVALID');
    ok(impl, 'at most 50 members per department');
  }

  // --- membership changes are in a valid audit chain
  {
    const events = await repo.listAudit(null);
    assert.ok(events.some((e) => e.tool === 'member_add') && events.some((e) => e.tool === 'member_remove') && events.some((e) => e.tool === 'demo_roles'));
    assert.equal(verifyChain(events).valid, true);
    ok(impl, 'member_add, member_remove and demo_roles are audited in an intact chain');
  }
}

async function assertRejects(fn) {
  try {
    await fn();
  } catch (e) {
    return e.code;
  }
  return 'NO_ERROR';
}

await run('MemoryRepo', () => new MemoryRepo());
await run('ForgeSqlRepo', () => new ForgeSqlRepo(sqliteClient()));
console.log(`\nPASS access.test.js (${n} checks)`);
