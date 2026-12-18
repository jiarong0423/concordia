/**
 * Automatic PM cover, on BOTH stores (memory + sql). Only the PM has a deputy. An administrator names the deputy once;
 * while the PM's announced leave includes today the PM's chain steps go to the deputy by themselves, and they come back
 * the same way. Nobody presses a switch.
 */
import assert from 'node:assert/strict';
import { createApp } from '../src/app.js';
import { createGroupDirectory } from '../src/adapters/groupDirectory.js';
import { MemoryRepo } from '../src/adapters/memoryRepo.js';
import { ForgeSqlRepo } from '../src/adapters/forgeSqlRepo.js';
import { JsArbiter } from '../src/adapters/jsArbiter.js';
import { teamProfile } from '../src/core/profiles.js';
import { sqliteClient } from './helpers/sqliteClient.js';

let n = 0;
const ok = (name) => console.log(`  ok ${++n} ${name}`);

const GROUPS = {
  fa_peer: ['concordia-peer-fa'],
  pm_lead: ['concordia-pm-review', 'concordia-pm-final'],
  deputy: [],
  director: ['concordia-director'],
  mgr2: ['concordia-manager-two'],
  admin: [],
  visitor: [],
};
const HOUR = 3_600_000;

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
  const code = async (call, payload, who) => (await ui(call, payload, who)).error?.code ?? 'ok';
  const turns = () => mentions.filter((m) => m.text.startsWith('Your turn'));

  assert.equal((await ui('addApprover', { dept: 'pm_review', accountId: 'pm_lead' }, 'admin')).error, undefined);
  const created = await act('create-proposal-action', { issueKey: 'VID-7', title: 'Weekly Market Video #7', requiredDepts: 'peer_fa,pm_review,pm_final,director,manager_two', sequential: true }, 'pm_lead');
  assert.ok(!created.error, JSON.stringify(created));
  let v = created.version, last;
  for (const [key, extra, who] of [
    ['submit-required-checks-action', { dept: 'peer_fa', checks: 'brand_review' }, 'fa_peer'],
    ['submit-release-window-action', { dept: 'pm_review', urgency: 'normal' }, 'pm_lead'],
    ['submit-required-checks-action', { dept: 'pm_final', checks: 'launch_announcement' }, 'pm_lead'],
    ['submit-review-requirement-action', { dept: 'director', minReviewHours: 2, preferredReviewHours: 4 }, 'director'],
    ['submit-review-requirement-action', { dept: 'manager_two', minReviewHours: 2, preferredReviewHours: 4 }, 'mgr2'],
  ]) {
    last = await act(key, { proposalId: created.proposalId, expectedVersion: v, ...extra }, who);
    assert.ok(!last.error, `${key}: ${JSON.stringify(last)}`);
    v = last.version;
  }
  // Every approval needs a file to review: the opener names one first.
  const bound = await ui('setDeliverableVersion', { proposalId: created.proposalId, label: 'cut-v1' }, 'pm_lead');
  assert.ok(!bound.error, JSON.stringify(bound));
  v = bound.version ?? (await repo.getProposal(created.proposalId)).version;
  const solutionId = last.arbitration.chosen.id;
  const pid = created.proposalId;
  const sign = (dept, who) => ui('signOff', { proposalId: pid, solutionId, dept, decision: 'ack', expectedVersion: v }, who);
  const board = async (who = 'pm_lead') => ui('getBoard', { issueKey: 'VID-7' }, who);
  const chain = async () => (await board()).proposals.find((p) => p.proposalId === pid).signoffChain;

  // 2026-12-03 UI round: the course setup offers no software checks, and a seat left from the other setup can still be removed
  {
    const offered = (await act('list-check-catalogue-action', {}, 'pm_lead')).checks.map((c) => c.key);
    assert.ok(offered.includes('content_review') && !offered.includes('brand_review') && !offered.includes('launch_announcement'), offered.join(','));
    assert.equal(await code('removeMember', { accountId: 'visitor', dept: 'engineering' }, 'admin'), 'ok');
  }

  // who may name a deputy: an administrator, in the panel, a real person
  assert.equal(await code('setPmDeputy', { accountId: 'deputy' }, 'pm_lead'), 'E_FORBIDDEN');
  assert.equal(await code('setPmDeputy', { accountId: 'deputy' }, 'visitor'), 'E_FORBIDDEN');
  assert.equal(await code('setPmDeputy', { accountId: 'ghost_1' }, 'admin'), 'E_SCHEMA');
  await assert.rejects(app.service.setPmDeputy({ accountId: 'admin', via: 'agent', channel: 'api' }, { accountId: 'deputy' }), /in the Concordia panel/);
  assert.equal(await code('setPmDeputy', { accountId: 'deputy' }, 'admin'), 'ok');
  let b = await board('deputy');
  assert.deepEqual(b.cover, { deputy: 'deputy', active: [] });
  assert.deepEqual(b.people.pm_review, ['pm_lead']);
  assert.ok(!b.me.departments.includes('pm_review'), 'a deputy holds nothing until the PM is away');
  ok(`[${kind}] only an administrator names the PM's deputy; naming alone grants nothing`);

  // leave announced in advance, noted once for the PM: both PM steps
  const noted = await ui('setRoleDuty', { role: 'pm_review', from: '2026-12-01', to: '2026-12-03' }, 'pm_lead');
  assert.ok(!noted.error, JSON.stringify(noted));
  b = await board('deputy');
  assert.deepEqual(Object.keys(b.dutyRoster).sort(), ['pm_final', 'pm_review']);
  assert.deepEqual(b.cover.active.sort(), ['pm_final', 'pm_review']);
  assert.ok(b.me.departments.includes('pm_review') && b.me.departments.includes('pm_final'));
  assert.equal(turns().length, 1, 'the first step is not a PM step: nobody else is told');
  const s1 = await sign('peer_fa', 'fa_peer');
  assert.ok(!s1.error, JSON.stringify(s1));
  v = s1.version;
  assert.deepEqual(turns().at(-1).to, ['deputy']);
  assert.match(turns().at(-1).text, /step 2 of 5.*You are covering: the PM is on leave until 2026-12-03\./s);
  const stuck = await ui('getBlockers', { proposalId: pid }, 'fa_peer');
  assert.ok(stuck.blockers.find((x) => x.dept === 'pm_review').people.some((x) => x.accountId === 'deputy'), 'a reminder reaches the deputy: ' + JSON.stringify(stuck.blockers));
  // Cover gives the PM's signing turns, not the right to change anyone's leave: it could otherwise prolong itself.
  assert.equal(await code('setRoleDuty', { role: 'pm_review', from: '2026-12-01', to: '2027-03-30' }, 'deputy'), 'E_FORBIDDEN', 'the deputy cannot extend the PM leave');
  assert.equal(await code('setRoleDuty', { role: 'pm_review', clear: true }, 'deputy'), 'E_FORBIDDEN', 'the deputy cannot end the PM leave');
  assert.equal(await code('setRoleDuty', { role: 'director', from: '2026-12-01', to: '2026-12-02' }, 'deputy'), 'E_FORBIDDEN', 'the deputy cannot note leave for another role');
  assert.equal((await board('deputy')).dutyRoster.pm_review.to, '2026-12-03', 'the PM leave is as the PM noted it');
  ok(`[${kind}] during the PM's leave the PM step goes to the deputy by itself: notification, reminder and rights`);

  assert.equal(await code('signOff', { proposalId: pid, solutionId, dept: 'pm_review', decision: 'ack', expectedVersion: v }, 'visitor') === 'ok', false);
  assert.equal(await code('acknowledgeTurn', { proposalId: pid }, 'deputy'), 'ok');
  const s2 = await sign('pm_review', 'deputy');
  assert.ok(!s2.error, JSON.stringify(s2));
  v = s2.version;
  let steps = (await chain()).steps;
  assert.equal(steps[1].status, 'signed');
  assert.equal(steps[1].viaStandIn, true, 'the record says a deputy signed');
  assert.deepEqual(turns().at(-1).to, ['deputy']);
  ok(`[${kind}] the deputy signs the PM step and the chain marks it as a proxy signature`);

  // the request's own record says who changed what, and that a deputy signed
  assert.equal(await code('setRoleProgress', { proposalId: pid, role: 'video_editor', progress: 40 }, 'pm_lead'), 'ok');
  assert.equal(await code('setRoleProgress', { proposalId: pid, role: 'video_editor', progress: 70, hasBuffer: true }, 'pm_lead'), 'ok');
  const record = async () => (await ui('getAuditReport', { proposalId: pid }, 'pm_lead'));
  let rec = await record();
  const says = (re) => rec.entries.filter((e) => re.test(e.what));
  assert.equal(says(/^Noted leave — PM Review, PM Cut & Subtitles: 2026-12-01 to 2026-12-03$/)[0]?.who, 'pm_lead', JSON.stringify(rec.entries.map((e) => e.what)));
  assert.equal(says(/^Told the role whose turn it is — step 2, PM Review: 1 notified \(the PM's deputy; PM on leave until 2026-12-03\)$/).length, 1);
  assert.equal(says(/^Signed as the PM’s deputy — PM Review \(PM leave 2026-12-01 to 2026-12-03, noted by pm_lead; deputy named by admin\)$/)[0]?.who, 'deputy');
  assert.deepEqual(says(/^Entered progress/).map((e) => e.what), ['Entered progress — Video editor: 40%', 'Entered progress — Video editor: 70%, reserve ready']);
  assert.equal(rec.chain.valid, true);
  assert.ok(!/@u_|set role progress|proxy signature|leave noted/.test(rec.entries.map((e) => e.what).join('\n')), 'no internal names in the record');
  ok(`[${kind}] the record shows leave, the deputy signature and each progress entry in words`);

  // the PM is back early: the waiting step returns to the PM, nobody switches anything else
  assert.equal(await code('setRoleDuty', { role: 'pm_final', clear: true }, 'pm_lead'), 'ok');
  assert.deepEqual(turns().at(-1).to, ['pm_lead']);
  assert.ok(!/covering/.test(turns().at(-1).text));
  assert.equal(await code('signOff', { proposalId: pid, solutionId, dept: 'pm_final', decision: 'ack', expectedVersion: v }, 'deputy') === 'ok', false);
  assert.equal((await chain()).steps[1].viaStandIn, true, 'the earlier proxy mark stays after the leave ends');
  assert.ok((await record()).entries.some((e) => /^Removed leave — PM Review, PM Cut & Subtitles$/.test(e.what)));
  assert.deepEqual((await board()).cover.active, []);
  ok(`[${kind}] when the leave ends the waiting step goes back to the PM and the deputy loses the right`);

  // leave that starts later: nothing moves today; the hourly sweep moves it on the day, once
  assert.equal(await code('setRoleDuty', { role: 'pm_review', from: '2026-12-02', to: '2026-12-02' }, 'pm_lead'), 'ok');
  const before = turns().length;
  await app.service.sweepTimeouts();
  assert.equal(turns().length, before);
  now += 15 * HOUR; // 12-02 01:00 UTC
  await app.service.sweepTimeouts();
  assert.equal(turns().length, before + 1);
  assert.deepEqual(turns().at(-1).to, ['deputy']);
  await app.service.sweepTimeouts();
  assert.equal(turns().length, before + 1, 'told once');
  ok(`[${kind}] on the first day of announced leave the sweep hands the waiting step to the deputy, once`);

  // day after the leave: nothing to clear, the cover simply ends
  now = Date.parse('2026-12-03T00:30:00Z');
  assert.deepEqual((await board()).cover.active, []);
  assert.ok(!(await board('deputy')).me.departments.includes('pm_final'));
  ok(`[${kind}] the cover ends by itself the day after the leave`);

  // removing the deputy ends cover at once; other roles never have one
  assert.equal(await code('setRoleDuty', { role: 'pm_review', from: '2026-12-03', to: '2026-12-04' }, 'pm_lead'), 'ok');
  assert.deepEqual((await board()).cover.active.sort(), ['pm_final', 'pm_review']);
  assert.equal(await code('setRoleDuty', { role: 'director', from: '2026-12-03', to: '2026-12-04' }, 'admin'), 'ok');
  assert.ok(!(await board('deputy')).me.departments.includes('director'), 'a director on leave is not covered by anyone');
  assert.equal(await code('setPmDeputy', { clear: true }, 'admin'), 'ok');
  rec = await record();
  assert.ok(rec.entries.some((e) => /^Removed the PM deputy — \S/.test(e.what)) && rec.entries.some((e) => /^Noted leave — Director: /.test(e.what)), 'leave of a role without a deputy is on record too');
  assert.deepEqual((await board()).cover, { deputy: null, active: [] });
  ok(`[${kind}] only the PM is covered, and removing the deputy ends it at once`);
}

// the seven-department profile has no automatic cover
{
  const profile = teamProfile('general');
  const app = createApp({ repo: new MemoryRepo(), jira: { comment: async () => {} }, directory: { ...createGroupDirectory({ registry: profile.registry, lookupGroups: async () => [], lookupMembers: async () => [] }), isAdmin: async () => true }, arbiter: new JsArbiter(), departments: profile.departments, config: profile.config });
  const r = await app.handleUiResolver({ call: 'setPmDeputy', payload: { accountId: 'someone_1' }, context: { accountId: 'admin' } });
  assert.equal(r.error?.code, 'E_STATE_INVALID', JSON.stringify(r));
  ok('the general profile refuses a PM deputy');
}
console.log('PASS course.cover.test.js');
