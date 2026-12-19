/**
 * Product/UX review, 2026-11-09 (second pass): what people read in the panel.
 *   1. a refusal shows the message for people, never error.hint (written for AI agents); an escalation that needs Legal
 *      in person says so instead of offering an approval the server always refuses
 *   2. a committed proposal shows "Decided · release <local time>" and "Decided plan", not the old sign-off deadline
 *   3. the welcome card with sample data only on an empty board
 *   4. the auto-labeler keeps a <label>'s visible text, names a checkbox group, and Legal's two hour fields differ
 *   5. Teamwork Graph empty states: no goal, no teams
 *   6. local times with UTC only in a tooltip, no seconds in the activity feed, "48h" like "24h review", and a plain
 *      sentence for a release on the same issue that someone is not part of
 */
import assert from 'node:assert/strict';
import { buildPreview } from '../scripts/preview-server.mjs';
import { mountLive, all } from './helpers/fakeDom.js';

let n = 0;
const ok = (m) => console.log(`  ok ${++n} ${m}`);
const walk = (x, pred, out = []) => { if (x?.nodeType !== 1) return out; if (pred(x)) out.push(x); for (const k of x.kids) walk(k, pred, out); return out; };
const text = (page) => page.root.textContent.replace(/\s+/g, ' ');
const buttons = (page) => page.buttons().map((b) => b.textContent.trim());
const UTC_RE = /\d{4}-\d\d-\d\d \d\d:\d\d UTC/;

// A backend that can refuse one action with a hint, and that can answer the issue context like Jira would.
const wrap = (base, over = {}) => ({ ...base, ui: async (name, payload, user) => (over[name] ? over[name](payload, user) : base.ui(name, payload, user)) });

// ---- 3 (empty board) + 1 (hint) + 4 (labels) + 2 (committed) + 6 (times)
{
  let refuse = false;
  const ctx = { source: 'jira-issue', nodes: [{ id: 'issue:DEMO-1', type: 'issue', label: 'Demo issue', metadata: {} }], edges: [], suggestedDepts: [], deadlineHint: null, goals: [], goalsSource: 'teamwork-graph' };
  const base = buildPreview({ seed: false });
  const pv = wrap(base, {
    getIssueContext: async () => ctx,
    submitReleaseWindow: async (p, u) => (refuse ? { ok: false, error: { code: 'E_STATE', message: 'The proposal changed while you were typing.', hint: 'Stop. Re-read the board with get-board-action and retry once.' } } : base.ui('submitReleaseWindow', p, u)),
  });
  const page = await mountLive({ user: 'admin', pv });
  assert.match(text(page), /Welcome to Concordia/);
  assert.ok(buttons(page).includes('Try sample'));
  ok('3a. the welcome card and its sample data show on an empty board');

  // 5a. no goal linked
  assert.match(text(page), /No company goal is linked to this work item/);
  ok('5a. an issue with no goal says "No company goal is linked to this issue" under How this works');

  await page.click('Try sample');
  assert.doesNotMatch(text(page), /Welcome to Concordia/);
  assert.ok(!buttons(page).includes('Try sample'));
  ok('3b. once the board has a proposal the welcome card is gone');

  // 4. labels
  const inputs = all(page.root, 'input');
  assert.ok(!inputs.some((i) => i.getAttribute('aria-label') === 'Input'), 'no control is named just "Input"');
  const gdpr = walk(page.root, (x) => x.tag === 'label' && x.firstChild?.tag === 'input' && /^\s*GDPR impact review\s*$/.test(x.textContent)).map((l) => l.firstChild);
  assert.ok(gdpr.length >= 1 && gdpr.every((i) => !i.getAttribute('aria-label')), 'a checkbox inside a <label> keeps the label text as its name');
  const groups = walk(page.root, (x) => x.getAttribute('role') === 'group');
  assert.ok(groups.some((g) => g.getAttribute('aria-label') === 'Checks that must pass before release'), 'the check list is a named group');
  const checksLabel = walk(page.root, (x) => x.tag === 'label' && x.textContent.trim() === 'Checks that must pass before release')[0];
  assert.equal(checksLabel.getAttribute('for'), null, 'the group label no longer points at the first checkbox');
  const hours = inputs.filter((i) => i.getAttribute('type') === 'number').map((i) => i.getAttribute('aria-label'));
  assert.ok(hours.includes('Minimum review hours') && hours.includes('Preferred review hours'), `Legal's hour fields have distinct names (${hours.join(', ')})`);
  ok('4. labels: controls inside a <label> keep its text, a checkbox group is a named group, Legal hour fields differ');

  // 1. a refusal toast shows the message only
  refuse = true;
  await page.click('Submit timing');
  assert.equal(page.toast(), 'The request changed while you were typing.');
  assert.doesNotMatch(page.toast(), /Stop\.|get-board-action/);
  refuse = false;
  ok('1a. a refusal toast shows the message for people, not the hint for AI agents');

  await page.click('Submit timing');
  all(page.root, 'label').find((x) => x.textContent.includes('Key rotation') && x.firstChild?.tag === 'input').firstChild.checked = true;
  await page.click('Submit checks');
  await page.click('Submit review');
  assert.match(text(page), /Proposed plan/);
  assert.doesNotMatch(text(page), /Decided plan/);
  await page.click('Approve plan', { nth: 0 });
  await page.click('Approve plan', { nth: 0 });
  await page.click('Approve plan', { nth: 0 });
  const t = text(page);
  assert.match(t, /Decided/);
  assert.doesNotMatch(t, /time above/);
  const core = walk(page.root, (x) => /^core\b/.test(x.className ?? ''))[0];
  assert.equal(walk(core, (x) => x.tag === 'time').length, 1, 'the decided release time stands at the centre of the graph');
  // "Why this time" ends in the time itself (2026-12-01: it said "time above"), the same moment as the centre.
  const why = walk(page.root, (x) => x.tag === 'dl' && x.getAttribute('aria-label') === 'Why this time')[0];
  assert.equal(why.kids.at(-2).textContent, 'Release');
  assert.equal(walk(why.kids.at(-1), (x) => x.tag === 'time')[0].getAttribute('datetime'), walk(core, (x) => x.tag === 'time')[0].getAttribute('datetime'));
  assert.match(t, /Decided plan/);
  assert.doesNotMatch(t, /Proposed plan/);
  assert.doesNotMatch(t, /due in \d+[mhd] \)/, 'the old sign-off deadline is not shown');
  assert.ok(walk(page.root, (x) => x.getAttribute('data-due')).length === 0, 'no ticking sign-off countdown on a committed proposal');
  ok('2. a committed proposal: "Decided" with the release time once, "Decided plan", no sign-off due line');

  // 6. times
  assert.doesNotMatch(t, /your time \(\d{4}-\d\d-\d\d \d\d:\d\d UTC\)/, 'the panel writes no UTC time inline (the plan explanation is backend text and stays)');
  const times = walk(page.root, (x) => x.tag === 'time');
  assert.ok(times.length > 3 && times.every((x) => UTC_RE.test(x.getAttribute('title') ?? '')), 'every shown time carries UTC in its tooltip');
  const feedTimes = walk(page.root, (x) => x.tag === 'ul' && x.className === 'feed').flatMap((u) => walk(u, (x) => x.tag === 'time'));
  assert.ok(feedTimes.length > 0 && feedTimes.every((x) => !/\d\d:\d\d:\d\d/.test(x.textContent)), 'no seconds in the activity feed');
  ok('6a. local times, UTC only in the tooltip, no seconds in the activity feed');

  const access = await mountLive({ user: 'admin', pv });
  await access.click('People & access');
  assert.match(text(access), /Business: 48h \/ 24h \/ 8h/);
  assert.doesNotMatch(text(access), /\d+ h\b/);
  // 5b. no Atlassian teams
  assert.match(text(access), /Assign from your teams No teams found for you yet\./);
  ok('6b + 5b. hours written "48h" like "24h review"; the teams card says no teams were found instead of disappearing');
}

// ---- 1b. an escalation that needs Legal in person, seen by a decision-maker outside Legal
{
  const pv = buildPreview();
  await pv.ready;
  const carol = await mountLive({ user: 'carol', pv });
  const why = all(carol.root, 'input').find((i) => i.attrs.placeholder === 'Why a person?');
  assert.deepEqual((await carol.click('Ask a person')).filter((c) => c.name === 'requestEscalation'), [], 'a reason is required');
  assert.equal(carol.toast(), 'Say why first');
  why.value = 'The DPIA scope is disputed';
  for (const f of why.listeners.input ?? []) f();
  await carol.click('Ask a person');
  await carol.click('Confirm');
  const admin = await mountLive({ user: 'admin', pv });
  const t = text(admin);
  assert.match(t, /Why a person:\s+The DPIA scope is disputed[\s\S]*Your decision/);
  assert.match(t, /Approving needs a decision-maker in Legal\. Reopen lets Legal confirm in person\./);
  assert.ok(!buttons(admin).includes('Approve plan'), 'the approval the server always refuses is not offered');
  assert.ok(buttons(admin).includes('Reject request'), 'rejecting still works and is still offered');
  ok('1b. escalation with Legal: a plain note replaces the approval that would always be refused');

  // 3c. an administrator without a department on a board that already has proposals: no sample data card
  assert.doesNotMatch(t, /Welcome to Concordia|Try it with sample data/);
  ok('3c. no welcome card for an administrator when the board already has a proposal');

  // 6c. someone outside the open proposal
  const visitor = await mountLive({ user: 'visitor', pv });
  assert.match(text(visitor), /Another release on this work item is handled by other departments\./);
  assert.doesNotMatch(text(visitor), /other proposal\(s\)|not part of\./);
  ok('6c. someone outside the open proposal reads a plain sentence about the other release');
}

// ---- 5c. with a goal, the goal is shown (and no empty-state line)
{
  const base = buildPreview({ seed: false });
  const pv = wrap(base, { getIssueContext: async () => ({ source: 'jira-issue', nodes: [{ id: 'issue:DEMO-1', type: 'issue', label: 'Demo issue', metadata: {} }], edges: [], suggestedDepts: [], deadlineHint: null, goals: [{ name: 'Grow revenue', url: null, via: 'issue' }], goalsSource: 'teamwork-graph' }) });
  const page = await mountLive({ user: 'admin', pv });
  assert.match(text(page), /Goal:\s+Grow revenue/);
  assert.doesNotMatch(text(page), /none linked/);
  ok('5c. a linked goal is shown and the empty-state line is not');
}

console.log(`PASS panel.ux2.test.js (${n} checks)`);
