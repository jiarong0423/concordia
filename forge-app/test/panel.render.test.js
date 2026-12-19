/**
 * Panel smoke test without a browser: the page's real script runs against a minimal fake DOM,
 * fed by real backend responses. Catches runtime errors, missing sections, unsafe text handling,
 * and wrong things shown to the wrong person. It does not check layout or the Forge bridge.
 */
import assert from 'node:assert/strict';
import { buildPreview, DEMO_USERS } from '../scripts/preview-server.mjs';
import { mount, all, ser } from './helpers/fakeDom.js';

async function snapshotFor(pv) {
  const responses = {};
  for (const u of Object.keys(DEMO_USERS)) {
    responses[u] = { getBoard: await pv.ui('getBoard', {}, u) };
    if (DEMO_USERS[u].siteAdmin) responses[u].listMembers = await pv.ui('listMembers', {}, u);
  }
  return { users: Object.fromEntries(Object.entries(DEMO_USERS).map(([k, v]) => [k, v.label])), responses };
}

let n = 0;
const ok = (name) => console.log(`  ok ${++n} ${name}`);
const has = (root, ...needles) => { const t = root.textContent; for (const x of needles) assert.ok(t.includes(x), `expected "${x}" in: ${t.slice(0, 400)}`); };
const lacks = (root, ...needles) => { const t = root.textContent; for (const x of needles) assert.ok(!t.includes(x), `did not expect "${x}"`); };

// ---- collecting stage
{
  const pv = buildPreview();
  await pv.ready;
  const snap = await snapshotFor(pv);

  const alice = await mount({ user: 'alice', snapshot: snap });
  has(alice, 'Concordia', 'Payment API hotfix 2.4.1', 'Collecting requirements', 'Record ✓', 'Departments', 'Timeline', 'Engineering', 'Support & Ops', 'Activity', 'Live · updated', 'here now');
  assert.ok(all(alice, 'svg').length >= 1 && all(alice, 'rect').length >= 4, 'timeline is drawn with request bars');
  lacks(alice, 'Needs your answer', 'Submit timing');
  ok('Engineering sees the proposal, department lanes, a drawn timeline and the audit-chain badge');

  const carol = await mount({ user: 'carol', snapshot: snap });
  has(carol, 'Needs your answer', 'Does the DPIA cover the new log export?', 'Send answer', 'Legal input', 'Submit review');
  ok('Legal sees the question addressed to it and its own input form');

  const bob = await mount({ user: 'bob', snapshot: snap });
  has(bob, 'Security input', 'Key rotation', 'Submit checks');
  lacks(bob, 'Needs your answer');
  ok('Security sees the check list; questions to others are not shown as its own');

  const visitor = await mount({ user: 'visitor', snapshot: snap });
  has(visitor, 'not part of a department yet');
  lacks(visitor, 'Payment API hotfix 2.4.1', 'New release request', 'All releases'); // nothing they would only be refused
  assert.match(visitor.textContent, /Another release on this work item is handled by other departments\./);
  ok('someone with no department sees only a count and how to get access');

  const admin = await mount({ user: 'admin', snapshot: snap });
  has(admin, 'Administrator', 'Payment API hotfix 2.4.1');
  lacks(admin, 'Try sample', 'Welcome to Concordia'); // the welcome card is for an empty board only
  const access = await mount({ user: 'admin', tab: 'access', snapshot: snap });
  has(access, 'Assign people to departments', 'Try it alone (demo mode)', 'Take all departments', 'Administrators');
  const notAdmin = await mount({ user: 'alice', tab: 'access', snapshot: snap });
  has(notAdmin, 'Your access', 'Only a Concordia administrator');
  lacks(notAdmin, 'Take all departments');
  ok('administrators get the access page with demo mode; everyone else only sees their own access');
}

// ---- sign-off stage, legal draft waiting for a person
{
  const pv = buildPreview();
  const seeded = await pv.ready;
  const as = (id) => ({ accountId: id, via: 'seed', channel: 'ui' });
  const s = await pv.app.service.submitTyped('submit_required_checks', as('bob'), { proposalId: seeded.proposalId, expectedVersion: seeded.version, checks: 'key_rotation' });
  const l = await pv.app.service.submitTyped('submit_review_requirement', as('carol'), { proposalId: seeded.proposalId, expectedVersion: s.version, minReviewHours: 4, gdprImpact: true });
  const q = await pv.app.service.submitConstraints(as('sam'), { proposalId: seeded.proposalId, dept: 'support', expectedVersion: l.version, constraintsJson: JSON.stringify([{ kind: 'soft', type: 'release_asap', horizon_hours: 72, weight: 0.5 }]) });
  const sol = q.arbitration.chosen.id;
  const a = await pv.app.service.signOff(as('alice'), { proposalId: seeded.proposalId, solutionId: sol, dept: 'engineering', decision: 'ack', expectedVersion: q.version });
  await pv.app.service.signOff({ accountId: 'carol', via: 'agent', channel: 'api' }, { proposalId: seeded.proposalId, solutionId: sol, dept: 'legal', decision: 'ack', expectedVersion: a.version });
  const snap = await snapshotFor(pv);

  const carol = await mount({ user: 'carol', snapshot: snap });
  has(carol, 'Waiting for approval', 'Proposed plan', 'Approve as Legal', 'AI draft: confirm it here.', 'Confirm approval');
  const bob = await mount({ user: 'bob', snapshot: snap });
  has(bob, 'Approve as Security', 'Approve plan', 'Reject plan');
  const alice = await mount({ user: 'alice', snapshot: snap });
  lacks(alice, 'Approve as Engineering');
  has(alice, 'approved');
  ok('sign-off stage: a legal draft shows “Confirm approval” only to Legal; approved departments get no button');
}

// ---- time-scaled Gantt when events are hours apart: pins, blocking now, dependencies, early/late, responsive width
{
  // Three hours into a four-hour collection window: still open (a proposal past its deadline is settled by the next
  // request that loads it, so the board never shows an unsettled overdue collection).
  let t = Date.now() - 3 * 3600_000;
  const clock = () => t;
  const pv = buildPreview({ clock });
  const seeded = await pv.ready;
  const as = (id) => ({ accountId: id, via: 'seed', channel: 'ui' });
  t += 50 * 60_000;
  const s1 = await pv.app.service.submitTyped('submit_required_checks', as('bob'), { proposalId: seeded.proposalId, expectedVersion: seeded.version, checks: 'key_rotation' });
  t = Date.now();
  for (const u of ['alice', 'bob', 'carol']) await pv.ui('getBoard', {}, u);
  const snap = await snapshotFor(pv);
  const page = await mount({ user: 'alice', snapshot: snap });
  has(page, 'Time scale', 'Sequence', 'now', 'Milestones');
  const titles = all(page, 'title').map((x) => x.textContent);
  assert.ok(titles.some((x) => /Engineering \(you\) · here now/.test(x)), 'your own pin is drawn and marked');
  assert.ok(titles.some((x) => /Security · here now/.test(x)) && titles.some((x) => /Legal · here now/.test(x)), 'a pin per person who is here');
  assert.ok(titles.some((x) => /took/.test(x)), 'finished bars say how long they took');
  assert.ok(all(page, 'svg').find((s) => s.attrs['aria-label']?.startsWith('Gantt')), 'the default view is the time-scaled Gantt when events are hours apart');
  assert.match(page.textContent, /Waiting on: .*(Legal|Support|Engineering|Security)/, 'the most urgent open request is named as the blocker');
  const due = all(page, 'div').find((e) => /^duebox/.test(e.className));
  assert.match(due.textContent, /Answer\s+due in \d+/, 'with the time left, written once in the head');
  assert.match(page.textContent, /early \d/, 'a request finished before its due time says how early');
  ok('Gantt: bars to scale, pins for people here, a named blocker with its time left, early/late versus due');

  // the blocker row is highlighted and "your turn" comes before the chart
  const carol = await mount({ user: 'carol', snapshot: snap });
  const txt = carol.textContent;
  assert.ok(txt.indexOf('Your turn') > -1 && txt.indexOf('Your turn') < txt.indexOf('Timeline'), 'what you must do comes before the chart');
  const hot = all(carol, 'li').filter((r) => /\bhot\b/.test(r.className));
  assert.equal(hot.length, 1, 'the blocking department row is highlighted');
  assert.match(hot[0].textContent, /Waiting on: .*(Legal|Support|Engineering|Security)/, 'and says so in words, not by colour alone');
  ok('layout: the blocker is highlighted in its department row and “Your turn” comes before the chart');

  // narrow and wide containers get differently sized charts
  const widthOf = (root) => Number(all(root, 'svg').find((s) => s.attrs['aria-label']?.startsWith('Gantt')).attrs.viewBox.split(' ')[2]);
  const narrow = await mount({ user: 'alice', width: 480, snapshot: snap });
  // A narrow panel opens on the sequence (2026-12-01 review); the time scale is one press away.
  assert.ok(!all(narrow, 'svg').some((s) => s.attrs['aria-label']?.startsWith('Gantt')));
  for (const f of all(narrow, 'button').find((b) => b.textContent.trim() === 'Time scale').listeners.click) f({ preventDefault() {} });
  const wide = await mount({ user: 'alice', width: 1300, snapshot: snap });
  assert.ok(widthOf(narrow) < 520 && widthOf(wide) > 800, `chart widths: narrow ${widthOf(narrow)}, wide ${widthOf(wide)}`);
  ok('responsive: the chart is drawn to fit a narrow panel and uses room on a wide one');

  // after arbitration there are dependency lines (constraints -> plan -> approvals)
  t = Date.now() - 4 * 3600_000;
  const l = await pv.app.service.submitTyped('submit_review_requirement', as('carol'), { proposalId: seeded.proposalId, expectedVersion: s1.version, minReviewHours: 4, gdprImpact: true });
  t += 20 * 60_000;
  const q = await pv.app.service.submitConstraints(as('sam'), { proposalId: seeded.proposalId, dept: 'support', expectedVersion: l.version, constraintsJson: JSON.stringify([{ kind: 'soft', type: 'release_asap', horizon_hours: 72, weight: 0.5 }]) });
  assert.ok(q.arbitration, JSON.stringify(q));
  t = Date.now();
  const snap2 = await snapshotFor(pv);
  const after = await mount({ user: 'alice', snapshot: snap2 });
  has(after, 'Plan ready');
  assert.ok(all(after, 'path').filter((x) => x.attrs['stroke-dasharray'] === '1 3').length >= 2, 'dotted dependency lines connect constraints to the plan and the plan to approvals');
  ok('Gantt: dotted dependency lines run from the constraints to “Plan ready” and on to the approvals');
}

// ---- dark and light themes are set explicitly, so text is readable on either background
{
  const pv = buildPreview();
  await pv.ready;
  const snap = await snapshotFor(pv);
  assert.equal((await mount({ user: 'alice', theme: 'dark', snapshot: snap })).mode, 'dark');
  assert.equal((await mount({ user: 'alice', theme: 'light', snapshot: snap })).mode, 'light');
  assert.equal((await mount({ user: 'alice', snapshot: snap })).mode, undefined, 'without a choice the browser or Jira decides');
  const css = (await import('node:fs')).readFileSync(new URL('../static/ui/src/styles.css', import.meta.url), 'utf8');
  assert.match(css, /:root\[data-color-mode="dark"\]/);
  assert.match(css, /:root:not\(\[data-color-mode="light"\]\)/);
  assert.ok(!/color: #fff|fill:#fff;font-size:9px;font-weight:600/.test(css), 'no fixed white text on theme-colored backgrounds');
  ok('themes: explicit dark/light is applied; CSS follows data-color-mode first, browser preference second');
}

// ---- text from users never becomes markup
{
  const pv = buildPreview({ seed: false });
  const evil = '<img src=x onerror=alert(1)> Release';
  await pv.ui('assignMeAll', {}, 'admin');
  const c = await pv.ui('createProposal', { title: evil, requiredDepts: 'engineering,security' }, 'admin');
  assert.ok(c.proposalId, JSON.stringify(c));
  const snap = await snapshotFor(pv);
  const page = await mount({ user: 'admin', snapshot: snap });
  const out = ser(page);
  assert.ok(out.includes('&lt;img src=x onerror=alert(1)&gt;'), 'title is shown as text');
  assert.ok(!out.includes('<img'), 'no image element was created from user text');
  ok('a title containing HTML is rendered as plain text');
}

console.log(`\nPASS panel.render.test.js (${n} checks)`);
