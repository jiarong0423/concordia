/**
 * Fixes from a role-play run (2026-11-04, local sandbox, five department accounts, nine releases):
 * 1. capacity order follows the Jira due date, not a department's earlier internal date;
 * 4. a drafted Legal approval shows up as "confirm in the panel", and the sign-off clock waits once for the person.
 */
import assert from 'node:assert/strict';
import { createApp } from '../src/app.js';
import { createGroupDirectory } from '../src/adapters/groupDirectory.js';
import { MemoryRepo } from '../src/adapters/memoryRepo.js';
import { JsArbiter } from '../src/adapters/jsArbiter.js';

let n = 0;
const ok = (m) => console.log(`  ok ${++n} ${m}`);
let NOW = Date.parse('2026-10-29T01:00:00Z');
const G = { eng: ['concordia-eng'], legal: ['concordia-legal'], mkt: ['concordia-marketing'] };
const DUE = { 'EARLY-1': '2026-10-30', 'LATE-1': '2026-11-02' };
const context = { forIssue: async (k) => ({ source: 'jira', nodes: [], edges: [], suggestedDepts: [], deadlineHint: DUE[k] ? { date: DUE[k], from: 'due date' } : null }) };
const mentions = [];
const jira = { comment: async () => {}, notify: async (k, people, t) => mentions.push({ k, people, t }), onCommitted: async () => {}, onEscalated: async () => {} };
const app = createApp({ repo: new MemoryRepo(), directory: createGroupDirectory({ lookupGroups: async (id) => G[id] ?? [], lookupMembers: async (g) => Object.entries(G).filter(([, gs]) => gs.includes(g)).map(([id]) => id) }), arbiter: new JsArbiter(), context, jira, clock: () => NOW, config: { collectMinutes: 2880, signoffMinutes: 60, departmentCapacity: { legal: 1 } } });
const act = (k, i, w) => app.handleAction({ action: k, inputs: i, context: { accountId: w } });
const iso = (h) => new Date(NOW + h * 3600_000).toISOString();
const st = (id) => act('get-status-action', { proposalId: id }, 'eng');

async function plan(key, mktLatestH) {
  const c = await act('create-proposal-action', { issueKey: key, title: key, requiredDepts: 'engineering,legal,marketing' }, 'eng');
  let r = await act('submit-release-window-action', { proposalId: c.proposalId, expectedVersion: c.version, urgency: 'normal' }, 'eng');
  r = await act('submit-review-requirement-action', { proposalId: c.proposalId, expectedVersion: r.version, minReviewHours: 24, preferredReviewHours: 24, gdprImpact: false, dpia: false }, 'legal');
  r = await act('submit-release-window-action', { proposalId: c.proposalId, expectedVersion: r.version, urgency: 'normal', earliestIso: iso(1), latestIso: iso(mktLatestH) }, 'mkt');
  assert.ok(!r.error, JSON.stringify(r));
  return c.proposalId;
}

// 1. LATE-1 (due 11-02) has Marketing's own early freeze at +40 h; EARLY-1 (due 10-30) has a wide marketing window.
const late = await plan('LATE-1', 80); // under the old rule (tightest department date) LATE-1 would have gone first
const early = await plan('EARLY-1', 100);
const sE = await st(early), sL = await st(late);
assert.ok(sE.arbitration.chosen.release_at < sL.arbitration.chosen.release_at, 'the issue due first in Jira goes first');
ok('capacity order follows the Jira due date, not Marketing\'s earlier internal freeze');

// 4. Legal's approval drafted by an agent; everyone else approved; the sign-off window runs out
const sol = sE.arbitration.chosen.id;
let v = sE.version;
for (const [d, who] of [['engineering', 'eng'], ['marketing', 'mkt']]) { const r = await act('sign-off-action', { proposalId: early, solutionId: sol, dept: d, decision: 'ack', expectedVersion: v }, who); v = r.version ?? v; }
const drafted = await act('draft-signoff-action', { proposalId: early, solutionId: sol, expectedVersion: (await st(early)).version }, 'legal');
assert.equal(drafted.drafted, true, JSON.stringify(drafted));
const pending = await act('list-pending-action', { dept: 'legal' }, 'legal');
assert.ok(pending.items.some((i) => i.proposalId === early && i.action === 'CONFIRM_IN_PANEL'), JSON.stringify(pending.items));
ok('the legal person\'s list says "confirm in the panel" for a drafted approval');

NOW += 2 * 3600_000; // past the 60-minute sign-off window
mentions.length = 0;
await app.handleSweeper();
assert.equal((await st(early)).state, 'PENDING_SIGNOFF', 'not escalated: only the person\'s confirmation is missing');
assert.ok(mentions.some((m) => m.people.includes('legal') && /Only your confirmation is missing|confirmation by a person was missing/.test(m.t)), JSON.stringify(mentions));
NOW += 2 * 3600_000;
await app.handleSweeper();
assert.equal((await st(early)).state, 'ESCALATED', 'it waits once, then a person decides');
ok('when only the person\'s confirmation is missing, it waits (or re-plans later) once and @mentions them, then escalates');
console.log('PASS capacity.allocation.test.js');
