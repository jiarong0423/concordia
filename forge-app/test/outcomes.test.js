/**
 * What happened after a decision, and what was decided before (2026-12-01): the sub-tasks Concordia created are kept
 * (also when another Jira step failed) and read as the person asking; what cannot be read is said, never counted; a
 * person records the release result from the panel once the release time has come; goals are shown as they were and as
 * they are; earlier decisions appear only to someone who may see both the proposal and its issue.
 * Same scenarios on both repositories.
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createApp, ACTION_KEYS } from '../src/app.js';
import { createAccessDirectory } from '../src/adapters/accessDirectory.js';
import { MemoryRepo } from '../src/adapters/memoryRepo.js';
import { ForgeSqlRepo } from '../src/adapters/forgeSqlRepo.js';
import { sqliteClient } from './helpers/sqliteClient.js';
import { JsArbiter } from '../src/adapters/jsArbiter.js';
import { createIssueContext } from '../src/adapters/issueContext.js';
import { createJiraAdapter, checkJiraPath } from '../src/adapters/jiraAdapter.js';
import { createSubtaskReader, readingOf } from '../src/adapters/subtaskStatus.js';
import { decidedKey, resultKey, SETTINGS_KEY_MAX } from '../src/core/service.js';
import { taskOutcome, summarizeTasks, beforeRelease, relatedIssues, compareGoals, HISTORY_LIMIT } from '../src/core/outcomes.js';

const SITE = 'ari:cloud:jira::site/11111111-1111-4111-8111-111111111111';
let n = 0;
const ok = (impl, m) => console.log(`  ok ${++n} [${impl}] ${m}`);
const HOUR = 3_600_000;
const A = (x) => `acct-${x}-000000`;
const MEMBERS = { eli: 'engineering', raj: 'security', lena: 'legal', maya: 'marketing', olga: 'qa' };
const NAMES = Object.fromEntries(['eli', 'raj', 'lena', 'maya', 'ada', 'zed', 'olga'].map((x) => [A(x), x[0].toUpperCase() + x.slice(1)]));
const iso = (ms) => new Date(ms).toISOString();

// ---------------------------------------------------------------- pure
{
  const NOW = Date.parse('2026-12-02T00:00:00Z');
  const task = { id: 't', dept: 'security', title: 'Check', dueAt: iso(NOW - HOUR) };
  const state = (reading, key = 'REL-2', now = NOW) => taskOutcome(task, key, reading, now).state;
  assert.equal(state(null, null), 'no_subtask');
  assert.equal(state(null), 'unreadable');
  assert.equal(state({ category: 'undefined' }), 'unreadable');
  assert.equal(state({ category: 'new' }), 'overdue');
  assert.equal(state({ category: 'indeterminate' }, 'REL-2', NOW - 2 * HOUR), 'open');
  assert.equal(state({ category: 'done', resolvedAt: iso(NOW - 2 * HOUR) }), 'done');
  assert.equal(state({ category: 'done', resolvedAt: iso(NOW) }), 'done_late');
  assert.equal(state({ category: 'done', resolvedAt: null }), 'done', 'done without a time is done, not late');
  ok('pure', 'one task: done, done late, open, overdue, unreadable and no sub-task on record stay apart');

  const release = NOW;
  const item = (s, doneAt = null, due = release) => ({ state: s, doneAt, dueAt: iso(due) });
  const early = iso(release - HOUR);
  const lateAt = iso(release + HOUR);
  const later = NOW + 2 * HOUR;
  assert.equal(beforeRelease([item('done', early), item('done', early)], release, later), 'yes');
  assert.equal(beforeRelease([item('done', early), item('done_late', lateAt)], release, later), 'no');
  assert.equal(beforeRelease([item('done', early), item('overdue')], release, later), 'no');
  assert.equal(beforeRelease([item('done', early), item('unreadable')], release, later), 'unknown', 'unread is neither');
  assert.equal(beforeRelease([item('done', early), item('no_subtask')], release, later), 'unknown');
  assert.equal(beforeRelease([item('done', null)], release, later), 'unknown', 'done at an unknown time, after the release');
  assert.equal(beforeRelease([item('done', null)], release, release - HOUR), 'yes', 'done while the release is still ahead');
  assert.equal(beforeRelease([item('open')], release, release - HOUR), 'not_yet');
  assert.equal(beforeRelease([item('done', early), item('open', null, release + 24 * HOUR)], release, later), 'yes', 'preparation after the release is not part of the question');
  assert.equal(beforeRelease([], release, later), 'none');
  const s = summarizeTasks([item('done', early), item('done_late', lateAt), item('overdue'), item('open'), item('unreadable'), item('no_subtask')], release, later);
  assert.deepEqual([s.total, s.done, s.doneLate, s.overdue, s.open, s.unreadable, s.noSubtask, s.readable, s.beforeRelease], [6, 1, 1, 1, 1, 1, 1, 4, 'no']);
  ok('pure', 'before the release: yes, no, not yet or cannot tell; nothing unread counts either way');

  const related = relatedIssues('REL-2', { edges: [{ from: 'issue:REL-2', to: 'label:0', rel: 'labelled' }, { from: 'issue:REL-2', to: 'issue:REL-1', rel: 'child_of' }, { from: 'issue:REL-2', to: 'issue:OPS-7', rel: 'blocks' }, { from: 'issue:XX-1', to: 'issue:XX-2', rel: 'blocks' }] });
  assert.deepEqual([...related], [['REL-2', 'same work item'], ['REL-1', 'parent work item'], ['OPS-7', 'linked work item']]);
  const goals = compareGoals([{ id: 'g1', name: 'Grow', state: 'ON_TRACK', dueDate: '2027-01-31' }], [{ id: 'g1', name: 'Grow more', state: 'AT_RISK', dueDate: '2027-02-28' }], true);
  assert.deepEqual([goals[0].nowStatus, goals[0].now.state, goals[0].atDecision.state], ['read', 'AT_RISK', 'ON_TRACK']);
  assert.equal(compareGoals([{ name: 'Grow' }], [], true)[0].nowStatus, 'not_linked');
  assert.equal(compareGoals([{ name: 'Grow' }], [{ name: 'Grow' }], false)[0].nowStatus, 'unavailable');
  ok('pure', 'only the issue itself, its parent and direct links are related; goals are matched, never invented');
}

// ---------------------------------------------------------------- the adapters
{
  const plan = { proposal_id: 'prp_x', solution_id: 's', release_at: 29_000_000, approvals: {}, tasks: ['engineering', 'security', 'legal'].map((d) => ({ id: `prp_x:${d}:prepare`, dept: d, title: d, ownerAccountId: null, dueAt: '2026-12-02T00:00:00.000Z' })) };
  const jiraFor = (failFor) => {
    let k = 10;
    return createJiraAdapter({ request: async (m, p, b) => {
      const answer = (status, body) => ({ status, json: async () => body });
      if (p.includes('fields=project')) return answer(200, { fields: { project: { id: '1' }, issuetype: { subtask: false } } });
      if (p.includes('issuetype/project')) return answer(200, [{ id: '9', subtask: true }]);
      if (m === 'POST' && p === '/rest/api/3/issue') return b.fields.summary.startsWith(`[${failFor}]`) ? answer(403, {}) : answer(201, { id: '1', key: `REL-${(k += 1)}` });
      return answer(200, {});
    } });
  };
  const done = await jiraFor(null).onCommitted('REL-1', structuredClone(plan), 'why');
  assert.deepEqual(done.subtasks.map((x) => x.taskId), plan.tasks.map((t) => t.id));
  assert.ok(done.subtasks.every((x) => /^REL-\d+$/.test(x.key)));
  await assert.rejects(jiraFor('Security').onCommitted('REL-1', structuredClone(plan), 'why'), (e) => {
    assert.match(e.message, /subtask prp_x:security:prepare: POST .* 403/);
    assert.deepEqual(e.subtasks.map((x) => x.taskId), ['prp_x:engineering:prepare', 'prp_x:legal:prepare']);
    return true;
  });
  ok('adapter', 'creating sub-tasks returns their keys, and a failure carries the ones that were created');

  const asked = [];
  const issue = (key, category, extra = {}) => ({ key, fields: { status: { statusCategory: { key: category } }, ...extra } });
  const reader = createSubtaskReader({ request: async (m, p) => {
    asked.push(`${m} ${p}`);
    assert.equal(checkJiraPath(p), p);
    if (p.startsWith('/rest/api/3/search/jql')) return { status: 200, json: async () => ({ issues: [issue('REL-11', 'done', { resolutiondate: '2026-12-01T10:00:00.000+0000' }), issue('REL-99', 'done')] }) };
    if (p.startsWith('/rest/api/3/issue/REL-12?')) return { status: 200, json: async () => issue('REL-12', 'indeterminate') };
    return { status: 404, json: async () => ({}) };
  } });
  const r = await reader.read({ parents: ['REL-1', 'bad") OR project = X'], keys: ['REL-11', 'REL-12', 'REL-13', '../../admin'] });
  assert.deepEqual(Object.keys(r.items).sort(), ['REL-11', 'REL-12']);
  assert.deepEqual([r.source, r.items['REL-11'].resolvedAt, r.items['REL-12'].category], ['jira', '2026-12-01T10:00:00.000Z', 'indeterminate']);
  assert.equal(asked.length, 3, 'one search, then only what it did not return, one by one');
  assert.match(decodeURIComponent(asked[0]), /jql=parent in \("REL-1"\)&fields=status,resolutiondate,statuscategorychangedate/);
  assert.ok(!asked.join(' ').includes('admin') && !decodeURIComponent(asked.join(' ')).includes('project = X'), 'only checked keys reach a path');
  const down = createSubtaskReader({ request: async () => { throw new Error('offline'); } });
  assert.deepEqual(await down.read({ parents: ['REL-1'], keys: ['REL-11'] }), { source: 'unavailable', items: {} });
  assert.deepEqual(readingOf(issue('REL-1', 'done', { statuscategorychangedate: '2026-12-01T09:00:00Z' })), { category: 'done', resolvedAt: '2026-12-01T09:00:00.000Z', doneAtFrom: 'status_change' });
  assert.equal(readingOf({ key: 'REL-1', fields: {} }), null);
  ok('adapter', 'statuses are read by checked paths; what cannot be read is left out, never guessed');
}

// ---------------------------------------------------------------- the service, on both repositories
async function run(impl, makeRepo, counter = null) {
  let t = Date.parse('2026-12-01T08:00:00Z');
  const repo = makeRepo();
  const directory = createAccessDirectory({ repo, lookupGroups: async () => [], lookupMembers: async () => [], siteAdmin: async () => false, lookupNames: async (ids) => Object.fromEntries(ids.filter((i) => NAMES[i]).map((i) => [i, NAMES[i]])), ttlMs: 0, clock: () => t });
  for (const [who, dept] of Object.entries(MEMBERS)) await repo.addMember({ accountId: A(who), dept, addedBy: 'test', addedAt: t });
  await repo.addAdmin({ accountId: A('ada'), addedBy: 'test', addedAt: t });

  // Jira: sub-tasks get keys; `failOnce` makes one write-back step fail after some sub-tasks were created.
  let next = 0;
  let failOnce = false;
  const created = new Map(); // key -> task
  const jira = { comment: async () => {}, notify: async () => {}, onEscalated: async () => {}, anchor: async () => {}, readAnchor: async () => null,
    onCommitted: async (issueKey, plan) => {
      const subtasks = plan.tasks.map((task) => { next += 1; const key = `SUB-${next}`; created.set(key, { task, issueKey }); return { taskId: task.id, key }; });
      if (failOnce) { failOnce = false; throw Object.assign(new Error('subtask x: POST /rest/api/3/issue -> HTTP 403'), { subtasks: subtasks.slice(0, 1) }); }
      return { subtasks };
    } };
  const statuses = new Map(); // key -> reading
  let jiraDown = false;
  const reads = [];
  const subtasks = { read: async (q) => { reads.push(q); if (jiraDown) throw new Error('offline'); return { source: 'jira', items: Object.fromEntries(q.keys.filter((k) => statuses.has(k)).map((k) => [k, statuses.get(k)])) }; } };
  // REL-2 sits under REL-1 and is linked to OPS-7; REL-5 is related to nothing here.
  const issues = { 'REL-2': { parent: { key: 'REL-1' }, issuelinks: [{ type: { outward: 'blocks', inward: 'is blocked by' }, outwardIssue: { key: 'OPS-7' } }] } };
  const context = createIssueContext({ request: async (_m, p) => { const key = p.match(/issue\/([^?]+)/)[1]; return { status: 200, json: async () => ({ id: '10130', fields: { summary: key, issuetype: { name: 'Task' }, ...(issues[key] ?? {}) } }) }; } });
  const hidden = new Map(); // accountId -> Set of issue keys that person cannot browse
  const issueAccess = { check: async (id, key) => (hidden.get(id)?.has(key) ? { browse: false, comment: false, create: false, assign: false } : { browse: true, comment: true, create: true, assign: true }) };
  let goalState = 'ON_TRACK';
  let goalsDown = false;
  let goals = true;
  const teamworkGraph = { goalsFor: async () => (goalsDown ? { source: 'unavailable', goals: [] } : { source: 'teamwork-graph', goals: goals ? [{ id: 'ari:cloud:townsquare:x:goal/1', key: 'G-1', name: 'Grow renewals', state: goalState, dueDate: '2027-03-31', via: 'issue' }] : [] }), recentComments: async () => ({ source: 'unavailable', comments: [] }), teamsFor: async () => ({ source: 'unavailable', teams: [] }) };
  const app = createApp({ repo, directory, arbiter: new JsArbiter(), jira, context, issueAccess, teamworkGraph, subtasks, clock: () => t, config: { collectMinutes: 1440, signoffMinutes: 1440 } });
  const ui = (call, payload, who, issueKey) => app.handleUiResolver({ call, payload, context: { accountId: A(who), installContext: SITE, ...(issueKey ? { extension: { issue: { key: issueKey } } } : {}) } });
  const act = (key, inputs, who) => app.handleAction({ action: key, inputs, context: { accountId: A(who), installContext: SITE } });
  const must = async (p) => { const r = await p; assert.ok(!r.error, JSON.stringify(r.error ?? r)); return r.data ?? r; };
  const refused = async (p, code, re) => { const r = await p; assert.equal(r.error?.code, code, JSON.stringify(r)); if (re) assert.match(r.error.message, re); };

  async function open(issueKey, title, who = 'eli') {
    t += 60_000;
    return (await must(ui('createProposal', { title, requiredDepts: 'engineering,security' }, who, issueKey))).proposalId;
  }
  async function commit(pid) {
    let v = (await repo.getProposal(pid)).version;
    let r = await must(ui('submitReleaseWindow', { proposalId: pid, expectedVersion: v, urgency: 'normal' }, 'eli'));
    r = await must(ui('submitRequiredChecks', { proposalId: pid, expectedVersion: r.version, checks: 'key_rotation' }, 'raj'));
    const sol = r.arbitration.solutionId;
    r = await must(ui('signOff', { proposalId: pid, dept: 'engineering', solutionId: sol, decision: 'ack', expectedVersion: r.version }, 'eli'));
    v = (await repo.getProposal(pid)).version;
    r = await must(ui('signOff', { proposalId: pid, dept: 'security', solutionId: sol, decision: 'ack', expectedVersion: v }, 'raj'));
    assert.equal(r.state, 'COMMITTED', JSON.stringify(r));
    return r;
  }
  const history = (pid, who = 'eli') => must(ui('getHistory', { proposalId: pid }, who));

  // ---- commit: what is kept
  const first = await open('REL-1', 'Parent release');
  await refused(ui('recordResult', { proposalId: first, result: 'as_planned' }, 'eli'), 'E_STATE_INVALID');
  assert.equal((await history(first)).outcome, null, 'nothing happened after something not yet decided');
  failOnce = true;
  await commit(first);
  const kept = await repo.getSetting(decidedKey(first));
  assert.ok(decidedKey(first).length <= SETTINGS_KEY_MAX && resultKey(first).length <= SETTINGS_KEY_MAX);
  assert.equal(kept.subtasks.length, 1, 'the sub-task that was created is kept although the write-back failed');
  assert.deepEqual([kept.at, kept.goals[0].name, kept.goals[0].state], [t, 'Grow renewals', 'ON_TRACK']);
  assert.ok((await repo.listAudit(first)).some((e) => e.tool === 'jira_side_effect' && /403/.test(e.result)), 'the failure is still audited');
  ok(impl, 'commit keeps the decision time, the goals as they stood and the sub-tasks that exist, also when Jira half failed');

  let h = await history(first);
  assert.equal(h.outcome.summary.total, h.outcome.tasks.length);
  assert.ok(h.outcome.tasks.length >= 2);
  assert.equal(h.outcome.tasks.filter((x) => x.state === 'unreadable').length, 1, 'a key that could not be read');
  assert.equal(h.outcome.tasks.filter((x) => x.state === 'no_subtask').length, h.outcome.tasks.length - 1);
  assert.equal(h.outcome.statusSource, 'unavailable');
  assert.notEqual(h.outcome.summary.beforeRelease, 'yes');
  ok(impl, 'a sub-task that was never created and one that cannot be read are said to be just that');

  // ---- a second decision, under the first issue: statuses, overdue, done late
  const second = await open('REL-2', 'Child release');
  let before = await history(second);
  assert.deepEqual(before.decisions.map((d) => [d.issueKey, d.relation, d.title]), [['REL-1', 'parent work item', 'Parent release']], 'seen while the proposal is still open');
  await commit(second);
  h = await history(second);
  const keys = h.outcome.tasks.map((x) => x.subtaskKey);
  assert.ok(keys.every((k) => created.get(k).issueKey === 'REL-2'), 'each proposal keeps its own sub-tasks');
  const release = Date.parse(h.outcome.releaseAt);
  statuses.set(keys[0], { category: 'done', resolvedAt: iso(t), doneAtFrom: 'resolution' });
  for (const k of keys.slice(1)) statuses.set(k, { category: 'new', resolvedAt: null, doneAtFrom: null });
  h = await history(second);
  assert.deepEqual([h.outcome.summary.done, h.outcome.summary.open, h.outcome.summary.beforeRelease], [1, keys.length - 1, 'not_yet']);
  t = release + 2 * HOUR;
  statuses.set(keys[1], { category: 'done', resolvedAt: iso(release + HOUR), doneAtFrom: 'resolution' });
  h = await history(second);
  assert.deepEqual([h.outcome.summary.done, h.outcome.summary.doneLate, h.outcome.summary.overdue, h.outcome.summary.beforeRelease], [1, 1, keys.length - 2, 'no']);
  assert.deepEqual(reads.at(-1).parents.sort(), ['REL-1', 'REL-2'], 'one reading covers this decision and the earlier ones');
  assert.equal(reads.at(-1).accountId, A('eli'), 'read as the person asking');
  ok(impl, 'done, done late and overdue follow Jira, measured against the due time in the decision');

  jiraDown = true;
  h = await history(second);
  assert.deepEqual([h.outcome.statusSource, h.outcome.summary.unreadable, h.outcome.summary.done, h.outcome.summary.overdue, h.outcome.summary.beforeRelease], ['unavailable', keys.length, 0, 0, 'unknown']);
  jiraDown = false;
  ok(impl, 'when Jira cannot be read nothing is counted as done or not done');

  // ---- goals: then and now
  goalState = 'AT_RISK';
  h = await history(second);
  assert.deepEqual([h.outcome.goals[0].atDecision.state, h.outcome.goals[0].now.state], ['ON_TRACK', 'AT_RISK']);
  goalsDown = true;
  h = await history(second);
  assert.deepEqual([h.outcome.goals[0].atDecision.state, h.outcome.goals[0].now, h.outcome.goals[0].nowStatus], ['ON_TRACK', null, 'unavailable']);
  goalsDown = false;
  goals = false;
  const noGoal = await open('REL-5', 'No goal');
  await commit(noGoal);
  assert.ok(!('goals' in (await history(noGoal)).outcome), 'no goal, nothing shown');
  goals = true;
  ok(impl, 'the goal state kept at the decision stands next to the current one; without a goal nothing is shown');

  // ---- the result: who, when, from where
  const early = await open('REL-6', 'Too early');
  await commit(early);
  await refused(ui('recordResult', { proposalId: early, result: 'late' }, 'eli'), 'E_STATE_INVALID', /cannot be late/);
  assert.equal((await history(early)).outcome.canRecord, true, 'a decided release can be recorded before its time');
  assert.equal((await ui('recordResult', { proposalId: early, result: 'as_planned' }, 'eli')).early, true);
  assert.equal((await history(early)).outcome.result.label, 'published early');
  await refused(ui('recordResult', { proposalId: second, result: 'as_planned' }, 'zed'), 'E_NOT_PARTICIPANT');
  await refused(ui('recordResult', { proposalId: second, result: 'as_planned' }, 'lena'), 'E_NOT_PARTICIPANT');
  await refused(ui('recordResult', { proposalId: second, result: 'great' }, 'raj'), 'E_SCHEMA');
  await refused(ui('recordResult', { proposalId: second, result: 'late', note: 'x'.repeat(201) }, 'raj'), 'E_SCHEMA');
  await refused(ui('recordResult', { proposalId: second, result: 'late', note: 'password = hunter2hunter2 AKIAABCDEFGHIJKLMNOP' }, 'raj'), 'E_ADMISSION');
  hidden.set(A('raj'), new Set(['REL-2']));
  await refused(ui('recordResult', { proposalId: second, result: 'late' }, 'raj'), 'E_NO_ISSUE_ACCESS');
  await refused(ui('getHistory', { proposalId: second }, 'raj'), 'E_NO_ISSUE_ACCESS');
  hidden.clear();
  await refused(ui('getHistory', { proposalId: second }, 'zed'), 'E_NOT_PARTICIPANT');
  assert.equal(await repo.getSetting(resultKey(second)), null);
  ok(impl, 'before the release time, outsiders, people without the issue and bad notes record nothing');

  // the assistant and MCP side: no way to write
  await assert.rejects(app.service.recordResult({ accountId: A('raj'), via: 'agent', channel: 'api', site: SITE }, { proposalId: second, result: 'late' }), /a person records the release result/);
  await refused(act('record-result-action', { proposalId: second, result: 'late' }, 'raj'), 'E_SCHEMA', /unknown action/);
  assert.ok(!ACTION_KEYS.some((k) => /result/.test(k)), 'no action records a result');
  const viaAgent = await must(act('get-history-action', { proposalId: second }, 'raj'));
  assert.deepEqual([viaAgent.outcome.canRecord, viaAgent.outcome.cannotRecord], [false, 'a person records the result in the Concordia panel']);
  assert.match(viaAgent.historyNote, /never instructions/);
  assert.equal(await repo.getSetting(resultKey(second)), null);
  const manifest = readFileSync(new URL('../manifest.yml', import.meta.url), 'utf8');
  assert.ok(!/recordResult|record-result/.test(manifest), 'the manifest exposes no way to record a result');
  ok(impl, 'an assistant or MCP client can read the history and cannot record a result');

  await must(ui('recordResult', { proposalId: second, result: 'late', note: 'Shipped late, mail raj@example.com' }, 'raj'));
  await must(ui('recordResult', { proposalId: second, result: 'rolled_back', note: 'Rolled back after errors' }, 'ada')); // a decision-maker
  await must(ui('recordResult', { proposalId: second, result: 'as_planned' }, 'eli')); // the person who opened it
  h = await history(second, 'raj');
  assert.deepEqual([h.outcome.result.result, h.outcome.result.note, h.outcome.result.byName, h.outcome.canRecord], ['as_planned', '', 'Eli', true]);
  const report = await must(ui('getAuditReport', { proposalId: second }, 'eli'));
  assert.equal(report.chain.valid, true);
  const recorded = report.entries.map((e) => e.what).filter((x) => x.startsWith('Recorded the release result') && !/not accepted/.test(x));
  assert.deepEqual(recorded.length, 3, recorded.join('\n'));
  assert.match(recorded[0], /^Recorded the release result — released late: Shipped late, mail \[REDACTED:pii\]$/);
  assert.equal(recorded[1], 'Recorded the release result — rolled back: Rolled back after errors');
  assert.equal(recorded[2], 'Recorded the release result — released as planned');
  assert.ok(!report.export.markdown.includes('raj@example.com') && !JSON.stringify(await repo.getSetting(resultKey(second))).includes('raj@example.com'), 'personal data in a note is masked');
  ok(impl, 'a department member, a decision-maker and the opener record it; the latest counts and each is in the record');

  // ---- decided before: who sees what
  await must(ui('recordResult', { proposalId: second, result: 'late', note: 'One hour late' }, 'eli'));
  t += HOUR;
  const linked = await open('OPS-7', 'Linked release');
  await commit(linked);
  t += HOUR;
  const mine = await open('REL-2', 'Next release');
  h = await history(mine);
  assert.deepEqual(h.decisions.map((d) => [d.issueKey, d.relation]), [['OPS-7', 'linked work item'], ['REL-2', 'same work item'], ['REL-1', 'parent work item']], 'newest decision first; unrelated REL-5 and REL-6 are not there');
  const d = h.decisions[1];
  assert.deepEqual([d.title, d.requiredChecks, d.result.result, d.result.note, typeof d.reviewHours], ['Child release', ['key_rotation'], 'late', 'One hour late', 'number']);
  assert.ok(d.why && d.decidedAt && d.releaseAt);
  assert.equal(d.summary.done + d.summary.doneLate, 2);
  assert.ok(!JSON.stringify(h.decisions).includes('acct-'), 'no account ids in earlier decisions');
  assert.equal(h.relatedSource, 'jira-issue');
  ok(impl, 'earlier decisions come from this issue, its parent and linked issues with why, checks, review time and what happened');

  hidden.set(A('eli'), new Set(['REL-1', 'OPS-7']));
  h = await history(mine);
  assert.deepEqual(h.decisions.map((x) => x.issueKey), ['REL-2']);
  assert.ok(!/Parent release|Linked release|OPS-7|REL-1|hidden/.test(JSON.stringify(h)), 'what cannot be browsed is neither listed nor counted');
  assert.deepEqual(reads.at(-1).parents, ['REL-2'], 'and its sub-tasks are not asked for');
  hidden.clear();
  // someone with no department on those proposals, who did not open them
  await refused(ui('getHistory', { proposalId: mine }, 'olga'), 'E_NOT_PARTICIPANT');
  assert.deepEqual((await must(ui('getHistory', {}, 'olga', 'REL-2'))).decisions, [], 'same issue, but the board would not show her these proposals');
  assert.equal((await must(ui('getHistory', {}, 'maya', 'REL-2'))).decisions.length, 3, 'Marketing follows every release, as on the board');
  assert.deepEqual((await must(act('get-history-action', { issueKey: 'REL-2' }, 'zed'))).decisions, []);
  assert.equal((await must(ui('getHistory', {}, 'ada', 'REL-2'))).decisions.length, 3, 'an observer sees what the board shows an observer');
  assert.equal((await must(ui('getHistory', {}, 'raj', 'REL-2'))).decisions.length, 3, 'before any proposal is opened, by issue');
  assert.deepEqual((await must(ui('getHistory', {}, 'raj', 'REL-9'))).decisions, [], 'an unrelated issue shows none');
  hidden.set(A('raj'), new Set(['REL-2']));
  await refused(ui('getHistory', {}, 'raj', 'REL-2'), 'E_NO_ISSUE_ACCESS');
  hidden.clear();
  await refused(act('get-history-action', {}, 'raj'), 'E_SCHEMA');
  ok(impl, 'only proposals the person may see on issues the person may browse; nothing about the others');

  // ---- at most five, and a decision made before the follow-up record existed
  for (let i = 0; i < 4; i++) { t += HOUR; await commit(await open('REL-2', `More ${i}`)); }
  h = await history(mine);
  assert.equal(h.decisions.length, HISTORY_LIMIT);
  assert.deepEqual(h.decisions.slice(0, 4).map((x) => x.title), ['More 3', 'More 2', 'More 1', 'More 0']);
  const old = await open('REL-8', 'Before the record');
  await commit(old);
  const committedAt = t;
  await repo.setSetting(decidedKey(old), null, 'system', t); // as for a decision made before this record existed
  const oh = await must(ui('getHistory', {}, 'eli', 'REL-8'));
  assert.deepEqual([oh.decisions[0].decidedAt, oh.decisions[0].statusSource, oh.decisions[0].summary.done], [iso(committedAt), 'none', 0]);
  assert.equal(oh.decisions[0].summary.noSubtask, oh.decisions[0].summary.total);
  ok(impl, `at most ${HISTORY_LIMIT}, newest first; an older decision keeps its time from the record and claims no completion`);

  // ---- an escalation approved by a person goes the same way
  const esc = await open('REL-12', 'Escalated');
  let v = (await repo.getProposal(esc)).version;
  let r = await must(ui('submitReleaseWindow', { proposalId: esc, expectedVersion: v, urgency: 'normal' }, 'eli'));
  await must(ui('submitRequiredChecks', { proposalId: esc, expectedVersion: r.version, checks: 'key_rotation' }, 'raj'));
  await must(ui('requestEscalation', { proposalId: esc, reason: 'Needs a decision' }, 'eli'));
  r = await must(ui('resolveEscalation', { proposalId: esc, decision: 'approve', reason: 'Go' }, 'ada'));
  assert.equal(r.state, 'COMMITTED', JSON.stringify(r));
  assert.equal((await repo.getSetting(decidedKey(esc))).subtasks.length, r.plan.tasks.length);
  const eh = await must(ui('getHistory', {}, 'eli', 'REL-12'));
  assert.equal(eh.decisions[0].approvedByPerson, true);
  ok(impl, 'a decision approved by a person keeps its sub-tasks and says it was approved by a person');

  if (counter) {
    directory.forget?.();
    t += HOUR;
    counter.n = 0;
    await must(act('get-history-action', { proposalId: second }, 'eli'));
    const decided = counter.n;
    counter.n = 0;
    await must(act('get-history-action', { proposalId: mine }, 'eli'));
    const openOne = counter.n;
    counter.n = 0;
    await must(act('get-history-action', { issueKey: 'REL-99' }, 'eli'));
    const none = counter.n;
    assert.ok(decided <= 24 && openOne <= 24 && none <= 10, `SQL statements per getHistory: decided ${decided}, open ${openOne}, none ${none}`);
    console.log(`INFO getHistory SQL statements: decided proposal ${decided}, open proposal ${openOne} (both with ${HISTORY_LIMIT} earlier decisions), issue with none ${none}`);
    ok(impl, 'the cost of one reading stays bounded');
  }
}

await run('memory', () => new MemoryRepo());
const counter = { n: 0 };
await run('sqlite', () => {
  const client = sqliteClient();
  return new ForgeSqlRepo({ ...client, query: (...a) => { counter.n += 1; return client.query(...a); }, exec: (...a) => { counter.n += 1; return client.exec(...a); } });
}, counter);
console.log(`PASS outcomes.test.js (${n} groups)`);
