/**
 * D1 what-if: try a department's condition before asking for it. Read-only: same arbiter, nothing stored or sent.
 */
import assert from 'node:assert/strict';
import { createApp } from '../src/app.js';
import { createGroupDirectory } from '../src/adapters/groupDirectory.js';
import { MemoryRepo } from '../src/adapters/memoryRepo.js';
import { JsArbiter } from '../src/adapters/jsArbiter.js';

let n = 0;
const ok = (m) => console.log(`  ok ${++n} ${m}`);
const NOW = Date.parse('2026-11-02T09:00:00Z');
const G = { eng: ['concordia-eng'], legal: ['concordia-legal'], mkt: ['concordia-marketing'] };
const comments = [];
const jira = { comment: async (k, t) => comments.push(t), notify: async () => {}, onCommitted: async () => {}, onEscalated: async () => {} };
const app = createApp({ repo: new MemoryRepo(), directory: createGroupDirectory({ lookupGroups: async (id) => G[id] ?? [], lookupMembers: async () => [] }), arbiter: new JsArbiter(), jira, clock: () => NOW });
const act = (k, i, w) => app.handleAction({ action: k, inputs: i, context: { accountId: w } });
const iso = (h) => new Date(NOW + h * 3600_000).toISOString();

const c = await act('create-proposal-action', { issueKey: 'REL-1', title: 'Launch', requiredDepts: 'engineering,legal,marketing' }, 'eng');
let r = await act('submit-release-window-action', { proposalId: c.proposalId, expectedVersion: c.version, urgency: 'normal' }, 'eng');
r = await act('submit-review-requirement-action', { proposalId: c.proposalId, expectedVersion: r.version, minReviewHours: 4, preferredReviewHours: 24, gdprImpact: false, dpia: false }, 'legal');
r = await act('submit-release-window-action', { proposalId: c.proposalId, expectedVersion: r.version, urgency: 'normal', earliestIso: iso(1), latestIso: iso(60) }, 'mkt');
const before = await act('get-status-action', { proposalId: c.proposalId }, 'eng');
assert.equal(before.state, 'PENDING_SIGNOFF');
const commentsBefore = comments.length;

const w = await act('what-if-action', { proposalId: c.proposalId, dept: 'legal', kind: 'review_requirement', minReviewHours: 72, preferredReviewHours: 72 }, 'eng');
assert.equal(w.stored, false);
assert.equal(w.status, 'conflict', JSON.stringify(w));
assert.deepEqual(w.conflicts[0].depts, ['legal', 'marketing']);
assert.match(w.relaxations[0].text, /Marketing accepts a release up to \d+ h later|Legal accepts a \d+ h review instead of 72 h/);
const legalHint = w.relaxations.find((x) => x.dept === 'legal');
if (legalHint) assert.ok(Number(legalHint.text.match(/(\d+) h review/)[1]) > 24, `the longest review that fits, not the 24 h step: ${legalHint.text}`);
ok('"what if Legal needs 72 h?" answers: conflict between legal and marketing, and the smallest change that would fix it');

const w2 = await act('what-if-action', { proposalId: c.proposalId, dept: 'marketing', kind: 'release_window', urgency: 'normal', earliestIso: iso(1), latestIso: iso(200) }, 'legal');
assert.equal(w2.status, 'resolved');
assert.equal(typeof w2.shiftHours, 'number');
ok('"what if Marketing can wait longer?" answers with the would-be plan and how many hours it moves');

// 2026-12-08, live on development: a not-before time was ignored (ISO strings reached the arbiter unparsed).
const w3 = await act('what-if-action', { proposalId: c.proposalId, dept: 'marketing', kind: 'release_window', urgency: 'normal', earliestIso: iso(48), latestIso: iso(200) }, 'legal');
assert.equal(w3.status, 'resolved', JSON.stringify(w3));
assert.ok(Date.parse(w3.plan.releaseAt) >= Date.parse(iso(48)), `not before ${iso(48)}, got ${w3.plan.releaseAt}`);
assert.ok(w3.shiftHours > 0, `the plan moves later, got ${w3.shiftHours}`);
assert.equal(w3.shiftHours, (Date.parse(w3.plan.releaseAt) - Date.parse(w3.currentPlan.releaseAt)) / 3600_000);
const w4 = await act('what-if-action', { proposalId: c.proposalId, dept: 'marketing', kind: 'release_window', urgency: 'normal', earliestIso: iso(1), latestIso: iso(2) }, 'legal');
assert.equal(w4.status, 'conflict', `a window that closes before the review can finish is a conflict: ${JSON.stringify(w4)}`);
ok('a not-before and a not-after time in a what-if both bind the would-be plan');

const after = await act('get-status-action', { proposalId: c.proposalId }, 'eng');
assert.equal(after.version, before.version, 'nothing stored');
assert.equal(after.state, before.state);
assert.equal(comments.length, commentsBefore, 'nothing written to Jira');
const trail = await act('get-audit-action', { proposalId: c.proposalId }, 'eng');
assert.ok(!trail.events.some((e) => e.tool === 'what_if'), 'not an audit event');
ok('a what-if stores nothing, writes nothing to Jira and is not an audit event');

const outsider = await act('what-if-action', { proposalId: c.proposalId, dept: 'legal', kind: 'review_requirement', minReviewHours: 4 }, 'nobody');
assert.ok(outsider.error, 'someone who is not on the proposal cannot ask');
ok('only people who can see the proposal may ask');
console.log('PASS d1.whatif.test.js');
