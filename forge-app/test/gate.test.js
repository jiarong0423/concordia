/**
 * G39: the Jira workflow validators ask Concordia whether an issue may move on (for example to Done), and a proposal
 * can be withdrawn so that it never holds an issue up forever. The validators answer in Jira's shape
 * ({ result, errorMessage }); when Concordia cannot check, the transition is blocked with a message (fails closed).
 */
import assert from 'node:assert/strict';
import { createApp } from '../src/app.js';
import { createGroupDirectory } from '../src/adapters/groupDirectory.js';
import { MemoryRepo } from '../src/adapters/memoryRepo.js';
import { ForgeSqlRepo } from '../src/adapters/forgeSqlRepo.js';
import { sqliteClient } from './helpers/sqliteClient.js';
import { JsArbiter } from '../src/adapters/jsArbiter.js';

let n = 0;
const ok = (impl, m) => console.log(`  ok ${++n} [${impl}] ${m}`);
const GROUPS = { eli: ['concordia-eng'], raj: ['concordia-sec'], lena: ['concordia-legal'] };

async function run(impl, makeRepo) {
  let t = Date.parse('2026-11-03T08:00:00Z');
  const repo = makeRepo();
  const comments = [];
  const jira = { comment: async (k, x) => { comments.push(x); }, notify: async () => {}, onCommitted: async () => {}, onEscalated: async () => {}, anchor: async () => {} };
  const app = createApp({ repo, directory: createGroupDirectory({ lookupGroups: async (id) => GROUPS[id] ?? [], lookupMembers: async () => [] }), arbiter: new JsArbiter(), jira, clock: () => t });
  const act = (key, inputs, who) => app.handleAction({ action: key, inputs, context: { accountId: who } });
  const uiAs = (who, channel = 'ui') => (call, payload) => app.handleUiResolver({ call, payload, context: { accountId: who } });
  const open = (key) => app.gates.open({ issue: { key } });
  const committed = (key) => app.gates.committed({ issue: { key } });

  // 1. nothing on the issue
  assert.deepEqual(await open('REL-30'), { result: true, errorMessage: '' }, 'an issue with no proposal is never blocked by the "no open decision" validator');
  const none = await committed('REL-30');
  assert.equal(none.result, false);
  assert.match(none.errorMessage, /no committed sign-off decision/);
  ok(impl, 'no proposal: "no open decision" lets it through; "decision committed" asks for one');

  // 2. an open proposal blocks, and says who is missing
  const c = await act('create-proposal-action', { issueKey: 'REL-30', title: 'Hotfix 30', requiredDepts: 'engineering,security,legal' }, 'eli');
  let v = c.version;
  let r = await act('submit-release-window-action', { proposalId: c.proposalId, expectedVersion: v, urgency: 'normal' }, 'eli'); v = r.version;
  const blocked = await open('REL-30');
  assert.equal(blocked.result, false);
  assert.match(blocked.errorMessage, /"Hotfix 30" is collecting conditions \(waiting for Security, Legal\)/);
  assert.ok(blocked.errorMessage.length < 400, 'short enough to read in Jira');
  assert.equal((await committed('REL-30')).result, false);
  r = await act('submit-required-checks-action', { proposalId: c.proposalId, expectedVersion: v, checks: 'key_rotation' }, 'raj'); v = r.version;
  r = await act('submit-review-requirement-action', { proposalId: c.proposalId, expectedVersion: v, minReviewHours: 2 }, 'lena'); v = r.version;
  assert.match((await open('REL-30')).errorMessage, /waiting for sign-off \(waiting for/);
  ok(impl, 'an open proposal blocks both validators with a message naming the proposal, its state and who it waits for');

  // 3. committed: both let it through
  const sol = r.arbitration.chosen.id;
  for (const [dept, who] of [['engineering', 'eli'], ['security', 'raj']]) { r = await act('sign-off-action', { proposalId: c.proposalId, solutionId: sol, dept, decision: 'ack', expectedVersion: v }, who); v = r.version; }
  const draft = await act('draft-signoff-action', { proposalId: c.proposalId, solutionId: sol, expectedVersion: v }, 'lena');
  assert.equal((await open('REL-30')).result, false, 'still open while legal has only drafted');
  const done = await uiAs('lena')('signOff', { proposalId: c.proposalId, solutionId: sol, dept: 'legal', decision: 'ack', expectedVersion: draft.version });
  assert.equal(done.state, 'COMMITTED');
  assert.deepEqual([(await open('REL-30')).result, (await committed('REL-30')).result], [true, true]);
  ok(impl, 'once a person has confirmed legal and the decision is committed, both validators allow the transition');

  // 4. a newer open proposal blocks again, even after an earlier commit
  const c2 = await act('create-proposal-action', { issueKey: 'REL-30', title: 'Follow-up 30', requiredDepts: 'engineering,security' }, 'eli');
  assert.equal((await open('REL-30')).result, false);
  assert.equal((await committed('REL-30')).result, false);
  ok(impl, 'a newer proposal that is still open blocks the issue again');

  // 5. withdrawing: who, how, and what it frees
  const w = uiAs('lena');
  assert.ok((await w('withdrawProposal', { proposalId: c2.proposalId, reason: 'not mine' })).error, 'someone who did not open it cannot withdraw it');
  assert.ok((await act('withdraw-proposal-action', { proposalId: c2.proposalId, reason: 'x' }, 'eli')).error, 'there is no agent/MCP route to withdraw');
  assert.ok((await uiAs('eli')('withdrawProposal', { proposalId: c2.proposalId })).error, 'a reason is required');
  assert.ok((await uiAs('eli')('withdrawProposal', { proposalId: c.proposalId, reason: 'it is done' })).error, 'a committed proposal cannot be withdrawn');
  // an agent channel call must be refused even for the creator
  const viaAgent = await app.handleAction({ action: 'get-status-action', inputs: { proposalId: c2.proposalId }, context: { accountId: 'eli' } });
  assert.ok(!viaAgent.error);
  const w2 = await uiAs('eli')('withdrawProposal', { proposalId: c2.proposalId, reason: 'Opened by mistake' });
  assert.deepEqual([w2.state, w2.withdrawn], ['REJECTED', true], JSON.stringify(w2));
  assert.deepEqual([(await open('REL-30')).result, (await committed('REL-30')).result], [true, true], 'withdrawn: the open validator allows; the earlier commit still counts');
  assert.ok(comments.some((x) => /was withdrawn: Opened by mistake/.test(x)), 'written to the Jira issue');
  const audit = await act('get-audit-action', { proposalId: c2.proposalId }, 'eli');
  assert.ok(audit.events.some((e) => e.tool === 'transition' && /withdrawn: Opened by mistake/.test(e.result)));
  assert.equal(audit.chain.valid, true);
  assert.equal((await repo.listRequests({ proposalId: c2.proposalId, status: 'OPEN' })).length, 0, 'its requests are closed');
  ok(impl, 'withdraw: only its creator or an administrator, only in the panel, reason required, not once committed; it frees the issue, is audited and written to Jira');

  // 6. a rejected proposal alone: "no open" allows, "committed" does not
  const c3 = await act('create-proposal-action', { issueKey: 'REL-31', title: 'Dead end', requiredDepts: 'engineering,security' }, 'eli');
  await uiAs('eli')('withdrawProposal', { proposalId: c3.proposalId, reason: 'Cancelled' });
  assert.deepEqual([(await open('REL-31')).result, (await committed('REL-31')).result], [true, false]);
  ok(impl, 'a withdrawn proposal does not satisfy the "decision committed" validator');

  // 7. a gate that cannot check blocks, with a message (it used to wave the issue through; 2026-11-09)
  const errors = [];
  const origError = console.error;
  console.error = (...a) => errors.push(a.join(' '));
  try {
    const blocked = (r) => r.result === false && /could not check/.test(r.errorMessage);
    assert.ok(blocked(await app.gates.open({})), 'no issue key: blocked');
    assert.ok(blocked(await app.gates.committed({ issue: { key: 'not a key' } })), 'bad issue key: blocked');
    repo.listProposalsByIssue = async () => { throw new Error('database unavailable'); };
    assert.ok(blocked(await app.gates.committed({ issue: { key: 'REL-30' } })), 'database down: blocked');
  } finally {
    console.error = origError;
  }
  assert.equal(errors.filter((e) => /^ERROR decision gate/.test(e)).length, 3, 'each fault is logged as an ERROR');
  ok(impl, 'a bad event or a storage fault blocks the transition with a message and is logged as ERROR (a compliance gate fails closed)');
}

await run('memory', () => new MemoryRepo());
await run('sql', () => new ForgeSqlRepo(sqliteClient()));
console.log('PASS gate.test.js');
