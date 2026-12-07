/**
 * Committing creates Jira sub-tasks and assigns them AS THE APP. That must only happen on behalf of a person who could
 * create (and assign) issues themselves (found in review, 2026-11-09). Otherwise the decision is still recorded and commented.
 */
import assert from 'node:assert/strict';
import { createJiraAdapter } from '../src/adapters/jiraAdapter.js';
import { createJiraIssueAccess } from '../src/adapters/issueAccess.js';

const plan = {
  proposal_id: 'p1', solution_id: 's1', release_at: Date.UTC(2026, 10, 9, 21) / 60000,
  approvals: { engineering: 'eli', legal: 'lena' },
  tasks: [
    { id: 'p1:engineering:release', dept: 'engineering', title: 'Ship the release', ownerAccountId: 'eli', dueAt: '2026-11-09T21:00:00.000Z' },
    { id: 'p1:legal:review', dept: 'legal', title: 'Finish the 24h review', ownerAccountId: 'lena', dueAt: '2026-11-09T21:00:00.000Z' },
  ],
};
function jira() {
  const sent = [];
  const request = async (method, path, body) => {
    sent.push({ method, path, body });
    if (path.includes('fields=project,issuetype')) return { status: 200, json: async () => ({ fields: { project: { id: '10' } } }) };
    if (path.includes('/issuetype/project')) return { status: 200, json: async () => ([{ id: '5', subtask: true }]) };
    return { status: 201, json: async () => ({}) };
  };
  return { adapter: createJiraAdapter({ request }), sent };
}
const subtasks = (sent) => sent.filter((r) => r.method === 'POST' && r.path === '/rest/api/3/issue');
const commentText = (sent) => JSON.stringify(sent.filter((r) => r.path.endsWith('/comment')).at(-1)?.body ?? {});

// 1. default (tests / preview): sub-tasks created and assigned, as before
{
  const { adapter, sent } = jira();
  await adapter.onCommitted('REL-1', structuredClone(plan), 'why');
  assert.equal(subtasks(sent).length, 2);
  assert.ok(subtasks(sent).every((r) => r.body.fields.assignee), 'assigned');
  console.log('  ok 1 with rights: sub-tasks created and assigned');
}
// 2. person may create but not assign: sub-tasks unassigned
{
  const { adapter, sent } = jira();
  await adapter.onCommitted('REL-1', structuredClone(plan), 'why', { subtasks: true, assign: false });
  assert.equal(subtasks(sent).length, 2);
  assert.ok(subtasks(sent).every((r) => !r.body.fields.assignee), 'not assigned');
  console.log('  ok 2 create without assign: unassigned sub-tasks');
}
// 3. person may not create issues (or nobody completed it): no sub-tasks, the comment says why
{
  const { adapter, sent } = jira();
  await adapter.onCommitted('REL-1', structuredClone(plan), 'why', { subtasks: false, assign: false, why: 'the person who completed the decision cannot create issues in this project' });
  assert.equal(subtasks(sent).length, 0, 'no issues created as the app');
  assert.ok(!sent.some((r) => r.path.includes('/issuetype/project')), 'no sub-task lookup');
  assert.match(commentText(sent), /Sub-tasks were not created: the person who completed the decision cannot create issues/);
  assert.ok(sent.some((r) => r.method === 'PUT' && r.path.includes('/properties/concordia.decision.')), 'decision still stored');
  console.log('  ok 3 without create rights: decision recorded and commented, no sub-tasks');
}
// 4. the permission check asks Jira for CREATE_ISSUES and ASSIGN_ISSUES as the person
{
  let asked = '';
  const access = createJiraIssueAccess({ request: async (issueKey) => { asked = issueKey; return { status: 200, json: async () => ({ permissions: { BROWSE_PROJECTS: { havePermission: true }, ADD_COMMENTS: { havePermission: true }, CREATE_ISSUES: { havePermission: false }, ASSIGN_ISSUES: { havePermission: true } } }) }; } });
  const can = await access.check('ann', 'REL-1');
  assert.deepEqual(can, { browse: true, comment: true, create: false, assign: true });
  assert.equal(asked, 'REL-1');
  const missing = createJiraIssueAccess({ request: async () => ({ status: 404 }) });
  assert.deepEqual(await missing.check('ann', 'X-1'), { browse: false, comment: false, create: false, assign: false });
  console.log('  ok 4 permission check reads create and assign rights; a hidden issue grants nothing');
}
console.log('PASS writeback.rights.test.js');
