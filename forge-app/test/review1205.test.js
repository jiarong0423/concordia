/**
 * The read-only outside review of 2026-12-05: one check per finding that was confirmed
 * and fixed. G01 a re-opened release past its window, G02 request sync failures logged, G08 the PM offered once in the
 * leave form, G09 the approval card's way to add the deliverable. (G10 is fixed inside redteam.list.matrix.test.js.)
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { buildPreview } from '../scripts/preview-server.mjs';
import { mountLive, all } from './helpers/fakeDom.js';

const out = console.log.bind(console);
const errors = [];
console.log = () => {}; console.warn = () => {}; console.info = () => {};
console.error = (...a) => { errors.push(a.map(String).join(' ')); };
let passed = 0;
const failed = [];
async function t(id, name, fn) {
  try { await fn(); passed += 1; out(`  ok ${id} ${name}`); } catch (e) { failed.push(id); out(`  FAIL ${id} ${name}\n    ${String(e?.message ?? e).split('\n').slice(0, 3).join('\n    ')}`); }
}
const H = 3_600_000;

/** General departments on a clock the test moves: escalated by Security, then re-opened by Alice. */
async function reopened() {
  let now = Date.parse('2026-12-05T08:00:00Z');
  const pv = buildPreview({ seed: false, courseTeam: false, clock: () => now });
  await pv.ready;
  const must = async (call, payload, who) => { const r = await pv.ui(call, payload, who); assert.notEqual(r?.ok, false, `${call}: ${JSON.stringify(r?.error)}`); assert.ok(!r?.error, `${call}: ${r?.error?.message}`); return r; };
  const p = await must('createProposal', { title: 'Payment API', requiredDepts: 'engineering,security,legal' }, 'alice');
  let r = await must('submitReleaseWindow', { proposalId: p.proposalId, expectedVersion: p.version, urgency: 'normal' }, 'alice');
  r = await must('submitRequiredChecks', { proposalId: p.proposalId, expectedVersion: r.version, checks: 'pen_test', rationale: 'Token change' }, 'bob');
  await must('submitReviewRequirement', { proposalId: p.proposalId, expectedVersion: r.version, minReviewHours: 4, preferredReviewHours: 4 }, 'carol');
  await must('requestEscalation', { proposalId: p.proposalId, reason: 'Security: the scope is not agreed' }, 'bob');
  await must('resolveEscalation', { proposalId: p.proposalId, decision: 'reopen', reason: 'Agree the test scope first' }, 'alice');
  return { pv, must, id: p.proposalId, advance: (ms) => { now += ms; }, now: () => now };
}
const row = async (w) => (await w.must('listUpcoming', {}, 'alice')).items.find((x) => x.proposalId === w.id);

await t('G01', 'a re-opened release with every answer back: not stuck inside its window, overdue once it closes unplanned', async () => {
  const w = await reopened();
  assert.deepEqual([(await row(w)).stuck, (await row(w)).stuckWhy], [true, 'stalled'], 'nobody has answered yet (12-01 P0-4)');
  for (const [dept, who] of [['engineering', 'alice'], ['security', 'bob'], ['legal', 'carol']]) {
    const p = await w.pv.repo.getProposal(w.id);
    await w.must('keepRequirements', { proposalId: w.id, dept, expectedVersion: p.version }, who);
  }
  const p = await w.pv.repo.getProposal(w.id);
  assert.equal(p.state, 'COLLECTING', 'still waiting for the window');
  assert.ok(p.collectDueAt > w.now(), 'the window is still open');
  let r = await row(w);
  assert.deepEqual([r.stuck, r.stuckWhy], [false, null], 'inside the window it only waits for the time');
  w.advance(p.collectDueAt - w.now() + H); // past the window, and the sweeper has not run
  r = await row(w);
  assert.deepEqual([r.stuck, r.stuckWhy], [true, 'overdue'], 'past its window and not planned: past its time');
  await w.pv.app.handleSweeper();
  assert.notEqual((await w.pv.repo.getProposal(w.id)).state, 'COLLECTING', 'the sweeper plans it');
});

await t('G02', 'a failed "who is waiting" sync is logged as ERROR everywhere it runs, never swallowed', async () => {
  const src = readFileSync(new URL('../src/core/service.js', import.meta.url), 'utf8');
  assert.deepEqual(src.split('\n').filter((l) => /_syncRequests\([^)]*\)\.catch\(\(\) => \{\}\)/.test(l)), [], 'no silent catch is left');
  const w = await reopened();
  const svc = w.pv.app.service;
  const real = svc._syncRequests;
  svc._syncRequests = async () => { throw new Error('store unavailable'); };
  errors.length = 0;
  await svc._syncLogged(w.id, 'plan recovery');
  await svc._syncAfterSweep(w.id);
  svc._syncRequests = real;
  assert.deepEqual(errors, ['ERROR request sync failed after plan recovery: store unavailable', 'ERROR request sync failed after the sweeper: store unavailable']);
});

/** The course team as installed: DEMO-1 waits for step 1 (Robin). */
async function course() {
  const pv = buildPreview({ courseTeam: true, clock: () => Date.parse('2026-12-05T08:00:00Z') });
  await pv.ready;
  return pv;
}

await t('G08', 'the leave form offers the PM once, as both steps, and noting it covers both PM steps', async () => {
  const pv = await course();
  const pat = await mountLive({ user: 'pm_lead', pv });
  await pat.click('People & access');
  const select = all(pat.root, 'select').find((s) => s.attrs['aria-label'] === 'Leave for');
  assert.ok(select, 'the leave form is there');
  const options = all(select, 'option').map((o) => o.textContent.trim());
  assert.equal(options.filter((x) => /^PM/.test(x)).length, 1, `one PM option: ${options.join(' | ')}`);
  assert.ok(options.includes('PM (steps 2 and 3)'));
  assert.ok(!options.includes('PM Cut & Subtitles'));
  const pm = all(select, 'option').find((o) => o.textContent.trim() === 'PM (steps 2 and 3)');
  assert.equal(pm.attrs.value ?? pm.value, 'pm_review', 'the value the server already applies to both PM steps');
  const robin = await mountLive({ user: 'fa_peer', pv });
  await robin.click('People & access');
  const own = all(all(robin.root, 'select').find((s) => s.attrs['aria-label'] === 'Leave for'), 'option').map((o) => o.textContent.trim());
  assert.ok(!own.some((x) => /^PM/.test(x)), 'a role that does not schedule sees no PM row');
  const noted = await pv.ui('setRoleDuty', { role: 'pm_review', from: '2026-12-05', to: '2026-12-05' }, 'pm_lead');
  assert.ok(!noted?.error, `setRoleDuty: ${noted?.error?.message}`);
  const cover = (await pv.ui('getBoard', { heartbeat: false }, 'pm_lead')).cover ?? {};
  assert.deepEqual([...(cover.active ?? [])].sort(), ['pm_final', 'pm_review'], 'one leave covers both PM steps');
});

await t('G09', 'an approval card with no version set has "Add the deliverable", which opens the form under Who signs off', async () => {
  const pv = await course();
  const robin = await mountLive({ user: 'fa_peer', pv });
  const add = all(robin.root, 'button').filter((b) => b.textContent.trim() === 'Add the deliverable');
  assert.equal(add.length, 1, 'one button, in the approval card');
  assert.match(add[0].className, /\bac-veradd\b/);
  await robin.click('Add the deliverable');
  const fold = all(robin.root, 'details').find((d) => d.attrs.id?.startsWith('verfold-'));
  assert.ok(fold, 'the deliverable form exists');
  assert.equal(fold.open === true || fold.attrs.open !== undefined, true, 'and is open');
});

await t('G07', 'with the relay on top, Who signs off folds every step away and keeps assistants, deliverable and dates', async () => {
  const pv = await course();
  const robin = await mountLive({ user: 'fa_peer', pv });
  const card = all(robin.root, 'div').find((d) => d.attrs.role === 'region' && d.attrs['aria-label'] === 'Who signs off');
  assert.ok(card, 'the card is there');
  const fold = all(card, 'details').find((d) => (d.attrs.id ?? '').startsWith('seatrest-') || /All steps ·/.test(all(d, 'summary')[0]?.textContent ?? ''));
  assert.ok(fold, 'one fold for the steps');
  assert.match(all(fold, 'summary')[0].textContent, /^All steps · 0 of 5 approved/);
  const outside = card.kids.filter((k) => k !== fold && k.nodeType === 1);
  assert.ok(!outside.some((k) => /\bseat-grid\b/.test(k.className ?? '')), 'no step row outside the fold');
  assert.ok(!outside.some((k) => /Publish record/.test(k.textContent ?? '')), 'the publish record line is inside the fold');
  assert.match(fold.textContent, /Publish record/);
  assert.ok(all(robin.root, 'div').some((d) => d.attrs.role === 'region' && d.attrs['aria-label'] === 'Where this video is'), 'the relay shows the steps');
  assert.ok(all(card, 'details').some((d) => (d.attrs.id ?? '').startsWith('verfold-')), 'the deliverable form stays in the card');
});

await t('P1-7', 'an assistant\'s draft is one line on the record, not two; a refused draft is still recorded', async () => {
  const pv = await course();
  const id = (await pv.ready).proposalId;
  const before = (await pv.repo.listAudit(id)).length;
  const p = await pv.repo.getProposal(id);
  const sol = (await pv.repo.getLatestArbitration(id)).result.chosen.id;
  const r = await pv.app.service.draftSignOff({ accountId: 'fa_peer', via: 'rovo-mcp', channel: 'mcp' }, { proposalId: id, solutionId: sol, dept: 'peer_fa', expectedVersion: p.version });
  assert.ok(!r?.error, r?.error?.message);
  const added = (await pv.repo.listAudit(id)).slice(before);
  assert.deepEqual(added.map((e) => e.tool), ['sign_off'], `one entry: ${JSON.stringify(added.map((e) => [e.tool, e.result]))}`);
  assert.match(added[0].result, /ack \(draft\)/);
  const report = await pv.ui('getAuditReport', { proposalId: id }, 'pm_lead');
  assert.equal(report.entries.filter((e) => /^Drafted an approval/.test(e.what ?? '')).length, 1, 'one "Drafted an approval" line');
  const p2 = await pv.repo.getProposal(id);
  const wrong = await pv.app.service.draftSignOff({ accountId: 'fa_peer', via: 'rovo-mcp', channel: 'mcp' }, { proposalId: id, solutionId: 'sol_not_this_plan', dept: 'peer_fa', expectedVersion: p2.version }).catch((e) => ({ error: e }));
  assert.ok(wrong?.error || wrong?.ok === false, 'a draft for another plan is refused');
  const last = (await pv.repo.listAudit(id)).at(-1);
  assert.equal(last.tool, 'draft_signoff', 'the refusal is on the record');
});

out(`${failed.length ? 'FAIL' : 'PASS'} review1205.test.js: ${passed} passed${failed.length ? `, failed: ${failed.join(', ')}` : ''}`);
if (failed.length) process.exit(1);
