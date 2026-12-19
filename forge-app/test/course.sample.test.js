/**
 * The first run of the installed app (course team): "Try sample" opens one video with its sign-off chain, one suggested
 * requirement is used and sent, and the chain is then signed one role at a time, sent back once, and finished.
 * Runs the real panel against the real backend on the in-memory preview.
 */
import assert from 'node:assert/strict';
import { buildPreview } from '../scripts/preview-server.mjs';
import { mountLive, all } from './helpers/fakeDom.js';

let n = 0;
const ok = (m) => console.log(`  ok ${++n} ${m}`);
const pv = buildPreview({ seed: false, courseTeam: true });
const page = await mountLive({ user: 'admin', pv });
const text = () => page.root.textContent;

assert.ok(text().includes('Five sign-offs in order for each course video'), text().slice(0, 300));
await page.click('Try sample');
const board = async () => (await pv.ui('getBoard', {}, 'admin')).proposals.at(-1);
let p = await board();
assert.equal(p.title, 'Sample: Weekly Market Video #1');
assert.deepEqual(p.requiredDepts, ['peer_fa', 'pm_review', 'pm_final', 'director', 'manager_two']);
assert.equal(p.state, 'COLLECTING', JSON.stringify(p.depts));
assert.deepEqual(Object.entries(p.depts).filter(([, v]) => v === 'WAITING').map(([d]) => d), ['peer_fa', 'pm_final', 'director'], 'three cross-role requirements are left as verified suggestions');
assert.ok(text().includes('The final cut and its subtitles are checked by a person'), 'the suggested sentence is on screen');
assert.ok(!/Legal|Engineering|Security/.test(text()), 'no general departments in the course sample');
assert.ok(!all(page.root, 'label').some((l) => /^\s*(GDPR impact review|DPIA)\s*$/.test(l.textContent)), 'no privacy review boxes on a course team form');
ok('Try sample opens one course video with two requirements sent and three sample suggestions');

for (const [dept, btn] of [['peer_fa', 'Submit checks'], ['pm_final', 'Submit checks'], ['director', 'Submit review']]) {
  const block = all(page.root, 'div').find((d) => d.attrs['data-dept'] === dept && d.className === 'deptpanel');
  await page.click('Use draft', { where: block });
  const block2 = all(page.root, 'div').find((d) => d.attrs['data-dept'] === dept && d.className === 'deptpanel');
  await page.click(btn, { where: block2 });
}
p = await board();
assert.equal(p.state, 'PENDING_SIGNOFF', JSON.stringify(p.depts));
assert.equal(p.signoffChain.currentDept, 'peer_fa');
assert.ok(text().includes('Who signs off') && text().includes('1. Peer Instructor') && text().includes('Cross-review') && text().includes('6. Publish record'), 'the seat map names each step by its role, with the activity beside it');
// Two team tabs, one job each: Status (who is here) and Progress (how far along); nothing is shown that nobody entered
// The proposal sections; the parts of Now are inner tabs of their own (subtab), checked in panel.study1205.test.js.
const tabs = () => all(page.root, 'button').filter((b) => b.attrs.role === 'tab' && !/\bsubtab\b/.test(b.className || '')).map((b) => b.textContent.trim());
assert.deepEqual(tabs(), ['Now', 'Status', 'Progress & meetings', 'Context', 'Record']);
const tabpanel = (id) => all(page.root, 'div').find((d) => d.attrs.id === `panel-${id}`);
assert.ok(!all(tabpanel('now'), 'table').some((t) => /roster/.test(t.className)), 'the team tables are not on Now');
const table = (name) => all(page.root, 'table').find((t) => String(t.attrs['aria-label']).startsWith(name));
const rowOf = (name, label) => all(table(name), 'tr').find((r) => all(r, 'th').some((h) => h.textContent.includes(label)));
const person = (label) => rowOf('Status', label).textContent;
const progressOf = (label) => rowOf('Progress', label).textContent;
const control = (tag, name) => all(page.root, tag).find((e) => e.attrs['aria-label'] === name);
const hidden = () => ['now', 'status', 'progress', 'context', 'record'].filter((id) => !tabpanel(id).hidden);
await page.click('Status');
assert.deepEqual(hidden(), ['status']);
assert.equal(all(table('Status'), 'tr').length, 8, 'a header and seven roles');
assert.equal(all(table('Progress'), 'tr').length, 8);
assert.ok(person('Video editor (external cut)'), 'the office view includes the external editor');
const teamText = () => `${tabpanel('status').textContent} ${tabpanel('progress').textContent}`;
const pills = () => ['status', 'progress'].flatMap((id) => all(tabpanel(id), 'span')).filter((x) => /\bpill\b/.test(x.className)).map((x) => x.textContent.trim());
assert.ok(!/\d+%|On duty|Day Off|Ahead|Behind|Covering now/.test(teamText()) && pills().every((x) => ['Fix now', 'Act soon', 'In time'].includes(x)) && !all(page.root, 'progress').length, `nothing entered, nothing claimed: ${teamText().slice(0, 300)}`);
assert.ok(person('Director').includes('—') && progressOf('Director').includes('—'));
await page.click('Progress & meetings');
assert.deepEqual(hidden(), ['progress']);
control('select', 'Progress for').value = 'video_editor';
control('input', 'Progress in percent').value = '60';
await page.click('Save progress');
const entered = (await board()).officeProgress.video_editor;
assert.equal(entered.progress, 60);
assert.equal(entered.hasBuffer, false);
assert.deepEqual(hidden(), ['progress'], 'saving keeps the person on the same tab');
assert.ok(progressOf('Video editor').includes('60%'), progressOf('Video editor'));
assert.ok(!/Ahead|Behind|On pace|time used/.test(tabpanel('progress').textContent), 'entered progress is never turned into a verdict; only the PM’s step target dates give ahead or behind');
assert.match(tabpanel('progress').textContent, /No step target dates set, so no ahead or behind is shown/);
assert.ok(/1 of 7 entered/.test(tabpanel('progress').textContent));
await page.click('Status');
// Leave is announced in advance, with dates, on People & access (design 2026-12-04); Status points there and shows the result.
assert.ok(!control('select', 'Leave for') && /Leave is noted under\s*People & access/.test(tabpanel('status').textContent), 'the leave form is no longer on Status');
const today = new Date().toISOString().slice(0, 10);
const later = new Date(Date.now() + 40 * 86400_000).toISOString().slice(0, 10);
await page.click('People & access');
const region = (name) => all(page.root, 'div').find((d) => d.attrs.role === 'region' && d.attrs['aria-label'] === name);
assert.ok(region('Note leave').textContent.includes(`Leave days are UTC (Coordinated Universal Time) dates, which can differ from your local date. Today in UTC is ${today}.`), 'the form says which day is today for leave');
assert.match(region('People and leave').textContent, /Step 4 · Release sign-off\s*no deputy/, 'roles without a deputy say so on the leave grid');
control('select', 'Leave for').value = 'director';
control('input', 'First day of leave').value = today;
control('input', 'Last day of leave').value = later;
await page.click('Note leave');
assert.deepEqual([(await pv.ui('getBoard', {}, 'admin')).dutyRoster.director.from, (await pv.ui('getBoard', {}, 'admin')).dutyRoster.director.to], [today, later]);
assert.match(region('People and leave').textContent, /On leave [A-Z][a-z]{2} \d{1,2} to [A-Z][a-z]{2} \d{1,2} · no deputy/, 'the grid shows the leave and that nobody covers it');
await page.click('Board');
await page.click('Status');
assert.ok(person('Director').includes('Day Off') && person('Director').includes('No deputy: finish before the leave'), person('Director'));
assert.ok(/1 away before release/.test(tabpanel('status').textContent));
// who may write: the role itself, the PM who arranges leave, an administrator; nobody else
const code = async (call, payload, who) => (await pv.ui(call, payload, who)).error?.code ?? 'ok';
const pid = (await board()).proposalId;
assert.equal(await code('setRoleDuty', { role: 'director', clear: true }, 'visitor'), 'E_FORBIDDEN');
assert.equal(await code('setRoleDuty', { role: 'director', from: today, to: today }, 'fa_peer'), 'E_FORBIDDEN');
assert.equal(await code('setRoleDuty', { role: 'peer_fa', from: later, to: later }, 'pm_lead'), 'ok', 'the PM notes leave for the team');
assert.equal(await code('setRoleDuty', { role: 'nobody_here', from: today, to: today }, 'admin'), 'E_SCHEMA');
assert.equal(await code('setRoleDuty', { role: 'director', from: '2026-13-40', to: '2026-13-41' }, 'admin'), 'E_SCHEMA');
assert.equal(await code('setRoleDuty', { role: 'director', from: later, to: today }, 'admin'), 'E_SCHEMA');
assert.equal(await code('setRoleProgress', { proposalId: pid, role: 'director', progress: 90 }, 'pm_lead'), 'E_FORBIDDEN', 'arranging leave does not let the PM type another role\'s progress');
assert.equal(await code('setRoleProgress', { proposalId: pid, role: 'director', progress: 90 }, 'director'), 'ok');
assert.equal(await code('setRoleProgress', { proposalId: pid, role: 'director', progress: 101 }, 'director'), 'E_SCHEMA');
assert.equal(await code('setRoleProgress', { proposalId: pid, role: 'director', progress: 10 }, 'visitor') === 'ok', false);
await page.click('People & access');
control('select', 'Leave for').value = 'director';
await page.click('Remove leave');
assert.equal((await pv.ui('getBoard', {}, 'admin')).dutyRoster.director, undefined);
await page.click('Board');
// the sample's sentences claim no check
assert.ok(!/Quote checked|altered quote|exact sentence matched/i.test(text()), 'no verification is claimed for sample sentences');
await page.click('Now');
await page.click('Try 2h review');
assert.ok(text().includes('Nothing was saved.'), 'what-if panel entry tests earlier delivery without mutating state');
const approveButtons = () => all(page.root, 'button').filter((b) => /^Approve plan$|^Confirm approval$/.test(b.textContent.trim()));
assert.equal(approveButtons().length, 1, 'only the role whose turn it is can sign, even for a person holding all five');
ok('three sample drafts start the chain; team status shows only entered facts, leave in advance, and who may write; one sign button');

assert.equal(p.signoffChain.steps[0].notified, true, 'the first role was told when its turn came');
assert.ok(/not marked received/i.test(text()) && text().includes('Only the person in this role approves'));
// The turn is one card under the relay (design 2026-12-04): told, Got it, the version, then the one solid button.
const card = () => all(page.root, 'div').find((d) => /\bactcard\b/.test(d.className));
assert.ok(card() && /Notified/.test(card().textContent) && /Got it/.test(card().textContent) && /Approve plan/.test(card().textContent) && /Send back/.test(card().textContent), card()?.textContent.slice(0, 300));
assert.deepEqual(all(page.root, 'button').filter((b) => /\bprimary\b/.test(b.className)).map((b) => b.textContent.trim()), ['Approve plan'], 'one solid button, in the card');
// The relay (design 2026-12-04) names one step only: the current one.
assert.match(text(), /Step 1 of 5 · Cross-review/, 'the status line names the current step only');
assert.equal(all(page.root, 'li').filter((li) => li.getAttribute?.('aria-current') === 'step').length, 1, 'one step is current on the relay');
await page.click('Got it');
p = await board();
assert.equal(p.signoffChain.steps[0].seenBy, 'admin');
assert.equal(p.signoffChain.currentDept, 'peer_fa', 'receiving signs nothing');
assert.ok(/received by/i.test(card().textContent) && !all(page.root, 'button').some((b) => b.textContent.trim() === 'Got it'));
ok('the current role is notified, marks the turn received, and still has to sign');

// The approval card says which file the person approves; with none bound it says so, and a bound version appears after a refresh.
await page.click('Now');
assert.match(text(), /File to review\s*No file chosen yet/, 'the approval card says that no version is bound');
const bound = await pv.ui('setDeliverableVersion', { proposalId: p.proposalId, label: 'Script v2', url: 'https://docs.example.test/vid/v2' }, 'admin');
assert.equal(bound.error, undefined, JSON.stringify(bound));
await page.fire('visibilitychange');
await page.refresh();
const approveCard = all(page.root, 'div').find((d) => /\bapprove\b/.test(d.className) && /Approve as/.test(d.textContent));
assert.ok(approveCard && /File to review\s*Script v2/.test(approveCard.textContent) && /Open link/.test(approveCard.textContent), `the approval card shows the bound version and its link: ${approveCard?.textContent.slice(0, 300)}`);
ok('the approval card shows the bound deliverable version and link, or says none is set');

await page.click('Approve plan');
p = await board();
assert.equal(p.signoffChain.currentDept, 'pm_review');
assert.equal(p.signoffChain.steps[0].status, 'signed');
// Changing the bound version voids the signature just given, so the first press only asks; nothing is sent until the second.
{
  const field = (name) => all(page.root, 'input').find((e) => e.attrs['aria-label'] === name);
  assert.ok(field('Name of the file'), 'the deliverable form is on the seat map');
  // The form starts from what is bound, so changing only the label cannot silently drop the link.
  assert.equal(field('Name of the file').value, 'Script v2', 'the label box is pre-filled');
  assert.equal(field('Link to the file').value, 'https://docs.example.test/vid/v2', 'the link box is pre-filled');
  field('Name of the file').value = 'Script v2b';
  let renamed = await page.click('Save file');
  assert.ok(!renamed.some((c) => c.name === 'setDeliverableVersion'), 'a changed label asks first');
  assert.match(page.toast(), /Change: name Script v2 → Script v2b\./, 'the question names the change');
  assert.ok(!/link/.test(page.toast()), 'the link is untouched, so the question does not mention it');
  await new Promise((r) => setTimeout(r, 6300));
  // A link that differs only by a trailing slash is a change for the server, so it must ask too.
  field('Name of the file').value = 'Script v2';
  field('Link to the file').value = 'https://docs.example.test/vid/v2/';
  let sent = await page.click('Save file');
  assert.ok(!sent.some((c) => c.name === 'setDeliverableVersion'), 'a link changed by a trailing slash also asks first');
  assert.match(page.toast(), /cancels 1 approval\(s\) or draft\(s\) and restarts step 1/);
  assert.ok(page.buttons().some((b) => b.textContent.trim() === 'Confirm'), 'the same button now reads Confirm');
  await new Promise((r) => setTimeout(r, 6300)); // the question lapses by itself
  field('Name of the file').value = 'script-v3';
  field('Link to the file').value = 'https://docs.example.test/vid/v2';
  sent = await page.click('Save file');
  assert.ok(!sent.some((c) => c.name === 'setDeliverableVersion'), 'the first press sends nothing');
  assert.match(page.toast(), /cancels 1 approval\(s\) or draft\(s\) and restarts step 1/);
  assert.equal((await board()).deliverableVersion.label, 'Script v2', 'the bound version is unchanged until confirmed');
  ok('changing a bound version asks for a second press before it voids an approval');
}
const why = all(page.root, 'input').find((e) => e.attrs.placeholder === 'Why is it sent back?' && String(e.attrs['aria-label'] ?? e.attrs.placeholder).length);
assert.ok(why, 'the send-back box asks why');
await page.click('Send back');
assert.match(page.toast(), /Give a reason for sending it back/);
const box = all(page.root, 'div').find((d) => d.attrs['data-dept'] === 'pm_review' && d.className === 'deptpanel');
// Grey guard: with no reason written the button shows it is off and a grey line says why; writing the reason lifts it.
const sendBtn = all(box, 'button').find((x) => x.textContent.trim() === 'Send back' && x.className.includes('danger'));
assert.equal(sendBtn.attrs['aria-disabled'], 'true', 'the send-back button is greyed while the reason is empty');
assert.ok(/Write the reason first\./.test(box.textContent), 'a grey line says why');
const whyBox = all(box, 'input').find((e) => e.attrs.placeholder === 'Why is it sent back?');
whyBox.value = 'A number in the script needs a source';
for (const f of whyBox.listeners.input ?? []) f({});
assert.equal(sendBtn.attrs['aria-disabled'], undefined, 'writing a reason lifts the grey');
assert.ok(!/Write the reason first\./.test(box.textContent), 'the grey line goes');
all(box, 'input').find((e) => e.attrs.placeholder === 'Why is it sent back?').value = 'A number in the script needs a source';
await page.click('Send back', { where: box });
p = await board();
assert.equal(p.signoffChain.currentDept, null, 'nobody can sign the version that was just sent back');
assert.equal(p.signoffChain.rework?.by, 'pm_review');
assert.match(page.root.textContent, /Ready for review/);
assert.ok(/\bac-bad\b/.test(card().className) && /A number in the script needs a source/.test(card().textContent) && /1 approval cancelled · starts again at step 1/.test(card().textContent), card().textContent.slice(0, 300));
assert.deepEqual(all(page.root, 'button').filter((b) => /\bprimary\b/.test(b.className)).map((b) => b.textContent.trim()), ['Ready for review'], 'sent back: Ready for review is the one solid button, in the card');
const ready = await page.click('Ready for review');
assert.ok(ready.some((c) => c.name === 'readyForReview' && c.ok), JSON.stringify(ready));
p = await board();
assert.equal(p.signoffChain.currentDept, 'peer_fa');
assert.equal(p.signoffChain.voided.length, 1);
ok('the panel sends it back with a reason: approvals wait for the new work, the earlier signature is voided, and step 1 opens again on "Ready for review"');

for (const dept of ['peer_fa', 'pm_review', 'pm_final', 'director', 'manager_two']) {
  p = await board();
  assert.equal(p.signoffChain.currentDept, dept);
  const r = await pv.ui('signOff', { proposalId: p.proposalId, solutionId: p.arbitration.chosen.id, dept, decision: 'ack', expectedVersion: p.version }, 'admin');
  assert.ok(!r.error, JSON.stringify(r));
}
p = await board();
assert.equal(p.state, 'COMMITTED');
assert.equal(p.signoffChain.steps.at(-1).status, 'to_record');
assert.ok(p.outcome.plan.tasks.some((t) => t.dept === 'pm_review' && t.title === 'Publish the video, then record the result'));
ok('five sign-offs in order decide the plan; publishing is left to the PM as a task');
console.log('PASS course.sample.test.js');
