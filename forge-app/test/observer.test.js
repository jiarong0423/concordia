/**
 * G51: people who need to know what ships (Support, Marketing, assigned watchers, a Jira watcher group, administrators)
 * see every release read-only, and the cross-issue "upcoming releases" list. They never gain the power to act.
 * Same scenarios on both repositories.
 */
import assert from 'node:assert/strict';
import { createApp } from '../src/app.js';
import { createAccessDirectory } from '../src/adapters/accessDirectory.js';
import { MemoryRepo } from '../src/adapters/memoryRepo.js';
import { ForgeSqlRepo } from '../src/adapters/forgeSqlRepo.js';
import { sqliteClient } from './helpers/sqliteClient.js';
import { JsArbiter } from '../src/adapters/jsArbiter.js';

let n = 0;
const ok = (impl, m) => console.log(`  ok ${++n} [${impl}] ${m}`);
const A = (x) => `acct-${x}-000000`;
const GROUPS = { [A('wendy')]: ['concordia-watchers'] };

async function run(impl, makeRepo) {
  let t = Date.parse('2026-11-03T08:00:00Z');
  const repo = makeRepo();
  const directory = createAccessDirectory({ repo, lookupGroups: async (id) => GROUPS[id] ?? [], lookupMembers: async () => [], siteAdmin: async (id) => id === A('root'), ttlMs: 0, clock: () => t });
  const roles = { eli: 'engineering', raj: 'security', lena: 'legal', sam: 'support', mia: 'marketing', quinn: 'qa' };
  for (const [who, dept] of Object.entries(roles)) await repo.addMember({ accountId: A(who), dept, addedBy: 'test', addedAt: t });
  const app = createApp({ repo, directory, arbiter: new JsArbiter(), clock: () => t });
  const act = (key, inputs, who) => app.handleAction({ action: key, inputs, context: { accountId: A(who) } });
  const ui = (call, payload, who) => app.handleUiResolver({ call, payload, context: { accountId: A(who) } });
  const board = async (who) => (await ui('getBoard', { issueKey: 'REL-20' }, who));

  // two releases: A (engineering+security, committed), B (engineering+legal, still collecting)
  const a = await act('create-proposal-action', { issueKey: 'REL-20', title: 'Hotfix A', requiredDepts: 'engineering,security' }, 'eli');
  let v = a.version;
  let r = await act('submit-release-window-action', { proposalId: a.proposalId, expectedVersion: v, urgency: 'normal' }, 'eli'); v = r.version;
  r = await act('submit-required-checks-action', { proposalId: a.proposalId, expectedVersion: v, checks: 'key_rotation' }, 'raj'); v = r.version;
  const sol = r.arbitration.chosen.id;
  for (const [dept, who] of [['engineering', 'eli'], ['security', 'raj']]) { r = await act('sign-off-action', { proposalId: a.proposalId, solutionId: sol, dept, decision: 'ack', expectedVersion: v }, who); v = r.version; }
  assert.equal(r.state, 'COMMITTED');
  const b = await act('create-proposal-action', { issueKey: 'REL-21', title: 'Feature B', requiredDepts: 'engineering,legal' }, 'eli');

  // 1. Support and Marketing follow everything read-only; others see only their own
  const sam = await board('sam');
  assert.equal(sam.me.observer, true);
  assert.deepEqual(sam.proposals.map((p) => p.title), ['Hotfix A'], 'support is not part of A, yet sees it');
  assert.equal(sam.hidden, 0);
  assert.equal((await board('mia')).proposals.length, 1);
  const quinn = await board('quinn');
  assert.deepEqual([quinn.proposals.length, quinn.hidden, quinn.me.observer], [0, 1, false], 'QA is not an observer: it only learns that something exists');
  ok(impl, 'Support and Marketing see releases they are not part of; QA does not');

  // 2. read-only: observers can read the record but cannot act in any way
  const rep = await ui('getAuditReport', { proposalId: a.proposalId }, 'sam');
  assert.ok(!rep.error && rep.entries.length > 0, 'the decision record is readable');
  assert.ok(!(await act('get-status-action', { proposalId: a.proposalId }, 'sam')).error, 'status is readable');
  assert.ok((await act('get-status-action', { proposalId: a.proposalId }, 'quinn')).error, 'a non-observer outsider cannot read it');
  for (const [name, res] of [
    ['submit', await act('submit-release-window-action', { proposalId: b.proposalId, expectedVersion: b.version, urgency: 'low' }, 'sam')],
    ['sign off', await act('sign-off-action', { proposalId: a.proposalId, solutionId: sol, dept: 'support', decision: 'ack', expectedVersion: v }, 'sam')],
    ['ask', await act('ask-department-action', { proposalId: a.proposalId, fromDept: 'support', toDept: 'security', question: 'When?' }, 'sam')],
    ['draft', await act('save-draft-action', { proposalId: b.proposalId, kind: 'release_window', urgency: 'low' }, 'sam')],
    ['evidence', await act('attach-evidence-action', { proposalId: a.proposalId, check: 'key_rotation', url: 'https://example.com/x' }, 'sam')],
    ['escalate', await ui('requestEscalation', { proposalId: b.proposalId, reason: 'because' }, 'sam')],
  ]) assert.ok(res.error, `an observer cannot ${name}`);
  ok(impl, 'observers can read status and the decision record but cannot submit, sign off, ask, draft, attach evidence or escalate');

  // 3. a watcher assigned by an administrator; a Jira group watcher; removal
  assert.equal((await board('wendy')).proposals.length, 1, 'a member of the Jira group concordia-watchers sees releases');
  const wendyBoard = await board('wendy');
  assert.equal(wendyBoard.me.observer, true);
  assert.deepEqual(wendyBoard.me.departments, []);
  assert.ok((await ui('addWatcher', { accountId: A('pat') }, 'eli')).error, 'only an administrator adds watchers');
  assert.equal((await ui('addWatcher', { accountId: A('pat') }, 'root')).added, true);
  assert.equal((await ui('addWatcher', { accountId: A('pat') }, 'root')).added, false, 'adding twice is harmless');
  const pat = await board('pat');
  assert.deepEqual([pat.me.observer, pat.proposals.map((p) => p.title)], [true, ['Hotfix A']]);
  assert.deepEqual((await ui('listMembers', {}, 'root')).watchers.map((w) => w.accountId), [A('pat')]);
  assert.equal((await ui('removeWatcher', { accountId: A('pat') }, 'root')).removed, true);
  const gone = await board('pat');
  assert.deepEqual([gone.me.observer, gone.proposals.length, gone.hidden], [false, 0, 1], 'after removal: back to seeing nothing');
  ok(impl, 'watchers: by Jira group, or added and removed by an administrator; nobody else can add them');

  // 4. upcoming releases across issues
  t += 60_000;
  const up = await ui('listUpcoming', {}, 'sam');
  assert.deepEqual(up.items.map((x) => [x.issueKey, x.decided]), [['REL-20', true], ['REL-21', false]], 'decided release first, then the one still being negotiated');
  assert.ok(up.items[0].releaseAt && Date.parse(up.items[0].releaseAt) > t, 'the decided release has a date in the future');
  assert.equal(up.items[1].releaseAt, null);
  const eliUp = await ui('listUpcoming', {}, 'eli');
  assert.equal(eliUp.items.length, 2, 'engineering takes part in both');
  const rajUp = await ui('listUpcoming', {}, 'raj');
  assert.deepEqual(rajUp.items.map((x) => x.issueKey), ['REL-20'], 'security only sees what it takes part in');
  assert.ok((await ui('listUpcoming', {}, 'nobody')).error, 'someone with no role sees nothing');
  assert.deepEqual((await act('list-upcoming-action', {}, 'sam')).items.map((x) => x.issueKey), ['REL-20', 'REL-21'], 'the same list through MCP');
  // a shipped release with no recorded result stays for two weeks (2026-12-01 review), then drops off
  t += 8 * 24 * 3600_000;
  assert.deepEqual((await ui('listUpcoming', {}, 'sam')).items.map((x) => [x.issueKey, Boolean(x.followUp)]), [['REL-20', true], ['REL-21', false]]);
  t += 14 * 24 * 3600_000;
  assert.deepEqual((await ui('listUpcoming', {}, 'sam')).items.map((x) => x.issueKey), ['REL-21']);
  ok(impl, 'upcoming releases: decided first by date, then undecided; visibility matches the board; shipped releases drop off once recorded or after two weeks; also available through MCP');
}

await run('memory', () => new MemoryRepo());
await run('sql', () => new ForgeSqlRepo(sqliteClient()));
console.log('PASS observer.test.js');
