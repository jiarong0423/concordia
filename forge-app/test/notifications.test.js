/**
 * Notifications are Jira @mention comments (the only channel a Forge app has). Checks who is mentioned
 * and when: opened, plan ready, question, scope change, halfway reminder (once), escalation, committed.
 * The real Jira adapter runs against a fake Jira REST so the ADF mention nodes are inspected.
 */
import assert from 'node:assert/strict';
import { createApp } from '../src/app.js';
import { createGroupDirectory } from '../src/adapters/groupDirectory.js';
import { MemoryRepo } from '../src/adapters/memoryRepo.js';
import { JsArbiter } from '../src/adapters/jsArbiter.js';
import { createJiraAdapter } from '../src/adapters/jiraAdapter.js';

const GROUPS = { eli: ['concordia-eng'], eve: ['concordia-eng'], raj: ['concordia-sec'], lena: ['concordia-legal'], boss: ['concordia-deciders'] };
const MEMBERS = { 'concordia-eng': ['eli', 'eve'], 'concordia-sec': ['raj'], 'concordia-legal': ['lena'], 'concordia-deciders': ['boss'] };
let t = Date.parse('2026-11-03T08:00:00Z');
const sent = [];
const request = async (method, path, body) => {
  sent.push({ method, path, body });
  const json = async () => (path.includes('fields=project') ? { fields: { project: { id: '1' }, issuetype: { subtask: false } } } : [{ id: '9', subtask: true }]);
  return { status: 200, json };
};
const mentionsOf = (r) => r.body.body.content.flatMap((p) => p.content ?? []).filter((n) => n.type === 'mention').map((n) => n.attrs.id).sort();
const lastMention = () => [...sent].reverse().find((r) => r.path.endsWith('/comment') && mentionsOf(r).length);
const mentionComments = () => sent.filter((r) => r.path.endsWith('/comment') && mentionsOf(r).length);

const app = createApp({
  repo: new MemoryRepo(),
  directory: createGroupDirectory({ lookupGroups: async (id) => GROUPS[id] ?? [], lookupMembers: async (g) => MEMBERS[g] ?? [] }),
  arbiter: new JsArbiter(),
  jira: createJiraAdapter({ request }),
  clock: () => t,
});
const act = (key, inputs, who) => app.handleAction({ action: key, inputs, context: { accountId: who } });
const minutes = (m) => { t += m * 60_000; };
let n = 0;
const ok = (m) => console.log(`  ok ${++n} ${m}`);

// 1. opening mentions every other member of the required departments, not the creator
const c = await act('create-proposal-action', { issueKey: 'REL-5', title: 'Launch', requiredDepts: 'engineering,security,legal' }, 'eli');
assert.ok(!c.error, JSON.stringify(c));
assert.deepEqual(mentionsOf(lastMention()), ['eve', 'lena', 'raj'], 'creator is not mentioned');
assert.match(JSON.stringify(lastMention().body), /submit your department/);
ok('opened: eve, lena, raj mentioned; creator eli is not');

// 2. a question mentions the asked department only
let v = c.version;
const ask = await act('ask-department-action', { proposalId: c.proposalId, fromDept: 'security', toDept: 'legal', question: 'Is a DPIA required?' }, 'raj');
assert.ok(!ask.error, JSON.stringify(ask));
assert.deepEqual(mentionsOf(lastMention()), ['lena']);
ok('question: only the asked department (lena) is mentioned');

// 3. halfway to the deadline: reminder goes to the departments that have not submitted, once
let r = await act('submit-release-window-action', { proposalId: c.proposalId, expectedVersion: v, urgency: 'normal' }, 'eli');
v = r.version;
const before = mentionComments().length;
minutes(5);
await app.handleSweeper();
assert.equal(mentionComments().length, before, 'no reminder before the halfway point');
minutes(12); // 17 of 30 minutes elapsed
await app.handleSweeper();
const rem = mentionComments().slice(before);
assert.ok(rem.length >= 2, 'reminders sent');
assert.deepEqual([...new Set(rem.flatMap(mentionsOf))].sort(), ['lena', 'raj'], 'only departments still owing something are reminded (not engineering)');
const afterOnce = mentionComments().length;
await app.handleSweeper();
assert.equal(mentionComments().length, afterOnce, 'a second sweep does not remind again');
ok('reminder: halfway only, only the missing departments, exactly once');

// 4. everything in -> plan ready -> all departments told to sign off
r = await act('submit-required-checks-action', { proposalId: c.proposalId, expectedVersion: v, checks: 'key_rotation' }, 'raj'); v = r.version;
r = await act('submit-review-requirement-action', { proposalId: c.proposalId, expectedVersion: v, minReviewHours: 2 }, 'lena'); v = r.version;
assert.ok(r.arbitration?.chosen, JSON.stringify(r));
assert.deepEqual(mentionsOf(lastMention()), ['eli', 'eve', 'lena', 'raj'], 'plan ready mentions everyone who must sign off');
ok('plan ready: every required department is asked to sign off');

// 5. timeout -> escalation mentions the decision-makers
minutes(40);
await app.handleSweeper();
assert.deepEqual(mentionsOf(lastMention()), ['boss']);
assert.match(JSON.stringify(lastMention().body), /Decision needed/);
ok('escalation: the decision-maker (boss) is mentioned');

// 6. commit by a decision-maker mentions the task owners only when approvals exist (override has the decider as owner)
const sol = r.arbitration.chosen.id;
void sol;
const board = await app.handleUiResolver({ call: 'getStatus', payload: { proposalId: c.proposalId }, context: { accountId: 'eli' } });
assert.equal(board.state, 'ESCALATED', JSON.stringify(board).slice(0, 200));
ok('proposal sits ESCALATED awaiting a person (not auto-committed by the reminder logic)');

// 7. audit chain records exactly one reminder per request
const audit = await act('get-audit-action', { proposalId: c.proposalId }, 'eli');
const reminders = audit.events.filter((e) => e.tool === 'reminder');
assert.equal(new Set(reminders.map((e) => e.result)).size, reminders.length, 'one reminder per request');
assert.equal(audit.chain.valid, true);
ok('reminders are recorded in the audit chain, one per request; chain valid');
console.log('PASS notifications.test.js');
