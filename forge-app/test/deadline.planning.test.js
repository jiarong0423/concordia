/**
 * Planning toward the deadline (role-play runs, 2026-11-04): a release due on 12-22 was planned for 11-10 because every
 * plan was "as soon as possible", marketing could only fake its three days of preparation with an earlier latest date,
 * and pending work was not listed by deadline.
 *   - urgency "planned" aims for the deadline minus a buffer (bufferHours, default 48);
 *   - prepHours: hours a department needs after the release and before the deadline; it never moves the deadline itself;
 *   - list-pending puts the most urgent release first.
 */
import assert from 'node:assert/strict';
import { createApp } from '../src/app.js';
import { createGroupDirectory } from '../src/adapters/groupDirectory.js';
import { MemoryRepo } from '../src/adapters/memoryRepo.js';
import { JsArbiter } from '../src/adapters/jsArbiter.js';

let n = 0;
const ok = (m) => console.log(`  ok ${++n} ${m}`);
const NOW = Date.parse('2026-11-04T05:00:00Z');
const H = 3600_000;
const GROUPS = { eng: ['concordia-eng'], legal: ['concordia-legal'], mkt: ['concordia-marketing'] };
const dueOf = {};
const context = { forIssue: async (k) => ({ source: 'jira', nodes: [], edges: [], suggestedDepts: [], deadlineHint: dueOf[k] ? { date: dueOf[k], from: 'due date' } : null }) };
const app = createApp({
  repo: new MemoryRepo(), arbiter: new JsArbiter(), context, clock: () => NOW,
  directory: createGroupDirectory({ lookupGroups: async (id) => GROUPS[id] ?? [], lookupMembers: async (g) => Object.entries(GROUPS).filter(([, gs]) => gs.includes(g)).map(([id]) => id) }),
  jira: { comment: async () => {}, notify: async () => {}, onCommitted: async () => {}, onEscalated: async () => {} },
});
const act = (k, i, w) => app.handleAction({ action: k, inputs: i, context: { accountId: w } });
const dueMinute = (k) => Date.parse(`${dueOf[k]}T23:59:00Z`) / 60000;
const day = (d) => new Date(NOW + d * 24 * H).toISOString().slice(0, 10);

async function proposal(key, dueInDays, depts = 'engineering,legal') {
  dueOf[key] = day(dueInDays);
  const c = await act('create-proposal-action', { issueKey: key, title: key, requiredDepts: depts }, 'eng');
  assert.ok(c.proposalId, JSON.stringify(c));
  return { id: c.proposalId, v: c.version };
}
const legal = (p, v, hours = 24) => act('submit-review-requirement-action', { proposalId: p.id, expectedVersion: v, minReviewHours: hours, preferredReviewHours: hours, gdprImpact: false, dpia: false }, 'legal');
const chosen = async (p) => (await act('get-status-action', { proposalId: p.id }, 'eng')).arbitration?.chosen;

// 1. "planned" aims for the deadline minus the buffer, weeks away
{
  const p = await proposal('PLAN-1', 40);
  const r = await act('submit-release-window-action', { proposalId: p.id, expectedVersion: p.v, urgency: 'planned', bufferHours: 48 }, 'eng');
  assert.ok(!r.error, JSON.stringify(r));
  await legal(p, r.version);
  const c = await chosen(p);
  const target = dueMinute('PLAN-1') - 48 * 60;
  assert.ok(Math.abs(c.release_at - target) <= 4 * 60, `release ${new Date(c.release_at * 60000).toISOString()} should sit at the deadline minus 48 h`);
  ok(`urgency "planned" releases ${new Date(c.release_at * 60000).toISOString().slice(0, 16)}Z for a ${dueOf['PLAN-1']} deadline (deadline minus 48 h), not days from now`);
}

// 2. the other urgencies still mean as soon as possible
{
  const p = await proposal('ASAP-1', 40);
  const r = await act('submit-release-window-action', { proposalId: p.id, expectedVersion: p.v, urgency: 'normal' }, 'eng');
  await legal(p, r.version);
  const c = await chosen(p);
  assert.ok(c.release_at * 60000 - NOW <= 96 * H, 'normal urgency stays within the first days');
  ok('urgency "normal" is unchanged: as soon as the review allows');
}

// 3. preparation after the release: the release leaves marketing its 72 h before the Jira deadline
{
  const p = await proposal('PREP-1', 10, 'engineering,legal,marketing');
  let r = await act('submit-release-window-action', { proposalId: p.id, expectedVersion: p.v, urgency: 'planned', bufferHours: 0 }, 'eng');
  r = await act('submit-release-window-action', { proposalId: p.id, expectedVersion: r.version, urgency: 'planned', bufferHours: 0, prepHours: 72 }, 'mkt');
  assert.ok(!r.error, JSON.stringify(r));
  await legal(p, r.version);
  const c = await chosen(p);
  const limit = dueMinute('PREP-1') - 72 * 60;
  assert.ok(c.release_at <= limit, 'the release leaves marketing 72 h before the deadline');
  assert.ok(limit - c.release_at <= 24 * 60, 'and, planned toward the deadline, it sits close to that limit');
  const up = await act('list-upcoming-action', {}, 'eng');
  const row = up.items.find((i) => i.proposalId === p.id);
  assert.equal(row.deadline.slice(0, 10), dueOf['PREP-1'], 'the deadline stays the Jira due date: preparation does not move it (found in a role-play run: a faked earlier date corrupted the deadline order)');
  ok(`marketing's 72 h of preparation: release ${new Date(c.release_at * 60000).toISOString().slice(0, 16)}Z, deadline still ${dueOf['PREP-1']}`);
}

// 4. preparation that cannot fit is refused with the most preparation that would fit
{
  const p = await proposal('PREP-2', 5, 'engineering,marketing');
  const r = await act('submit-release-window-action', { proposalId: p.id, expectedVersion: p.v, urgency: 'normal' }, 'eng');
  const m = await act('submit-release-window-action', { proposalId: p.id, expectedVersion: r.version, urgency: 'normal', prepHours: 200 }, 'mkt');
  const why = m.error ? null : await act('get-status-action', { proposalId: p.id }, 'eng');
  const relax = (m.error?.details ?? m.details)?.relaxations ?? why?.arbitration?.relaxations ?? [];
  const hint = relax.find((x) => x.dept === 'marketing')?.text ?? '';
  assert.match(hint, /Marketing accepts \d+ h of preparation after the release instead of 200 h/, JSON.stringify(m));
  ok(`200 h of preparation before a deadline 5 days away is refused: "${hint}"`);
}

// 5. pending work is listed by deadline
{
  const late = await proposal('LATE-9', 30);
  const soon = await proposal('SOON-9', 3);
  const lp = await act('list-pending-action', { dept: 'legal' }, 'legal');
  const keys = lp.items.map((i) => i.issueKey);
  assert.ok(keys.indexOf('SOON-9') < keys.indexOf('LATE-9'), keys.join(','));
  assert.ok(lp.items.every((i) => 'deadline' in i));
  void late; void soon;
  ok(`list-pending shows the release due soonest first (${keys.filter((k) => /-9$/.test(k)).join(' before ')}) and each item's deadline`);
}
console.log('PASS deadline.planning.test.js');
