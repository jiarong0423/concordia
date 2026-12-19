/**
 * The shortened flow (2026-11-09 flow optimisation). Since 2026-12-01 (design decision) both boxes start unticked and the
 * person ticks them:
 *  - opening a request fills in the issue title and suggested departments, and, when ticked, sends the opener's own timing;
 *  - a department that submits with "Approve automatically" ticked approves the plan when it is calculated;
 *  - Legal still confirms by hand.
 * Four departments go from nothing to COMMITTED in five presses (it was nine), each person visiting once (Legal twice).
 */
import assert from 'node:assert/strict';
import { buildPreview } from '../scripts/preview-server.mjs';
import { mountLive, all } from './helpers/fakeDom.js';

const mute = () => { const o = console.log; console.log = (...a) => { if (!String(a[0]).startsWith('INFO')) o(...a); }; console.error = () => {}; console.warn = () => {}; };
mute();
let n = 0;
const ok = (m) => console.log(`  ok ${++n} ${m}`);
const pv = buildPreview({ seed: false });
await pv.ready;
const log = [];
const press = async (who, label, fill) => {
  const p = await mountLive({ user: who, pv });
  p.keepFlow = true;
  if (fill) fill(p);
  const calls = await p.click(label);
  log.push({ who, label, calls: calls.filter((c) => !['getBoard', 'getBoardVersion', 'whoAmI', 'getIssueContext', 'getBlockers', 'getHistory'].includes(c.name)) });
  return p;
};
const tick = (p, t, on = true) => { const l = all(p.root, 'label').find((x) => x.textContent.includes(t) && x.firstChild?.tag === 'input'); assert.ok(l, `no box "${t}"`); l.firstChild.checked = on; };
const field = (p, ph) => all(p.root, 'input').find((e) => (e.attrs.placeholder ?? '').includes(ph));
const box = (p, re) => { const l = all(p.root, 'label').find((x) => re.test(x.textContent) && x.firstChild?.tag === 'input'); assert.ok(l, `no box ${re}`); return l.firstChild; };
const autoOn = (p) => { const b = box(p, /Approve automatically/); assert.equal(b.checked, false, 'automatic approval starts unticked'); b.checked = true; };

// 1. the opener: one press opens the proposal and sends Engineering's timing (approve automatically)
const a = await press('alice', 'Open request', (p) => {
  field(p, 'What is being released').value = 'Launch';
  for (const d of ['Engineering', 'Security', 'Legal', 'Marketing']) tick(p, d);
  assert.ok(all(p.root, 'label').some((l) => /Also send Engineering's timing \(auto-approves\)/.test(l.textContent)), 'the opener is offered to send their timing, and told it approves automatically');
  assert.equal(box(p, /Also send/).checked, false, 'nothing is ticked for the person');
  box(p, /Also send/).checked = true;
});
assert.deepEqual(log[0].calls.map((c) => c.name), ['createProposal', 'submitReleaseWindow']);
assert.equal(log[0].calls[1].payload.autoApprove, true);
ok('with the box ticked, opening the request also sends the opener\'s timing, approving automatically, in one press');

// 2. Security and Marketing submit with the default "Approve automatically"; Legal's form does not offer it
const bob = await press('bob', 'Submit checks', (p) => { tick(p, 'Key rotation'); autoOn(p); });
const carol = await press('carol', 'Submit review', (p) => assert.ok(!all(p.root, 'label').some((l) => /Approve automatically/.test(l.textContent)), 'Legal is never approved automatically'));
await press('maya', 'Submit timing', autoOn);
const p0 = (await pv.repo.listProposalsByState(['PENDING_SIGNOFF']))[0];
assert.ok(p0, 'the plan is calculated');
const arb = await pv.repo.getLatestArbitration(p0.id);
const finals = (await pv.repo.listSignoffs(arb.id)).filter((x) => x.status === 'final' && x.decision === 'ack').map((x) => x.dept).sort();
assert.deepEqual(finals, ['engineering', 'marketing', 'security'], 'every department that approved in advance has signed the plan');
const audit = JSON.stringify(await pv.repo.listAudit(p0.id));
assert.match(audit, /approved-in-advance/);
ok('when the plan is calculated, the three departments that approved in advance sign it (recorded as "approved-in-advance"); Legal waits');

// 3. Legal confirms by hand: committed
await press('carol', 'Approve plan');
assert.equal((await pv.repo.getProposal(p0.id)).state, 'COMMITTED');
const presses = log.length;
assert.equal(presses, 5, `presses: ${presses}`);
ok(`four departments reach COMMITTED in ${presses} presses plus three ticks (was 9 presses); everyone but Legal visits once`);

// 4. an advance approval is used once: a later re-plan asks again
const s = await pv.repo.getSetting(`preapprove:${p0.id}:security`);
assert.equal(s, null, 'the advance approval was used up');
ok('an advance approval counts for the plan it was given for only');
// 5. the form is filled in from what the panel read about the issue (summary as title, suggested departments + your own)
{
  const pv2 = buildPreview({ seed: false });
  await pv2.ready;
  const issueCtx = { source: 'jira-issue', nodes: [{ id: 'issue:DEMO-1', type: 'issue', label: 'Campaign - Website updates', metadata: {} }], edges: [], suggestedDepts: [{ dept: 'marketing', because: ['summary mentions "campaign"'] }, { dept: 'product', because: ['belongs to parent MC-42'] }], deadlineHint: null, goals: [] };
  const fake = { ...pv2, ui: async (call, payload, as) => (call === 'getIssueContext' ? issueCtx : pv2.ui(call, payload, as)) };
  const p = await mountLive({ user: 'alice', pv: fake });
  await p.refresh(); await p.refresh();
  const t = all(p.root, 'input').find((e) => (e.attrs.placeholder ?? '').includes('What is being released'));
  const checked = all(p.root, 'label').filter((l) => l.firstChild?.tag === 'input' && l.firstChild.value && l.firstChild.checked).map((l) => l.firstChild.value).sort();
  assert.equal(t.value, 'Campaign - Website updates');
  assert.deepEqual(checked, ['engineering', 'marketing', 'product'], 'suggested departments plus the opener\'s own');
  assert.match(p.root.textContent, /Filled in from this Jira work item/);
  ok('the open-proposal form is filled in from the issue: its summary as the title, the suggested departments plus your own');
}
// 6. the unticked path: nothing extra is sent and nobody approves in advance
{
  const pv3 = buildPreview({ seed: false });
  await pv3.ready;
  const p = await mountLive({ user: 'alice', pv: pv3 });
  p.keepFlow = true;
  field(p, 'What is being released').value = 'Plain';
  tick(p, 'Engineering'); tick(p, 'Security'); tick(p, 'Legal', false);
  const opened = (await p.click('Open request')).filter((c) => /^(create|submit)/.test(c.name)).map((c) => c.name);
  assert.deepEqual(opened, ['createProposal'], 'unticked: only the request is opened');
  const e = await mountLive({ user: 'alice', pv: pv3 });
  e.keepFlow = true;
  const t = (await e.click('Submit timing')).find((c) => c.name === 'submitReleaseWindow');
  assert.equal(t.payload.autoApprove, undefined);
  const b = await mountLive({ user: 'bob', pv: pv3 });
  b.keepFlow = true;
  tick(b, 'Key rotation');
  const c = (await b.click('Submit checks')).find((x) => x.name === 'submitRequiredChecks');
  assert.equal(c.payload.autoApprove, undefined);
  const open = (await pv3.repo.listProposalsByState(['PENDING_SIGNOFF']))[0];
  assert.ok(open, 'the plan is calculated');
  const signed = await pv3.repo.listSignoffs((await pv3.repo.getLatestArbitration(open.id)).id);
  assert.deepEqual(signed, [], 'nobody has approved in advance');
  ok('with the boxes left unticked, only what was pressed is sent and every department approves by hand');
}
// 7. a tick survives the panel redrawing itself, and is not carried to another person
{
  const pv4 = buildPreview({ seed: false });
  await pv4.ready;
  await pv4.app.service.createProposal({ accountId: 'alice', via: 't', channel: 'ui' }, { issueKey: 'DEMO-1', title: 'Redraw', requiredDepts: 'engineering,security' });
  const p = await mountLive({ user: 'alice', pv: pv4 });
  p.keepFlow = true;
  const first = box(p, /Approve automatically/);
  first.checked = true;
  await Promise.all((first.listeners.change ?? []).map((f) => f({ target: first })));
  await p.click('All releases');
  await p.click('Board');
  assert.notEqual(box(p, /Approve automatically/), first, 'the page was drawn again');
  assert.equal(box(p, /Approve automatically/).checked, true, 'the person\'s own tick is kept');
  const other = await mountLive({ user: 'bob', pv: pv4 });
  assert.equal(box(other, /Approve automatically/).checked, false);
  ok('a tick a person made is kept across redraws; it is never ticked for anyone else');
}
console.log('PASS panel.flow.test.js');
process.exit(0);
