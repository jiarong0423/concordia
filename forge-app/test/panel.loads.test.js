/**
 * How often the panel reads the whole board (11-04 on development: 3-5 full loads per panel when an issue opened, because
 * Jira re-creates the panel's frame while it lays out the issue, and a visible-again tab always reloaded).
 *   - a load needs no second "version" call: the board carries its own version;
 *   - coming back to the tab asks "anything new?" instead of reloading;
 *   - a panel re-created moments later shows the board this tab just read and only asks "anything new?";
 *   - a withdrawn proposal says so (it used to say "no plan satisfies every hard constraint").
 */
import assert from 'node:assert/strict';
import { buildPreview } from '../scripts/preview-server.mjs';
import { mountLive } from './helpers/fakeDom.js';

let n = 0;
const ok = (m) => console.log(`  ok ${++n} ${m}`);
const pv = buildPreview({ seed: true });
const seeded = await pv.ready;
const store = new Map();
const sessionStorage = { getItem: (k) => (store.has(k) ? store.get(k) : null), setItem: (k, v) => store.set(k, String(v)) };
const issue = seeded.issueKey ?? 'DEMO-1';
const opts = { user: 'alice', pv, ctxExtra: { sessionStorage, __issue: issue }, startExtra: ', currentIssue: async () => __issue' };
const count = (calls, name) => calls.filter((c) => c.name === name).length;

// 1. first open: one board read, no extra version call
const a = await mountLive(opts);
await a.refresh();
assert.equal(count(a.calls, 'getBoard'), 1, a.calls.map((c) => c.name).join(','));
assert.equal(count(a.calls, 'getBoardVersion'), 0, 'the board carries its version');
ok('opening the panel reads the board once and needs no separate version call');

// 2. the tab becomes visible again: a version question, not a board read
const before = a.calls.length;
await a.fire('visibilitychange');
const after = a.calls.slice(before).map((c) => c.name);
assert.deepEqual(after, ['getBoardVersion'], `visible again: ${after.join(',')}`);
ok('coming back to the tab asks "anything new?" (getBoardVersion) instead of reading the whole board');

// 3. Jira re-creates the panel: the board just read is shown, and only the version is asked
assert.equal([...store.keys()].filter((k) => k.startsWith('concordia:board:')).length, 1, 'the board is kept for this browser tab');
const b = await mountLive(opts);
await b.refresh();
assert.equal(count(b.calls, 'getBoard'), 0, b.calls.map((c) => c.name).join(','));
assert.equal(count(b.calls, 'getBoardVersion'), 1);
assert.match(b.root.textContent, /Payment API hotfix/, 'the remembered board is drawn at once');
ok('a panel re-created moments later draws the board it just had and asks only "anything new?"');
assert.equal(count(b.calls, 'getIssueContext'), 1, `a warm start still reads the issue context (goal line): ${b.calls.map((c) => c.name).join(',')}`);
ok('a warm start from the tab cache still reads the issue context once (the goal line was missing after a deploy, 2026-11-09)');

// 3b. the two reads behind the board are reused too (together 38% of all measured database time, 11-30 to 12-03 logs)
assert.ok(count(a.calls, 'getBlockers') >= 1, `the first open reads who owes: ${a.calls.map((c) => c.name).join(',')}`);
assert.equal(count(b.calls, 'getBlockers'), 0, b.calls.map((c) => c.name).join(','));
assert.equal(count(b.calls, 'getHistory'), 0, b.calls.map((c) => c.name).join(','));
ok('a panel re-created moments later does not read who owes or the history again');

// 4. something changed meanwhile: the re-created panel does read the board
await pv.app.service.withdrawProposal({ accountId: 'alice', via: 'seed', channel: 'ui' }, { proposalId: seeded.proposalId, reason: 'no longer needed' });
const c = await mountLive(opts);
await c.refresh();
assert.equal(count(c.calls, 'getBoard'), 1, 'a change since then: the board is read');
assert.match(c.root.textContent, /Withdrawn: no longer needed/);
assert.doesNotMatch(c.toast() ?? '', /\d+ updates/, `a warm start announces only what is new: ${c.toast()}`);
assert.doesNotMatch(c.root.textContent, /no plan satisfies every hard constraint/);
ok('after a change the board is read again, and a withdrawn proposal says "Withdrawn: <reason>"');

// 5. when a proposal deadline passes, the panel triggers a direct board read that settles it at once
const p2 = await pv.app.service.createProposal({ accountId: 'alice', via: 'seed', channel: 'ui' }, { issueKey: issue, title: 'Expiring hotfix', summary: 'test', requiredDepts: 'engineering,security' });
const d = await mountLive(opts);
await d.refresh();
assert.match(d.root.textContent, /Expiring hotfix/);
assert.match(d.root.textContent, /Collecting requirements/);
// Simulate countdown reaching 0 by setting collectDueAt to the past
const curP2 = await pv.repo.getProposal(p2.proposalId);
await pv.repo.updateProposal(p2.proposalId, curP2.version, { collectDueAt: Date.now() - 10000 });
// Refresh panel to load new deadline
await d.refresh();
const beforeOverdue = d.calls.length;
await d.fire('visibilitychange');
const afterOverdue = d.calls.slice(beforeOverdue).map((call) => call.name);
assert.ok(afterOverdue.includes('getBoard'), `overdue triggered board load: ${afterOverdue.join(',')}`);
assert.match(d.root.textContent, /Needs a person/);
ok('an overdue deadline triggers immediate board read and settles the proposal at once without the scheduled sweeper');

console.log('PASS panel.loads.test.js');
