/**
 * The step line and the one solid button (layout v3, replacing the four-step guide strip): five steps, exactly one of them
 * current while the request moves, and a head button that says what the person looking at the screen should do now. Both
 * follow the real state of the request through its whole life and never disagree with the cards below.
 */
import assert from 'node:assert/strict';
import { buildPreview } from '../scripts/preview-server.mjs';
import { mountLive, all } from './helpers/fakeDom.js';

let n = 0;
const ok = (m) => console.log(`  ok ${++n} ${m}`);
const solo = buildPreview({ seed: false });
const press = async (page, label, opts) => page.click(label, opts);
const guides = (page) => all(page.root, 'div').filter((x) => x.className === 'guide');
const guide = (page) => {
  const found = guides(page);
  assert.equal(found.length, 1, 'exactly one step line');
  return found[0].textContent.replace(/\s+/g, ' ');
};
const steps = (page) => all(guides(page)[0], 'li');
const stepsNow = (page) => steps(page).filter((x) => x.getAttribute('aria-current') === 'step').map((x) => x.textContent.replace(/\s+/g, ' ').trim());
const owing = (page) => all(page.root, 'button').filter((b) => b.attrs['data-owes'] === 'yes').map((b) => b.textContent.trim());
const solid = (page) => page.buttons().filter((b) => /\bprimary\b/.test(b.className)).map((b) => b.textContent.trim());
const field = (page, ph) => all(page.root, 'input').find((e) => (e.attrs.placeholder ?? '').includes(ph));

const adm = await mountLive({ user: 'admin', pv: solo });
await press(adm, 'Try sample');

// 1. collecting
{
  const g = guide(adm);
  assert.deepEqual(steps(adm).map((x) => x.kids[1].textContent), ['Opened', 'Requirements', 'Plan', 'Approval', 'Release']);
  assert.match(g, /Opened Site admin/);
  assert.match(g, /Requirements 0 of 3 in · waiting: Engineering, Security \+1/);
  assert.deepEqual(solid(adm), ['Add requirements'], 'the one solid button says what to do now');
  assert.deepEqual(owing(adm), ['Engineering', 'Security', 'Legal'], 'the department cards in the graph name them');
  assert.equal(stepsNow(adm).length, 1);
  assert.match(stepsNow(adm)[0], /^Requirements/);
  assert.deepEqual(steps(adm).map((x) => x.className), ['g-done', 'g-now', 'g-next', 'g-next', 'g-next']);
  assert.ok(steps(adm).every((x) => /(done|current step|not yet)$/.test(x.textContent.trim())), 'each step says its state in words, not by shape alone');
  ok('collecting: Requirements is current, 0 of 3 in, those you owe an answer for are marked, one solid button');
}
// 2. one department in
await press(adm, 'Submit timing');
{
  assert.match(guide(adm), /Requirements 1 of 3 in/);
  assert.deepEqual(owing(adm), ['Security', 'Legal']);
  ok('after Engineering submits: 1 of 3 in, and Engineering is no longer among those you owe an answer for');
}
// 3. plan ready, waiting for approvals
const lab = all(adm.root, 'label').find((x) => x.textContent.includes('Key rotation') && x.firstChild?.tag === 'input');
lab.firstChild.checked = true;
await press(adm, 'Submit checks');
await press(adm, 'Submit review');
{
  assert.match(guide(adm), /Approval 0 of 3 approved/);
  // The one solid button does the work: the approval on screen. The head's button only leads there.
  assert.deepEqual(solid(adm).filter((x) => x !== 'Approve plan'), []);
  assert.ok(adm.buttons().some((b) => b.textContent.trim() === 'Review plan' && /\bquiet\b/.test(b.className)));
  assert.equal(stepsNow(adm).length, 1);
  assert.match(stepsNow(adm)[0], /^Approval/);
  ok('plan ready: Approval is current and the solid button asks for a review');
}
// 4. decided
for (let i = 0; i < 3; i++) await press(adm, 'Approve plan', { nth: 0 });
{
  const g = guide(adm);
  assert.match(g, /Approval 3 of 3 approved/);
  assert.match(g, /Release .*0 of \d+ checks have a link/);
  assert.equal(stepsNow(adm).length, 1);
  assert.match(stepsNow(adm)[0], /^Release(?!d)/);
  assert.deepEqual(solid(adm), [], 'before the release time there is nothing to press in the head');
  assert.match(adm.root.textContent, /Follow-up tasks/);
  assert.doesNotMatch(adm.root.textContent, /Released|What happened after/);
  ok('decided: Approval is complete, Release is current until its time passes, and the follow-up is on the page');
}
// 5. a closed request
{
  const adm2 = await mountLive({ user: 'admin', pv: solo });
  field(adm2, 'What is being released').value = 'Second one';
  await press(adm2, 'Open request');
  const wd = field(adm2, 'Why is it being withdrawn?');
  wd.value = 'Opened by mistake';
  await Promise.all((wd.listeners.input ?? []).map((f) => f()));
  await press(adm2, 'Withdraw');
  await press(adm2, 'Confirm');
  assert.equal(guides(adm2).length, 0, 'a closed request shows no steps');
  assert.match(adm2.root.textContent, /Withdrawn: Opened by mistake\./);
  assert.ok(!all(adm2.root, 'li').some((x) => x.getAttribute('aria-current') === 'step'), 'no step is current');
  assert.ok(!all(adm2.root, 'div').some((x) => (x.className ?? '').includes('confluence')) && !all(adm2.root, 'button').some((b) => b.attrs.role === 'tab'), 'no graph and no tabs');
  assert.deepEqual(solid(adm2), ['New request'], 'the one button starts again');
  ok('withdrawn: one line that says so, no steps, graph or tabs, and one button for a new request');
}
console.log('PASS guide.strip.test.js');
