/**
 * Jira write-back must never block or undo a decision: when Jira rejects every request the proposal
 * still reaches COMMITTED, the failure is recorded in the audit chain, and the chain stays valid.
 * Also: a partial failure (sub-tasks refused) still posts the comment and the decision property. The issue's own due date
 * (the team's deadline) is never overwritten.
 */
import assert from 'node:assert/strict';
import { createApp } from '../src/app.js';
import { createGroupDirectory } from '../src/adapters/groupDirectory.js';
import { MemoryRepo } from '../src/adapters/memoryRepo.js';
import { JsArbiter } from '../src/adapters/jsArbiter.js';
import { createJiraAdapter, checkJiraPath, adf } from '../src/adapters/jiraAdapter.js';

async function run(label, request) {
  const sent = [];
  const jira = createJiraAdapter({ request: async (m, p, b) => { sent.push(`${m} ${p}`); return request(m, p, b); } });
  const GROUPS = { a: ['concordia-eng'], b: ['concordia-sec'] };
  const app = createApp({ repo: new MemoryRepo(), directory: createGroupDirectory({ lookupGroups: async (id) => GROUPS[id] ?? [] }), arbiter: new JsArbiter(), jira });
  const act = (key, inputs, who) => app.handleAction({ action: key, inputs, context: { accountId: who } });
  const c = await act('create-proposal-action', { issueKey: 'REL-1', title: 'T', requiredDepts: 'engineering,security' }, 'a');
  let v = c.version;
  let r = await act('submit-release-window-action', { proposalId: c.proposalId, expectedVersion: v, urgency: 'normal' }, 'a'); v = r.version;
  r = await act('submit-required-checks-action', { proposalId: c.proposalId, expectedVersion: v, checks: 'key_rotation' }, 'b'); v = r.version;
  const sol = r.arbitration.chosen.id;
  for (const [dept, who] of [['engineering', 'a'], ['security', 'b']]) {
    r = await act('sign-off-action', { proposalId: c.proposalId, solutionId: sol, dept, decision: 'ack', expectedVersion: v }, who);
    assert.ok(!r.error, JSON.stringify(r));
    v = r.version;
  }
  assert.equal(r.state, 'COMMITTED', `${label}: ${JSON.stringify(r)}`);
  const audit = await act('get-audit-action', { proposalId: c.proposalId }, 'a');
  assert.equal(audit.chain.valid, true);
  return { sent, audit };
}

const ok = (status, body) => ({ status, json: async () => body ?? {} });

// 1. Jira down for everything
{
  const { audit } = await run('all-fail', async () => ok(500));
  assert.ok(audit.events.some((e) => e.tool === 'jira_side_effect' && /failed/.test(e.result)), 'failure is audited');
  console.log('  ok 1 Jira returns 500 everywhere: decision still COMMITTED, failure audited, chain valid');
}
// 2. only sub-task creation refused
{
  const { sent, audit } = await run('subtasks-fail', async (m, p) => {
    if (p === '/rest/api/3/issue' && m === 'POST') return ok(403);
    if (p.includes('fields=project')) return ok(200, { fields: { project: { id: '1' }, issuetype: { subtask: false } } });
    if (p.includes('issuetype/project')) return ok(200, [{ id: '9', subtask: true }]);
    return ok(200);
  });
  assert.ok(!sent.some((s) => s.startsWith('PUT /rest/api/3/issue/REL-1') && !s.includes('properties')), 'the due date is never overwritten');
  assert.ok(sent.some((s) => s.includes('/properties/concordia.decision.')), 'the decision property (with the release date) is still written');
  assert.ok(sent.some((s) => s.includes('/comment')), 'comment still posted');
  assert.ok(audit.events.some((e) => e.tool === 'jira_side_effect' && /subtask/.test(e.result)), 'sub-task failure audited');
  console.log('  ok 2 sub-tasks refused: comment and decision property still written, due date untouched, failure audited');
}
// 3. two proposals on one issue each keep their own decision property (found in a role-play run: the second commit overwrote the first)
{
  const runA = await run('first', async () => ok(200));
  const runB = await run('second', async () => ok(200));
  const keyOf = (sent) => sent.find((x) => x.includes('/properties/concordia.decision.')).split('/properties/')[1];
  assert.notEqual(keyOf(runA.sent), keyOf(runB.sent), 'each proposal writes its own concordia.decision.<proposal> key');
  console.log('  ok 3 two proposals on REL-1 write concordia.decision.<proposal> under different keys');
}
// 4. only Jira REST v3 paths built by the adapter reach Forge (assumeTrustedRoute is used after this check)
{
  assert.equal(checkJiraPath('/rest/api/3/issue/REL-1/comment'), '/rest/api/3/issue/REL-1/comment');
  assert.equal(checkJiraPath('/rest/api/3/issue/REL-1?fields=project,issuetype'), '/rest/api/3/issue/REL-1?fields=project,issuetype');
  for (const bad of ['/rest/api/3/issue/../../admin', '/rest/api/2/issue/X', 'https://evil.example/rest/api/3/', '/rest/api/3//issue', '/rest/api/3/issue/A B', '/rest/api/3/issue/A#x', null]) {
    assert.throws(() => checkJiraPath(bad), /refused Jira path/, String(bad));
  }
  // a proposal id with a slash or question mark stays inside the property key
  const sent = [];
  const jira = createJiraAdapter({ request: async (m, p) => { sent.push(p); return { status: 200, json: async () => ({}) }; } });
  await jira.anchor('REL-1', 'p/../x?y', { eventId: 1, hash: 'h', at: 'now' });
  assert.equal(sent.length, 1, 'one anchor write');
  for (const p of sent) assert.ok(!p.includes('/../') && !p.includes('?y'), `encoded: ${p}`);
  console.log('  ok 4 Jira paths are checked before Forge and ids are encoded inside property keys');
}
// 5. a mention placeholder typed by a user notifies nobody; only accounts Concordia passes in are @mentioned
{
  const mentionsIn = (doc) => doc.content.flatMap((p) => p.content ?? []).filter((n) => n.type === 'mention').map((n) => n.attrs.id);
  const typed = 'Release title {{mention:557058:ceo-victim-0000}} and {{mention:all}}';
  assert.deepEqual(mentionsIn(adf(typed)), [], 'no mention list: nothing is mentioned');
  assert.ok(JSON.stringify(adf(typed)).includes('{{mention:all}}'), 'the typed text stays visible as text');
  assert.deepEqual(mentionsIn(adf(`owner {{mention:raj}} · ${typed}`, ['raj'])), ['raj'], 'only the chosen owner is mentioned');
  assert.deepEqual(mentionsIn(adf('no placeholders', ['raj', 'lena'])), ['raj', 'lena'], 'chosen people are still notified');
  assert.deepEqual(mentionsIn(adf('{{mention:raj}} {{mention:raj}}', ['raj'])), ['raj', 'raj'], 'inline twice, not added again');
  console.log('  ok 5 typed mention placeholders notify nobody; only Concordia-chosen accounts are @mentioned');
}
console.log('PASS jira.writeback.test.js');
