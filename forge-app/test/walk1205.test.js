/**
 * The production walk of 2026-12-05 (the walk notes are internal): one person holds every course role, as a judge on
 * a fresh install does. Checks the fixes for what that walk found: the send-back reason is on the issue at once, the
 * sample says it is a sample sentence, a release published early leaves the open list for "Recently released", the
 * "Publish and record" task counts as done once the result is recorded, the "Release moved" line keeps its place while
 * requirements come in, and the record table keeps its What column readable.
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { buildPreview } from '../scripts/preview-server.mjs';
import { mountLive, all } from './helpers/fakeDom.js';

const out = console.log.bind(console);
console.log = () => {}; console.warn = () => {}; console.info = () => {};
let passed = 0;
const failed = [];
async function t(id, name, fn) {
  try { await fn(); passed += 1; out(`  ok ${id} ${name}`); } catch (e) { failed.push(id); out(`  FAIL ${id} ${name}\n    ${String(e?.message ?? e).split('\n').slice(0, 3).join('\n    ')}`); }
}

const posted = [];
const pv = buildPreview({ seed: false, courseTeam: true, onNotify: (x) => posted.push(x) });
const page = await mountLive({ user: 'admin', pv });
const board = async () => (await pv.ui('getBoard', {}, 'admin')).proposals.at(-1);
const must = async (call, payload) => { const r = await pv.ui(call, payload, 'admin'); assert.ok(!r?.error, `${call}: ${r?.error?.message}`); return r; };
const sign = async (dept, decision = 'ack', reason) => {
  const p = await board();
  return must('signOff', { proposalId: p.proposalId, solutionId: p.arbitration.chosen.id, dept, decision, expectedVersion: p.version, ...(reason ? { reason, newConstraintsJson: JSON.stringify([{ kind: 'soft', type: 'release_asap', horizon_hours: 96, weight: 0.1 }]) } : {}) });
};

await page.click('Try sample');

await t('W3', 'the sample draft says it comes from a sample sentence, never a comment', async () => {
  const block = all(page.root, 'div').find((d) => d.attrs['data-dept'] === 'peer_fa' && d.className === 'deptpanel');
  await page.click('Use draft', { where: block });
  const text = page.root.textContent;
  assert.match(text, /From the sample sentence/);
  assert.doesNotMatch(text, /From the sample comment/);
});

await t('W2', 'while requirements come in, the "Release moved" line has a kept place (an empty slot) above the work', async () => {
  const p = await board();
  assert.equal(p.state, 'COLLECTING');
  const slot = all(page.root, 'div').find((d) => /\bchanged\b/.test(d.className) && /\bslot\b/.test(d.className));
  assert.ok(slot, 'the empty slot is there before anything moved');
  assert.equal(slot.attrs['aria-hidden'], 'true');
  const css = readFileSync(new URL('../static/ui/src/styles.css', import.meta.url), 'utf8');
  assert.match(css, /\.changed\.slot\s*\{\s*visibility:\s*hidden;/);
});

for (const [dept, btn] of [['peer_fa', 'Submit checks'], ['pm_final', 'Submit checks'], ['director', 'Submit review']]) {
  const block = all(page.root, 'div').find((d) => d.attrs['data-dept'] === dept && d.className === 'deptpanel');
  if (all(block, 'button').some((b) => b.textContent.trim() === 'Use draft')) await page.click('Use draft', { where: block });
  const block2 = all(page.root, 'div').find((d) => d.attrs['data-dept'] === dept && d.className === 'deptpanel');
  await page.click(btn, { where: block2 });
}

await t('W7', 'a send-back puts its reason on the issue at once, even when one person holds every role', async () => {
  assert.equal((await board()).state, 'PENDING_SIGNOFF');
  await sign('peer_fa');
  // As on a fresh install with one person: nobody else on the issue or in any role, so there is no one to mention.
  const svc = pv.app.service;
  const [ip, pp] = [svc._issuePeople, svc._people];
  svc._issuePeople = async () => [];
  svc._people = async () => [];
  posted.length = 0;
  try { await sign('pm_review', 'reject', 'Subtitles are out of sync in the second half'); } finally { svc._issuePeople = ip; svc._people = pp; }
  const back = posted.find((x) => /was sent back by/.test(x.text));
  assert.ok(back, `a sent-back comment: ${JSON.stringify(posted.map((x) => x.text.slice(0, 60)))}`);
  assert.match(back.text, /Subtitles are out of sync in the second half/);
  assert.deepEqual(back.to, [], 'nobody else to mention, and the comment is still posted');
});

await t('W10', 'after the chain is signed and the video published early, the "Publish and record" task counts as done', async () => {
  await must('readyForReview', { proposalId: (await board()).proposalId });
  for (const dept of ['peer_fa', 'pm_review', 'pm_final', 'director', 'manager_two']) await sign(dept);
  const p = await board();
  assert.equal(p.state, 'COMMITTED');
  await must('recordResult', { proposalId: p.proposalId, result: 'as_planned', note: '' });
  const h = await must('getHistory', { proposalId: p.proposalId });
  const cur = h.outcome ?? {};
  const tasks = cur.tasks ?? [];
  const pub = tasks.find((x) => /Publish the video/.test(x.title ?? ''));
  assert.ok(pub, `the publish task is listed: ${JSON.stringify(cur).slice(0, 400)}`);
  assert.equal(pub.state, 'done', JSON.stringify(pub));
  assert.equal(pub.doneAtFrom, 'result');
});

await t('W12', 'a release published early leaves the open list and is named under "Recently released"', async () => {
  const u = await must('listUpcoming', {});
  const id = (await board()).proposalId;
  assert.ok(!u.items.some((x) => x.proposalId === id), 'not counted as open (nor "In 7 days")');
  const r = (u.recent ?? []).find((x) => x.proposalId === id);
  assert.ok(r, 'named under Recently released');
  assert.equal(r.label, 'published early');
});

await t('W11', 'the record table shows a short time and keeps a minimum width for What', async () => {
  const src = readFileSync(new URL('../static/ui/src/panel.js', import.meta.url), 'utf8');
  assert.match(src, /h\('table', \{ class: 'rectable'/);
  const css = readFileSync(new URL('../static/ui/src/styles.css', import.meta.url), 'utf8');
  assert.match(css, /\.rectable td:last-child\s*\{\s*min-width:\s*14em;/);
});

out(`${failed.length ? 'FAIL' : 'PASS'} walk1205.test.js: ${passed} passed${failed.length ? `, failed: ${failed.join(', ')}` : ''}`);
if (failed.length) process.exit(1);
