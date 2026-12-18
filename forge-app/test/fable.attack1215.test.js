/**
 * Regressions for the Fable sandbox attack test of 2026-12-15, on BOTH stores (memory + sql).
 *  A1: after a re-open, a plan record that cannot be saved must not leave the earlier plan and its approvals usable.
 *  A2: an approval whose reason ends in "(draft)" is an approval: the gate finds it and the report does not call it a draft.
 *  B1: approvals the PM's deputy gives while covering the PM's leave count as the PM role's, so the PM cannot also sign
 *      as another role on the same request. The same hand-over by delegation was already refused.
 * B3: a newer request its own opener takes back, with nothing on it but the opener's own requirements, does not keep the
 *     release gate of a finished decision shut. Work, an objection or a withdrawal by anybody else still does.
 * B4: moving or clearing a target date after it was missed does not turn Behind into On track.
 * R1-R16: the three-person review of 2026-12-15 (output/review3_20261215), with a clock that moves between any two readings.
 */
import assert from 'node:assert/strict';
import { createApp } from '../src/app.js';
import { createGroupDirectory } from '../src/adapters/groupDirectory.js';
import { MemoryRepo } from '../src/adapters/memoryRepo.js';
import { ForgeSqlRepo } from '../src/adapters/forgeSqlRepo.js';
import { JsArbiter } from '../src/adapters/jsArbiter.js';
import { teamProfile } from '../src/core/profiles.js';
import { sqliteClient } from './helpers/sqliteClient.js';
import { ERASED } from '../src/core/service.js';
import { createAccessDirectory } from '../src/adapters/accessDirectory.js';
import { describeCommitted } from '../src/core/tasks.js';
import { buildPreview } from '../scripts/preview-server.mjs';
import { mountLive } from './helpers/fakeDom.js';

let n = 0;
const ok = (name) => console.log(`  ok ${++n} ${name}`);
const HOUR = 3_600_000;
const ORDER = ['peer_fa', 'pm_review', 'pm_final', 'director', 'manager_two'];

const GROUPS = {
  fa_peer: ['concordia-peer-fa'],
  pm_peer: ['concordia-peer-fa', 'concordia-pm-review', 'concordia-pm-final'], // an instructor who is also a PM (B1, other order)
  pm_lead: ['concordia-pm-review', 'concordia-pm-final', 'concordia-director'], // the PM also holds Director (B1)
  deputy: [],
  director: ['concordia-director'],
  mgr2: ['concordia-manager-two'],
  admin: [],
  boss: ['concordia-peer-fa', 'concordia-pm-review', 'concordia-pm-final', 'concordia-director', 'concordia-manager-two'], // an administrator on their own sample
};
const WHO = { peer_fa: 'fa_peer', pm_review: 'pm_lead', pm_final: 'pm_lead', director: 'director', manager_two: 'mgr2' };

async function build(kind, { title = 'Weekly Market Video #9', opener = 'pm_lead', everyone = null, mark = false } = {}) {
  let now = Date.parse('2026-12-01T10:00:00Z');
  const profile = teamProfile('course');
  const repo = kind === 'sql' ? new ForgeSqlRepo(sqliteClient()) : new MemoryRepo();
  const dir = {
    ...createGroupDirectory({
      registry: profile.registry,
      lookupGroups: async (id) => GROUPS[id] ?? [],
      lookupMembers: async (group) => Object.entries(GROUPS).filter(([, gs]) => gs.includes(group)).map(([id]) => id),
    }),
    isAdmin: async (id) => id === 'admin' || id === 'boss',
    accountExists: async (id) => id in GROUPS,
  };
  dir.groupMembersOf = (dept) => dir.membersOf(dept);
  const jira = { comment: async () => {}, notify: async () => {}, onEscalated: async () => {}, onCommitted: async () => ({}) };
  const app = createApp({ repo, jira, directory: dir, arbiter: new JsArbiter(), departments: profile.departments, config: profile.config, clock: () => now });
  const act = (key, payload, accountId) => app.handleAction(payload, { moduleKey: key, accountId });
  const ui = (call, payload, accountId) => app.handleUiResolver({ call, payload, context: { accountId } });
  const created = await act('create-proposal-action', { issueKey: 'VID-9', title, requiredDepts: ORDER.join(','), sequential: true }, opener);
  assert.ok(!created.error, JSON.stringify(created));
  const pid = created.proposalId;
  const ver = async () => (await repo.getProposal(pid)).version;
  if (mark) { const r = await ui('seedSampleSuggestions', { proposalId: pid }, opener); assert.ok(!r.error, JSON.stringify(r)); }
  for (const [key, extra, who] of [
    ['submit-required-checks-action', { dept: 'peer_fa', checks: 'content_review' }, 'fa_peer'],
    ['submit-release-window-action', { dept: 'pm_review', urgency: 'normal' }, 'pm_lead'],
    ['submit-required-checks-action', { dept: 'pm_final', checks: 'content_review' }, 'pm_lead'],
    ['submit-review-requirement-action', { dept: 'director', minReviewHours: 2, preferredReviewHours: 4 }, 'director'],
    ['submit-review-requirement-action', { dept: 'manager_two', minReviewHours: 2, preferredReviewHours: 4 }, 'mgr2'],
  ]) {
    const r = await act(key, { proposalId: pid, expectedVersion: await ver(), ...extra }, everyone ?? who);
    assert.ok(!r.error, `${key}: ${JSON.stringify(r)}`);
  }
  const arb = async () => repo.getLatestArbitration(pid);
  const bound = await ui('setDeliverableVersion', { proposalId: pid, expectedVersion: await ver(), label: 'V1' }, everyone ?? 'pm_lead');
  assert.ok(!bound.error, JSON.stringify(bound));
  const sign = async (dept, who = WHO[dept], extra = {}) => ui('signOff', { proposalId: pid, solutionId: (await arb()).result.chosen.id, dept, decision: 'ack', expectedVersion: await ver(), ...extra }, who);
  return { app, repo, act, ui, pid, arb, sign, ver, tick: (ms) => { now += ms; } };
}

for (const kind of ['memory', 'sql']) {
  // A1 ---------------------------------------------------------------------------------------------------------------
  {
    const w = await build(kind);
    for (const d of ORDER.slice(0, 4)) assert.ok(!(await w.sign(d)).error, d);
    const before = await w.arb();
    assert.ok(!(await w.ui('requestEscalation', { proposalId: w.pid, reason: 'needs a longer review' }, 'director')).error);
    assert.ok(!(await w.ui('resolveEscalation', { proposalId: w.pid, decision: 'reopen', reason: 'change the review time' }, 'pm_lead')).error);
    assert.ok(!(await w.act('submit-review-requirement-action', { proposalId: w.pid, expectedVersion: await w.ver(), dept: 'director', minReviewHours: 8, preferredReviewHours: 8 }, 'director')).error);
    w.tick(25 * HOUR);
    const save = w.repo.saveArbitration.bind(w.repo);
    w.repo.saveArbitration = async () => { throw new Error('database unavailable'); };
    await w.app.service.sweepTimeouts();
    assert.equal((await w.arb()).id, before.id, 'the new record could not be saved');
    const held = await w.repo.getProposal(w.pid);
    assert.equal(held.outcome?.replanPending, true, 'the proposal says its plan is being rebuilt');
    assert.match((await w.sign('manager_two')).error?.message ?? '', /being recalculated/, 'nobody finishes the earlier plan');
    w.repo.saveArbitration = save;
    await w.app.service.sweepTimeouts();
    const after = await w.arb();
    assert.notEqual(after.id, before.id, 'the sweeper rebuilt the plan');
    assert.ok((after.result.chosen.review_hours ?? after.result.chosen.reviewHours) >= 8, 'with the new hard minimum');
    assert.equal((await w.repo.getProposal(w.pid)).outcome?.replanPending, undefined);
    assert.match((await w.sign('manager_two')).error?.message ?? '', /out of turn/, 'the chain starts again from step one');
    ok(`[${kind}] A1 a plan record that cannot be saved never leaves the earlier plan signable; the sweeper rebuilds it`);
  }
  // A2 ---------------------------------------------------------------------------------------------------------------
  {
    const w = await build(kind);
    for (const d of ORDER) {
      const r = await w.sign(d, WHO[d], d === 'director' ? { reason: 'looks fine (draft)' } : {});
      assert.ok(!r.error, `${d}: ${JSON.stringify(r)}`);
    }
    assert.equal((await w.repo.getProposal(w.pid)).state, 'COMMITTED');
    const gate = await w.app.service.gateForIssue('VID-9', 'committed');
    assert.equal(gate.result, true, gate.errorMessage);
    const rep = await w.ui('getAuditReport', { proposalId: w.pid }, 'pm_lead');
    const line = rep.entries.map((e) => e.what).find((t) => /— Director/.test(t) && /looks fine/.test(t));
    assert.match(line ?? '', /^Approved the plan/, line);
    ok(`[${kind}] A2 a reason ending in "(draft)" does not turn a real approval into a draft`);
  }
  // B1 ---------------------------------------------------------------------------------------------------------------
  {
    const w = await build(kind);
    assert.ok(!(await w.ui('setPmDeputy', { accountId: 'deputy' }, 'admin')).error);
    assert.ok(!(await w.ui('setRoleDuty', { role: 'pm_review', from: '2026-12-01', to: '2026-12-01' }, 'pm_lead')).error);
    assert.ok(!(await w.sign('peer_fa')).error);
    for (const d of ['pm_review', 'pm_final']) assert.ok(!(await w.sign(d, 'deputy')).error, d);
    const refused = await w.sign('director', 'pm_lead');
    assert.equal(refused.error?.code, 'E_FORBIDDEN', JSON.stringify(refused));
    assert.match(refused.error.message, /one person signs one role's steps/);
    const other = await w.sign('director', 'director');
    assert.ok(!other.error, 'another Director can still sign: ' + JSON.stringify(other));
    assert.ok(!(await w.sign('manager_two')).error);
    assert.equal((await w.repo.getProposal(w.pid)).state, 'COMMITTED');
    assert.equal((await w.app.service.gateForIssue('VID-9', 'committed')).result, true);
    ok(`[${kind}] B1 the PM's steps signed by their deputy count as the PM role's: the PM cannot also sign as Director`);
  }
  // B1, the other order ------------------------------------------------------------------------------------------------
  {
    const w = await build(kind);
    assert.ok(!(await w.ui('setPmDeputy', { accountId: 'deputy' }, 'admin')).error);
    assert.ok(!(await w.sign('peer_fa', 'pm_peer')).error);
    assert.ok(!(await w.ui('setRoleDuty', { role: 'pm_review', from: '2026-12-01', to: '2026-12-01' }, 'pm_peer')).error);
    const refused = await w.sign('pm_review', 'deputy');
    assert.equal(refused.error?.code, 'E_FORBIDDEN', JSON.stringify(refused));
    assert.match(refused.error.message, /a holder of the role you are covering already signed as/);
    assert.ok(!(await w.sign('pm_review', 'pm_lead')).error, 'another PM who signed nothing else can still sign');
    ok(`[${kind}] B1 a PM who already signed as the instructor cannot have their deputy sign the PM steps`);
  }
  // B1 on an administrator's own sample: the judge walk with a deputy (JUDGE_GUIDE 1b) still finishes ---------------------
  {
    const opts = { title: 'Sample: Weekly video', opener: 'boss', everyone: 'boss' };
    const w = await build(kind, { ...opts, mark: true });
    assert.ok(!(await w.ui('setPmDeputy', { accountId: 'deputy' }, 'admin')).error);
    assert.ok(!(await w.sign('peer_fa', 'boss')).error);
    assert.ok(!(await w.ui('setRoleDuty', { role: 'pm_review', from: '2026-12-01', to: '2026-12-01' }, 'boss')).error);
    const covered = await w.sign('pm_review', 'deputy');
    assert.ok(!covered.error, JSON.stringify(covered));
    assert.ok(!(await w.ui('setRoleDuty', { role: 'pm_review', clear: true }, 'boss')).error);
    for (const d of ['pm_final', 'director', 'manager_two']) { const r = await w.sign(d, 'boss'); assert.ok(!r.error, `${d}: ${JSON.stringify(r)}`); }
    assert.equal((await w.repo.getProposal(w.pid)).state, 'COMMITTED');
    assert.equal((await w.app.service.gateForIssue('VID-9', 'committed')).result, false, 'a sample never opens the gate');
    ok(`[${kind}] B1 an administrator's own sample can still be walked with a deputy, and never opens the gate`);
    const fake = await build(kind, opts); // the title alone gives no exemption
    assert.equal((await fake.sign('peer_fa', 'boss')).error?.code, 'E_FORBIDDEN');
    ok(`[${kind}] B1 a request only titled as a sample gets no exemption`);
  }
}
// B3 and B4: requests taken back, and target dates moved after they were missed ------------------------------------
{
const DAY = 86_400_000;
const ORDER = ['peer_fa', 'pm_review', 'pm_final', 'director', 'manager_two'];
const GROUPS = {
  fa_peer: ['concordia-peer-fa'], fa_two: ['concordia-peer-fa'],
  pm_lead: ['concordia-pm-review', 'concordia-pm-final'],
  director: ['concordia-director'], mgr2: ['concordia-manager-two'], admin: [],
};
const WHO = { peer_fa: 'fa_peer', pm_review: 'pm_lead', pm_final: 'pm_lead', director: 'director', manager_two: 'mgr2' };

function world(kind) {
  let now = Date.parse('2026-12-01T10:00:00Z');
  const profile = teamProfile('course');
  const repo = kind === 'sql' ? new ForgeSqlRepo(sqliteClient()) : new MemoryRepo();
  const dir = {
    ...createGroupDirectory({
      registry: profile.registry,
      lookupGroups: async (id) => GROUPS[id] ?? [],
      lookupMembers: async (g) => Object.entries(GROUPS).filter(([, gs]) => gs.includes(g)).map(([id]) => id),
    }),
    isAdmin: async (id) => id === 'admin',
    accountExists: async (id) => id in GROUPS,
  };
  dir.groupMembersOf = (d) => dir.membersOf(d);
  const jira = { comment: async () => {}, notify: async () => {}, onEscalated: async () => {}, onCommitted: async () => ({}) };
  const app = createApp({ repo, jira, directory: dir, arbiter: new JsArbiter(), departments: profile.departments, config: profile.config, clock: () => (now += 1000) });
  const act = (key, payload, who) => app.handleAction(payload, { moduleKey: key, accountId: who });
  const ui = (call, payload, who) => app.handleUiResolver({ call, payload, context: { accountId: who } });
  const good = (r, what) => { assert.ok(!r.error, `${what}: ${JSON.stringify(r)}`); return r; };
  const ver = async (id) => (await repo.getProposal(id)).version;
  const start = async (issueKey, who) => good(await act('create-proposal-action', { issueKey, title: 'Weekly Market Video', requiredDepts: ORDER.join(','), sequential: true }, who), 'create').proposalId;
  const send = async (id, key, extra, who) => good(await act(key, { proposalId: id, expectedVersion: await ver(id), ...extra }, who), key);
  const from = (at) => ({ earliestIso: new Date(Date.parse(at)).toISOString(), latestIso: new Date(Date.parse(at) + 4 * DAY).toISOString() });
  const open = async (issueKey, extra = {}) => {
    const id = await start(issueKey, 'pm_lead');
    await send(id, 'submit-required-checks-action', { dept: 'peer_fa', checks: 'content_review' }, 'fa_peer');
    await send(id, 'submit-release-window-action', { dept: 'pm_review', urgency: 'normal', ...extra }, 'pm_lead');
    await send(id, 'submit-required-checks-action', { dept: 'pm_final', checks: 'content_review' }, 'pm_lead');
    await send(id, 'submit-review-requirement-action', { dept: 'director', minReviewHours: 2, preferredReviewHours: 4 }, 'director');
    await send(id, 'submit-review-requirement-action', { dept: 'manager_two', minReviewHours: 2, preferredReviewHours: 4 }, 'mgr2');
    good(await ui('setDeliverableVersion', { proposalId: id, expectedVersion: await ver(id), label: 'V1' }, 'pm_lead'), 'version');
    return id;
  };
  const sign = async (id, dept) => good(await ui('signOff', { proposalId: id, solutionId: (await repo.getLatestArbitration(id)).result.chosen.id, dept, decision: 'ack', expectedVersion: await ver(id) }, WHO[dept]), dept);
  const gate = async (issueKey) => (await app.service.gateForIssue(issueKey, 'committed')).result;
  const withdraw = async (id, who) => good(await ui('withdrawProposal', { proposalId: id, reason: 'opened by mistake' }, who), 'withdraw');
  const pace = async (id, issueKey) => {
    const board = (await ui('getBoard', { issueKey }, 'pm_lead')).proposals.find((p) => p.proposalId === id).milestonePace;
    const list = (await ui('listUpcoming', {}, 'pm_lead')).items.find((p) => p.proposalId === id).milestonePace;
    assert.deepEqual(board, list, 'the panel and All releases show the same pace');
    return board;
  };
  const dates = (id, milestones) => ui('setStepMilestones', { proposalId: id, ...(milestones ? { milestones } : { clear: true }) }, 'pm_lead');
  return { repo, act, ui, good, start, send, open, sign, gate, withdraw, pace, dates, from, at: (iso) => { now = Date.parse(iso); } };
}

for (const kind of ['memory', 'sql']) {
  // B3 ---------------------------------------------------------------------------------------------------------------
  {
    const w = world(kind);
    const done = await w.open('VID-1');
    for (const d of ORDER) await w.sign(done, d);
    assert.equal(await w.gate('VID-1'), true);

    const stray = await w.start('VID-1', 'fa_two');
    await w.send(stray, 'submit-required-checks-action', { dept: 'peer_fa', checks: 'content_review' }, 'fa_two');
    assert.equal(await w.gate('VID-1'), false, 'an open request holds the gate');
    await w.withdraw(stray, 'fa_two');
    assert.equal(await w.gate('VID-1'), true, 'taken back by its own opener');
    ok(`[${kind}] B3 a stray request its own opener takes back does not keep the gate shut`);

    await w.repo.forgetAccount('fa_two', ERASED);
    assert.equal(await w.gate('VID-1'), true, 'erasing the account of the person who took it back changes nothing');

    // each of these is somebody else's word on the issue, so the newer request still counts
    const still = {
      'another role stated a requirement': async (id) => { await w.send(id, 'submit-review-requirement-action', { dept: 'director', minReviewHours: 8, preferredReviewHours: 8 }, 'director'); await w.withdraw(id, 'fa_two'); },
      'somebody else withdrew it': async (id) => { await w.withdraw(id, 'pm_lead'); },
      'it was escalated': async (id) => { w.good(await w.ui('requestEscalation', { proposalId: id, reason: 'the script names the wrong fund' }, 'fa_two'), 'escalate'); await w.withdraw(id, 'fa_two'); },
      'it carries a new video version': async (id) => { w.good(await w.ui('setDeliverableVersion', { proposalId: id, expectedVersion: (await w.repo.getProposal(id)).version, label: 'V2' }, 'pm_lead'), 'version'); await w.withdraw(id, 'fa_two'); },
    };
    let k = 1;
    for (const [why, run] of Object.entries(still)) {
      const key = `VID-${++k}`;
      const first = await w.open(key);
      for (const d of ORDER) await w.sign(first, d);
      const id = await w.start(key, 'fa_two');
      await w.send(id, 'submit-required-checks-action', { dept: 'peer_fa', checks: 'content_review' }, 'fa_two');
      await run(id);
      assert.equal(await w.gate(key), false, why);
    }
    // both people erased: the record still tells them apart
    for (const who of ['director', 'pm_lead']) await w.repo.forgetAccount(who, ERASED);
    for (const key of ['VID-2', 'VID-3']) assert.equal(await w.gate(key), false, `${key} after the accounts were erased`);
    ok(`[${kind}] B3 the gate stays shut when anybody else worked on, objected to or withdrew the newer request`);
  }
  // B4 ---------------------------------------------------------------------------------------------------------------
  {
    const w = world(kind);
    const id = await w.open('VID-9', w.from('2026-12-13T10:00:00Z'));
    w.good(await w.dates(id, { peer_fa: '2026-12-02T18:00:00Z', pm_review: '2026-12-05T18:00:00Z' }), 'dates');
    w.good(await w.dates(id, { peer_fa: '2026-12-03T18:00:00Z', pm_review: '2026-12-05T18:00:00Z' }), 'moved in time');
    assert.equal((await w.pace(id, 'VID-9')).status, 'on_track', 'moving a date before it passes is planning');
    w.at('2026-12-04T09:00:00Z');
    assert.equal((await w.pace(id, 'VID-9')).status, 'behind');

    // the form sends every date again; that alone must not reset the miss either
    w.good(await w.dates(id, { peer_fa: '2026-12-03T18:00:00Z', pm_review: '2026-12-05T18:00:00Z' }), 'saved unchanged');
    w.good(await w.dates(id, { peer_fa: '2026-12-08T18:00:00Z', pm_review: '2026-12-09T18:00:00Z' }), 'moved late');
    assert.deepEqual(await w.pace(id, 'VID-9'), { status: 'behind', currentDept: 'peer_fa', dueAt: '2026-12-03T18:00:00.000Z', missed: true, movedTo: '2026-12-08T18:00:00.000Z' });
    w.good(await w.dates(id, null), 'cleared');
    w.good(await w.dates(id, { peer_fa: '2026-12-08T18:00:00Z', pm_review: '2026-12-09T18:00:00Z' }), 'set again');
    assert.equal((await w.pace(id, 'VID-9')).status, 'behind', 'clearing first changes nothing');
    ok(`[${kind}] B4 a missed target date stays missed when it is moved, saved again or cleared`);

    assert.equal((await w.dates(id, { peer_fa: '2026-12-01T18:00:00Z' })).error?.code, 'E_SCHEMA', 'a new date in the past is refused');
    await w.sign(id, 'peer_fa');
    assert.equal((await w.pace(id, 'VID-9')).status, 'on_track', 'signed late: no longer behind, and not ahead');
    ok(`[${kind}] B4 a date already past is refused, and a late approval ends Behind without counting as ahead`);

    // a step approved in time and sent back later met its date: the PM dates the new work freely
    const two = await w.open('VID-10', w.from('2026-12-18T00:00:00Z'));
    w.good(await w.dates(two, { peer_fa: '2026-12-05T18:00:00Z' }), 'dates');
    await w.sign(two, 'peer_fa');
    w.at('2026-12-06T09:00:00Z');
    const p = await w.repo.getProposal(two);
    w.good(await w.ui('signOff', { proposalId: two, solutionId: (await w.repo.getLatestArbitration(two)).result.chosen.id, dept: 'pm_review', decision: 'reject', reason: 'the subtitles drift', newConstraintsJson: JSON.stringify([{ type: 'required_check', kind: 'hard', key: 'brand_review' }]), expectedVersion: p.version }, 'pm_lead'), 'send back');
    w.good(await w.dates(two, { peer_fa: '2026-12-08T18:00:00Z' }), 'new date after the send-back');
    assert.equal((await w.pace(two, 'VID-10')).status, 'on_track');
    ok(`[${kind}] B4 a step approved in time and voided by a send-back can be dated again`);
  }
}
}

// The three-person review of 2026-12-15 ----------------------------------------------------------------------------
{
const PM = ['pm_review', 'pm_final'];
const ROLES = { fa_one: ['peer_fa'], fa_two: ['peer_fa'], lead_pm: PM, pmdir: [...PM, 'director'], pmx: PM, d_person: ['director'], mgr2: ['manager_two'], deputy: [], standin: [], admin: [] };
const WHO = { peer_fa: 'fa_one', pm_review: 'lead_pm', pm_final: 'lead_pm', director: 'd_person', manager_two: 'mgr2' };
const groupOf = (r) => `concordia-${r.replace(/_/g, '-')}`;

// No account here may be a short hex word: erasing "fa1" also changed the hashes that happen to contain it, about 1 run in 80.
/** The production access directory (groups, table and stand-ins), a moving clock and a fault switch on the store. */
function world(kind, roles = ROLES) {
  let now = Date.parse('2026-12-01T10:00:00Z');
  const clock = () => (now += 1000);
  const profile = teamProfile('course');
  const real = kind === 'sql' ? new ForgeSqlRepo(sqliteClient()) : new MemoryRepo();
  const w = { fault: null };
  const repo = new Proxy(real, { get: (t, k) => (typeof t[k] !== 'function' ? t[k] : async (...a) => { if (w.fault?.(k, a)) throw new Error(`injected ${String(k)}`); return t[k](...a); }) });
  const directory = createAccessDirectory({
    repo, registry: profile.registry, clock, onError: () => {},
    lookupGroups: async (id) => (roles[id] ?? []).map(groupOf),
    lookupMembers: async (g) => Object.entries(roles).filter(([, r]) => r.some((x) => groupOf(x) === g)).map(([id]) => id),
    siteAdmin: async (id) => id === 'admin',
    lookupNames: async (ids) => Object.fromEntries(ids.filter((i) => i in roles).map((i) => [i, i])),
  });
  const jira = { comment: async () => {}, notify: async () => {}, onEscalated: async () => {}, onCommitted: async () => ({}) };
  const app = createApp({ repo, jira, directory, arbiter: new JsArbiter(), departments: profile.departments, config: profile.config, clock });
  const act = (key, payload, who) => app.handleAction(payload, { moduleKey: key, accountId: who });
  const ui = (call, payload, who) => app.handleUiResolver({ call, payload, context: { accountId: who } });
  const good = (r, what = '') => { assert.ok(!r?.error, `${what}: ${JSON.stringify(r)}`); return r; };
  const get = (id) => real.getProposal(id);
  const ver = async (id) => (await get(id)).version;
  const start = async (issueKey, who) => good(await act('create-proposal-action', { issueKey, title: 'Weekly Market Video', requiredDepts: ORDER.join(','), sequential: true }, who), 'create').proposalId;
  const SEND = {
    peer_fa: ['submit-required-checks-action', { checks: 'content_review' }], pm_final: ['submit-required-checks-action', { checks: 'final_cut_review' }],
    pm_review: ['submit-release-window-action', { urgency: 'normal' }],
    director: ['submit-review-requirement-action', { minReviewHours: 2, preferredReviewHours: 4 }], manager_two: ['submit-review-requirement-action', { minReviewHours: 2, preferredReviewHours: 4 }],
  };
  const send = async (id, dept, extra = {}, who = WHO[dept]) => good(await act(SEND[dept][0], { proposalId: id, expectedVersion: await ver(id), dept, ...SEND[dept][1], ...extra }, who), dept);
  const bind = async (id, label, who = 'lead_pm') => good(await ui('setDeliverableVersion', { proposalId: id, expectedVersion: await ver(id), label }, who), 'version');
  const open = async (issueKey, { opener = 'lead_pm', who = WHO, label = 'V1', window = {} } = {}) => {
    const id = await start(issueKey, opener);
    for (const d of ORDER) await send(id, d, d === 'pm_review' ? window : {}, who[d]);
    if (label) await bind(id, label, who.pm_review);
    return id;
  };
  const sign = async (id, dept, who = WHO[dept], extra = {}) => ui('signOff', { proposalId: id, solutionId: (await real.getLatestArbitration(id)).result.chosen.id, dept, decision: 'ack', expectedVersion: await ver(id), ...extra }, who);
  return Object.assign(w, {
    app, real, act, ui, good, get, ver, start, send, bind, open, sign,
    all: async (id, depts = ORDER) => { for (const d of depts) good(await sign(id, d), d); },
    gate: async (k) => app.service.gateForIssue(k, 'committed'),
    leave: async (who) => good(await ui('setRoleDuty', { role: 'pm_review', from: '2026-12-01', to: '2026-12-03' }, who), 'leave'),
    standIn: async (from, to) => good(await ui('setDelegate', { fromAccountId: from, toAccountId: to, hours: 24 }, 'admin'), 'delegate'),
    dates: async (id, d, who = 'lead_pm') => good(await ui('setStepMilestones', { proposalId: id, milestones: { peer_fa: d } }, who), 'dates'),
    pace: async (id, issueKey) => (await ui('getBoard', { issueKey }, 'lead_pm')).proposals.find((p) => p.proposalId === id).milestonePace,
    card: async (issueKey, who) => (await ui('getBoard', { issueKey }, who)).proposals[0],
    at: (t) => { now = Date.parse(t); },
  });
}

for (const kind of ['memory', 'sql']) {
  const quietly = async (fn) => { const e = console.error; console.error = () => {}; try { return await fn(); } finally { console.error = e; } };
  { // R1
    const w = world(kind);
    const id = await w.open('VID-1');
    await w.all(id);
    const plan = (await w.get(id)).outcome.plan;
    assert.equal(plan.deliverable.approvedFor, 5, JSON.stringify(plan.deliverable));
    assert.ok(!/0 of 5/.test(String(describeCommitted(plan, [], 'ok'))));
    ok(`[${kind}] R1 five approvals given for V1 are recorded as five`);
  }
  { // R2
    const w = world(kind);
    const others = {
      'the Director asked a question': [(id) => w.ui('askDepartment', { proposalId: id, fromDept: 'director', toDept: 'peer_fa', question: 'V1 names the wrong fund. When is it fixed?' }, 'd_person'), false],
      'only its opener asked': [(id) => w.ui('askDepartment', { proposalId: id, fromDept: 'peer_fa', toDept: 'director', question: 'Is this the right issue?' }, 'fa_two'), true],
    };
    let k = 0;
    for (const [why, [run, opens]] of Object.entries(others)) {
      const key = `VID-${++k}`;
      await w.all(await w.open(key));
      const id = await w.start(key, 'fa_two');
      w.good(await run(id), why);
      w.good(await w.ui('withdrawProposal', { proposalId: id, reason: 'never mind' }, 'fa_two'), 'withdraw');
      assert.equal((await w.gate(key)).result, opens, why);
    }
    ok(`[${kind}] R2 a question by another role keeps the gate shut after the opener withdraws; the opener's own does not`);
  }
  { // R3
    const w = world(kind);
    w.good(await w.ui('setPmDeputy', { accountId: 'deputy' }, 'admin'));
    await w.standIn('pmdir', 'standin');
    const id = await w.open('VID-1', { opener: 'pmdir', who: { ...WHO, pm_review: 'pmdir', pm_final: 'pmdir' } });
    await w.leave('pmdir');
    w.good(await w.sign(id, 'peer_fa'));
    for (const d of PM) w.good(await w.sign(id, d, 'deputy'), d);
    assert.equal((await w.sign(id, 'director', 'standin')).error?.code, 'E_FORBIDDEN', 'the PM whose steps were covered, through a stand-in');
    w.good(await w.sign(id, 'director'), 'another Director signs');

    const x = world(kind, { ...ROLES, lead_pm: [], pmdir: [] }); // the other order
    x.good(await x.ui('setPmDeputy', { accountId: 'deputy' }, 'admin'));
    const two = await x.open('VID-2', { opener: 'fa_two', who: { ...WHO, pm_review: 'pmx', pm_final: 'pmx' } });
    await x.standIn('fa_one', 'pmx');
    x.good(await x.sign(two, 'peer_fa', 'pmx'), 'the PM signs the cross-review as a stand-in');
    await x.leave('pmx');
    assert.equal((await x.sign(two, 'pm_review', 'deputy')).error?.code, 'E_FORBIDDEN', 'their deputy then signs the PM step');
    ok(`[${kind}] R3 a deputy and a stand-in together cannot put one PM behind two roles`);
  }
  { // R16
    const w = world(kind);
    await w.standIn('fa_one', 'standin');
    const id = await w.open('VID-1', { opener: 'standin' });
    const r = await w.sign(id, 'peer_fa', 'fa_one');
    assert.match(String(r.error?.message), /opened with the role you handed over/);
    w.good(await w.ui('clearDelegate', { fromAccountId: 'fa_one' }, 'admin'), 'the hand-over ends');
    assert.equal((await w.sign(id, 'peer_fa', 'fa_one')).error?.code, 'E_FORBIDDEN', 'ending the hand-over does not change who it was opened for');
    w.good(await w.sign(id, 'peer_fa', 'fa_two'), 'another instructor');
    await w.all(id, ORDER.slice(1));
    assert.equal((await w.gate('VID-1')).result, true);
    ok(`[${kind}] R16 whoever handed over the role a request was opened with does not cross-review it`);
  }
  { // R4
    const w = world(kind);
    const id = await w.start('VID-1', 'lead_pm');
    await w.send(id, 'peer_fa', { checks: 'content_review,subtitle_proofread' });
    await w.send(id, 'pm_final');
    w.good(await w.ui('proposeScope', { proposalId: id, expectedVersion: await w.ver(id), dept: 'peer_fa', handover: 'subtitle_proofread:peer_fa>pm_final', reason: 'the PM does it' }, 'fa_one'), 'hand over');
    w.good(await w.ui('ackScope', { proposalId: id, dept: 'pm_final', decision: 'ack' }, 'lead_pm'), 'accept');
    const checks = async (dept) => (await w.real.listConstraints(id)).find((c) => c.dept === dept).constraints.map((c) => c.key).sort();
    assert.deepEqual(await checks('pm_final'), ['final_cut_review', 'subtitle_proofread'], 'the hand-over landed');
    await w.send(id, 'pm_final');
    await w.send(id, 'peer_fa', { checks: 'content_review,subtitle_proofread' });
    await w.app.service.sweepTimeouts();
    assert.deepEqual(await checks('peer_fa'), ['content_review', 'subtitle_proofread'], 'what the role sent afterwards stays');
    assert.deepEqual(await checks('pm_final'), ['final_cut_review']);
    ok(`[${kind}] R4 the hourly check does not repeat a hand-over that already landed`);
  }
  { // R5
    const w = world(kind);
    const id = await w.open('VID-1');
    const p = await w.get(id);
    await w.real.updateProposal(id, p.version, { requiredDepts: ['peer_fa', 'pm_review', 'director'] }); // as 2.6.0 could store it
    assert.match(String((await w.sign(id, 'peer_fa')).error?.message), /opened without .*withdraw it and open a new request/);
    assert.deepEqual((await w.card('VID-1', 'fa_one')).rolesMissing, ['pm_final', 'manager_two']);
    w.good(await w.ui('withdrawProposal', { proposalId: id, reason: 'start again' }, 'lead_pm'), 'withdraw');
    ok(`[${kind}] R5 a request from before every role was required says how to go on at the first press`);
  }
  await quietly(async () => { // R6
    const w = world(kind);
    const id = await w.open('VID-1');
    let hit = 0;
    w.fault = (k, a) => k === 'setSetting' && String(a[0]).startsWith('anchor:') && !hit++;
    await w.dates(id, '2026-12-03T12:00:00Z');
    w.fault = (k) => k === 'getLatestArbitration' || k === 'appendAudit';
    assert.ok((await w.ui('setStepMilestones', { proposalId: id, milestones: { peer_fa: '2026-12-04T12:00:00Z' } }, 'lead_pm')).error, 'a press that fails before it changes anything');
    w.fault = null;
    assert.equal(hit > 0, true);
    await w.all(id);
    assert.deepEqual(await w.gate('VID-1').then((g) => [g.result, g.errorMessage ?? '']).then(([r]) => r), true, 'every entry is in the record, so the gate opens');
    const two = await w.open('VID-2'); // an entry that is really lost still closes it
    w.fault = (k) => k === 'appendAudit';
    await w.dates(two, '2026-12-03T12:00:00Z');
    w.fault = null;
    await w.all(two);
    assert.equal((await w.gate('VID-2')).result, false, 'a change that is not in the record');
    const three = await w.open('VID-3'); // and so does an entry cut off after its pointer was missed
    let lost = null;
    w.fault = (k, a) => { if (k === 'setSetting' && String(a[0]).startsWith(`anchor:${three}`) && !lost) { lost = true; return true; } return false; };
    await w.dates(three, '2026-12-03T12:00:00Z');
    w.fault = null;
    const mark = [...(await w.real.listSettingsPrefix('auditGap:')).entries()].find(([, v]) => v?.unanchored?.length && v.tools.join() === 'anchor_not_written' && v.first > 0);
    assert.ok(mark, 'the mark names the entry');
    for (const [key, v] of (await w.real.listSettingsPrefix('auditGap:')).entries()) if (v?.unanchored) await w.real.setSetting(key, { ...v, unanchored: ['0'.repeat(64)] }, 'system', 1);
    await w.all(three);
    assert.equal((await w.gate('VID-3')).result, false, 'an entry the mark names is not in the record');
  });
  ok(`[${kind}] R6 one missed pointer or a failed press that changed nothing does not hold the gate shut; a lost entry does`);
  { // R12
    const window = { earliestIso: '2026-12-25T00:00:00Z', latestIso: '2026-12-30T00:00:00Z' };
    const w = world(kind);
    const id = await w.open('VID-1', { window });
    await w.dates(id, '2026-12-05T18:00:00Z');
    w.good(await w.sign(id, 'peer_fa'));
    await w.bind(id, 'V2');
    await w.dates(id, '2026-12-08T18:00:00Z');
    w.at('2026-12-10T09:00:00Z');
    await w.dates(id, '2026-12-20T18:00:00Z');
    assert.equal((await w.pace(id, 'VID-1')).status, 'behind', 'an approval given before a date was set does not meet that date');
    const two = await w.open('VID-2', { window });
    await w.dates(two, '2026-12-12T18:00:00Z');
    w.good(await w.sign(two, 'peer_fa'));
    w.good(await w.ui('requestEscalation', { proposalId: two, reason: 'longer review' }, 'd_person'));
    w.good(await w.ui('resolveEscalation', { proposalId: two, decision: 'reopen', reason: 'ok' }, 'lead_pm'));
    w.at('2026-12-13T09:00:00Z');
    await w.app.service.sweepTimeouts();
    await w.dates(two, '2026-12-16T18:00:00Z');
    assert.ok(!(await w.pace(two, 'VID-2')).missed, 'approved in time, then re-opened');
    ok(`[${kind}] R12 an approval meets only the date that was set when it was given, and a re-open does not forget it`);
  }
  { // R13, R14
    const w = world(kind);
    const id = await w.open('VID-1');
    await w.all(id);
    for (const who of ['lead_pm', 'fa_one']) await w.real.forgetAccount(who, ERASED);
    assert.equal((await w.gate('VID-1')).result, true, 'two erased accounts are not one person');
    ok(`[${kind}] R13 erasing the opener and the cross-reviewer does not shut the gate`);

    const x = world(kind);
    const two = await x.open('VID-2');
    const append = x.real.appendAudit.bind(x.real);
    x.real.appendAudit = (e) => append({ ...e, result: e.tool === 'sign_off' ? String(e.result).replace(/\(draft\)\.$/, '(draft)') : e.result }); // as 2.6.0 wrote it
    x.good(await x.sign(two, 'peer_fa', 'fa_one', { reason: 'looks fine (draft)' }));
    await x.all(two, ORDER.slice(1));
    assert.equal((await x.gate('VID-2')).result, true, 'the approval is told apart by its own reason');
    ok(`[${kind}] R14 an older approval whose reason ends in "(draft)" still counts`);
  }
  { // R8, the board's answer
    const w = world(kind);
    const id = await w.open('VID-1', { opener: 'fa_one' });
    assert.deepEqual((await w.card('VID-1', 'fa_one')).notYou, { dept: 'peer_fa', why: 'opener' });
    assert.equal((await w.card('VID-1', 'fa_two')).notYou, undefined);
    w.good(await w.sign(id, 'peer_fa', 'fa_two'));
    const y = world(kind);
    const two = await y.open('VID-2', { opener: 'fa_two', who: { ...WHO, pm_review: 'pmdir', pm_final: 'pmdir' } });
    y.good(await y.sign(two, 'peer_fa'));
    for (const d of PM) y.good(await y.sign(two, d, 'pmdir'));
    assert.deepEqual((await y.card('VID-2', 'pmdir')).notYou, { dept: 'director', why: 'signed', signedAs: 'pm_review' });
    ok(`[${kind}] R8 the board says why a person who holds the role cannot sign this step`);
  }
}

{ // R7, R8, R9 on the real panel
  const pv = buildPreview({ seed: false, courseTeam: true });
  const given = await pv.ui('assignMeAll', {}, 'admin');
  assert.ok(!given?.error, JSON.stringify(given));
  const page = await mountLive({ user: 'admin', pv });
  const seen = () => page.root.textContent;
  assert.ok(seen().includes('Try sample') && seen().includes('New request'), seen().slice(0, 400));
  ok('R9 an administrator in demo mode is offered the sample next to New request');
  const created = await pv.app.handleAction({ issueKey: 'DEMO-1', title: 'Weekly Market Video', requiredDepts: ORDER.join(','), sequential: true }, { moduleKey: 'create-proposal-action', accountId: 'admin' });
  assert.ok(!created.error, JSON.stringify(created));
  for (const [key, extra] of [
    ['submit-required-checks-action', { dept: 'peer_fa', checks: 'content_review' }], ['submit-release-window-action', { dept: 'pm_review', urgency: 'normal' }],
    ['submit-required-checks-action', { dept: 'pm_final', checks: 'content_review' }],
    ['submit-review-requirement-action', { dept: 'director', minReviewHours: 2, preferredReviewHours: 4 }], ['submit-review-requirement-action', { dept: 'manager_two', minReviewHours: 2, preferredReviewHours: 4 }],
  ]) {
    const r = await pv.app.handleAction({ proposalId: created.proposalId, expectedVersion: (await pv.repo.getProposal(created.proposalId)).version, ...extra }, { moduleKey: key, accountId: 'admin' });
    assert.ok(!r.error, JSON.stringify(r));
  }
  const own = await mountLive({ user: 'admin', pv });
  const shown = own.root.textContent;
  assert.ok(!/Approve plan/.test(shown), 'no button that is always refused');
  assert.match(shown, /You opened this request, so another person with the Peer Instructor role signs this step \(add one under People & access\)/);
  ok('R8 the opener sees who signs the cross-review instead of Approve plan');
  assert.match(shown, /Set it before anyone approves/);
  assert.ok(!/Setting the first version changes nothing/.test(shown));
  ok('R7 the version form says that a first version set late voids approvals');
}
}

console.log(`fable.attack1215: ${n} passed`);
