/**
 * Sequential sign-off chain & Course Team 5-role tests on BOTH stores (memory + sql).
 * Covers: course-team registry, ordered sequential sign-off, out-of-turn rejection,
 * auto-advance to next step, send-back voiding prior signatures, stand-in proxy approval,
 * waitingByRole aggregation in All releases, and chainViewModel UI helper.
 */
import assert from 'node:assert/strict';
import { createApp } from '../src/app.js';
import { COURSE_TEAM_DEPARTMENTS, COURSE_TEAM_REGISTRY } from '../src/core/departments.js';
import { createGroupDirectory } from '../src/adapters/groupDirectory.js';
import { createAccessDirectory } from '../src/adapters/accessDirectory.js';
import { MemoryRepo } from '../src/adapters/memoryRepo.js';
import { ForgeSqlRepo } from '../src/adapters/forgeSqlRepo.js';
import { JsArbiter } from '../src/adapters/jsArbiter.js';
import { buildChainView } from '../src/core/chain.js';
import { teamProfile } from '../src/core/profiles.js';
import { chainViewModel, glanceFacts, pipelineModel, queuedInChain } from '../static/ui/src/panel.js';
import { chainKey } from '../src/core/chain.js';
import { sqliteClient } from './helpers/sqliteClient.js';

let n = 0;
const ok = (name) => console.log(`  ok ${++n} ${name}`);

const GROUPS = {
  fa_peer: ['concordia-peer-fa'],
  pm_lead: ['concordia-pm-review', 'concordia-pm-final'],
  pm_proxy: ['concordia-pm-review', 'concordia-pm-final'],
  director: ['concordia-director'],
  mgr2: ['concordia-manager-two'],
  admin: ['concordia-pm-review'],
};

// 1. Course team registry has 5 roles in exact order
{
  assert.deepEqual(COURSE_TEAM_REGISTRY.keys, ['peer_fa', 'pm_review', 'pm_final', 'director', 'manager_two']);
  assert.equal(COURSE_TEAM_REGISTRY.humanConfirm('director'), true);
  assert.equal(COURSE_TEAM_REGISTRY.humanConfirm('manager_two'), true);
  ok('COURSE_TEAM_REGISTRY defines the 5 course-team roles with human confirmation on Director and Second Manager');

  // The installed app is the course team unless the environment says otherwise.
  assert.equal(teamProfile(undefined).name, 'course');
  assert.deepEqual(teamProfile(undefined).registry.keys, COURSE_TEAM_REGISTRY.keys);
  assert.ok(teamProfile(undefined).config.checks.some((c) => c.key === 'subtitle_proofread'));
  assert.equal(teamProfile('general').registry.keys.length, 7);
  ok('the default team profile is the course team; "general" keeps the seven departments');
}

for (const kind of ['memory', 'sql']) {
  const now0 = Date.parse('2026-12-01T10:00:00Z');
  let ahead = 0;
  const repo = kind === 'sql' ? new ForgeSqlRepo(sqliteClient()) : new MemoryRepo();
  const dir = {
    ...createGroupDirectory({
      registry: COURSE_TEAM_REGISTRY,
      lookupGroups: async (id) => GROUPS[id] ?? [],
      lookupMembers: async (group) => Object.entries(GROUPS).filter(([, gs]) => gs.includes(group)).map(([id]) => id),
    }),
    isAdmin: async (id) => id === 'admin',
  };
  const mentions = []; // what Concordia posted as @mentions: { issueKey, to, text }
  const jira = { comment: async () => {}, notify: async (issueKey, to, text) => { mentions.push({ issueKey, to, text }); }, onEscalated: async () => {}, onCommitted: async () => ({}) };
  const app = createApp({
    repo,
    jira,
    directory: dir,
    arbiter: new JsArbiter(),
    departments: COURSE_TEAM_DEPARTMENTS,
    config: teamProfile('course').config,
    clock: () => now0 + ahead,
  });

  const act = (key, payload, accountId) => app.handleAction(payload, { moduleKey: key, accountId });
  const ui = (call, payload, accountId) => app.handleUiResolver({ call, payload, context: { accountId } });

  // 2. Create sequential video release proposal and submit conditions for all 5 roles
  const order = 'peer_fa,pm_review,pm_final,director,manager_two';
  const created = await act('create-proposal-action', {
    issueKey: 'VID-101',
    title: 'Weekly Market Video #1',
    requiredDepts: order,
    sequential: true,
  }, 'pm_lead');
  assert.ok(!created.error, JSON.stringify(created));
  assert.equal(created.sequential, true);
  assert.deepEqual(created.chainOrder, ['peer_fa', 'pm_review', 'pm_final', 'director', 'manager_two']);
  ok(`[${kind}] createProposal with sequential:true preserves exact role order`);

  // Name approver for pm_review and set pm_proxy as active stand-in for pm_lead
  const setApr = await ui('addApprover', { dept: 'pm_review', accountId: 'pm_lead' }, 'admin');
  assert.ok(!setApr.error, JSON.stringify(setApr));
  // Course roles sign in person, so their stand-in is named by an administrator, never handed over on one's own say-so.
  const untilIso = new Date(now0 + 48 * 3600_000).toISOString();
  const self = await ui('setDelegate', { toAccountId: 'pm_proxy', untilIso }, 'pm_lead');
  assert.equal(self.error?.code, 'E_FORBIDDEN', JSON.stringify(self));
  const setDel = await ui('setDelegate', { fromAccountId: 'pm_lead', toAccountId: 'pm_proxy', untilIso }, 'admin');
  assert.ok(!setDel.error, JSON.stringify(setDel));

  let v = created.version;
  const submissions = [
    ['submit-required-checks-action', { dept: 'peer_fa', checks: 'brand_review' }, 'fa_peer'],
    ['submit-release-window-action', { dept: 'pm_review', urgency: 'normal' }, 'pm_lead'],
    ['submit-required-checks-action', { dept: 'pm_final', checks: 'launch_announcement' }, 'pm_lead'],
    ['submit-review-requirement-action', { dept: 'director', minReviewHours: 2, preferredReviewHours: 4 }, 'director'],
    ['submit-review-requirement-action', { dept: 'manager_two', minReviewHours: 2, preferredReviewHours: 4 }, 'mgr2'],
  ];
  let last;
  for (const [key, extra, who] of submissions) {
    last = await act(key, { proposalId: created.proposalId, expectedVersion: v, ...extra }, who);
    assert.ok(!last.error, `${key} failed: ${JSON.stringify(last)}`);
    v = last.version;
  }
  assert.deepEqual(last.pendingDepts, [], JSON.stringify(last));
  // Every approval needs a file to review: the opener names one first.
  const bound = await ui('setDeliverableVersion', { proposalId: created.proposalId, label: 'cut-v1' }, 'pm_lead');
  assert.ok(!bound.error, JSON.stringify(bound));
  v = bound.version ?? (await repo.getProposal(created.proposalId)).version;
  let sol = last.arbitration.chosen.id;

  const turns = () => mentions.filter((m) => m.text.startsWith('Your turn'));

  // Dispatch: only the role whose turn it is is told, once; nobody is asked to sign all at once
  {
    assert.equal(turns().length, 1, JSON.stringify(mentions));
    assert.deepEqual(turns()[0].to, ['fa_peer']);
    assert.match(turns()[0].text, /step 1 of 5, Cross-review/);
    assert.ok(!mentions.some((m) => /sign off for your department/.test(m.text)));
    await app.service._syncRequests(created.proposalId);
    assert.equal(turns().length, 1, 'syncing again tells nobody again');
    ok(`[${kind}] when the plan is ready only the first role is notified, once`);
  }

  // Received: a person in that role says so; others and agents cannot; it signs nothing
  {
    const wrong = await ui('acknowledgeTurn', { proposalId: created.proposalId }, 'director');
    assert.equal(wrong.error?.code, 'E_FORBIDDEN');
    await assert.rejects(app.service.acknowledgeTurn({ accountId: 'fa_peer', via: 'agent', channel: 'api' }, { proposalId: created.proposalId }), /in the Concordia panel/);
    const got = await ui('acknowledgeTurn', { proposalId: created.proposalId }, 'fa_peer');
    assert.equal(got.received, true, JSON.stringify(got));
    const status = await act('get-status-action', { proposalId: created.proposalId }, 'fa_peer');
    assert.equal(status.chain.currentDept, 'peer_fa');
    assert.equal(status.chain.step, 1);
    assert.equal(status.chain.notified, true);
    assert.equal(status.chain.seenBy, 'fa_peer');
    assert.equal(status.depts.peer_fa, 'SUBMITTED', 'receiving is not signing');
    const board = await ui('getBoard', { issueKey: 'VID-101' }, 'pm_lead');
    const step = chainViewModel(board.proposals.find((x) => x.proposalId === created.proposalId)).steps[0];
    assert.equal(step.seenBy, 'fa_peer');
    assert.ok(step.notifiedAt && step.seenAt);
    ok(`[${kind}] the current role marks its turn received; the chain and agents show notified and received`);
  }

  // An assistant can only prepare a step, for every course role
  {
    const draft = await act('sign-off-action', { proposalId: created.proposalId, solutionId: sol, dept: 'peer_fa', decision: 'ack', expectedVersion: v }, 'fa_peer');
    assert.equal(draft.drafted, true, JSON.stringify(draft));
    const s = await act('get-status-action', { proposalId: created.proposalId }, 'fa_peer');
    assert.equal(s.chain.currentDept, 'peer_fa', 'a draft does not move the chain');
    v = s.version;
    ok(`[${kind}] an assistant's sign-off is only a draft; the turn stays until the person presses`);
  }

  // 3. Only step 1 (peer_fa) has an OPEN sign_off request; step 2 out-of-order is refused
  {
    const openReqs = await repo.listRequests({ proposalId: created.proposalId, status: 'OPEN' });
    const signReqs = openReqs.filter((r) => r.kind === 'sign_off');
    assert.deepEqual(signReqs.map((r) => r.toDept), ['peer_fa']);

    const ooo = await ui('signOff', { proposalId: created.proposalId, solutionId: sol, dept: 'pm_review', decision: 'ack', expectedVersion: v }, 'pm_lead');
    assert.equal(ooo.error?.code, 'E_STATE_INVALID');
    assert.match(ooo.error?.message ?? '', /out of turn: waiting for Peer Instructor/);
    ok(`[${kind}] only step 1 (peer_fa) is open for sign-off; out-of-turn sign-off is rejected`);
  }

  // 4. Step 1 signs -> step 2 opens automatically; board exposes signoffChain
  {
    const s1 = await ui('signOff', { proposalId: created.proposalId, solutionId: sol, dept: 'peer_fa', decision: 'ack', expectedVersion: v }, 'fa_peer');
    assert.ok(!s1.error, JSON.stringify(s1));
    v = s1.version;

    const openReqs = await repo.listRequests({ proposalId: created.proposalId, status: 'OPEN' });
    const signReqs = openReqs.filter((r) => r.kind === 'sign_off');
    assert.deepEqual(signReqs.map((r) => r.toDept), ['pm_review']);

    const board = await ui('getBoard', { issueKey: 'VID-101' }, 'pm_lead');
    const pr = board.proposals.find((x) => x.proposalId === created.proposalId);
    assert.ok(pr?.signoffChain?.sequential);
    assert.equal(pr.signoffChain.currentDept, 'pm_review');
    assert.equal(pr.signoffChain.steps[0].status, 'signed');
    assert.equal(pr.signoffChain.steps[1].status, 'your_turn');
    assert.equal(pr.signoffChain.steps.length, 6, 'includes step 6 publish record');

    const vm = chainViewModel(pr);
    assert.equal(vm.steps[0].badge, 'Signed');
    assert.equal(vm.steps[1].badge, 'Current turn');
    assert.equal(vm.steps[2].badge, 'Not yet');
    assert.equal(turns().length, 2);
    assert.deepEqual(turns()[1].to.sort(), ['pm_lead', 'pm_proxy'], 'the named approver and the stand-in');
    assert.equal(vm.steps[1].notified, true);
    assert.equal(vm.steps[1].seenAt, null, 'the new turn is not received yet');
    ok(`[${kind}] step 1 sign-off advances automatically to step 2, notifies step 2 and populates signoffChain + chainViewModel`);
  }

  // 5. All releases returns waitingByRole aggregated from live data
  {
    const up = await ui('listUpcoming', {}, 'director');
    assert.ok(Array.isArray(up.waitingByRole));
    const pmRow = up.waitingByRole.find((x) => x.dept === 'pm_review');
    assert.ok(pmRow && pmRow.count === 1, JSON.stringify(up.waitingByRole));
    ok(`[${kind}] listUpcoming returns waitingByRole aggregated from open releases`);
  }

  // 6. Send-back (reject) at step 2 voids step 1 sign-off and restarts from step 1
  {
    const rej = await ui('signOff', {
      proposalId: created.proposalId,
      solutionId: sol,
      dept: 'pm_review',
      decision: 'reject',
      reason: 'Script needs factual correction before editing',
      newConstraintsJson: JSON.stringify([{ kind: 'soft', type: 'release_asap', horizon_hours: 72, weight: 1 }]),
      expectedVersion: v,
    }, 'pm_lead');
    assert.ok(!rej.error, JSON.stringify(rej));
    v = rej.version;
    sol = rej.arbitration.chosen.id;

    const board = await ui('getBoard', { issueKey: 'VID-101' }, 'pm_lead');
    let pr = board.proposals.find((x) => x.proposalId === created.proposalId);
    // nothing can be signed until the work is redone or someone says it is ready
    assert.equal(pr.signoffChain.currentDept, null);
    assert.deepEqual([pr.signoffChain.rework.by, pr.signoffChain.rework.reason], ['pm_review', 'Script needs factual correction before editing']);
    assert.equal(pr.signoffChain.steps[0].status, 'rework');
    assert.equal(chainViewModel(pr).steps[0].badge, 'Waiting for rework');
    const early = await ui('signOff', { proposalId: created.proposalId, solutionId: sol, dept: 'peer_fa', decision: 'ack', expectedVersion: v }, 'fa_peer');
    assert.match(JSON.stringify(early.error ?? ''), /wait for a new video version/, JSON.stringify(early));
    const ready = await ui('readyForReview', { proposalId: created.proposalId }, 'pm_lead');
    assert.ok(!ready.error, JSON.stringify(ready));
    v = ready.version;
    const after = (await ui('getBoard', { issueKey: 'VID-101' }, 'pm_lead')).proposals.find((x) => x.proposalId === created.proposalId);
    assert.equal(after.signoffChain.currentDept, 'peer_fa');
    assert.equal(after.signoffChain.voided.length, 1);
    pr = after;
    // the role the chain restarts at reads why on the panel, not only in the Jira notice
    assert.deepEqual(pr.signoffChain.restart, { by: 'pm_review', reason: 'Script needs factual correction before editing' });
    assert.deepEqual(chainViewModel(pr).restart, pr.signoffChain.restart);
    assert.equal(pr.signoffChain.voided[0].dept, 'peer_fa');
    assert.equal(pr.signoffChain.voided[0].voided, true);
    const back = mentions.find((m) => /was sent back by PM Review/.test(m.text));
    assert.ok(back && back.to.includes('fa_peer'), JSON.stringify(mentions));
    assert.match(turns().at(-1).text, /step 1 of 5.*sent back by PM Review: Script needs factual correction/s);
    // The activity list and the record call it a rejection, with the role's name
    const feed = JSON.stringify(pr.activity);
    assert.match(feed, /PM Review rejected the plan/);
    assert.doesNotMatch(feed, /PM Review approved the plan/);
    const report = JSON.stringify(await ui('getAuditReport', { proposalId: created.proposalId }, 'pm_lead'));
    assert.match(report, /Sent the plan back — PM Review: Script needs factual correction/);
    assert.match(report, /Told the role whose turn it is — step 1, Peer Instructor/);
    assert.match(report, /Marked the turn as received — Peer Instructor/);
    assert.doesNotMatch(report, /pm_review reject/);
    ok(`[${kind}] send-back at step 2 records prior step 1 sign-off as voided and restarts chain at step 1`);
  }

  // 7. Full sequential run with stand-in proxy signing step 2 -> COMMITTED + step 6 publish marked
  {
    const r1 = await ui('signOff', { proposalId: created.proposalId, solutionId: sol, dept: 'peer_fa', decision: 'ack', expectedVersion: v }, 'fa_peer');
    assert.ok(!r1.error, JSON.stringify(r1));
    v = r1.version;
    // once the first step approves again, why the chain restarted is history and cannot come back after a later re-plan
    const cfg = await repo.getSetting(chainKey(created.proposalId));
    assert.equal(cfg.sequential, true);
    assert.equal(cfg.lastSendBack ?? null, null, JSON.stringify(cfg.lastSendBack));

    // pm_proxy signs step 2 (pm_review) on behalf of pm_lead
    const r2 = await ui('signOff', { proposalId: created.proposalId, solutionId: sol, dept: 'pm_review', decision: 'ack', expectedVersion: v }, 'pm_proxy');
    assert.ok(!r2.error, JSON.stringify(r2));
    v = r2.version;

    const boardMid = await ui('getBoard', { issueKey: 'VID-101' }, 'pm_lead');
    const prMid = boardMid.proposals.find((x) => x.proposalId === created.proposalId);
    assert.equal(prMid.signoffChain.steps[1].status, 'signed');
    assert.equal(prMid.signoffChain.steps[1].viaStandIn, true);
    assert.ok(prMid.signoffChain.steps[1].receiptHash, 'named approver step produces a receipt hash');

    const r3 = await ui('signOff', { proposalId: created.proposalId, solutionId: sol, dept: 'pm_final', decision: 'ack', expectedVersion: v }, 'pm_lead');
    assert.ok(!r3.error, JSON.stringify(r3));
    v = r3.version;

    const r4 = await ui('signOff', { proposalId: created.proposalId, solutionId: sol, dept: 'director', decision: 'ack', expectedVersion: v }, 'director');
    assert.ok(!r4.error, JSON.stringify(r4));
    v = r4.version;

    const r5 = await ui('signOff', { proposalId: created.proposalId, solutionId: sol, dept: 'manager_two', decision: 'ack', expectedVersion: v }, 'mgr2');
    assert.ok(!r5.error, JSON.stringify(r5));
    assert.equal(r5.state, 'COMMITTED');

    const boardDone = await ui('getBoard', { issueKey: 'VID-101' }, 'pm_lead');
    const prDone = boardDone.proposals.find((x) => x.proposalId === created.proposalId);
    assert.equal(prDone.signoffChain.steps[5].dept, 'publish');
    // The last sign-off decides the plan; it does not publish. The publish step is never marked by itself.
    assert.equal(prDone.signoffChain.steps[5].status, 'to_record');
    assert.equal(prDone.signoffChain.steps[5].signedBy, null);
    assert.equal(chainViewModel(prDone).steps[5].badge, 'Not recorded');
    ok(`[${kind}] all 5 sequential steps (with stand-in proxy + receipt hash at step 2) commit; publish stays not recorded`);

    // 8. After the release time a person records the result, and only then the publish step shows it
    ahead = Date.parse(prDone.arbitration.chosen.releaseAt ?? new Date(r5.plan.release_at * 60_000).toISOString()) - now0 + 60_000;
    const rec = await ui('recordResult', { proposalId: created.proposalId, result: 'as_planned' }, 'pm_lead');
    assert.ok(!rec.error, JSON.stringify(rec));
    const history = await ui('getHistory', { proposalId: created.proposalId }, 'pm_lead');
    const done = chainViewModel(prDone, history.outcome.result).steps[5];
    assert.equal(done.status, 'recorded');
    assert.equal(done.badge, 'Recorded');
    assert.equal(chainViewModel(prDone, { result: 'rolled_back' }).steps[5].badge, 'Rolled back');
    ok(`[${kind}] the publish step shows a result only after a person records it`);
  }

  // 9. A plan decided without a step's own sign-off never shows that step as signed
  {
    const v = buildChainView({ order: ['peer_fa', 'pm_review'], state: 'COMMITTED', signoffs: [{ dept: 'peer_fa', status: 'final', decision: 'ack', accountId: 'a', createdAt: now0 }], includePublishStep: true });
    assert.deepEqual(v.steps.map((s) => s.status), ['signed', 'unsigned', 'to_record']);
    ok(`[${kind}] a step without its own sign-off reads "Not signed", never "Signed"`);
  }

  // Two function instances over one store: a grant made through one is honoured by the other at once, not 30 s later.
  // As on the site, people are assigned in the app (the members table), and each instance has its own cache.
  {
    const instance = () => createApp({
      repo, jira, arbiter: new JsArbiter(), departments: COURSE_TEAM_DEPARTMENTS, config: teamProfile('course').config, clock: () => now0 + ahead,
      directory: createAccessDirectory({ repo, registry: COURSE_TEAM_REGISTRY, lookupGroups: async () => [], siteAdmin: async (id) => id === 'boss', lookupMembers: async () => [], lookupNames: async () => ({}), searchUsers: async () => [], clock: () => now0 + ahead }),
    });
    const first = instance(), second = instance();
    const on = (app_, call, payload, accountId) => app_.handleUiResolver({ call, payload, context: { accountId } });
    await on(second, 'getBoard', { issueKey: 'VID-103' }, 'boss'); // the second instance now remembers "no role"
    const mine = await on(first, 'assignMeAll', {}, 'boss');
    assert.ok(!mine.error, JSON.stringify(mine));
    const made = await on(first, 'createProposal', { issueKey: 'VID-103', title: 'Weekly Market Video #3', requiredDepts: 'peer_fa,pm_review,pm_final,director,manager_two', sequential: true }, 'boss');
    assert.ok(!made.error, JSON.stringify(made));
    const sent = await on(second, 'submitReviewRequirement', { proposalId: made.proposalId, expectedVersion: made.version, dept: 'director', minReviewHours: 2, preferredReviewHours: 4 }, 'boss');
    assert.ok(!sent.error, JSON.stringify(sent));
    const no = await on(second, 'submitReviewRequirement', { proposalId: made.proposalId, expectedVersion: sent.version, dept: 'manager_two', minReviewHours: 2, preferredReviewHours: 4 }, 'nobody_');
    assert.equal(no.error?.code, 'E_NOT_DEPT_MEMBER', 'someone without the role is still refused');
    ok(`[${kind}] a role granted through another instance counts at once; others are still refused`);
  }

  // 10. A role whose turn has not come is not shown as owing anything
  {
    const made = await act('create-proposal-action', { issueKey: 'VID-102', title: 'Weekly Market Video #2', requiredDepts: 'peer_fa,pm_review,pm_final,director,manager_two', sequential: true }, 'pm_lead');
    let ver = made.version;
    for (const [key, extra, who] of [
      ['submit-required-checks-action', { dept: 'peer_fa', checks: 'content_review' }, 'fa_peer'],
      ['submit-release-window-action', { dept: 'pm_review', urgency: 'normal', autoApprove: true }, 'pm_lead'],
      ['submit-required-checks-action', { dept: 'pm_final', checks: 'final_cut_review' }, 'pm_lead'],
      ['submit-review-requirement-action', { dept: 'director', minReviewHours: 2, preferredReviewHours: 4 }, 'director'],
      ['submit-review-requirement-action', { dept: 'manager_two', minReviewHours: 2, preferredReviewHours: 4 }, 'mgr2'],
    ]) {
      const r = await act(key, { proposalId: made.proposalId, expectedVersion: ver, ...extra }, who);
      assert.ok(!r.error, JSON.stringify(r));
      ver = r.version;
    }
    const board = await ui('getBoard', { issueKey: 'VID-102' }, 'pm_lead');
    const pr = board.proposals.find((x) => x.proposalId === made.proposalId);
    assert.equal(pr.signoffChain.currentDept, 'peer_fa');
    assert.equal(pr.depts.pm_review, 'SUBMITTED', 'nothing was approved in advance inside a chain');
    assert.equal(queuedInChain(pr, 'pm_review'), true);
    assert.equal(queuedInChain(pr, 'peer_fa'), false);
    assert.deepEqual(glanceFacts(pr).waitingFor, ['peer_fa']);
    assert.equal(pipelineModel(pr).waiting, 1);
    const up = await ui('listUpcoming', {}, 'director');
    const row = up.items.find((x) => x.proposalId === made.proposalId);
    assert.deepEqual(row.deptStates, [
      { dept: 'peer_fa', state: 'owed' },
      { dept: 'pm_review', state: 'queued' },
      { dept: 'pm_final', state: 'queued' },
      { dept: 'director', state: 'queued' },
      { dept: 'manager_two', state: 'queued' },
    ]);
    ok(`[${kind}] a queued role owes nothing yet, and advance approval is not applied in a chain`);
  }
}

console.log(`PASS sequential.chain.test.js (${n} checks)`);
