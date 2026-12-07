/**
 * The Jira due date (or fix-version release date) is one extra voice in arbitration, not a department.
 * Checks: no effect when absent, pulls the plan earlier when it should, never blocks (soft), is stored in the
 * arbitration input so a replay chooses the same plan, and the explanation says what happened.
 */
import assert from 'node:assert/strict';
import { JsArbiter } from '../src/adapters/jsArbiter.js';
import { createApp } from '../src/app.js';
import { createGroupDirectory } from '../src/adapters/groupDirectory.js';
import { MemoryRepo } from '../src/adapters/memoryRepo.js';
import { createIssueContext } from '../src/adapters/issueContext.js';

let n = 0;
const ok = (m) => console.log(`  ok ${++n} ${m}`);
const arb = new JsArbiter();
const H = 60;
const base = {
  proposal_id: 'prp_t', version: 1, now: 0,
  slots: Array.from({ length: 200 }, (_, i) => 60 + i * 60),
  review_options_hours: [1], checks: [],
  submissions: [{ dept: 'engineering', constraints: [{ kind: 'soft', type: 'release_window', earliest: 72 * H, latest: 96 * H, weight: 1 }] }],
  org_weights: { engineering: 1 },
};
const ctx = { type: 'release_by', source: 'jira_issue', from: 'due date', date: '2026-11-04', latest_minute: 24 * H, weight: 2 };

// 1. absent or empty: identical to before
{
  const a = await arb.arbitrate(base);
  const b = await arb.arbitrate({ ...base, context_constraints: [] });
  assert.deepEqual(a, b);
  assert.equal(a.chosen.release_at, 72 * H);
  assert.ok(!('jira_issue' in a.chosen.penalties));
  ok('no context constraints: result is byte-for-byte what it was (release at +72 h)');
}
// 2. a due date pulls the plan earlier, softly
{
  const r = await arb.arbitrate({ ...base, context_constraints: [ctx] });
  assert.equal(r.status, 'resolved');
  assert.ok(r.chosen.release_at <= 24 * H, `chosen ${r.chosen.release_at}`);
  assert.equal(r.chosen.penalties.jira_issue, 0);
  assert.match(r.explanation, /Meets the Jira due date \(2026-11-04\)/);
  ok('Jira due date outweighs one department\'s preference for later; explanation says it meets the date');
}
// 3. impossible date: never a conflict, explains the lateness
{
  const r = await arb.arbitrate({ ...base, submissions: [{ dept: 'engineering', constraints: [{ kind: 'hard', type: 'release_window', earliest: 100 * H, latest: 150 * H }] }], context_constraints: [ctx] });
  assert.equal(r.status, 'resolved', 'a soft voice cannot make a plan infeasible');
  assert.match(r.explanation, /(hours?|days?|weeks|months) after the Jira due date/);
  ok('hard department window later than the due date: still resolves, and says how late');
}
// 4. deterministic replay
{
  const x = await arb.arbitrate({ ...base, context_constraints: [ctx] });
  const y = await arb.arbitrate(JSON.parse(JSON.stringify({ ...base, context_constraints: [ctx] })));
  assert.deepEqual(x, y);
  ok('same input, same plan');
}
// 5. through the service: read from Jira, stored in the arbitration input, outage = no extra voice
{
  const t0 = Date.parse('2026-11-03T08:00:00Z');
  const run = async (request) => {
    const GROUPS = { a: ['concordia-eng'], b: ['concordia-sec'] };
    const app = createApp({ repo: new MemoryRepo(), directory: createGroupDirectory({ lookupGroups: async (id) => GROUPS[id] ?? [] }), arbiter: arb, context: createIssueContext({ request }), clock: () => t0 });
    const act = (key, inputs, who) => app.handleAction({ action: key, inputs, context: { accountId: who } });
    const c = await act('create-proposal-action', { issueKey: 'REL-4', title: 'T', requiredDepts: 'engineering,security' }, 'a');
    let r = await act('submit-release-window-action', { proposalId: c.proposalId, expectedVersion: c.version, urgency: 'low' }, 'a');
    r = await act('submit-required-checks-action', { proposalId: c.proposalId, expectedVersion: r.version, checks: 'key_rotation' }, 'b');
    const trail = await app.handleUiResolver({ call: 'getBoard', payload: { issueKey: 'REL-4' }, context: { accountId: 'a' } });
    return { r, board: trail };
  };
  const withDate = await run(async () => ({ status: 200, json: async () => ({ fields: { summary: 'S', issuetype: { name: 'Task' }, duedate: '2026-11-05' } }) }));
  assert.equal(withDate.r.arbitration.status, 'resolved', JSON.stringify(withDate.r));
  assert.match(withDate.r.arbitration.explanation, /Jira due date \(2026-11-05\)/);
  assert.ok(withDate.r.arbitration.chosen.penalties.jira_issue !== undefined);
  const outage = await run(async () => ({ status: 503, json: async () => ({}) }));
  assert.equal(outage.r.arbitration.status, 'resolved');
  assert.ok(!/Jira due date/.test(outage.r.arbitration.explanation));
  ok('service: the date is read from Jira once per arbitration and appears in the explanation; an outage just means no extra voice');
}
console.log('PASS deadline.arbiter.test.js');
