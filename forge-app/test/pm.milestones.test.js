/**
 * PM Step Milestones, Objective Ahead/Behind Pace, and Hard-Gate-Protected Early Reschedule, on BOTH stores (memory + sql):
 * - Without milestones, no pace is guessed or shown (null/undefined)
 * - Only PM roles or administrators can set milestones or move a release earlier (panel-only)
 * - Objective milestone comparison: completed step before its target -> ahead; past current step target -> behind
 * - Early reschedule shifts release earlier when feasible, refuses when hard checks/reviews would be violated, and records in hash chain
 */
import assert from 'node:assert/strict';
import { createApp } from '../src/app.js';
import { createGroupDirectory } from '../src/adapters/groupDirectory.js';
import { MemoryRepo } from '../src/adapters/memoryRepo.js';
import { ForgeSqlRepo } from '../src/adapters/forgeSqlRepo.js';
import { JsArbiter } from '../src/adapters/jsArbiter.js';
import { teamProfile } from '../src/core/profiles.js';
import { milestoneKey, milestonePace, SETTINGS_KEY_MAX } from '../src/core/service.js';
import { sqliteClient } from './helpers/sqliteClient.js';

let n = 0;
const ok = (name) => console.log(`  ok ${++n} ${name}`);

{
  const worst = milestoneKey({ id: 'prp_00000000-0000-0000-0000-000000000000', issueKey: 'LONGPROJECT-999999' });
  assert.ok(worst.length <= SETTINGS_KEY_MAX, `milestoneKey too long (${worst.length}): ${worst}`);
  ok(`milestoneKey stays within VARCHAR(${SETTINGS_KEY_MAX}) (${worst.length} chars)`);
}

{
  // The pace says only what the dates and signatures show.
  const order = ['peer_fa', 'pm_review', 'pm_final', 'director', 'manager_two'];
  const day = (d) => Date.parse(`2026-12-${String(d).padStart(2, '0')}T18:00:00Z`);
  const at = (d) => Date.parse(`2026-12-${String(d).padStart(2, '0')}T09:00:00Z`);
  assert.equal(milestonePace(order, [], {}, day(5)), null, 'no dates, no pace');
  assert.equal(milestonePace(order, [], { director: '2026-12-02T18:00:00Z' }, day(10)).status, 'behind', 'a later step whose date passed while earlier ones are open is behind');
  assert.equal(milestonePace(order, ['peer_fa'], { peer_fa: '2026-12-05T18:00:00Z', pm_review: '2026-12-09T18:00:00Z' }, day(6), { peer_fa: at(3) }).status, 'ahead');
  assert.equal(milestonePace(order, ['peer_fa'], { peer_fa: '2026-12-05T18:00:00Z', pm_review: '2026-12-09T18:00:00Z' }, day(7), { peer_fa: at(3) }).status, 'ahead', 'a step signed early stays ahead after its date has passed');
  assert.equal(milestonePace(order, ['peer_fa'], { peer_fa: '2026-12-05T18:00:00Z', pm_review: '2026-12-09T18:00:00Z' }, day(7), { peer_fa: at(6) }).status, 'on_track', 'signed after its date is not ahead');
  assert.equal(milestonePace(order, order, { manager_two: '2026-12-02T18:00:00Z' }, day(10), { manager_two: at(4) }).late, true, 'all signed, the last one late');
  const done = milestonePace(order, order, { manager_two: '2026-12-06T18:00:00Z' }, day(10), { manager_two: at(4) });
  assert.deepEqual([done.status, done.late], ['done', false], 'all signed in time: done, not late, not "ahead" or "on track"');
  ok('milestone pace: later overdue step is behind, early signature stays ahead, finished chains read done or done late');
}

const GROUPS = {
  fa_peer: ['concordia-peer-fa'],
  pm_lead: ['concordia-pm-review', 'concordia-pm-final'],
  director: ['concordia-director'],
  mgr2: ['concordia-manager-two'],
  admin: [],
  visitor: [],
};

for (const kind of ['memory', 'sql']) {
  let now = Date.parse('2026-12-01T10:00:00Z');
  const profile = teamProfile('course');
  const repo = kind === 'sql' ? new ForgeSqlRepo(sqliteClient()) : new MemoryRepo();
  const dir = {
    ...createGroupDirectory({
      registry: profile.registry,
      lookupGroups: async (id) => GROUPS[id] ?? [],
      lookupMembers: async (group) => Object.entries(GROUPS).filter(([, gs]) => gs.includes(group)).map(([id]) => id),
    }),
    isAdmin: async (id) => id === 'admin',
    accountExists: async (id) => id in GROUPS,
  };
  dir.groupMembersOf = (dept) => dir.membersOf(dept);
  const mentions = [];
  const jira = { comment: async () => {}, notify: async (issueKey, to, text) => { mentions.push({ issueKey, to, text }); }, onEscalated: async () => {}, onCommitted: async () => ({}) };
  const app = createApp({ repo, jira, directory: dir, arbiter: new JsArbiter(), departments: profile.departments, config: profile.config, clock: () => now });
  const act = (key, payload, accountId) => app.handleAction(payload, { moduleKey: key, accountId });
  const ui = (call, payload, accountId) => app.handleUiResolver({ call, payload, context: { accountId } });

  const created = await act('create-proposal-action', {
    issueKey: 'VID-30',
    title: 'Weekly Market Video #30',
    requiredDepts: 'peer_fa,pm_review,pm_final,director,manager_two',
    sequential: true,
  }, 'pm_lead');
  let v = created.version, last;
  for (const [key, extra, who] of [
    ['submit-required-checks-action', { dept: 'peer_fa', checks: 'brand_review' }, 'fa_peer'],
    ['submit-release-window-action', { dept: 'pm_review', earliestIso: '2026-12-04T10:00:00Z', latestIso: '2026-12-04T18:00:00Z' }, 'pm_lead'],
    ['submit-required-checks-action', { dept: 'pm_final', checks: 'launch_announcement' }, 'pm_lead'],
    ['submit-review-requirement-action', { dept: 'director', minReviewHours: 2, preferredReviewHours: 4 }, 'director'],
    ['submit-review-requirement-action', { dept: 'manager_two', minReviewHours: 2, preferredReviewHours: 4 }, 'mgr2'],
  ]) {
    last = await act(key, { proposalId: created.proposalId, expectedVersion: v, ...extra }, who);
    v = last.version;
  }
  const pid = created.proposalId;
  const sol = last.arbitration.chosen.id;
  // Every approval needs a file to review: the opener names one first.
  const bind = async (id) => { const r = await ui('setDeliverableVersion', { proposalId: id, label: 'cut-v1' }, 'pm_lead'); assert.ok(!r.error, JSON.stringify(r)); return r.version; };
  v = await bind(pid);

  // 1. No milestones set -> no fabricated pace
  let up = await ui('listUpcoming', {}, 'pm_lead');
  let item = up.items.find((x) => x.proposalId === pid);
  assert.equal(item.milestonePace, undefined, 'no milestone pace guessed when none set');
  assert.equal(item.currentStep.dept, 'peer_fa');
  ok(`[${kind}] without milestones, listUpcoming reports currentStep with zero fabricated pace`);

  // 2. Permission checks on setStepMilestones and rescheduleEarlier
  assert.equal((await ui('setStepMilestones', { proposalId: pid, milestones: { peer_fa: '2026-12-02T10:00:00Z' } }, 'fa_peer')).error?.code, 'E_FORBIDDEN');
  assert.equal((await ui('setStepMilestones', { proposalId: pid, milestones: { peer_fa: '2026-12-02T10:00:00Z' } }, 'visitor')).error?.code, 'E_FORBIDDEN');
  assert.equal((await ui('rescheduleEarlier', { proposalId: pid, earlierHours: 12 }, 'director')).error?.code, 'E_FORBIDDEN');
  await assert.rejects(
    app.service.rescheduleEarlier({ accountId: 'pm_lead', via: 'mcp', channel: 'api' }, { proposalId: pid, earlierHours: 12 }),
    /in the Concordia panel/,
  );
  ok(`[${kind}] setStepMilestones and rescheduleEarlier enforce PM/admin rights and panel-only rule`);

  // 3. Set milestones -> sign step 1 early -> objective "ahead"; advance clock past step 2 due -> objective "behind"
  const msRes = await ui('setStepMilestones', {
    proposalId: pid,
    milestones: {
      peer_fa: '2026-12-02T10:00:00Z',
      pm_review: '2026-12-03T10:00:00Z',
    },
  }, 'pm_lead');
  assert.equal(msRes.error, undefined);

  await act('take-seat-action', { proposalId: pid, dept: 'peer_fa', agentLabel: 'peer-bot' }, 'fa_peer');
  const s1 = await ui('signOff', { proposalId: pid, solutionId: sol, dept: 'peer_fa', decision: 'ack', expectedVersion: v }, 'fa_peer');
  assert.equal(s1.error, undefined);
  v = s1.version;

  up = await ui('listUpcoming', {}, 'pm_lead');
  item = up.items.find((x) => x.proposalId === pid);
  assert.equal(item.milestonePace?.status, 'ahead', 'step 1 finished before its 12-02 target -> ahead');

  // 4. PM moves release earlier (respecting hard gates & optimistic lock); voids prior step 1, resets seat, notifies step 1
  assert.equal((await ui('rescheduleEarlier', { proposalId: pid, expectedVersion: 999, earlierHours: 24 }, 'pm_lead')).error?.code, 'E_VERSION_CONFLICT');
  // The preview reads only: no version bump, no audit line, no voided signature. Only the PM or an administrator may ask, and only in the panel.
  assert.equal((await ui('previewRescheduleEarlier', { proposalId: pid, earlierHours: 24 }, 'director')).error?.code, 'E_FORBIDDEN');
  assert.equal((await ui('previewRescheduleEarlier', { proposalId: pid, earlierHours: 24 }, 'visitor')).error?.code, 'E_FORBIDDEN');
  await assert.rejects(app.service.previewRescheduleEarlier({ accountId: 'pm_lead', via: 'mcp', channel: 'api' }, { proposalId: pid, earlierHours: 24 }), /in the Concordia panel/);
  const auditBefore = (await ui('getAuditReport', { proposalId: pid }, 'pm_lead')).entries.length;
  const peek = await ui('previewRescheduleEarlier', { proposalId: pid, earlierHours: 24 }, 'pm_lead');
  assert.equal(peek.error, undefined, JSON.stringify(peek));
  assert.equal(peek.feasible, true);
  assert.ok(peek.movedHours >= 1 && peek.movedHours <= 24, `a 24h request never moves further than 24h: ${JSON.stringify(peek)}`);
  assert.equal(peek.willVoid, 1, 'the preview says how many signatures the move voids');
  assert.ok(peek.replacesPmEarliest, "the PM's own earliest time is named as replaced");
  const after = await ui('previewRescheduleEarlier', { proposalId: pid, earlierHours: 24 }, 'pm_lead');
  assert.equal(after.version, peek.version);
  assert.equal((await ui('getAuditReport', { proposalId: pid }, 'pm_lead')).entries.length, auditBefore, 'a preview writes nothing to the record');
  assert.equal((await ui('previewRescheduleEarlier', { proposalId: pid, earlierHours: 500 }, 'pm_lead')).error?.code, 'E_SCHEMA');
  // A large request is a ceiling, not a target: it stops at what every hard requirement allows and never before it.
  const far = await ui('previewRescheduleEarlier', { proposalId: pid, earlierHours: 100 }, 'pm_lead');
  assert.equal(far.error, undefined);
  assert.ok(far.movedHours <= 100 && Date.parse(far.newReleaseAt) > now, JSON.stringify(far));

  const mentionsBefore = mentions.length;
  const moved = await ui('rescheduleEarlier', { proposalId: pid, expectedVersion: v, earlierHours: 24 }, 'pm_lead');
  assert.equal(moved.error, undefined, JSON.stringify(moved));
  assert.ok(moved.movedHours > 0 && moved.movedHours <= 24, `moves earlier, but never by more than asked: ${JSON.stringify(moved)}`);
  assert.equal(moved.movedHours, peek.movedHours, 'the confirmed move is the one that was previewed');
  assert.match(moved.message, /voided/);
  assert.equal(moved.voidedCount, 1, 'prior step 1 sign-off recorded as voided');
  assert.ok(Date.parse(moved.newReleaseAt) < Date.parse(moved.previousReleaseAt));

  // Verify sequential chain cleanly restarted at step 1, seat reset to seated, and step 1 was notified (no silent stall!)
  const bAfter = await ui('getBoard', { issueKey: 'VID-30' }, 'pm_lead');
  assert.equal(bAfter.proposals[0].signoffChain.currentDept, 'peer_fa');
  assert.equal(bAfter.proposals[0].signoffChain.voided.length, 1);
  assert.equal(bAfter.proposals[0].agentSeats.peer_fa.state, 'seated');
  assert.ok(mentions.length > mentionsBefore && mentions.at(-1).to.includes('fa_peer'), 'step 1 notified after early reschedule');
  assert.equal(mentions.slice(mentionsBefore).filter((m) => /Your turn on/.test(m.text) && m.to.includes('fa_peer')).length, 1, 'step 1 is told once, not twice');

  // 4b. Moving earlier leaves no hard latest time behind: a reviewer can still send it back the next day and a later time is planned.
  now = Date.parse('2026-12-02T09:00:00Z'); // the next morning, inside the new sign-off window
  const cur = (await ui('getBoard', { issueKey: 'VID-30' }, 'pm_lead')).proposals[0];
  const back = await ui('signOff', { proposalId: pid, solutionId: cur.arbitration.chosen.id, dept: 'peer_fa', decision: 'reject', reason: 'subtitles need another pass', newConstraintsJson: JSON.stringify([{ type: 'required_check', kind: 'hard', key: 'brand_review' }]), expectedVersion: cur.version }, 'fa_peer');
  assert.equal(back.error, undefined, `send-back after an early move must work: ${JSON.stringify(back)}`);

  // Advance clock past peer_fa milestone -> objective "behind"
  now = Date.parse('2026-12-02T14:00:00Z');
  up = await ui('listUpcoming', {}, 'pm_lead');
  item = up.items.find((x) => x.proposalId === pid);
  assert.equal(item.milestonePace?.status, 'behind', 'past peer_fa target -> behind');

  // Clear milestones -> pace disappears (no guessing); closed proposal refuses milestone edits
  assert.equal((await ui('setStepMilestones', { proposalId: pid, clear: true }, 'pm_lead')).cleared, true);
  up = await ui('listUpcoming', {}, 'pm_lead');
  assert.equal(up.items.find((x) => x.proposalId === pid).milestonePace, undefined);

  // 5. Audit hash chain intact
  const report = await ui('getAuditReport', { proposalId: pid }, 'pm_lead');
  assert.equal(report.chain.valid, true);
  const whats = report.entries.map((e) => e.what).join('\n');
  assert.match(whats, /Set step target dates/);
  assert.match(whats, /Moved release earlier/);
  await ui('withdrawProposal', { proposalId: pid, reason: 'Done' }, 'pm_lead');
  assert.equal((await ui('setStepMilestones', { proposalId: pid, milestones: { peer_fa: '2026-12-02T10:00:00Z' } }, 'pm_lead')).error?.code, 'E_STATE_INVALID');
  // 6. A plan already at the earliest time the roles allow is not touched: no voided signature, no new version, no restart.
  {
    const c2 = await act('create-proposal-action', { issueKey: 'VID-31', title: 'Weekly Market Video #31', requiredDepts: 'peer_fa,pm_review,pm_final,director,manager_two', sequential: true }, 'pm_lead');
    let v2 = c2.version, last2;
    for (const [key, extra, who] of [
      ['submit-required-checks-action', { dept: 'peer_fa', checks: 'brand_review' }, 'fa_peer'],
      ['submit-release-window-action', { dept: 'pm_review', urgency: 'normal' }, 'pm_lead'],
      ['submit-required-checks-action', { dept: 'pm_final', checks: 'launch_announcement' }, 'pm_lead'],
      ['submit-review-requirement-action', { dept: 'director', minReviewHours: 2, preferredReviewHours: 4 }, 'director'],
      ['submit-review-requirement-action', { dept: 'manager_two', minReviewHours: 2, preferredReviewHours: 4 }, 'mgr2'],
    ]) { last2 = await act(key, { proposalId: c2.proposalId, expectedVersion: v2, ...extra }, who); v2 = last2.version; }
    const pre2 = await ui('previewRescheduleEarlier', { proposalId: c2.proposalId, earlierHours: 12 }, 'pm_lead');
    assert.equal(pre2.feasible, false);
    const mv2 = await ui('rescheduleEarlier', { proposalId: c2.proposalId, expectedVersion: v2, earlierHours: 12 }, 'pm_lead');
    assert.equal(mv2.error, undefined, JSON.stringify(mv2));
    assert.equal(mv2.movedHours, 0);
    assert.equal(mv2.version, v2, 'nothing moved, so the version is untouched');
    await ui('withdrawProposal', { proposalId: c2.proposalId, reason: 'Done' }, 'pm_lead');
  }
  // 7. A release planned toward its deadline (aim = deadline minus a buffer) can still be moved earlier: the aim is replaced and the preview says so.
  {
    const c3 = await act('create-proposal-action', { issueKey: 'VID-32', title: 'Weekly Market Video #32', requiredDepts: 'peer_fa,pm_review,pm_final,director,manager_two', sequential: true }, 'pm_lead');
    let v3 = c3.version, last3;
    for (const [key, extra, who] of [
      ['submit-required-checks-action', { dept: 'peer_fa', checks: 'brand_review' }, 'fa_peer'],
      ['submit-release-window-action', { dept: 'pm_review', urgency: 'planned', earliestIso: '2026-12-04T10:00:00Z', latestIso: '2026-12-08T18:00:00Z', bufferHours: 48 }, 'pm_lead'],
      ['submit-required-checks-action', { dept: 'pm_final', checks: 'launch_announcement' }, 'pm_lead'],
      ['submit-review-requirement-action', { dept: 'director', minReviewHours: 2, preferredReviewHours: 4 }, 'director'],
      ['submit-review-requirement-action', { dept: 'manager_two', minReviewHours: 2, preferredReviewHours: 4 }, 'mgr2'],
    ]) { last3 = await act(key, { proposalId: c3.proposalId, expectedVersion: v3, ...extra }, who); v3 = last3.version; }
    const pre3 = await ui('previewRescheduleEarlier', { proposalId: c3.proposalId, earlierHours: 24 }, 'pm_lead');
    assert.equal(pre3.error, undefined, JSON.stringify(pre3));
    assert.equal(pre3.feasible, true, `a planned release moves earlier too: ${JSON.stringify(pre3)}`);
    assert.ok(pre3.movedHours >= 1 && pre3.movedHours <= 24);
    assert.equal(pre3.replacesPmTarget, true, 'the preview says the deadline aim is replaced');
    const mv3 = await ui('rescheduleEarlier', { proposalId: c3.proposalId, expectedVersion: v3, earlierHours: 24 }, 'pm_lead');
    assert.equal(mv3.error, undefined, JSON.stringify(mv3));
    assert.equal(mv3.movedHours, pre3.movedHours);
    await ui('withdrawProposal', { proposalId: c3.proposalId, reason: 'Done' }, 'pm_lead');
  }

  // 8. Without a sign-off chain the message does not talk about a chain.
  {
    const c4 = await act('create-proposal-action', { issueKey: 'VID-33', title: 'Weekly Market Video #33', requiredDepts: 'peer_fa,pm_review,pm_final,director,manager_two' }, 'pm_lead');
    let v4 = c4.version, last4;
    for (const [key, extra, who] of [
      ['submit-required-checks-action', { dept: 'peer_fa', checks: 'brand_review' }, 'fa_peer'],
      ['submit-release-window-action', { dept: 'pm_review', earliestIso: '2026-12-04T10:00:00Z', latestIso: '2026-12-08T18:00:00Z' }, 'pm_lead'],
      ['submit-required-checks-action', { dept: 'pm_final', checks: 'launch_announcement' }, 'pm_lead'],
      ['submit-review-requirement-action', { dept: 'director', minReviewHours: 2, preferredReviewHours: 4 }, 'director'],
      ['submit-review-requirement-action', { dept: 'manager_two', minReviewHours: 2, preferredReviewHours: 4 }, 'mgr2'],
    ]) { last4 = await act(key, { proposalId: c4.proposalId, expectedVersion: v4, ...extra }, who); v4 = last4.version; }
    const pre4 = await ui('previewRescheduleEarlier', { proposalId: c4.proposalId, earlierHours: 24 }, 'pm_lead');
    assert.equal(pre4.sequential, true, 'the course team is always a chain, whatever was asked');
    const mv4 = await ui('rescheduleEarlier', { proposalId: c4.proposalId, expectedVersion: v4, earlierHours: 24 }, 'pm_lead');
    assert.equal(mv4.error, undefined, JSON.stringify(mv4));
    await ui('withdrawProposal', { proposalId: c4.proposalId, reason: 'Done' }, 'pm_lead');
  }
  // 9. Without a sign-off chain the panel's board and the overview give the same verdict.
  {
    const c5 = await act('create-proposal-action', { issueKey: 'VID-34', title: 'Weekly Market Video #34', requiredDepts: 'peer_fa,pm_review,pm_final,director,manager_two' }, 'pm_lead');
    let v5 = c5.version, last5;
    for (const [key, extra, who] of [
      ['submit-required-checks-action', { dept: 'peer_fa', checks: 'brand_review' }, 'fa_peer'],
      ['submit-release-window-action', { dept: 'pm_review', urgency: 'normal' }, 'pm_lead'],
      ['submit-required-checks-action', { dept: 'pm_final', checks: 'launch_announcement' }, 'pm_lead'],
      ['submit-review-requirement-action', { dept: 'director', minReviewHours: 2, preferredReviewHours: 4 }, 'director'],
      ['submit-review-requirement-action', { dept: 'manager_two', minReviewHours: 2, preferredReviewHours: 4 }, 'mgr2'],
    ]) { last5 = await act(key, { proposalId: c5.proposalId, expectedVersion: v5, ...extra }, who); v5 = last5.version; }
    const hours = (h) => new Date(now + h * 3600_000).toISOString();
    assert.equal((await ui('setStepMilestones', { proposalId: c5.proposalId, milestones: { peer_fa: hours(6), pm_review: hours(20) } }, 'pm_lead')).error, undefined);
    await bind(c5.proposalId);
    const b5 = (await ui('getBoard', { issueKey: 'VID-34' }, 'pm_lead')).proposals[0];
    const ack = await ui('signOff', { proposalId: c5.proposalId, solutionId: b5.arbitration.chosen.id, dept: 'peer_fa', decision: 'ack', expectedVersion: b5.version }, 'fa_peer');
    assert.equal(ack.error, undefined, JSON.stringify(ack));
    now += 8 * 3600_000; // past the first target, inside the sign-off window
    const fromBoard = (await ui('getBoard', { issueKey: 'VID-34' }, 'pm_lead')).proposals[0].milestonePace;
    const fromList = (await ui('listUpcoming', {}, 'pm_lead')).items.find((x) => x.proposalId === c5.proposalId).milestonePace;
    assert.equal(fromList.status, 'ahead', 'signed before its target date, the next target is still ahead of us');
    assert.deepEqual(fromBoard, fromList, 'the board and the overview say the same thing for a request without a chain');
    await ui('withdrawProposal', { proposalId: c5.proposalId, reason: 'Done' }, 'pm_lead');
  }
  ok(`[${kind}] objective ahead/behind milestones, PM early reschedule (void+seat-reset+notify), clear, closed guard, and intact hash chain verified`);
}

console.log(`PASS pm.milestones.test.js (${n} checks)`);
process.exit(0);
