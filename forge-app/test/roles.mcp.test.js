/**
 * Role-based MCP flow: six people, each a different department, drive one proposal only through
 * the MCP/action entry points (same handlers rovo:mcp dispatches to). Verifies the loop
 * propose -> collect -> arbitrate -> handshake -> commit, and records what each role and Jira
 * actually receive AFTER arbitration (the "assign downstream" question).
 * Facts about missing behaviour are asserted as current behaviour so a future change shows up here.
 */
import assert from 'node:assert/strict';
import { createApp } from '../src/app.js';
import { createGroupDirectory } from '../src/adapters/groupDirectory.js';
import { MemoryRepo } from '../src/adapters/memoryRepo.js';
import { JsArbiter } from '../src/adapters/jsArbiter.js';
import { createJiraAdapter } from '../src/adapters/jiraAdapter.js';

const GROUPS = {
  dana: ['concordia-product'], eli: ['concordia-eng'], raj: ['concordia-sec'],
  lena: ['concordia-legal'], sam: ['concordia-support'], quinn: ['concordia-qa'],
};
// The REAL Jira adapter against a fake Jira REST: records every request the app would send.
const jiraReq = [];
const fakeRequest = async (method, path, body) => {
  jiraReq.push({ method, path, body });
  const json = async () => (path.includes('fields=project') ? { fields: { project: { id: '10000' }, issuetype: { subtask: false } } } : [{ id: '10002', subtask: true }, { id: '10001', subtask: false }]);
  return { status: 200, json };
};
const jira = createJiraAdapter({ request: fakeRequest });
const app = createApp({ repo: new MemoryRepo(), directory: createGroupDirectory({ lookupGroups: async (id) => GROUPS[id] ?? [] }), arbiter: new JsArbiter(), jira });
const act = (key, inputs, who) => app.handleAction({ action: key, inputs, context: { accountId: who, agentId: 'mcp-client' } });
let n = 0;
const ok = (name) => console.log(`  ok ${++n} ${name}`);
const noErr = (r, label) => assert.ok(!r?.error, `${label}: ${JSON.stringify(r)}`);

// 1. each role asks who it is (MCP discovery)
for (const [who, dept] of [['dana', 'product'], ['eli', 'engineering'], ['raj', 'security'], ['lena', 'legal'], ['sam', 'support'], ['quinn', 'qa']]) {
  const me = await act('who-am-i-action', {}, who);
  assert.deepEqual(me.departments, [dept], `${who}: ${JSON.stringify(me)}`);
}
ok('who-am-i maps six people to six departments');

// 2. release manager opens the proposal
const c = await act('create-proposal-action', { issueKey: 'REL-9', title: 'Hotfix: payment retry bug', requiredDepts: 'product,engineering,security,legal,support,qa' }, 'dana');
noErr(c, 'create');
let v = c.version;
ok('release manager opens a six-department proposal');

// 3. what does each role see in its inbox? (the only "assignment" mechanism)
const inbox = {};
for (const [who, dept] of [['eli', 'engineering'], ['raj', 'security'], ['lena', 'legal'], ['sam', 'support'], ['quinn', 'qa'], ['dana', 'product']]) {
  inbox[who] = (await act('list-pending-action', { dept }, who)).items;
  assert.ok(inbox[who].some((i) => i.action === 'SUBMIT_CONSTRAINTS' && i.proposalId === c.proposalId), `${who} inbox: ${JSON.stringify(inbox[who])}`);
}
ok('every department gets an OPEN submit_constraints request in its inbox (pull only, no push)');

// 4. departments submit typed conditions as themselves
const steps = [
  ['submit-release-window-action', { urgency: 'normal' }, 'dana'],
  ['submit-release-window-action', { urgency: 'hotfix' }, 'eli'],
  ['submit-required-checks-action', { checks: 'key_rotation' }, 'raj'],
  ['submit-review-requirement-action', { minReviewHours: 4, preferredReviewHours: 24, gdprImpact: true }, 'lena'],
  ['submit-release-window-action', { urgency: 'low' }, 'sam'],
  ['submit-required-checks-action', { checks: 'pen_test' }, 'quinn'],
];
let last;
for (const [key, extra, who] of steps) {
  last = await act(key, { proposalId: c.proposalId, expectedVersion: v, ...extra }, who);
  noErr(last, `${key} by ${who}`);
  v = last.version;
}
assert.deepEqual(last.pendingDepts, []);
assert.ok(last.arbitration?.chosen?.id, 'arbiter produced a plan');
ok('six roles submit their own constraint types; the last submission triggers arbitration');
const sol = last.arbitration.chosen.id;

// 5. the arbiter's output: does it contain per-role tasks, owners or dates?
const plan = last.arbitration.chosen;
console.log('  plan keys:', Object.keys(plan).join(','));

// 6. cross-role abuse: security cannot sign for legal; agents cannot confirm legal
const wrong = await act('sign-off-action', { proposalId: c.proposalId, solutionId: sol, dept: 'legal', decision: 'ack', expectedVersion: v }, 'raj');
assert.ok(wrong.error, 'security must not sign for legal');
const agentLegal = await act('sign-off-action', { proposalId: c.proposalId, solutionId: sol, dept: 'legal', decision: 'ack', expectedVersion: v }, 'lena');
assert.ok(agentLegal.error || agentLegal.drafted !== false, 'legal ack through the agent path is draft-only or refused');
ok('role boundaries hold: wrong department refused; legal via agent path is not a final sign-off');

// 7. handshake: five direct acks, legal drafts, a person confirms
v = (await act('get-status-action', { proposalId: c.proposalId }, 'dana')).version;
for (const [dept, who] of [['product', 'dana'], ['engineering', 'eli'], ['security', 'raj'], ['support', 'sam'], ['qa', 'quinn']]) {
  const r = await act('sign-off-action', { proposalId: c.proposalId, solutionId: sol, dept, decision: 'ack', expectedVersion: v }, who);
  noErr(r, `ack ${dept}`);
  v = r.version;
}
const draft = await act('draft-signoff-action', { proposalId: c.proposalId, solutionId: sol, expectedVersion: v }, 'lena');
assert.equal(draft.drafted, true);
const mid = await act('get-status-action', { proposalId: c.proposalId }, 'dana');
assert.notEqual(mid.state, 'COMMITTED', 'must not commit before the human confirms legal');
ok('five departments ack; legal only drafted; proposal not committed until a person confirms');

const done = await app.handleUiResolver({ call: 'signOff', payload: { proposalId: c.proposalId, solutionId: sol, dept: 'legal', decision: 'ack', expectedVersion: draft.version }, context: { accountId: 'lena' } });
assert.equal(done.state, 'COMMITTED', JSON.stringify(done));
ok('legal person confirms in the panel path -> COMMITTED');

// 8. AFTER arbitration: tasks per department, owners from the handshake, written to Jira
const tasks = done.plan.tasks;
assert.ok(Array.isArray(tasks) && tasks.length >= 6, `tasks: ${JSON.stringify(tasks)}`);
for (const d of ['product', 'engineering', 'security', 'legal', 'support', 'qa']) {
  assert.ok(tasks.some((t) => t.dept === d), `${d} has at least one task`);
}
const owners = { product: 'dana', engineering: 'eli', security: 'raj', legal: 'lena', support: 'sam', qa: 'quinn' };
for (const t of tasks) {
  assert.equal(t.ownerAccountId, owners[t.dept], `${t.id} owner is the person who approved for ${t.dept}`);
  assert.equal(t.status, 'OPEN');
  assert.ok(Date.parse(t.dueAt) <= plan.release_at * 60000 + 1, 'no task is due after the release');
}
assert.ok(tasks.some((t) => t.dept === 'security' && t.kind === 'check' && t.id.endsWith(':key_rotation') && t.title.includes('Key rotation')), 'security owns key_rotation');
assert.ok(tasks.some((t) => t.dept === 'qa' && t.kind === 'check' && t.id.endsWith(':pen_test') && t.title.includes('Penetration test')), 'qa owns pen_test');
assert.ok(tasks.some((t) => t.dept === 'legal' && t.kind === 'review'), 'legal owns the review');
assert.deepEqual(new Set(tasks.map((t) => t.id)).size, tasks.length, 'task ids are unique');
ok('post-commit: every department gets task(s) due before the release, owned by who approved');

const kinds = jiraReq.map((r) => `${r.method} ${r.path.replace(/\/rest\/api\/3\//, '').split('?')[0]}`);
console.log('  Jira requests:', kinds.join(' | '));
const posts = jiraReq.filter((r) => r.method === 'POST' && r.path === '/rest/api/3/issue');
assert.equal(posts.length, tasks.length, 'one sub-task per task');
assert.ok(posts.every((r) => r.body.fields.parent.key === 'REL-9' && r.body.fields.issuetype.id === '10002'), 'sub-tasks use the sub-task issue type');
assert.ok(posts.some((r) => r.body.fields.assignee?.accountId === 'raj'), 'assigned to the owner');
assert.ok(!jiraReq.some((r) => r.method === 'PUT' && r.path === '/rest/api/3/issue/REL-9' && r.body?.fields?.duedate), 'the issue\'s own due date (the deadline) is never overwritten');
assert.ok(jiraReq.some((r) => /\/properties\/concordia\.decision\.[^/]+$/.test(r.path)), 'decision stored as issue property');
const finalComment = jiraReq.filter((r) => r.path.endsWith('/comment')).at(-1);
assert.match(JSON.stringify(finalComment.body), /Follow-up tasks/);
const commentNodes = finalComment.body.body.content.flatMap((x) => x.content ?? []);
const mentioned = [...new Set(commentNodes.filter((n) => n.type === 'mention').map((n) => n.attrs.id))].sort();
assert.ok(!commentNodes.some((n) => n.type === 'text' && /owner (dana|eli|lena|quinn|raj|sam)\b/.test(n.text)), 'owners are @mentions, not raw account ids');
assert.deepEqual(mentioned, ['dana', 'eli', 'lena', 'quinn', 'raj', 'sam'], 'every task owner is @mentioned in the decision comment');
ok('Jira write-back: decision comment, due date, issue property and one assigned sub-task per task');

// 9a. a second open of the same board still shows no leftover SUBMIT/SIGN_OFF items
for (const [who, dept] of [['eli', 'engineering'], ['lena', 'legal']]) {
  const left = (await act('list-pending-action', { dept }, who)).items.filter((i) => i.proposalId === c.proposalId);
  assert.equal(left.length, 0, `${who} has no stale request`);
}
ok('no stale requests remain after commit');

// 10. audit is complete and the chain is intact
const audit = await act('get-audit-action', { proposalId: c.proposalId }, 'dana');
assert.equal(audit.chain.valid, true);
ok('audit chain intact after the whole multi-role run');
console.log('PASS roles.mcp.test.js');
