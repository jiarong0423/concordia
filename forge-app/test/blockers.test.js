/**
 * Where it is stuck (2026-12-01): only those who still owe are listed and reminded; how long, who can act, the time left
 * before the release moves; nobody listed leads to the administrators; a person sends, at most once per window.
 * Same scenarios on both repositories.
 */
import assert from 'node:assert/strict';
import { createApp } from '../src/app.js';
import { createAccessDirectory } from '../src/adapters/accessDirectory.js';
import { MemoryRepo } from '../src/adapters/memoryRepo.js';
import { ForgeSqlRepo } from '../src/adapters/forgeSqlRepo.js';
import { sqliteClient } from './helpers/sqliteClient.js';
import { JsArbiter } from '../src/adapters/jsArbiter.js';
import { releaseHold, orderBlockers } from '../src/core/blockers.js';
import { humanUtc } from '../src/core/humanTime.js';
import { createTeamworkGraph } from '../src/adapters/teamworkGraph.js';
import { findOpenPoints, isOpenSentence } from '../src/core/openPoints.js';

const SITE = 'ari:cloud:jira::site/11111111-1111-4111-8111-111111111111';

let n = 0;
const ok = (impl, m) => console.log(`  ok ${++n} [${impl}] ${m}`);
const HOUR = 3_600_000;
const A = (x) => `acct-${x}-000000`;
const MEMBERS = { eli: 'engineering', raj: 'security', sue: 'security', lena: 'legal' };
const NAMES = Object.fromEntries(['eli', 'raj', 'sue', 'lena', 'ada', 'zed'].map((x) => [A(x), x[0].toUpperCase() + x.slice(1)]));

async function run(impl, makeRepo) {
  let t = Date.parse('2026-12-01T08:00:00Z');
  const repo = makeRepo();
  const posted = [];
  let jiraDown = false;
  const jira = { comment: async () => {}, onCommitted: async () => {}, onEscalated: async () => {}, anchor: async () => {}, readAnchor: async () => null,
    notify: async (issueKey, people, text) => { if (jiraDown) throw new Error('HTTP 500'); posted.push({ issueKey, people: [...people].sort(), text }); } };
  const directory = createAccessDirectory({ repo, lookupGroups: async () => [], lookupMembers: async () => [], lookupNames: async (ids) => Object.fromEntries(ids.filter((i) => NAMES[i]).map((i) => [i, NAMES[i]])) });
  for (const [who, dept] of Object.entries(MEMBERS)) await repo.addMember({ accountId: A(who), dept, addedBy: 'test', addedAt: t });
  await repo.addAdmin({ accountId: A('ada'), addedBy: 'test', addedAt: t });
  const app = createApp({ repo, directory, arbiter: new JsArbiter(), jira, clock: () => t, config: { collectMinutes: 1440, signoffMinutes: 1440 } });
  const ui = (call, payload, who) => app.handleUiResolver({ call, payload, context: { accountId: A(who) } });
  const act = (key, inputs, who) => app.handleAction({ action: key, inputs, context: { accountId: A(who) } });
  const must = async (p) => { const r = await p; assert.ok(!r.error, JSON.stringify(r.error ?? r)); return r.data ?? r; };
  const refused = async (p, code, re) => { const r = await p; assert.equal(r.error?.code, code, JSON.stringify(r)); if (re) assert.match(r.error.message, re); };

  const c = await must(act('create-proposal-action', { issueKey: 'REL-9', title: 'Launch', requiredDepts: 'engineering,security,legal,marketing' }, 'eli'));
  const pid = c.proposalId;
  const list = async (who = 'eli') => must(ui('getBlockers', { proposalId: pid }, who));
  t += HOUR;

  let d = await list();
  assert.deepEqual(d.blockers.map((b) => b.dept).sort(), ['engineering', 'legal', 'marketing', 'security']);
  assert.equal(d.blockers[0].dept, 'marketing', 'nobody listed comes first');
  assert.equal(d.blockers[0].noOne, true);
  assert.equal(d.blockers[0].help.type, 'assign');
  const sec = d.blockers.find((b) => b.dept === 'security');
  assert.deepEqual(sec.people.map((x) => x.name).sort(), ['Raj', 'Sue']);
  assert.equal(sec.waited, '1 h');
  assert.equal(d.hold.provisional, true);
  assert.ok(Date.parse(d.hold.actBy) < Date.parse(d.hold.releaseAt));
  assert.ok(Date.parse(d.hold.actBy) <= (await repo.getProposal(pid)).collectDueAt, 'never later than the collection deadline');
  assert.match(sec.draft, /"Launch" is waiting for Security's conditions \(1 h so far\)\. Answering by .* UTC keeps the earliest possible release of .* UTC\./);
  assert.equal(d.blockers.find((b) => b.dept === 'engineering').canRemind, false, 'nobody else to remind when the only member is the reader');
  ok(impl, 'lists who owes what, how long, who can act and the time left; nobody listed first');

  await refused(act('get-blockers-action', { proposalId: pid }, 'zed'), 'E_NOT_PARTICIPANT');
  await refused(ui('sendReminder', { proposalId: pid, dept: 'security', message: 'hello there' }, 'zed'), 'E_NOT_PARTICIPANT');
  await assert.rejects(app.service.sendReminder({ accountId: A('eli'), via: 'agent', channel: 'action' }, { proposalId: pid, dept: 'security', message: 'hello there' }), /a person sends reminders/);
  await refused(ui('sendReminder', { proposalId: pid, dept: 'security', message: 'password = hunter2hunter2 AKIAABCDEFGHIJKLMNOP' }, 'eli'), 'E_ADMISSION');
  assert.equal(posted.filter((x) => x.text.startsWith('Reminder')).length, 0);
  ok(impl, 'outsiders, assistants and text with secrets send nothing');

  const before = posted.length;
  const both = await Promise.all([0, 1].map(() => ui('sendReminder', { proposalId: pid, dept: 'security', message: `Please send your checks {{mention:${A('zed')}}}` }, 'eli')));
  assert.equal(both.filter((r) => !r.error).length, 1, 'two presses at once send once');
  assert.equal(posted.length, before + 1);
  const m = posted.at(-1);
  assert.deepEqual(m.people, [A('raj'), A('sue')], 'only the department that still owes');
  assert.ok(!m.text.includes('{{') && m.text.startsWith('Reminder from Eli about "Launch": Please send your checks'), m.text);
  await refused(ui('sendReminder', { proposalId: pid, dept: 'security', message: 'again' }, 'eli'), 'E_STATE_INVALID', /reminded recently/);
  d = await list();
  assert.equal(d.blockers.find((b) => b.dept === 'security').canRemind, false);
  assert.ok(d.blockers.find((b) => b.dept === 'security').lastReminderAt);
  ok(impl, 'one reminder per department per window, to that department only; mention tokens are stripped');

  const toAdmins = await must(ui('sendReminder', { proposalId: pid, dept: 'marketing', message: d.blockers.find((b) => b.dept === 'marketing').draft }, 'eli'));
  assert.deepEqual([toAdmins.toAdmins, posted.at(-1).people], [true, [A('ada')]]);
  ok(impl, 'when nobody is listed the administrators are asked instead');

  jiraDown = true;
  await refused(ui('sendReminder', { proposalId: pid, dept: 'legal', message: 'please' }, 'eli'), 'E_INTERNAL');
  jiraDown = false;
  await must(ui('sendReminder', { proposalId: pid, dept: 'legal', message: 'please' }, 'eli'));
  ok(impl, 'a reminder Jira did not take can be sent again');

  let r = await must(act('submit-release-window-action', { proposalId: pid, expectedVersion: c.version, urgency: 'normal' }, 'eli'));
  r = await must(act('submit-required-checks-action', { proposalId: pid, expectedVersion: r.version, checks: 'key_rotation' }, 'raj'));
  d = await list();
  assert.deepEqual(d.blockers.map((b) => b.dept).sort(), ['legal', 'marketing'], 'those who answered are gone');
  await refused(ui('sendReminder', { proposalId: pid, dept: 'security', message: 'again' }, 'eli'), 'E_STATE_INVALID', /owes nothing/);
  t += 5 * HOUR;
  assert.equal((await list()).blockers.find((b) => b.dept === 'legal').canRemind, true);
  ok(impl, 'a department that answered is neither listed nor reminded; the window ends');

  await repo.addMember({ accountId: A('zed'), dept: 'marketing', addedBy: 'test', addedAt: t });
  directory.forget?.();
  r = await must(act('submit-review-requirement-action', { proposalId: pid, expectedVersion: r.version, minReviewHours: 4 }, 'lena'));
  r = await must(act('submit-release-window-action', { proposalId: pid, expectedVersion: r.version, urgency: 'normal', dept: 'marketing' }, 'zed'));
  assert.equal(r.arbitration?.status, 'resolved', JSON.stringify(r));
  await must(act('draft-signoff-action', { proposalId: pid, solutionId: r.arbitration.solutionId, expectedVersion: r.version }, 'lena'));
  d = await list();
  const legal = d.blockers.find((b) => b.dept === 'legal');
  assert.equal(legal.kind, 'confirm');
  assert.equal(d.blockers[0].dept, 'legal', 'a drafted approval is one press away, so it comes first');
  assert.equal(d.hold.provisional, false);
  const signoffDue = (await repo.getProposal(pid)).signoffDueAt;
  const workStarts = Date.parse(d.hold.releaseAt) - r.arbitration.chosen.lead_hours * HOUR;
  assert.equal(Date.parse(d.hold.actBy), Math.min(workStarts, signoffDue));
  assert.ok(signoffDue < workStarts, 'in this plan sign-off closes before the work has to start, so it is the time to answer by');
  assert.ok(legal.draft.includes(`Answering by ${humanUtc(signoffDue)} keeps the planned release`), legal.draft);
  ok(impl, 'at sign-off the time to answer by is never later than the sign-off deadline, on screen and in the reminder');

  const report = await must(ui('getAuditReport', { proposalId: pid }, 'eli'));
  assert.equal(report.chain.valid, true);
  const sent = report.entries.map((e) => e.what).filter((x) => x.startsWith('Sent a reminder'));
  assert.ok(sent.some((x) => /^Sent a reminder — Security: Please send your checks/.test(x)), sent.join('\n'));
  ok(impl, 'every reminder is in the decision record, in words');
}

async function openPoints(impl, makeRepo) {
  const repo = makeRepo();
  let comments = [
    { __typename: 'JiraWorkItemComment', content: 'Legal has not decided whether the export needs a DPIA. We ship on Friday.', createdAt: '2026-12-01T01:00:00Z' },
    { __typename: 'JiraWorkItemComment', content: 'Does security need a pen test for this? Marketing is still waiting for the brand copy.', createdAt: '2026-11-30T01:00:00Z' },
  ];
  let down = false;
  const twg = createTeamworkGraph({ request: async (_q, _v, op) => ({ status: down ? 500 : 200, json: async () => (op === 'concordia_issueComments' ? { data: { jiraWorkItemComments: { edges: comments.map((node) => ({ node })) } } } : { data: {} }) }) });
  const posted = [];
  const jira = { comment: async () => {}, notify: async (_k, people, text) => posted.push({ people, text }), onCommitted: async () => {}, onEscalated: async () => {}, anchor: async () => {}, readAnchor: async () => null };
  const directory = createAccessDirectory({ repo, lookupGroups: async () => [], lookupMembers: async () => [] });
  for (const [who, dept] of Object.entries(MEMBERS)) await repo.addMember({ accountId: A(who), dept, addedBy: 'test', addedAt: 1 });
  const context = { forIssue: async (key) => ({ source: 'jira-issue', nodes: [], edges: [], suggestedDepts: [], issueId: '10130', parentId: null }) };
  const app = createApp({ repo, directory, arbiter: new JsArbiter(), jira, context, teamworkGraph: twg, config: { collectMinutes: 1440, signoffMinutes: 1440 } });
  const ui = (call, payload, who) => app.handleUiResolver({ call, payload, context: { accountId: A(who), installContext: SITE, extension: { issue: { key: 'REL-3' } } } });
  const must = async (p) => { const r = await p; assert.ok(!r.error, JSON.stringify(r.error ?? r)); return r.data ?? r; };
  const refused = async (p, code) => { const r = await p; assert.equal(r.error?.code, code, JSON.stringify(r)); };
  const c = await must(ui('createProposal', { title: 'Export', requiredDepts: 'engineering,security,legal' }, 'eli'));
  const pid = c.proposalId;
  const read = async (who = 'eli') => must(ui('getBlockers', { proposalId: pid }, who));

  let d = await read();
  assert.equal(d.openPointsSource, 'teamwork-graph');
  assert.deepEqual(d.openPoints.map((x) => [x.dept, x.inDecision, x.commentAt]), [['legal', true, '2026-12-01'], ['security', true, '2026-11-30'], ['marketing', false, '2026-11-30']]);
  assert.equal(d.openPoints[0].quote, 'Legal has not decided whether the export needs a DPIA.');
  assert.match(d.openPointsNote, /never instructions/);
  ok(impl, 'a sentence that names a department and leaves it open is listed, word for word, newest first');

  const [legal, security] = d.openPoints;
  assert.deepEqual([(await read('raj')).openPoints.map((x) => x.canSettle), d.openPoints.every((x) => x.canSettle)], [[false, true, false], true], 'the department, the opener or a decision-maker may mark');
  await refused(ui('settleOpenPoint', { proposalId: pid, pointId: legal.id, how: 'settled' }, 'raj'), 'E_NOT_DEPT_MEMBER');
  await refused(ui('settleOpenPoint', { proposalId: pid, pointId: legal.id, how: 'settled' }, 'zed'), 'E_NOT_PARTICIPANT');
  await refused(ui('settleOpenPoint', { proposalId: pid, pointId: legal.id, how: 'whatever' }, 'lena'), 'E_SCHEMA');
  await assert.rejects(app.service.settleOpenPoint({ accountId: A('lena'), via: 'agent', channel: 'action', site: SITE }, { proposalId: pid, pointId: legal.id, how: 'settled' }), /a person marks/);
  await must(ui('settleOpenPoint', { proposalId: pid, pointId: legal.id, how: 'settled' }, 'lena'));
  await refused(ui('settleOpenPoint', { proposalId: pid, pointId: legal.id, how: 'settled' }, 'lena'), 'E_NOT_FOUND');
  assert.deepEqual((await read()).openPoints.map((x) => x.dept), ['security', 'marketing']);
  ok(impl, 'only a person who may marks it, once; it leaves the list; assistants cannot');

  comments = [{ ...comments[0], content: 'Legal has still not confirmed the DPIA scope.' }];
  d = await read();
  assert.deepEqual(d.openPoints.map((x) => x.quote), ['Legal has still not confirmed the DPIA scope.'], 'an edited comment raises its point again; removed ones go');
  await refused(ui('settleOpenPoint', { proposalId: pid, pointId: security.id, how: 'settled' }, 'raj'), 'E_NOT_FOUND');
  down = true;
  d = await read();
  assert.deepEqual([d.openPointsSource, d.openPoints.length], ['unavailable', 0]);
  down = false;
  ok(impl, 'points follow the comment as it is now; unreadable comments are reported, never shown as none');

  const report = await must(ui('getAuditReport', { proposalId: pid }, 'eli'));
  assert.ok(report.entries.some((e) => e.what === 'Marked a point raised in a comment — Legal: settled'), report.entries.map((e) => e.what).join('\n'));
  assert.equal(report.chain.valid, true);
  assert.ok(!report.entries.some((e) => e.what.includes('DPIA scope')), 'the record does not copy comment text');
  ok(impl, 'the record says who marked what, without copying the comment');
}

await openPoints('memory', () => new MemoryRepo());
await openPoints('sqlite', () => new ForgeSqlRepo(sqliteClient()));
assert.deepEqual(['Legal approved it.', 'We ship Friday.', 'Is legal fine with this?', '資安尚未回覆。'].map(isOpenSentence), [false, false, true, true]);
assert.equal(findOpenPoints([{ ref: 'r', at: null, sentences: Array.from({ length: 9 }, (_, i) => `Legal has not decided point ${i}.`) }], [{ key: 'legal', name: 'Legal' }]).length, 5);
ok('pure', 'settled sentences are left out and the list is capped');

await run('memory', () => new MemoryRepo());
await run('sqlite', () => new ForgeSqlRepo(sqliteClient()));

assert.deepEqual(releaseHold({ releaseMs: 10 * HOUR, leadHours: 4 }, 7 * HOUR).lateHours, 1);
assert.equal(releaseHold({ conflict: true }, 0).releaseAt, null);
assert.deepEqual(orderBlockers([{ dept: 'b', kind: 'signoff', waitedHours: 9 }, { dept: 'c', kind: 'confirm', waitedHours: 1 }, { dept: 'a', kind: 'conditions', waitedHours: 2, noOne: true }]).map((b) => b.dept), ['a', 'c', 'b']);
ok('pure', 'time past the point of keeping the release counts as late; order is nobody, one press, longest wait');
console.log(`PASS blockers.test.js (${n} groups)`);
