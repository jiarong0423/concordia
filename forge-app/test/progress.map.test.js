/**
 * The decision map (get-progress-action): blocks of one decision, each department's standing, and what the caller still owes.
 */
import assert from 'node:assert/strict';
import { createApp } from '../src/app.js';
import { createGroupDirectory } from '../src/adapters/groupDirectory.js';
import { MemoryRepo } from '../src/adapters/memoryRepo.js';
import { JsArbiter } from '../src/adapters/jsArbiter.js';

let n = 0;
const ok = (m) => console.log(`  ok ${++n} ${m}`);
const G = { eng: ['concordia-eng'], sec: ['concordia-sec'], legal: ['concordia-legal'], nobody: [] };
const app = createApp({ repo: new MemoryRepo(), directory: createGroupDirectory({ lookupGroups: async (id) => G[id] ?? [], lookupMembers: async () => [] }), arbiter: new JsArbiter(), clock: () => Date.parse('2026-11-02T09:00:00Z') });
const act = (k, i, w) => app.handleAction({ action: k, inputs: i, context: { accountId: w } });
const block = (m, key) => m.blocks.find((b) => b.key === key);

const c = await act('create-proposal-action', { issueKey: 'REL-9', title: 'Map test', requiredDepts: 'engineering,security,legal' }, 'eng');
let r = await act('get-progress-action', { proposalId: c.proposalId }, 'eng');
let m = r.proposals[0];
assert.equal(block(m, 'conditions').status, 'todo');
assert.deepEqual(m.personal.departments, ['engineering']);
assert.ok(m.personal.nextActions.some((a) => a.dept === 'engineering' && a.tool === 'submit-release-window-action'), 'tells engineering which tool to use');
assert.equal(block(m, 'audit').status, 'done');
ok('a new proposal: conditions to do, engineering is told which tool to use next, audit record intact');

let v = c.version;
const step = async (key, extra, who) => { const x = await act(key, { proposalId: c.proposalId, expectedVersion: v, ...extra }, who); assert.ok(!x.error, JSON.stringify(x)); v = x.version; return x; };
await step('submit-release-window-action', { urgency: 'normal' }, 'eng');
await step('submit-required-checks-action', { checks: 'key_rotation' }, 'sec');
const last = await step('submit-review-requirement-action', { minReviewHours: 4, preferredReviewHours: 24, gdprImpact: true, dpia: false }, 'legal');
const sol = last.arbitration.chosen.id;
m = (await act('get-progress-action', { proposalId: c.proposalId }, 'sec')).proposals[0];
assert.equal(block(m, 'conditions').status, 'done');
assert.equal(block(m, 'plan').status, 'done');
assert.equal(block(m, 'signoff').done, 0);
assert.equal(m.team.find((t) => t.dept === 'security').signoff, 'todo');
assert.ok(m.personal.nextActions.some((a) => a.dept === 'security' && a.tool === 'sign-off-action'));
ok('after the plan: conditions and plan done, sign-off still to do, security is told to use sign-off-action');

await step('sign-off-action', { solutionId: sol, dept: 'engineering', decision: 'ack' }, 'eng');
await step('sign-off-action', { solutionId: sol, dept: 'security', decision: 'ack' }, 'sec');
m = (await act('get-progress-action', { proposalId: c.proposalId }, 'legal')).proposals[0];
assert.equal(block(m, 'signoff').done, 2);
assert.equal(block(m, 'signoff').status, 'partial');
assert.ok(m.personal.nextActions.some((a) => a.dept === 'legal' && /person/.test(a.why)), 'legal needs a person to confirm in the panel');
ok('two of three signed: partial; legal is told a person must confirm');

const outsider = await act('get-progress-action', { proposalId: c.proposalId }, 'nobody');
assert.ok(outsider.error || outsider.ok === false, 'a person with no role on the proposal cannot read its map');
ok('a person who is not on the proposal is refused');

const byIssue = await act('get-progress-action', { issueKey: 'REL-9' }, 'eng');
assert.equal(byIssue.proposals.length, 1);
assert.equal(byIssue.viewer.departments[0], 'engineering');
ok('by issue: lists only the proposals this person may see');
console.log('PASS progress.map.test.js');
