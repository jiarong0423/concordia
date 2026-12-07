/**
 * P4 of the MCP role-assistant review (an internal hand-off note, with the outside reviewer's verdict in
 * the reply note, owner "做" 2026-12-06):
 *   V1 once the seated assistant's fixed checks pass and its approval draft waits, the relay head's dot turns green and
 *      says "Verified by <assistant>" (not only inside Who signs off);
 *   V2 the seat map and the approval card use the same words;
 *   V3 a step with a named approver still shows "Verified by" on the approval card (the route line used to hide it);
 *   V4 after the person confirms, the green dot leaves with the step.
 */
import assert from 'node:assert/strict';
import { buildPreview, COURSE_DEMO_USERS } from '../scripts/preview-server.mjs';
import { COURSE_TEAM_DEPARTMENTS } from '../src/core/departments.js';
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
const LABEL = 'verify-helper';
const byClass = (tag, re) => all(page.root, tag).filter((n) => re.test(n.className || ''));
const txt = (n) => (n?.textContent ?? '').replace(/\s+/g, ' ').trim();


await page.click('Try sample');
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

let p = await board();
assert.equal(p.state, 'PENDING_SIGNOFF');
const dept = p.requiredDepts[0];
// The person who holds the first step in the made-up team, named as its approver: the approval card then takes the route
// branch that used to hide "Verified by" (their own assistant drafted it, so it used to read "Your draft: confirm it here.").
const group = COURSE_TEAM_DEPARTMENTS.find((d) => d.key === dept).group;
const holderId = Object.entries(COURSE_DEMO_USERS).find(([, u]) => u.groups.includes(group))[0];
await must('addApprover', { accountId: holderId, dept });
const me = await mountLive({ user: holderId, pv });
const MCP = { accountId: holderId, via: 'mcp', channel: 'mcp' };
const mine = (tag, re) => all(me.root, tag).filter((n) => re.test(n.className || ''));
const relayDot = () => mine('span', /\brl-dot\b/)[0];
await must('setDeliverableVersion', { proposalId: p.proposalId, label: 'cut-v1', expectedVersion: p.version });
await pv.app.service.takeSeat(MCP, { proposalId: p.proposalId, dept, agentLabel: LABEL });
// The checks to cover come from the role's own requirements, read back through the verify-only call.
p = await board();
const probe = await pv.app.service.draftSignOff(MCP, { proposalId: p.proposalId, solutionId: p.arbitration.chosen.id, dept, verifyOnly: true, expectedVersion: p.version });
assert.equal(probe.drafted, false);
for (const check of probe.verification.requiredChecks.missing) {
  await pv.app.service.attachEvidence(MCP, { proposalId: p.proposalId, dept, check, url: `https://example.com/evidence/${check}`, note: 'checked' });
}
p = await board();
const drafted = await pv.app.service.draftSignOff(MCP, { proposalId: p.proposalId, solutionId: p.arbitration.chosen.id, dept, requireVerified: 'true', expectedVersion: p.version });
assert.equal(drafted.verified, true, JSON.stringify(drafted.verification?.missing));
await me.click('Board');

await t('V1', 'the relay head dot is green and names the assistant that verified the step', async () => {
  const dot = relayDot();
  assert.ok(dot, 'status dot');
  assert.match(dot.className, /\bd-ok\b/);
  assert.equal(txt(dot), `Verified by ${LABEL}`);
  assert.match(txt(mine('span', /\brl-say\b/)[0]), /^Your turn: confirm the approval/);
});

await t('V2', 'the seat map says Verified · ready for the same assistant', async () => {
  const text = me.root.textContent;
  assert.ok(text.includes('Verified · ready'), 'seat pill');
  assert.ok(text.includes(LABEL));
});

await t('V3', 'with a named approver the approval card still says Verified by, not Your draft', async () => {
  const notes = all(me.root, 'p').filter((n) => n.attrs.role === 'note').map(txt);
  assert.ok(notes.some((n) => n.startsWith(`Verified by ${LABEL}`) && n.endsWith(': confirm approval here.')), notes.join(' | '));
  assert.ok(!notes.some((n) => n === 'Your draft: confirm it here.'), 'the route line no longer hides it');
});

await t('V4', 'once the person confirms, the step moves on and the green dot goes with it', async () => {
  await me.click('Confirm approval');
  await me.click('Board');
  const after = await board();
  assert.ok(after.signoffChain.steps.find((s) => s.dept === dept)?.status === 'signed', 'the first step is signed');
  const dot = relayDot();
  assert.doesNotMatch(dot?.className ?? '', /\bd-ok\b/);
  assert.doesNotMatch(txt(dot), /^Verified by /);
});

out(failed.length ? `FAIL panel.verified1206.test.js (${failed.join(', ')})` : `PASS panel.verified1206.test.js (${passed} checks)`);
if (failed.length) process.exit(1);
