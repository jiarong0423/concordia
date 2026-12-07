/**
 * Review 2026-11-04: Concordia reads and writes Jira as the app, so the person's own Jira permissions must
 * gate every issue they reach through it. A member must not read, open a proposal on, or see releases of an issue
 * their Jira permissions hide.
 */
import assert from 'node:assert/strict';
import { createApp } from '../src/app.js';
import { createGroupDirectory } from '../src/adapters/groupDirectory.js';
import { MemoryRepo } from '../src/adapters/memoryRepo.js';
import { JsArbiter } from '../src/adapters/jsArbiter.js';
import { createJiraIssueAccess } from '../src/adapters/issueAccess.js';

let n = 0;
const ok = (m) => console.log(`  ok ${++n} ${m}`);
const G = { eng: ['concordia-eng'], sec: ['concordia-sec'], legal: ['concordia-legal'] };
// eng can see OPEN-1 but not SECRET-1; sec sees both; nobody may comment on READONLY-1
const RULES = { 'eng|SECRET-1': { browse: false, comment: false }, 'eng|READONLY-1': { browse: true, comment: false } };
const issueAccess = { check: async (who, key) => RULES[`${who}|${key}`] ?? { browse: true, comment: true } };
const context = { forIssue: async (k) => ({ source: 'jira', nodes: [{ id: 'n0', label: `summary of ${k}` }], edges: [], suggestedDepts: [] }) };
const app = createApp({ repo: new MemoryRepo(), directory: createGroupDirectory({ lookupGroups: async (id) => G[id] ?? [], lookupMembers: async () => [] }), arbiter: new JsArbiter(), context, issueAccess });
const act = (k, i, w) => app.handleAction({ action: k, inputs: i, context: { accountId: w } });
const ui = (call, payload, as, issue) => app.handleUiResolver({ call: { functionKey: call, payload }, context: { accountId: as, extension: { issue: { key: issue } } } });

let r = await act('create-proposal-action', { issueKey: 'SECRET-1', title: 'Leak', requiredDepts: 'engineering,security' }, 'eng');
assert.equal(r.error?.code, 'E_NO_ISSUE_ACCESS', JSON.stringify(r));
r = await act('create-proposal-action', { issueKey: 'READONLY-1', title: 'No comment rights', requiredDepts: 'engineering,security' }, 'eng');
assert.equal(r.error?.code, 'E_NO_ISSUE_ACCESS');
ok('a proposal cannot be opened on an issue the person cannot see, or cannot comment on');

const hidden = await act('create-proposal-action', { issueKey: 'SECRET-1', title: 'Security only', requiredDepts: 'engineering,security' }, 'sec');
assert.ok(hidden.proposalId, JSON.stringify(hidden));
r = await act('get-status-action', { proposalId: hidden.proposalId }, 'eng');
assert.equal(r.error?.code, 'E_NO_ISSUE_ACCESS', 'engineering is on the proposal but cannot see the issue in Jira');
r = await act('get-progress-action', { issueKey: 'SECRET-1' }, 'eng');
assert.equal(r.error?.code, 'E_NO_ISSUE_ACCESS');
r = await act('submit-release-window-action', { proposalId: hidden.proposalId, expectedVersion: hidden.version, urgency: 'normal' }, 'eng');
assert.equal(r.error?.code, 'E_NO_ISSUE_ACCESS', 'and cannot act on it either');
ok('a department on the proposal still cannot read or act on it when Jira hides the issue from that person');

const ctxRead = await ui('getIssueContext', { issueKey: 'SECRET-1' }, 'eng', 'OPEN-1');
assert.equal(ctxRead.issueKey, 'OPEN-1', 'the panel reads the issue it is shown on, never one named in the payload');
ok('the panel cannot be pointed at another issue');

const up = await act('list-upcoming-action', {}, 'eng');
assert.ok(!up.items.some((x) => x.issueKey === 'SECRET-1'), JSON.stringify(up.items));
const upSec = await act('list-upcoming-action', {}, 'sec');
assert.ok(upSec.items.some((x) => x.issueKey === 'SECRET-1'));
ok('upcoming releases leave out issues the person cannot see');

// the production adapter reads Jira's answer correctly, caches it, and fails closed
let calls = 0;
const fake = (status, body) => async () => { calls += 1; return { status, json: async () => body }; };
let acc = createJiraIssueAccess({ request: fake(200, { permissions: { BROWSE_PROJECTS: { havePermission: true }, ADD_COMMENTS: { havePermission: false } } }) });
assert.deepEqual(await acc.check('a', 'X-1'), { browse: true, comment: false, create: false, assign: false });
await acc.check('a', 'X-1');
assert.equal(calls, 1, 'cached');
acc = createJiraIssueAccess({ request: fake(404, {}) });
assert.deepEqual(await acc.check('a', 'X-2'), { browse: false, comment: false, create: false, assign: false });
acc = createJiraIssueAccess({ request: fake(500, {}) });
await assert.rejects(() => acc.check('a', 'X-3'));
const failing = createApp({ repo: new MemoryRepo(), directory: createGroupDirectory({ lookupGroups: async (id) => G[id] ?? [], lookupMembers: async () => [] }), arbiter: new JsArbiter(), issueAccess: { check: async () => { throw new Error('Jira down'); } } });
r = await failing.handleAction({ action: 'create-proposal-action', inputs: { issueKey: 'OPEN-1', title: 'T', requiredDepts: 'engineering,security' }, context: { accountId: 'eng' } });
assert.equal(r.error?.code, 'E_NO_ISSUE_ACCESS', 'when Jira cannot confirm, the call is refused');
ok('the Jira check reads permissions correctly, caches them for a minute, and fails closed');
console.log('PASS issue.access.test.js');
