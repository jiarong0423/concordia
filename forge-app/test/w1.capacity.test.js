/**
 * W1: departments share capacity across the site's decisions. Found with a nine-release portfolio in the local
 * sandbox (2026-11-04): nine projects all got the same release slot, and a first-come rule gave the slot to the project due
 * last. Now: earliest deadline first, later unsigned plans give way and are re-planned, committed plans never move.
 */
import assert from 'node:assert/strict';
import { createApp } from '../src/app.js';
import { createGroupDirectory } from '../src/adapters/groupDirectory.js';
import { MemoryRepo } from '../src/adapters/memoryRepo.js';
import { JsArbiter } from '../src/adapters/jsArbiter.js';

let n = 0;
const ok = (m) => console.log(`  ok ${++n} ${m}`);
const NOW = Date.parse('2026-11-02T09:00:00Z');
const G = { eng: ['concordia-eng'], legal: ['concordia-legal'] };
const iso = (h) => new Date(NOW + h * 3600_000).toISOString();

function world(capacity) {
  const app = createApp({ repo: new MemoryRepo(), directory: createGroupDirectory({ lookupGroups: async (id) => G[id] ?? [], lookupMembers: async () => [] }), arbiter: new JsArbiter(), clock: () => NOW, config: { collectMinutes: 2880, signoffMinutes: 1440, ...(capacity ? { departmentCapacity: capacity } : {}) } });
  const act = (k, i, w) => app.handleAction({ action: k, inputs: i, context: { accountId: w } });
  async function plan(key, deadlineH) {
    const c = await act('create-proposal-action', { issueKey: key, title: key, requiredDepts: 'engineering,legal' }, 'eng');
    let r = await act('submit-release-window-action', { proposalId: c.proposalId, expectedVersion: c.version, urgency: 'normal', earliestIso: iso(1), latestIso: iso(deadlineH) }, 'eng');
    r = await act('submit-review-requirement-action', { proposalId: c.proposalId, expectedVersion: r.version, minReviewHours: 24, preferredReviewHours: 24, gdprImpact: false, dpia: false }, 'legal');
    return c.proposalId;
  }
  const status = (id) => act('get-status-action', { proposalId: id }, 'eng');
  return { app, act, plan, status };
}
const releaseOf = (st) => st.arbitration?.chosen?.release_at;

// 1. no capacity configured: decisions stay independent (the behaviour before W1)
{
  const w = world(null);
  const a = await w.plan('A-1', 300), b = await w.plan('B-1', 300);
  assert.equal(releaseOf(await w.status(a)), releaseOf(await w.status(b)));
  ok('without capacities, two decisions may take the same slot, as before');
}

// 2. earliest deadline first; the later one gives way and is re-planned, with the reason and fresh approvals
{
  const w = world({ legal: 1 });
  const late = await w.plan('LATE-1', 300);
  await w.act('sign-off-action', { proposalId: late, solutionId: (await w.status(late)).arbitration.chosen.id, dept: 'engineering', decision: 'ack', expectedVersion: (await w.status(late)).version }, 'eng');
  const early = await w.plan('EARLY-1', 60);
  const sL = await w.status(late), sE = await w.status(early);
  assert.equal(sE.state, 'PENDING_SIGNOFF');
  assert.ok(releaseOf(sE) <= Math.floor(Date.parse(iso(60)) / 60000), 'the urgent one meets its deadline');
  assert.ok(releaseOf(sL) - 24 * 60 >= releaseOf(sE), 'the later one now starts after the urgent one releases (legal handles one at a time)');
  assert.match(sL.arbitration.explanation, /another release holds Legal/);
  assert.doesNotMatch(sL.arbitration.explanation, /EARLY-1/, 'the other release is not named (its issue may be hidden from this reader)');
  assert.equal(sL.depts.engineering, 'SUBMITTED', 'its earlier approval no longer counts: the plan changed');
  const trail = await w.act('get-audit-action', { proposalId: late }, 'eng');
  assert.ok(trail.events.some((e) => e.tool === 'replanned' && /a release with an earlier deadline/.test(e.result) && !/EARLY-1/.test(e.result)));
  ok('an urgent decision takes the slot; the later unsigned plan moves, says why, and needs new approvals');
}

// 3. a committed plan never moves; an urgent newcomer that cannot fit before its deadline is refused with the reason
{
  const w = world({ legal: 1 });
  const first = await w.plan('DONE-1', 300);
  let st = await w.status(first);
  for (const [d, who] of [['engineering', 'eng'], ['legal', 'legal']]) {
    // Legal must be confirmed by a person in the panel (an action call would only draft it).
    const payload = { proposalId: first, solutionId: st.arbitration.chosen.id, dept: d, decision: 'ack', expectedVersion: st.version };
    const r = d === 'legal' ? await w.app.handleUiResolver({ call: { functionKey: 'signOff', payload }, context: { accountId: who } }) : await w.act('sign-off-action', payload, who);
    assert.ok(!r.error, JSON.stringify(r));
    st = await w.status(first);
  }
  assert.equal(st.state, 'COMMITTED');
  const committedAt = releaseOf(st);
  const tight = await w.plan('TIGHT-1', releaseOf(st) / 60 - NOW / 3600_000 + 10); // deadline inside DONE-1's legal window + a bit
  const sT = await w.status(tight);
  assert.equal((await w.status(first)).arbitration.chosen.release_at, committedAt, 'the committed plan did not move');
  assert.equal(sT.state, 'ESCALATED', 'not enough shared capacity is a priority call: a person decides, the proposal stays visible');
  assert.match(sT.outcome.reason, /another release holds Legal/);
  assert.doesNotMatch(sT.outcome.reason, /DONE-1/);
  ok('a committed plan never moves; a newcomer that cannot fit goes to a person, told that another release holds the department (not which)');
}
console.log('PASS w1.capacity.test.js');
