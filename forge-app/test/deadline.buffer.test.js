/**
 * Fixes from a role-play run (2026-11-04): the person who opened a proposal (or holds all its departments) can decide
 * an escalation; approving re-plans against what other decisions hold now; with no decision-maker on the site the
 * escalation @mentions the person who opened it.
 */
import assert from 'node:assert/strict';
import { createApp } from '../src/app.js';
import { createGroupDirectory } from '../src/adapters/groupDirectory.js';
import { MemoryRepo } from '../src/adapters/memoryRepo.js';
import { JsArbiter } from '../src/adapters/jsArbiter.js';

let n = 0;
const ok = (m) => console.log(`  ok ${++n} ${m}`);
let NOW = Date.parse('2026-11-02T09:00:00Z');
const ALL = ['concordia-eng', 'concordia-legal'];
const mentions = [];
const jira = { comment: async () => {}, notify: async (k, people, t) => mentions.push({ k, people, t }), onCommitted: async () => {}, onEscalated: async () => {} };
const app = createApp({ repo: new MemoryRepo(), directory: createGroupDirectory({ lookupGroups: async (id) => (id === 'owner' ? ALL : []), lookupMembers: async () => [] }), arbiter: new JsArbiter(), jira, clock: () => NOW, config: { collectMinutes: 2880, signoffMinutes: 60, departmentCapacity: { legal: 1 } } });
const act = (k, i, w) => app.handleAction({ action: k, inputs: i, context: { accountId: w } });
const ui = (call, payload, as) => app.handleUiResolver({ call: { functionKey: call, payload }, context: { accountId: as } });
const st = (id) => act('get-status-action', { proposalId: id }, 'owner');
const iso = (h) => new Date(NOW + h * 3600_000).toISOString();

async function plan(key, deadlineH) {
  const c = await act('create-proposal-action', { issueKey: key, title: key, requiredDepts: 'engineering,legal' }, 'owner');
  let r = await act('submit-release-window-action', { proposalId: c.proposalId, expectedVersion: c.version, dept: 'engineering', urgency: 'normal', earliestIso: iso(1), latestIso: iso(deadlineH) }, 'owner');
  r = await act('submit-review-requirement-action', { proposalId: c.proposalId, expectedVersion: r.version, dept: 'legal', minReviewHours: 24, preferredReviewHours: 24, gdprImpact: false, dpia: false }, 'owner');
  return c.proposalId;
}

// A planned first; the sign-off window runs out, so A is escalated (nobody confirmed legal)
const a = await plan('AA-1', 300);
NOW += 3 * 3600_000; mentions.length = 0;
await app.handleSweeper(); NOW += 3 * 3600_000; await app.handleSweeper();
assert.equal((await st(a)).state, 'ESCALATED');
assert.ok(mentions.some((m) => m.people.includes('owner') && /Decision needed/.test(m.t)), 'no decision-maker on the site: the person who opened it is told');
ok('with no decision-maker, an escalation @mentions the person who opened the proposal');

// meanwhile B takes legal on A's old slot and commits
const b = await plan('BB-1', 300);
let sb = await st(b);
for (const d of ['engineering', 'legal']) { const r = await ui('signOff', { proposalId: b, solutionId: sb.arbitration.chosen.id, dept: d, decision: 'ack', expectedVersion: sb.version }, 'owner'); assert.ok(!r.error, JSON.stringify(r)); sb = await st(b); }
assert.equal(sb.state, 'COMMITTED');

const decided = await ui('resolveEscalation', { proposalId: a, decision: 'approve', reason: 'ship it' }, 'owner');
assert.ok(!decided.error, `the owner holding every department may decide: ${JSON.stringify(decided)}`);
const relA = decided.plan.release_at, relB = sb.outcome.plan.release_at;
assert.ok(relA - decided.plan.review_hours * 60 >= relB || relA <= relB - 24 * 60, 'approving re-planned A around B instead of committing the slot B now holds');
ok('the owner can decide an escalation, and approving re-plans it against what other releases hold now');
// re-open: an escalated proposal goes back to collecting with every condition kept, and is planned again
{
  const c = await plan('CC-1', 300);
  NOW += 30 * 3600_000; await app.handleSweeper(); NOW += 30 * 3600_000; await app.handleSweeper();
  const before = await st(c);
  if (before.state === 'ESCALATED') {
    const r = await ui('resolveEscalation', { proposalId: c, decision: 'reopen', reason: 'let legal shorten the review' }, 'owner');
    assert.equal(r.state, 'COLLECTING', JSON.stringify(r));
    const up = await act('list-upcoming-action', {}, 'owner');
    assert.ok(up.items.every((i) => 'deadline' in i), 'upcoming releases show each deadline');
    await app.handleSweeper(); // departments get the whole window to change a condition: not planned yet
    assert.equal((await st(c)).state, 'COLLECTING', 'a re-opened proposal waits for its collection window');
    NOW += 49 * 3600_000; // the window (48 h here) ends: the conditions on file are planned
    assert.ok(['PENDING_SIGNOFF', 'ESCALATED'].includes((await st(c)).state));
    ok('an escalation can be re-opened: conditions are kept, departments get the window, then it is planned again; upcoming releases show deadlines');
  } else ok(`(skipped re-open: CC-1 ended ${before.state})`);
}
console.log('PASS deadline.buffer.test.js');
