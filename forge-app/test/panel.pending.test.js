/**
 * A press that is still waiting for the server says so, also when the screen already shows the expected result
 * (2026-12-03, third review round: an approval could sit for seconds with no sign that anything was happening).
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { buildPreview } from '../scripts/preview-server.mjs';
import { mountLive } from './helpers/fakeDom.js';

const pv = buildPreview({ seed: false });
await pv.ready;
const as = (id) => ({ accountId: id, via: 'seed', channel: 'ui' });
const made = await pv.app.service.createProposal(as('alice'), { issueKey: 'DEMO-1', title: 'Pending case', summary: 'x', requiredDepts: 'engineering,security' });
const first = await pv.app.service.submitTyped('submit_release_window', as('alice'), { proposalId: made.proposalId, expectedVersion: made.version, dept: 'engineering', urgency: 'normal' });
await pv.app.service.submitTyped('submit_required_checks', as('bob'), { proposalId: made.proposalId, expectedVersion: first.version, dept: 'security', checks: 'key_rotation' });

let release;
const held = new Promise((r) => { release = r; });
const slow = { ...pv, ui: async (call, payload, user) => { if (call === 'signOff') await held; return pv.ui(call, payload, user); } };
const page = await mountLive({ user: 'alice', pv: slow });
const approve = page.buttons().find((b) => b.textContent.trim() === 'Approve plan');
assert.ok(approve, `no approve button: ${page.buttons().map((b) => b.textContent.trim()).join(' | ')}`);
const pressed = Promise.all((approve.listeners.click ?? []).map((f) => f({ preventDefault() {} })));
await new Promise((r) => setTimeout(r, 900));
assert.match(page.toast() ?? '', /Working…/, 'a waiting approval must say it is working');
release();
await pressed;
await new Promise((r) => setTimeout(r, 50));
assert.doesNotMatch(page.toast() ?? '', /Working…/, 'the result replaces the waiting notice');
// In Jira the notice is a Jira flag: the waiting one is closed when the answer arrives, and never left behind.
{
  let free;
  const wait = new Promise((r) => { free = r; });
  const flags = [];
  const __notify = (message, error, info) => { const flag = { message, info, closed: false }; flags.push(flag); return { close: async () => { flag.closed = true; } }; };
  const held2 = { ...pv, ui: async (call, payload, user) => { if (call === 'signOff') await wait; return pv.ui(call, payload, user); } };
  const jira = await mountLive({ user: 'bob', pv: held2, ctxExtra: { __notify }, startExtra: ', notify: __notify' });
  const button = jira.buttons().find((b) => b.textContent.trim() === 'Approve plan');
  assert.ok(button, 'no approve button for the second role');
  const done = Promise.all((button.listeners.click ?? []).map((f) => f({ preventDefault() {} })));
  await new Promise((r) => setTimeout(r, 900));
  const working = flags.filter((f) => f.info);
  assert.equal(working.length, 1, 'one waiting flag');
  assert.equal(working[0].closed, false);
  free();
  await done;
  await new Promise((r) => setTimeout(r, 50));
  assert.equal(working[0].closed, true, 'the waiting flag is closed when the answer arrives');
  assert.ok(flags.some((f) => !f.info), 'the result is announced');
  const main = readFileSync(new URL('../static/ui/src/main.js', import.meta.url), 'utf8');
  assert.match(main, /isAutoDismiss: !error && !info/, 'a waiting flag must not dismiss itself');
}
// The first button on a new site makes several calls: it says it is working and takes one press only.
{
  const course = buildPreview({ seed: false, courseTeam: true });
  await course.ready;
  let free;
  const wait = new Promise((r) => { free = r; });
  let creates = 0;
  const held3 = { ...course, ui: async (call, payload, user) => { if (call === 'createProposal') { creates += 1; await wait; } return course.ui(call, payload, user); } };
  const first = await mountLive({ user: 'admin', pv: held3 });
  const sampleButton = () => first.buttons().find((b) => b.textContent.trim() === 'Try sample');
  const press = () => Promise.all((sampleButton().listeners.click ?? []).map((f) => f({ preventDefault() {} })));
  assert.ok(sampleButton(), 'the welcome card offers the sample');
  const button = sampleButton(); // the card is replaced by "Preparing": a second press can still be on its way
  const one = press();
  await new Promise((r) => setTimeout(r, 900));
  assert.match(first.toast() ?? '', /Working…/, 'a waiting Try sample must say it is working');
  assert.equal(sampleButton(), undefined, 'and the button is gone while it works');
  const two = Promise.all((button.listeners.click ?? []).map((f) => f({ preventDefault() {} })));
  await new Promise((r) => setTimeout(r, 100));
  free();
  await Promise.all([one, two]);
  await new Promise((r) => setTimeout(r, 100));
  assert.equal(creates, 1, 'two presses open one sample');
  assert.doesNotMatch(first.toast() ?? '', /Working…/);
}
// A reload in the middle of making the sample (somebody comes back to the tab) shows no half-made form.
{
  const course = buildPreview({ seed: false, courseTeam: true });
  await course.ready;
  let free;
  const wait = new Promise((r) => { free = r; });
  const half = { ...course, ui: async (call, payload, user) => { if (call === 'seedSampleSuggestions') await wait; return course.ui(call, payload, user); } };
  const page = await mountLive({ user: 'admin', pv: half });
  const labels = () => page.buttons().map((b) => b.textContent.trim()).filter(Boolean);
  const FORMS = /^(Submit|Send|Use draft|Use all|Approve)/;
  const button = page.buttons().find((b) => b.textContent.trim() === 'Try sample');
  const pressed = Promise.all((button.listeners.click ?? []).map((f) => f({ preventDefault() {} })));
  await new Promise((r) => setTimeout(r, 100));
  await page.fire('visibilitychange');
  await new Promise((r) => setTimeout(r, 100));
  assert.deepEqual(labels().filter((t) => FORMS.test(t)), [], 'no form while the sample is half made');
  assert.match(page.root.textContent, /Preparing the sample/);
  // Held on the third of six calls: the card names the call that is running and says how long the whole takes.
  assert.match(page.root.textContent, /about 40 seconds on a live site/);
  assert.match(page.root.textContent, /Step 3 of 6: adding the sample drafts/);
  free();
  await pressed;
  await new Promise((r) => setTimeout(r, 100));
  assert.ok(labels().some((t) => FORMS.test(t)), `the finished sample offers its forms: ${labels().join(' | ')}`);
  assert.doesNotMatch(page.root.textContent, /Preparing the sample/);
}
// Every other press that reads from the server before it can answer goes through the same notice.
{
  const source = readFileSync(new URL('../static/ui/src/panel.js', import.meta.url), 'utf8');
  for (const name of ['previewRescheduleEarlier', 'searchUsers', 'getIssueContext']) {
    assert.match(source, new RegExp(`working\\(\\(\\) => call\\('${name}'`), `${name} says it is working`);
  }
}
console.log('PASS panel.pending.test.js');
process.exit(0);
