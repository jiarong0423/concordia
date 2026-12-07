/**
 * Panel candidates L1-L4 from the competitor panel study of 2026-12-05 (an internal note, sections
 * four and five), approved by the owner the same day:
 *   L1 the relay head is one conclusion sentence plus one status dot, the step stays the grey line under it;
 *   L2 every relay step has a short grey word (Signed hh:mm, Waiting) and a Next line says only what is still missing;
 *   L3 "Release moved" has one fixed line under Time left, kept empty until the release moves;
 *   L4 the seat is explained in plain words the first time, with different verbs for the assistant and the person.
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
  try { await fn(); passed += 1; out(`  ok ${id} ${name}`); } catch (e) { failed.push(id); out(`  FAIL ${id} ${name}\n    ${String(e?.message ?? e).split('\n').slice(0, 8).join('\n    ')}`); }
}

const pv = buildPreview({ seed: false, courseTeam: true });
const page = await mountLive({ user: 'admin', pv });
const board = async () => (await pv.ui('getBoard', {}, 'admin')).proposals.at(-1);
const must = async (call, payload) => { const r = await pv.ui(call, payload, 'admin'); assert.ok(!r?.error, `${call}: ${r?.error?.message}`); return r; };
const reload = async () => { await page.click('Board'); };
const LABEL = 'study-verifier';
const byClass = (tag, re) => all(page.root, tag).filter((n) => re.test(n.className || ''));
const txt = (n) => (n?.textContent ?? '').replace(/\s+/g, ' ').trim();

await page.click('Try sample');
// Every role the sample left a draft for uses it and sends its requirements; that completes the request.
const labels = (block) => all(block, 'button').map((b) => b.textContent.trim());
const submitOf = (block) => labels(block).find((x) => /^Submit /.test(x)) ?? null;
const panels = () => all(page.root, 'div').filter((d) => d.className === 'deptpanel');
for (let left = (await board()).requiredDepts.length; left > 0; left -= 1) {
  const block = panels().find((d) => labels(d).includes('Use draft'));
  if (!block) break;
  const dept = block.attrs['data-dept'];
  await page.click('Use draft', { where: block });
  const ready = panels().find((d) => d.attrs['data-dept'] === dept);
  await page.click(submitOf(ready), { where: ready });
}

await t('L1', 'the relay head is one conclusion sentence with a status dot beside it; the step is the grey line', async () => {
  assert.equal((await board()).state, 'PENDING_SIGNOFF');
  const say = byClass('span', /\brl-say\b/)[0];
  assert.ok(say, 'conclusion sentence');
  assert.equal(txt(say), 'Your turn: approve the plan');
  const dot = byClass('span', /\brl-dot\b/)[0];
  assert.ok(dot, 'status dot');
  assert.match(dot.className, /\bd-accent\b/);
  assert.equal(txt(dot), 'Waiting for you');
  assert.match(txt(byClass('p', /\brl-sub\b/)[0]), /^Step 1 of 5 · /);
});

await t('L2a', 'with no deliverable version, Next says to set it first, then who approves', async () => {
  const next = byClass('p', /\brl-next\b/)[0];
  assert.ok(next, 'Next line under the relay');
  assert.match(txt(next), /^Next set the deliverable version, then you approve /);
  const words = byClass('li', /\brl-node\b/).map((li) => (all(li, 'em')[0] ? txt(all(li, 'em')[0]) : null));
  assert.equal(words[0], 'Your turn');
  assert.ok(words.slice(1, 5).every((w) => w === 'Waiting'), `later steps say Waiting: ${words.join(' | ')}`);
});

await t('T1', 'Now holds its parts as inner tabs: one list, its own panel shown, a jump reveals the part that holds it', async () => {
  const lists = all(page.root, 'div').filter((d) => d.attrs.role === 'tablist');
  const inner = lists.find((d) => d.attrs['aria-label'] === 'Parts of Now');
  assert.ok(inner, 'an inner tab list inside Now');
  assert.equal(lists.filter((d) => d.attrs['aria-label'] === 'Proposal sections').length, 1, 'still one list of proposal sections');
  const outerNow = all(page.root, 'div').find((d) => d.attrs.id === 'panel-now');
  assert.ok(all(outerNow, 'div').includes(inner), 'the inner list sits in the Now section');
  const tabs = all(inner, 'button');
  assert.ok(tabs.length >= 2);
  const innerPanels = () => all(page.root, 'div').filter((d) => d.attrs.role === 'tabpanel' && /^now-panel-/.test(d.attrs.id ?? ''));
  for (const tab of tabs) {
    const before = page.calls.length;
    await page.click(tab.textContent.trim(), { where: inner });
    assert.equal(page.calls.length, before, 'switching asks the backend nothing');
    assert.deepEqual(innerPanels().filter((d) => !d.hidden).map((d) => d.attrs.id), [tab.attrs['aria-controls']]);
  }
  // "Add the deliverable" on the approval card opens the version form, which sits in Who signs off.
  const add = page.buttons().find((b) => b.textContent.trim() === 'Add the deliverable');
  assert.ok(add, 'no version yet, so the card offers to add it');
  {
    await page.click('Add the deliverable');
    const shown = innerPanels().find((d) => !d.hidden);
    assert.ok(all(shown, 'details').some((d) => /^verfold-/.test(d.attrs.id ?? '')), 'the part holding the version form is shown');
  }
});

await t('L2b', 'a signed step shows Signed with its time; Next moves on and drops the version once it is set', async () => {
  let p = await board();
  await must('setDeliverableVersion', { proposalId: p.proposalId, label: 'cut-v1', expectedVersion: p.version });
  p = await board();
  await must('signOff', { proposalId: p.proposalId, solutionId: p.arbitration.chosen.id, dept: 'peer_fa', decision: 'ack', expectedVersion: p.version });
  await reload();
  const first = byClass('li', /\brl-node\b/)[0];
  assert.match(txt(all(first, 'em')[0]), /^Signed \d{1,2}:\d{2}/);
  const next = txt(byClass('p', /\brl-next\b/)[0]);
  assert.doesNotMatch(next, /deliverable version/);
  assert.match(next, /approve/);
});

await t('L3', '"Release moved" has one fixed, hidden line under Time left and is not also in the hero', async () => {
  const tl = all(page.root, 'div').find((d) => /\btimeleft\b/.test(d.className || ''));
  assert.ok(tl, 'Time left is shown');
  const line = all(tl, 'p').find((n) => /\btl-moved\b/.test(n.className || ''));
  assert.ok(line, 'the kept line is inside Time left');
  // Signing step 1 may move the release: then the same line says so; before any move it is the kept, hidden slot.
  if (/\bslot\b/.test(line.className)) assert.equal(line.attrs['aria-hidden'], 'true');
  else { assert.equal(line.attrs.role, 'status'); assert.match(txt(line), /^Release moved /); }
  const elsewhere = all(page.root, 'div').filter((d) => /\bchanged\b/.test(d.className || ''));
  assert.equal(elsewhere.length, 0, 'no second Release moved line above the work');
  const css = readFileSync(new URL('../static/ui/src/styles.css', import.meta.url), 'utf8');
  assert.match(css, /\.timeleft \.changed\.tl-moved \{[^}]*min-height: 16px/);
});

await t('L4', 'the seat is said in plain words; a seated assistant is Checking and the person Approves', async () => {
  assert.match(page.root.textContent, /Seat: an assistant gathers progress and checks this step’s evidence\. Only the person in this role approves\./);
  const p = await board();
  // An assistant seated by the MCP action (the same service call) beside the last sign-off step of this request.
  const dept = p.requiredDepts.at(-1);
  await pv.app.service.takeSeat({ accountId: page.user, via: 'mcp', channel: 'mcp' }, { proposalId: p.proposalId, dept, agentLabel: LABEL });
  await reload();
  const text = page.root.textContent;
  assert.ok(text.includes(LABEL));
  assert.match(text, /Checking/);
  assert.ok(byClass('span', /\bseat-verb\b/).some((n) => txt(n) === 'Approves:'), 'the person side says Approves');
});

await t('C1', 'the hero, the relay and the seat map are containers and lay out by their own width, not the window', async () => {
  const css = readFileSync(new URL('../static/ui/src/styles.css', import.meta.url), 'utf8');
  for (const name of ['hero', 'relay', 'seatmap']) {
    assert.match(css, new RegExp(`\\.${name} \\{[^}]*container: ${name} / inline-size`), `${name} is a named container`);
    assert.match(css, new RegExp(`@container ${name} \\(`), `${name} has its own size rules`);
  }
  assert.doesNotMatch(css, /@media[^{]*\{\s*\.hero > \.work/, 'the action card and Time left no longer switch on the window width');
  assert.doesNotMatch(css, /@media[^{]*\{\s*\.rl-cap/, 'the relay captions no longer switch on the window width');
  assert.doesNotMatch(css, /@media[^{]*\{\s*\.seat-grid\.has-pm-group/, 'the seat map no longer switches on the window width');
});

out(failed.length ? `FAIL panel.study1205.test.js (${failed.join(', ')})` : `PASS panel.study1205.test.js (${passed} checks)`);
if (failed.length) process.exit(1);
