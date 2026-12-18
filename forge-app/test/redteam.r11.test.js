/**
 * Four faults a review with no memory of the project found on 2026-12-04 after ten rounds had passed them. Each fake here
 * behaves the way the production service does, which is what the older fakes did not:
 *   1. Jira answers a permission question only about the person calling (asUser), whatever account was asked for;
 *   2. a team change on a request signed in order is walked to the end;
 *   3. a second warm instance is compared with a new one seconds after a change, not only after its caches ran out;
 *   4. what a person typed, and what stands in quotation marks, reaches the screen as written.
 * Everything is local; no Forge, Jira or network call.
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createApp } from '../src/app.js';
import { createAccessDirectory, createJiraSiteAdminLookup } from '../src/adapters/accessDirectory.js';
import { MemoryRepo } from '../src/adapters/memoryRepo.js';
import { JsArbiter } from '../src/adapters/jsArbiter.js';
import { createHotStore } from '../src/adapters/hotStore.js';
import { teamProfile } from '../src/core/profiles.js';
import { chainKey, chainOrderAfter } from '../src/core/chain.js';
import { standInAdminKey } from '../src/core/approvers.js';
import { localizeUtc, plainText, splitTyped } from '../static/ui/src/panel.js';
import { buildPreview } from '../scripts/preview-server.mjs';
import { mountLive } from './helpers/fakeDom.js';

for (const level of ['log', 'info', 'warn', 'error']) console[level] = () => {};
const done = (line) => process.stdout.write(`  ok ${line}\n`);
const ORDER = ['peer_fa', 'pm_review', 'pm_final', 'director', 'manager_two'];
const WHO = { peer_fa: 'fay', pm_review: 'pat', pm_final: 'pat', director: 'dee', manager_two: 'max' };
const MINUTE = 60_000;

/** A course site on shared storage. `jira.caller` is whoever is making the current call, as asUser sees it. */
async function site({ start = '2026-12-04T08:00:00Z', siteAdmins = ['boss'], hot: withHot = true, fixedChain = true } = {}) {
  const w = { now: Date.parse(start), caller: null, siteAdmins: new Set(siteAdmins), groups: {} };
  const profile = teamProfile('course');
  const cfg = fixedChain ? profile.config : { ...profile.config, fixedChain: false };
  const repo = new MemoryRepo();
  const kv = new Map();
  const hot = withHot ? createHotStore({ get: async (k) => structuredClone(kv.get(k)), set: async (k, v) => { kv.set(k, structuredClone(v)); } }) : null;
  const ask = async (what) => ({ ok: true, json: async () => (what === 'myself' ? { accountId: w.caller } : { permissions: { ADMINISTER: { havePermission: w.siteAdmins.has(w.caller) } } }) });
  w.repo = repo;
  w.build = () => {
    const directory = createAccessDirectory({
      repo, registry: profile.registry, lookupGroups: async (id) => w.groups[id] ?? [], lookupMembers: async () => [],
      lookupNames: async (ids) => Object.fromEntries(ids.map((id) => [id, id])), siteAdmin: createJiraSiteAdminLookup(ask), clock: () => w.now,
    });
    const app = createApp({ repo, hot, directory, arbiter: new JsArbiter(), departments: profile.departments, config: cfg, clock: () => w.now,
      jira: { comment: async () => {}, notify: async () => {}, onEscalated: async () => {}, onCommitted: async () => ({}) } });
    return { app, directory };
  };
  w.a = w.build();
  w.b = w.build();
  w.try = async (who, call, payload = {}, on = w.a) => {
    w.caller = who;
    return on.app.handleUiResolver({ call, payload, context: { accountId: who, extension: { issue: { key: 'VID-1' } } } });
  };
  w.do = async (who, call, payload, on) => {
    const r = await w.try(who, call, payload, on);
    assert.notEqual(r.ok, false, `${call} by ${who}: ${r.error?.message}`);
    return r;
  };
  await repo.addAdmin({ accountId: 'ada', addedBy: 'ada', addedAt: w.now });
  for (const dept of ORDER) await repo.addMember({ accountId: WHO[dept], dept, addedBy: 'ada', addedAt: w.now });
  return w;
}

// ---------------------------------------------------------------- 1. who is an administrator
{
  const w = await site();
  const holds = async (who) => { w.caller = who; return [...await w.build().directory.deptsOf(who)]; };

  w.caller = 'mallory';
  const dir = w.a.directory;
  assert.equal(await dir.isAdmin('boss'), false, 'asked by someone else, Jira cannot be asked about the site administrator');
  w.siteAdmins.add('mallory');
  assert.equal(await dir.isAdmin('visitor'), false, 'the caller\'s own permission is never reported under another name');
  w.siteAdmins.delete('mallory');
  w.caller = 'boss';
  assert.equal(await dir.isAdmin('boss'), true, 'and nothing was remembered against them: their own call says yes at once');

  await w.do('boss', 'getBoard');
  const grab = await w.try('mallory', 'addAdmin', { accountId: 'mallory' });
  assert.equal(grab.ok, false);
  assert.equal(await w.repo.isTableAdmin('mallory'), false);

  await w.do('boss', 'setDelegate', { fromAccountId: 'dee', toAccountId: 'sam', hours: 24 });
  assert.deepEqual(await holds('sam'), ['director'], 'a stand-in set by a site administrator works when the stand-in acts');

  const row = (await w.repo.listDelegations(w.now)).find((d) => d.fromAccount === 'dee');
  await w.repo.setDelegation({ ...row, createdAt: row.createdAt + 1 });
  assert.deepEqual(await holds('sam'), [], 'the note counts for the very stand-in it was written for, no other');

  await w.repo.addAdmin({ accountId: 'former', addedBy: 'ada', addedAt: w.now });
  await w.do('former', 'setDelegate', { fromAccountId: 'dee', toAccountId: 'kim', hours: 24 });
  assert.deepEqual(await holds('kim'), ['director']);
  await w.do('ada', 'removeAdmin', { accountId: 'former' });
  assert.deepEqual(await holds('kim'), [], 'an app administrator who was removed no longer carries the stand-in');
  const long = `712020:${'a'.repeat(121)}`;
  assert.ok(standInAdminKey(long).length <= 64 && !standInAdminKey(long).includes('a'.repeat(40)), 'the key fits the column and names nobody');
  done('1 Jira is asked only about the caller; stand-ins set by an administrator are known from what was noted then');
}

// ---------------------------------------------------------------- 2. signing in order after the team changes
{
  assert.deepEqual(chainOrderAfter(['peer_fa', 'director', 'manager_two'], ['peer_fa', 'pm_final', 'manager_two'], ORDER), ['peer_fa', 'pm_final', 'manager_two']);
  const COND = {
    peer_fa: ['submitRequiredChecks', { checks: 'brand_review' }],
    pm_review: ['submitReleaseWindow', { urgency: 'normal' }],
    pm_final: ['submitRequiredChecks', { checks: 'launch_announcement' }],
    director: ['submitReviewRequirement', { minReviewHours: 2, preferredReviewHours: 2 }],
    manager_two: ['submitReviewRequirement', { minReviewHours: 2, preferredReviewHours: 2 }],
  };
  for (const [start, change] of [
    [ORDER, { addDepts: '', removeDepts: 'director' }],
    [ORDER.slice(0, 4), { addDepts: 'manager_two', removeDepts: '' }],
  ]) {
    const w = await site({ fixedChain: false });
    const made = await w.do('pat', 'createProposal', { title: 'Video', requiredDepts: start.join(','), sequential: true });
    const id = made.proposalId;
    const status = () => w.do('pat', 'getStatus', { proposalId: id });
    const submit = async (d) => w.try(WHO[d], COND[d][0], { proposalId: id, expectedVersion: (await status()).version, dept: d, ...COND[d][1] });
    await submit(start[0]);
    await w.do('pat', 'proposeScope', { proposalId: id, expectedVersion: (await status()).version, dept: 'pm_review', reason: 'team changed', handover: '', ...change });
    for (const d of ORDER) await w.try(WHO[d], 'ackScope', { proposalId: id, decision: 'ack', dept: d });
    let s = await status();
    for (const d of s.requiredDepts) if ((await status()).state === 'COLLECTING') await submit(d);
    s = await status();
    assert.equal(s.state, 'PENDING_SIGNOFF');
    assert.deepEqual((await w.repo.getSetting(chainKey(id))).order, s.requiredDepts, 'the order is the new team');
    for (const d of s.requiredDepts) await w.do(WHO[d], 'signOff', { proposalId: id, solutionId: s.arbitration.chosen.id, dept: d, decision: 'ack', expectedVersion: (await status()).version });
    assert.equal((await status()).state, 'COMMITTED');
  }
  done('2 a removed role is not waited for and an added one gets its turn');
}

// ---------------------------------------------------------------- 3. a second instance never answers with old facts
{
  const VOLATILE = new Set(['serverTime', 'cached', 'owes', 'asOf', 'online', 'change']);
  const strip = (x) => (Array.isArray(x) ? x.map(strip) : x && typeof x === 'object' ? Object.fromEntries(Object.keys(x).filter((k) => !VOLATILE.has(k) && x[k] !== undefined).sort().map((k) => [k, strip(x[k])])) : x);
  const same = async (w, who, label) => {
    const served = await w.do(who, 'getBoard', {}, w.b);
    const fresh = await w.do(who, 'getBoard', {}, w.build());
    assert.deepEqual(strip(served), strip(fresh), label);
  };
  const open = async (w) => (await w.do('pat', 'createProposal', { title: 'Video', requiredDepts: ORDER.join(','), sequential: true })).proposalId;

  { // someone else's membership changes, seen five seconds later
    const w = await site();
    await open(w);
    await w.do('ada', 'addApprover', { accountId: 'fay', dept: 'peer_fa' });
    await w.do('fay', 'getBoard', {}, w.b);
    await w.do('dee', 'getBoard', {}, w.b);
    w.now += 1000;
    await w.do('ada', 'removeMember', { accountId: 'fay', dept: 'peer_fa' });
    w.now += 5000;
    await same(w, 'dee', 'a removed approver is gone at once');
  }
  { // a leave that is not the PM's ends at midnight UTC
    const w = await site({ start: '2026-12-04T23:50:00Z' });
    await open(w);
    await w.do('dee', 'setRoleDuty', { role: 'director', from: '2026-12-04', to: '2026-12-04' });
    w.now += MINUTE;
    await w.do('pat', 'getBoard', {}, w.b);
    w.now = Date.parse('2026-12-05T00:03:00Z');
    await same(w, 'pat', 'a leave that ended is not shown');
  }
  { // the PM's leave noted ahead starts at midnight UTC: cover begins with no write
    const w = await site({ start: '2026-12-04T23:50:00Z' });
    await open(w);
    await w.do('ada', 'setPmDeputy', { accountId: 'dep' });
    await w.do('pat', 'setRoleDuty', { role: 'pm_review', from: '2026-12-05', to: '2026-12-05' });
    w.now += MINUTE;
    await w.do('dee', 'getBoard', {}, w.b);
    assert.equal((await w.do('dee', 'getBoard', {}, w.b)).cached, true, 'this board is remembered');
    w.now = Date.parse('2026-12-05T00:01:00Z');
    await same(w, 'dee', 'cover that has started is shown');
  }
  { // a stand-in runs out with no write
    const w = await site();
    await open(w);
    await w.do('ada', 'addApprover', { accountId: 'dee', dept: 'director' });
    await w.do('ada', 'setDelegate', { fromAccountId: 'dee', toAccountId: 'sam', hours: 1 });
    w.now += 55 * MINUTE;
    await w.do('pat', 'getBoard', {}, w.b);
    w.now += 6 * MINUTE;
    await same(w, 'pat', 'an expired stand-in is not shown');
  }
  { // a target date passes with no write
    const w = await site();
    const id = await open(w);
    await w.do('pat', 'setStepMilestones', { proposalId: id, milestones: { peer_fa: new Date(w.now + 5 * MINUTE).toISOString() } });
    const before = await w.do('pat', 'getBoard', {}, w.b);
    assert.notEqual(before.proposals[0].milestonePace?.status, 'behind');
    w.now += 6 * MINUTE;
    await same(w, 'pat', 'a passed target date counts at once');
  }
  { // watching through a Jira group is taken away in Jira: nothing is written here
    const w = await site();
    await open(w);
    w.groups.watch = ['concordia-watchers'];
    assert.equal((await w.do('watch', 'getBoard', {}, w.b)).proposals.length, 1);
    w.groups.watch = [];
    w.now += 2 * MINUTE;
    assert.equal((await w.do('watch', 'getBoard', {}, w.b)).proposals.length, 0, 'a removed watcher reads nothing');
  }
  { // the same for a Jira site administrator
    const w = await site();
    await open(w);
    await w.do('boss', 'getBoard', {}, w.b);
    w.now += MINUTE;
    await w.do('boss', 'getBoard', {}, w.b);
    w.siteAdmins.delete('boss');
    w.now += 2 * MINUTE;
    const after = await w.do('boss', 'getBoard', {}, w.b);
    assert.equal(after.me.isAdministrator, false);
    assert.equal(after.proposals.length, 0);
  }
  { // a member removed through one instance cannot act through another warm one
    const w = await site();
    const id = await open(w);
    await w.do('fay', 'getBoard', {}, w.b);
    w.now += 1000;
    await w.do('ada', 'removeMember', { accountId: 'fay', dept: 'peer_fa' });
    w.now += 5000;
    const late = await w.try('fay', 'submitRequiredChecks', { proposalId: id, expectedVersion: 1, dept: 'peer_fa', checks: 'brand_review' }, w.b);
    assert.equal(late.ok, false, 'refused at once');
    assert.match(late.error.code, /NOT_DEPT_MEMBER|NOT_PARTICIPANT/);
  }
  { // a decision-maker through a Jira group, removed there
    const w = await site();
    await open(w);
    w.groups.dee = ['concordia-deciders'];
    await w.do('dee', 'getBoard', {}, w.b);
    w.groups.dee = [];
    w.now += 5 * MINUTE;
    assert.equal((await w.do('dee', 'getBoard', {}, w.b)).me.isDecider, false);
  }
  { // the board says when it will change with nothing written, so an open panel can read it then
    const w = await site();
    const id = await open(w);
    const at = new Date(w.now + 5 * MINUTE).toISOString();
    await w.do('pat', 'setStepMilestones', { proposalId: id, milestones: { peer_fa: at } });
    assert.equal((await w.do('pat', 'getBoard')).refreshAt, at);
  }
  done('3 a remembered board is dropped when what it says is no longer true');
}

// ---------------------------------------------------------------- 4. people's words stay theirs
{
  const w = await site();
  const words = (t) => w.a.app.service.words(t);
  assert.equal(words('Every department agrees. Departments: two.'), 'Every role agrees. Roles: two.');
  assert.equal(words('Interdepartmental review of departmental guide'), 'Interdepartmental review of departmental guide');
  assert.equal(words('A department of the goal "Department Launch Q1" and “our department”.'), 'A role of the goal "Department Launch Q1" and “our department”.');

  const typed = 'Needs director sign-off on the new proposal conditions before escalation';
  assert.equal(plainText(`round limit (3) reached; last reject by director: ${typed}`, { director: 'Director' }), `round limit (3) reached; last reject by Director: ${typed}`);

  // an escalation reason a person typed, on the request and in the all-releases table
  const pv = buildPreview({ seed: true });
  const seeded = await pv.ready;
  const issue = seeded.issueKey ?? 'DEMO-1';
  const board = await pv.ui('getBoard', {}, 'alice');
  const target = board.proposals.find((p) => !['COMMITTED', 'REJECTED', 'ESCALATED'].includes(p.state));
  const p = await pv.repo.getProposal(target.proposalId);
  await pv.app.service.requestEscalation({ accountId: 'alice', via: 'panel', channel: 'ui' }, { proposalId: p.id, reason: typed, expectedVersion: p.version });
  const after = await pv.ui('getBoard', {}, 'alice');
  assert.equal(after.proposals.find((x) => x.proposalId === p.id).outcome.reasonByPerson, true);
  const store = new Map();
  const panel = await mountLive({ user: 'alice', pv: { ...pv, ui: (c, a, u) => pv.ui(c, a, u) }, ctxExtra: { sessionStorage: { getItem: (k) => store.get(k) ?? null, setItem: (k, v) => store.set(k, String(v)) }, __issue: issue, __pick: p.id }, startExtra: ', currentIssue: async () => __issue, currentAccount: async () => "alice"' });
  const screen = panel.root.textContent;
  assert.ok(screen.includes(typed.slice(0, 40)), 'the typed reason is on screen as written');

  // ...and still after the request is re-opened
  const again = await pv.repo.getProposal(p.id);
  await pv.app.service.resolveEscalation({ accountId: 'admin', via: 'panel', channel: 'ui' }, { proposalId: p.id, decision: 'reopen', reason: 'try again', expectedVersion: again.version });
  const re = await mountLive({ user: 'alice', pv, ctxExtra: { __issue: issue, __pick: p.id }, startExtra: ', currentIssue: async () => __issue, currentAccount: async () => "alice"' });
  assert.ok(re.root.textContent.includes(typed), 'the typed reason is on screen as written after a re-open');

  { // the update message and the activity list: the app's words made plain, the typed reason left alone
    const course = buildPreview({ seed: true, courseTeam: true });
    await course.ready;
    const flags = [];
    const page = await mountLive({ user: 'pm_lead', pv: course, ctxExtra: { __flags: flags }, startExtra: ', notify: (t) => __flags.push(t)' });
    const look = async () => { await page.fire('visibilitychange'); await new Promise((r) => setTimeout(r, 200)); };
    const made = await course.ui('createProposal', { title: 'Second video', requiredDepts: ORDER.join(',') }, 'pm_lead');
    await look();
    const sent = await course.ui('submitRequiredChecks', { proposalId: made.proposalId, dept: 'peer_fa', checks: 'content_review', expectedVersion: made.version }, 'fa_peer');
    await look();
    const why = 'the new proposal conditions need a sign-off';
    const scope = await course.ui('proposeScope', { proposalId: made.proposalId, dept: 'pm_review', addDepts: '', removeDepts: '', reason: why, handover: 'content_review:peer_fa>pm_review', expectedVersion: sent.version }, 'pm_lead');
    assert.notEqual(scope.ok, false, scope.error?.message);
    await look();
    assert.ok(flags.length >= 2, `update messages seen: ${flags.length}`);
    assert.doesNotMatch(flags.join('\n').split(why).join(''), /\bproposal\b|\bconstraints?\b|\bscope change\b|\bsign[- ]?off\b/i, flags.join('\n'));
    assert.ok(flags.some((f) => f.includes(why)), 'the typed reason is in the message as written');
  }

  // a message is shown as given: a team or goal name inside it is not "made plain"
  const source = readFileSync(new URL('../static/ui/src/panel.js', import.meta.url), 'utf8');
  const toast = source.slice(source.indexOf('function toast(msg'), source.indexOf('function toast(msg') + 400);
  assert.ok(toast.includes('String(msg') && !toast.includes('plainText('), 'toast does not rewrite what it is given');
  done('4 typed reasons, quoted names and look-alike words are left as written');
}

// an open panel reads the whole board when the moment it was told about comes, not only when something is written
{
  const realNow = Date.now.bind(Date);
  let ahead = 0;
  Date.now = () => realNow() + ahead;
  const pv = buildPreview({ seed: true, courseTeam: true, likeSite: true, clock: () => Date.now() });
  await pv.ready;
  const first = await pv.ui('getBoard', {}, 'pm_lead');
  const set = await pv.ui('setStepMilestones', { proposalId: first.proposals[0].proposalId, milestones: { peer_fa: new Date(Date.now() + 5 * MINUTE).toISOString() } }, 'pm_lead');
  assert.notEqual(set.ok, false, set.error?.message);
  const page = await mountLive({ user: 'pm_lead', pv });
  const reads = async () => { const from = page.calls.length; await page.fire('visibilitychange'); await new Promise((r) => setTimeout(r, 200)); return page.calls.slice(from).map((c) => c.name); };
  assert.ok(!(await reads()).includes('getBoard'), 'nothing has happened yet: only the version is asked');
  ahead += 6 * MINUTE;
  assert.ok((await reads()).includes('getBoard'), 'the target date passed: the board is read whole');
  Date.now = realNow;
  done('5 an open panel reads again when the clock alone changed what it shows');
}

// what the open panel and a warm instance do when only the clock moves (red team R12)
{
  const realNow = Date.now.bind(Date);
  let offset = 0;
  Date.now = () => realNow() + offset;
  const setClock = (at) => { offset = Date.parse(at) - realNow(); };
  const open = async () => {
    const pv = buildPreview({ seed: true, courseTeam: true, likeSite: true, clock: () => Date.now() });
    await pv.ready;
    return pv;
  };
  const looker = (page) => async () => {
    const from = page.calls.length;
    await page.fire('visibilitychange');
    await new Promise((r) => setTimeout(r, 200));
    return page.calls.slice(from).map((c) => c.name);
  };

  { // a leave that ends changes only the roster: the screen is drawn again, not just read again
    setClock('2026-12-04T23:58:00Z');
    const pv = await open();
    assert.notEqual((await pv.ui('setRoleDuty', { role: 'director', from: '2026-12-04', to: '2026-12-04' }, 'pm_lead')).ok, false);
    const page = await mountLive({ user: 'pm_lead', pv });
    assert.match(page.root.textContent, /1 away before release/);
    setClock('2026-12-05T00:03:00Z');
    assert.ok((await looker(page)()).includes('getBoard'));
    assert.doesNotMatch(page.root.textContent, /away before release/, 'a leave that ended is off the screen');
  }
  { // a leave that starts is read once, not again at every check
    setClock('2026-12-04T23:58:00Z');
    const pv = await open();
    assert.notEqual((await pv.ui('setRoleDuty', { role: 'director', from: '2026-12-05', to: '2026-12-06' }, 'pm_lead')).ok, false);
    const page = await mountLive({ user: 'pm_lead', pv });
    const look = looker(page);
    setClock('2026-12-05T00:02:00Z');
    assert.ok((await look()).includes('getBoard'), 'the leave started: read the board');
    offset += 15_000;
    assert.ok(!(await look()).includes('getBoard'), 'and not again 15 seconds later');
  }
  Date.now = realNow;
  done('6 the screen follows a leave that starts or ends, with one read');
}

{ // the read made because a stand-in ran out does not take the role from the short cache
  const w = await site();
  await w.do('pat', 'createProposal', { title: 'Video', requiredDepts: ORDER.join(','), sequential: true });
  await w.do('ada', 'setDelegate', { fromAccountId: 'dee', toAccountId: 'sam', hours: 1 });
  const end = w.now + 60 * MINUTE;
  w.now = end - 10_000;
  await w.do('sam', 'getBoard', {}, w.b);
  assert.deepEqual((await w.do('sam', 'getBoard', {}, w.b)).me.departments, ['director']);
  w.now = end + 5_000;
  assert.deepEqual((await w.do('sam', 'getBoard', {}, w.b)).me.departments, [], 'the stand-in is over');

  // and the progress answer looks for changes before it looks at who is asking
  for (const arg of ['issueKey', 'proposalId']) {
    const x = await site();
    const id = (await x.do('pat', 'createProposal', { title: 'Video', requiredDepts: ORDER.join(','), sequential: true })).proposalId;
    const ask = arg === 'proposalId' ? { proposalId: id } : { issueKey: 'VID-1' };
    await x.do('fay', 'getProgress', ask, x.b);
    x.now += 1000;
    await x.do('ada', 'removeMember', { accountId: 'fay', dept: 'peer_fa' });
    x.now += 5000;
    const late = await x.try('fay', 'getProgress', ask, x.b);
    assert.ok(late.ok === false || late.viewer.departments.length === 0, `a removed member holds no role (${arg})`);
  }
  done('7 an expired stand-in and a removed member are gone from a warm instance');
}

// a time a person typed stays as they typed it; the app's own times are still the reader's
{
  const at = (iso) => `[${iso}]`;
  const own = 'answer by 2026-12-01T08:00:00Z';
  const typed = 'the studio is booked until 2026-12-10 09:00 UTC';
  assert.equal(localizeUtc(`${own}; last reject by director: ${typed}`, at), `answer by [2026-12-01T08:00:00Z]; last reject by director: ${typed}`);
  assert.equal(localizeUtc(`“${typed}” — ${own}`, at), `“${typed}” — answer by [2026-12-01T08:00:00Z]`);
  assert.equal(localizeUtc(`Scope changed: remove director — ${typed}`, at), `Scope changed: remove director — ${typed}`);
  assert.deepEqual(splitTyped('Scope changed: remove director — “final cut” is late').filter((_, i) => i % 2), ['“final cut” is late'], 'a reason that opens with a quotation is all the person\'s');
  assert.equal(plainText(plainText(`x scope change affecting Director — ${typed}, a sign off`)), `x team change affecting Director — ${typed}, a sign off`, 'a sentence already made plain keeps the person\'s words too');
  assert.equal(plainText('x “Scope changed: a — sign off” sign off'), 'x “Scope changed: a — sign off” approval', 'those words inside a quotation start nothing');

  const pv = buildPreview({ courseTeam: true });
  await pv.ready;
  const made = await pv.ui('createProposal', { title: 'Video', requiredDepts: ORDER.join(',') }, 'pm_lead');
  const sent = await pv.ui('submitRequiredChecks', { proposalId: made.proposalId, dept: 'peer_fa', checks: 'content_review', expectedVersion: made.version }, 'fa_peer');
  const scope = await pv.ui('proposeScope', { proposalId: made.proposalId, dept: 'pm_review', addDepts: '', removeDepts: '', reason: typed, handover: 'content_review:peer_fa>pm_review', expectedVersion: sent.version }, 'pm_lead');
  assert.notEqual(scope.ok, false, scope.error?.message);
  const page = await mountLive({ user: 'pm_lead', pv });
  assert.ok(page.root.textContent.includes(typed), 'team change reason on screen as typed');
  assert.ok(!page.root.textContent.replaceAll(typed, '').includes('studio is booked until'), 'and nowhere rewritten');

  const held = buildPreview({ courseTeam: true });
  await held.ready;
  const asked = await held.ui('createProposal', { title: 'Video', requiredDepts: ORDER.join(',') }, 'pm_lead');
  const row = await held.repo.getProposal(asked.proposalId);
  await held.app.service.requestEscalation({ accountId: 'pm_lead', via: 'panel', channel: 'ui' }, { proposalId: row.id, reason: typed, expectedVersion: row.version });
  const shown = await mountLive({ user: 'pm_lead', pv: held });
  assert.ok(shown.root.textContent.replace(/\s+/g, ' ').includes(`Why a person: ${typed}`), 'the reason for asking a person is on screen as typed');

  const built = readFileSync(new URL('../static/ui/build/main.js', import.meta.url), 'utf8');
  const behind = built.match(/.{0,12}\(\?<[=!]/g) ?? [];
  assert.ok(behind.every((m) => m.startsWith('new RegExp(')), 'no lookbehind literal: an older browser could not load the panel at all');
  done('8 typed times stay as typed, and the panel loads in a browser without lookbehind');
}

process.stdout.write('PASS redteam.r11.test.js\n');
process.exit(0);
