/**
 * Click every control in the panel against a live in-process backend, the way a meeting would use it.
 * For each press: the right backend call goes out with the right payload, nothing throws, the screen
 * updates, and a press that should be refused (missing text, nothing chosen) sends nothing and says why.
 * At the end, every button the panel ever showed must have been pressed at least once.
 */
import assert from 'node:assert/strict';
import { buildPreview } from '../scripts/preview-server.mjs';
import { mountLive, all, N } from './helpers/fakeDom.js';

const pv = buildPreview();
const seeded = await pv.ready;
const seen = new Set();
const pressed = new Set();
let n = 0;
const ok = (name) => console.log(`  ok ${++n} ${name}`);

const open = async (user, width) => { const page = await mountLive({ user, pv, width }); for (const b of page.buttons()) seen.add(b.textContent.trim()); return page; };
// The flow-optimisation boxes (approve in advance, send my timing with the proposal) are unticked here so every manual
// step is still pressed and checked; panel.flow.test.js covers the shortened flow.
const untickFlow = (page) => { for (const l of all(page.root, 'label')) if (/Approve automatically|Also send/.test(l.textContent) && l.firstChild?.tag === 'input') l.firstChild.checked = false; };
const press = async (page, label, opts) => { untickFlow(page); pressed.add(label); const calls = await page.click(label, opts); for (const b of page.buttons()) seen.add(b.textContent.trim()); return calls; };
const field = (page, placeholder) => { const el = all(page.root, 'input').concat(all(page.root, 'textarea')).find((e) => (e.attrs.placeholder ?? '').includes(placeholder)); assert.ok(el, `no field "${placeholder}"`); return el; };
const tick = (page, text) => { const l = all(page.root, 'label').find((x) => x.textContent.includes(text) && x.firstChild?.tag === 'input'); assert.ok(l, `no checkbox "${text}"`); l.firstChild.checked = true; };
const choose = (select, value) => { for (const o of select.kids) o.selected = o.value === value; };
// What is on screen: nothing inside a hidden element, and of a closed fold only its summary.
const visible = (node, pred, out = []) => {
  if (node.nodeType !== 1 || node.hidden === true) return out;
  if (pred(node)) out.push(node);
  const closed = node.tag === 'details' && node.attrs.open === undefined && node.open !== true;
  for (const k of node.kids) if (!closed || k.tag === 'summary') visible(k, pred, out);
  return out;
};
const solid = (root) => visible(root, (x) => x.tag === 'button' && /\bprimary\b/.test(x.className)).map((b) => b.textContent.trim());
// The proposal sections (Now holds its own inner tabs, whose panels are named now-panel-*).
const sections = (page) => all(page.root, 'div').filter((e) => e.attrs.role === 'tabpanel' && /^panel-/.test(e.attrs.id ?? ''));
const shown = (page) => sections(page).filter((x) => !x.hidden).map((x) => x.attrs.id);
const stepNow = (page) => all(all(page.root, 'div').find((e) => e.className === 'guide'), 'li').filter((li) => li.attrs['aria-current'] === 'step').map((li) => li.textContent.replace(/\s+/g, ' ').trim());
// A person is chosen by name: search in the picker that holds the field, then choose from the answers.
const pickerOf = (page, placeholder) => all(page.root, 'div').find((e) => e.className === 'person' && all(e, 'input').some((i) => (i.attrs.placeholder ?? '').includes(placeholder)));
const choosePerson = async (where, name) => { const link = all(where, 'a').find((a) => a.textContent.includes(name)); assert.ok(link, `no person "${name}"`); await Promise.all(link.listeners.click.map((f) => f({ preventDefault() {} }))); };
const READS = new Set(['getBlockers', 'getBoard', 'listMembers', 'whoAmI', 'getScope', 'getStatus', 'getProgress', 'getHistory']); // getProgress: the relationship map opens itself after sample data (2026-11-16) // refreshing the screen reads; only other calls are actions
const acts = (calls) => calls.filter((c) => !READS.has(c.name));
const only = (all_, name) => {
  const calls = acts(all_); assert.equal(calls.length, 1, `expected one call to ${name}, got ${calls.map((c) => c.name).join(', ') || 'none'}`); assert.equal(calls[0].name, name); return calls[0]; };
const NOW_WHY = 'Why this time';
const noCalls = (all_, why) => { const calls = acts(all_); assert.equal(calls.length, 0, `${why}: expected no action, got ${calls.map((c) => c.name).join(', ')}`); };
const states = async () => (await pv.repo.getProposal(seeded.proposalId)).state;

// ---------------------------------------------------------------- view controls: no backend calls
{
  const alice = await open('alice');
  for (const label of ['Sequence', 'Time scale', '−', '+', 'Fit', 'Open only', 'Open only']) noCalls(await press(alice, label), label);
  noCalls(await press(alice, 'People & access'), 'tab');
  assert.match(alice.root.textContent, /Your access/);
  noCalls(await press(alice, 'Board'), 'tab');
  assert.match(alice.root.textContent, /Payment API hotfix/);
  ok('view controls (Time scale, Sequence, zoom, Fit, Open only, tabs) change the view and send nothing');
}

// ---------------------------------------------------------------- collecting: every department answers
{
  const carol = await open('carol');
  noCalls(await press(carol, 'Send answer'), 'empty answer');
  assert.match(carol.toast() ?? '', /answer first/i);
  field(carol, 'Your answer').value = 'Yes, covered in section 4.';
  const a = only(await press(carol, 'Send answer'), 'answerRequest');
  assert.equal(a.ok, true);
  assert.match(a.payload.answer, /section 4/);
  assert.ok(!carol.root.textContent.includes('Needs your answer'), 'the answered question leaves the inbox');
  const l = only(await press(carol, 'Submit review'), 'submitReviewRequirement');
  assert.deepEqual([l.ok, l.payload.minReviewHours, l.payload.gdprImpact], [true, 4, true]);
  ok('Legal: an empty answer is refused with a message; a real answer and the review requirement go through');

  const bob = await open('bob');
  noCalls(await press(bob, 'Submit checks'), 'no check chosen');
  assert.match(bob.toast() ?? '', /at least one check/i);
  tick(bob, 'Key rotation'); // the label shows the plain name; the value sent is the key
  const s = only(await press(bob, 'Submit checks'), 'submitRequiredChecks');
  assert.deepEqual([s.ok, s.payload.checks, s.payload.blocking], [true, 'key_rotation', true]);
  ok('Security: no check ticked is refused; a ticked check is submitted');

  const sam = await open('sam');
  const t = only(await press(sam, 'Submit timing'), 'submitReleaseWindow');
  assert.equal(t.ok, true);
  assert.equal(await states(), 'PENDING_SIGNOFF', 'the last department to submit triggers arbitration');
  // The plan's reasons are their own part of Now: open it, then try a shorter review there.
  if (sam.buttons().some((b) => b.textContent.trim() === NOW_WHY)) noCalls(await press(sam, NOW_WHY), 'opening Why this time');
  if (sam.buttons().some((b) => b.textContent.trim() === 'Try 2h review')) await press(sam, 'Try 2h review');
  ok('Support: submitting timing completes collection and the plan is calculated');
}

// ---------------------------------------------------------------- sign-off: approve, reject, human confirmation
{
  const bob = await open('bob');
  noCalls(await press(bob, 'Reject'), 'reject without a reason');
  assert.match(bob.toast() ?? '', /reason for rejecting/i);
  field(bob, 'Reason for rejecting').value = 'We need the key rotation done first';
  const r = only(await press(bob, 'Reject'), 'signOff');
  assert.deepEqual([r.ok, r.payload.decision, r.payload.dept], [true, 'reject', 'security']);
  const rc = JSON.parse(r.payload.newConstraintsJson)[0];
  assert.deepEqual([rc.kind, rc.type], ['hard', 'required_check'], 'Security\'s default objection is a missing check, not a timing complaint');
  assert.ok(rc.key, 'the chosen check is sent');
  assert.equal(await states(), 'PENDING_SIGNOFF', 'a reject re-arbitrates and asks again');
  ok('Security: rejecting needs a reason; the default objection is a missing check and a new plan is calculated');

  for (const [who, label] of [['alice', 'Approve plan'], ['bob', 'Approve plan'], ['sam', 'Approve plan']]) {
    const page = await open(who);
    const c = only(await press(page, label), 'signOff');
    assert.deepEqual([c.ok, c.payload.decision], [true, 'ack'], `${who}: ${JSON.stringify(c.res)}`);
  }
  assert.equal(await states(), 'PENDING_SIGNOFF', 'legal has not confirmed yet');
  const carol = await open('carol');
  const f = only(await press(carol, 'Approve plan'), 'signOff');
  assert.equal(f.ok, true);
  assert.equal(await states(), 'COMMITTED');
  ok('everyone approves in the panel; the person from Legal confirms last and the plan is COMMITTED');
}

// ---------------------------------------------------------------- a new proposal, then scope changes and questions
let second;
{
  const alice = await open('alice');
  assert.match(alice.root.textContent, /New release request/);
  const sg = only(await press(alice, 'Suggest departments'), 'getIssueContext');
  assert.equal(sg.res.ok !== false, true, JSON.stringify(sg.res));
  assert.match(alice.root.textContent, /No suggestions are available|nothing to suggest|Suggested from this Jira work item/);
  noCalls(await press(alice, 'Open request'), 'no title');
  assert.match(alice.toast() ?? '', /title and at least two departments/i);
  field(alice, 'What is being released').value = 'Rotate signing keys';
  const c = only(await press(alice, 'Open request'), 'createProposal');
  assert.equal(c.ok, true);
  second = c.res.proposalId;
  assert.match(alice.root.textContent, /Rotate signing keys/);
  ok('a committed proposal offers a new one: title required, then it opens and is shown');

  // question between departments
  noCalls(await press(alice, 'Ask question'), 'the button on another department\'s card only opens the question form');
  const q = field(alice, 'Ask a clear question');
  noCalls(await press(alice, 'Send question'), 'empty question');
  q.value = 'Can security scan before Friday?';
  const asked = only(await press(alice, 'Send question'), 'askDepartment');
  assert.deepEqual([asked.ok, asked.payload.fromDept], [true, 'engineering']);
  ok('a question to another department needs text and is sent from your department');

  // seat meeting v2: ticked seats get the notice, 15 to 20 minutes in all, each speaker in turn,
  // the convener skips or extends once, a person who cannot come sends a handover or the built-in delegate
  const labelled = (name, page = alice) => ['input', 'textarea', 'select'].flatMap((t) => all(page.root, t)).find((x) => x.attrs['aria-label'] === name);
  noCalls(await press(alice, 'Open meeting'), 'no topic');
  labelled('Meeting topic').value = 'Can we ship on Friday?';
  labelled('PM summary').value = 'Friday release: each seat says what is left.';
  labelled('What this person covers: Security').value = 'Security: token scan';
  const opened = only(await press(alice, 'Open meeting'), 'openMeeting');
  assert.deepEqual([opened.ok, opened.payload.kind, opened.payload.total, opened.payload.minutes, 'fillIn' in opened.payload], [true, 'chair', '15', '2', false], 'the chair proposes the kind; 15 minutes in all, 2 each speaker; no dry run');
  assert.match(opened.payload.seats, /engineering:person/, 'the convener\'s own seat is in');
  assert.equal(opened.payload.labels, 'security=Security: token scan', 'a claim label goes with its seat');
  assert.ok(!labelled('Your view'), 'nobody speaks before round 1');
  const chairAsk = acts(await press(alice, 'Ask the AI chair to propose'));
  assert.deepEqual(chairAsk.map((c) => c.name).filter((x) => x !== 'runChair'), [], 'asking the chair is a plain call, not an action that locks the panel');
  const started = only(await press(alice, 'Start round 1'), 'steerMeeting');
  assert.deepEqual([started.ok, started.payload.step, started.payload.kind, started.payload.minutes, started.payload.total], [true, 'start', 'plan', '2', '15'], 'the convener starts, choosing the kind, the minutes each speaker and the whole meeting');
  assert.match(alice.root.textContent, /Now: .*Engineering/, 'the convener\'s own seat speaks first');
  assert.match(alice.root.textContent, /Meeting ends in\s+\d+:\d\d/, 'the time left is shown');
  assert.ok(!labelled('Send for') && !labelled('Where it stands'), 'the convener\'s own seat is in person: no delegate is sent there');
  labelled('Your view').value = 'concern';
  noCalls(await press(alice, 'Add your view'), 'a concern without words');
  labelled('Your view').value = 'concern';
  labelled('What you say').value = 'The load test has not run.';
  assert.equal(only(await press(alice, 'Add your view'), 'speakInMeeting').ok, true);
  // someone who cannot come: A, a handover in four parts; B, the built-in delegate; either is taken back
  const sec = await open('bob');
  noCalls(await press(sec, 'Send my handover'), 'an empty handover');
  labelled('Where it stands', sec).value = 'The scan runs tonight.';
  const handed = only(await press(sec, 'Send my handover'), 'sendMyAssistant');
  assert.deepEqual([handed.ok, handed.payload.dept, handed.payload.progress, 'byApp' in handed.payload], [true, 'security', 'The scan runs tonight.', false], 'the handover goes in its parts, spoken by the person\'s own assistant unless ticked');
  assert.match(sec.root.textContent, /Their assistant/, 'the seat shows who sent a delegate');
  assert.equal(only(await press(sec, 'Take it back'), 'sendMyAssistant').payload.progress, undefined, 'taking it back sends nothing to say');
  const built = only(await press(sec, 'Send the AI stand-in'), 'sendMyAssistant');
  assert.deepEqual([built.ok, built.payload.builtin], [true, true], 'the built-in delegate goes only on the person\'s press');
  await alice.refresh?.();
  const spoke = acts(await press(sec, 'Let the AI delegate speak for Security'));
  assert.deepEqual(spoke.filter((c) => c.name !== 'runChair'), [], 'the delegate speaks through the chair\'s run, decided by the server');
  const turnNow = alice.buttons().map((x) => x.textContent.trim()).find((t) => /^Skip /.test(t));
  assert.ok(turnNow, 'the convener can skip the speaker whose turn it is');
  const skipped = only(await press(alice, turnNow), 'steerMeeting');
  assert.deepEqual([skipped.ok, skipped.payload.step, Boolean(skipped.payload.dept)], [true, 'skip', true], 'a skip names the seat it skips');
  const longer = only(await press(alice, 'Extend 5 minutes (once)'), 'steerMeeting');
  assert.deepEqual([longer.ok, longer.payload.step], [true, 'extend']);
  assert.ok(!alice.buttons().some((x) => x.textContent.trim() === 'Extend 5 minutes (once)'), 'the meeting is extended once');
  for (const b2 of [...seen].filter((t) => /^Skip /.test(t))) pressed.add(b2); // one skip control, labelled by the seat whose turn it is: pressed above
  noCalls(await press(alice, 'Set the direction'), 'no outcome');
  labelled('Outcome').value = 'Friday stands once the load test passes.';
  assert.ok(labelled('Step 1: who').value, 'a step offered from a concern names the role that raised it');
  labelled('Step 1: who').value = '';
  noCalls(await press(alice, 'Set the direction'), 'a step without anybody to do it');
  labelled('Step 1: who').value = 'engineering';
  const set = only(await press(alice, 'Set the direction'), 'closeMeeting');
  assert.equal(JSON.stringify([set.ok, set.payload.steps]), JSON.stringify([true, [{ owner: 'engineering', what: 'The load test has not run.', due: '' }]]));
  noCalls(await press(alice, 'Copy minutes'), 'copying asks the server nothing');
  N.downloads.length = 0;
  noCalls(await press(alice, 'Download minutes'), 'downloading asks the server nothing');
  const [file, report] = N.downloads.at(-1) ?? [];
  assert.match(file ?? '', /^meeting-\d+-minutes\.md$/);
  assert.match(report ?? '', /## Still open\n- [^\n]*, person: /, 'a person\'s open concern is not called AI in the kept minutes');
  for (const part of ['## Conclusion', 'Direction: Friday stands once the load test passes.', '## Steps by role', '## What each role said', 'person', 'Fingerprint']) assert.ok((report ?? '').includes(part), `the downloaded minutes have ${part}`);
  labelled('Meeting topic').value = 'Opened by mistake';
  only(await press(alice, 'Open meeting'), 'openMeeting');
  labelled('Outcome').value = 'Waits for the load test.';
  assert.equal(only(await press(alice, 'Next time'), 'closeMeeting').payload.nextTime, true);
  assert.equal(only(await press(alice, 'Take it up again'), 'openMeeting').ok, true);
  assert.equal(only(await press(alice, 'Start round 1'), 'steerMeeting').ok, true, 'a topic taken up again waits for its convener\'s start too');
  labelled('Your view').value = 'ready'; labelled('What you say').value = 'It can go out.';
  assert.equal(only(await press(alice, 'Add your view'), 'speakInMeeting').ok, true);
  await assert.rejects(press(alice, 'Save the summary'), /no button/, 'the panel offers no board to write by hand');
  const moved = only(await press(alice, 'Next round without a summary'), 'chairMeeting');
  assert.equal(JSON.stringify([moved.ok, moved.payload.round, moved.payload.skip, 'agreed' in moved.payload]), JSON.stringify([true, 1, true, false]));
  const ruler = await open('admin');
  all(ruler.root, 'textarea').find((x) => x.attrs['aria-label'] === 'PM rules').value = 'Every change has a test';
  assert.equal(only(await press(ruler, 'Save rules'), 'setReviewRules').ok, true);
  noCalls(await press(alice, 'Cancel meeting'), 'the first press only arms it');
  assert.equal(only(await press(alice, 'Confirm cancel'), 'closeMeeting').ok, true);
  ok('a meeting: ticked seats, 15 minutes in turn, a handover or the built-in delegate, skip and extend once, an outcome; cancelling takes two presses');

  // scope: refused without a reason, then proposed
  const selects = all(alice.root, 'select').filter((s) => s.attrs.multiple !== undefined);
  assert.equal(selects.length, 2, 'bring-in and take-out lists');
  noCalls(await press(alice, 'Propose change'), 'no reason');
  assert.match(alice.toast() ?? '', /reason/i);
  choose(selects[0], 'qa');
  field(alice, 'split of work').value = 'QA should gate this release';
  const pr = only(await press(alice, 'Propose change'), 'proposeScope');
  assert.deepEqual([pr.ok, pr.payload.addDepts, pr.res.state], [true, 'qa', 'SCOPE_PENDING']);
  ok('proposing a scope change needs a reason and a choice; the proposal pauses for answers');

  // the affected department answers: accept
  const quinn = await open('quinn');
  assert.match(quinn.root.textContent, /Needs your answer/);
  const acc = only(await press(quinn, 'Accept change'), 'ackScope');
  assert.deepEqual([acc.ok, acc.res.outcome], [true, 'APPLIED']);
  ok('QA accepts: the scope change is applied');

  // another change, refused
  const alice2 = await open('alice');
  const sel2 = all(alice2.root, 'select').filter((s) => s.attrs.multiple !== undefined);
  choose(sel2[0], 'support');
  field(alice2, 'split of work').value = 'Support will need a heads-up';
  only(await press(alice2, 'Propose change'), 'proposeScope');
  const sam = await open('sam');
  noCalls(await press(sam, 'Refuse'), 'refuse without a reason');
  field(sam, 'Reason (required to refuse)').value = 'No capacity this week';
  const ref = only(await press(sam, 'Refuse'), 'ackScope');
  assert.deepEqual([ref.ok, ref.res.outcome, ref.payload.decision], [true, 'REJECTED', 'reject']);
  ok('Support refuses: a reason is required and the scope stays as it was');

  // legal confirms a removal as a person
  const bob = await open('bob');
  const sel3 = all(bob.root, 'select').filter((s) => s.attrs.multiple !== undefined);
  choose(sel3[1], 'legal');
  field(bob.root ? bob : bob, 'split of work').value = 'Legal review is not needed for key rotation';
  only(await press(bob, 'Propose change'), 'proposeScope');
  const carol = await open('carol');
  const human = only(await press(carol, 'Accept change'), 'ackScope');
  assert.deepEqual([human.ok, human.res.outcome], [true, 'APPLIED']);
  ok('Legal accepts its own removal from the panel (a person confirms)');
}

// ---------------------------------------------------------------- escalation and the decision-maker
{
  const bob = await open('bob');
  noCalls(await press(bob, 'Ask a person'), 'no reason given');
  assert.match(bob.toast() ?? '', /say why first/i);
  const whyBox = field(bob, 'Why a person?');
  whyBox.value = 'We cannot agree on the pen test';
  for (const f of whyBox.listeners.input ?? []) f();
  noCalls(await press(bob, 'Ask a person'), 'the first press only asks');
  assert.match(bob.toast() ?? '', /again to confirm/i);
  const esc = only(await press(bob, 'Confirm'), 'requestEscalation');
  assert.deepEqual([esc.ok, esc.payload.reason], [true, 'We cannot agree on the pen test']);
  const admin = await open('admin');
  assert.match(admin.root.textContent, /Your decision/);
  assert.match(admin.root.textContent, /Why a person:\s+We cannot agree on the pen test/, 'why it needs a person is on the page');
  // Nothing was sent by the departments here, or something was: either way no decision goes out without a reason.
  noCalls(await press(admin, 'Decide now'), 'the head button only brings the person to the decision');
  noCalls(await press(admin, admin.buttons().some((b) => b.textContent.trim() === 'Approve anyway') ? 'Approve anyway' : 'Reopen'), 'no reason');
  noCalls(await press(admin, 'Reject request'), 'rejecting needs a reason');
  field(admin, 'Reason').value = 'Reject for now';
  for (const f of field(admin, 'Reason').listeners.input ?? []) f();
  noCalls(await press(admin, 'Reject request'), 'the first press only asks');
  const rej = only(await press(admin, 'Confirm'), 'resolveEscalation');
  assert.deepEqual([rej.ok, rej.payload.decision], [true, 'reject']);
  ok('Escalate hands the proposal to a decision-maker; they need a reason and can reject');
  // approve path on a proposal that has no plan is refused by the backend and shown, not thrown
  const third = await pv.app.service.createProposal({ accountId: 'alice', via: 't', channel: 'ui' }, { issueKey: 'DEMO-1', title: 'Third', requiredDepts: 'engineering,security' });
  await pv.app.service.requestEscalation({ accountId: 'alice', via: 't', channel: 'ui' }, { proposalId: third.proposalId, reason: 'test' });
  const admin2 = await open('admin');
  const sel = all(admin2.root, 'select').find((s) => s.textContent.includes('Third'));
  if (sel) await admin2.change(sel, third.proposalId);
  assert.ok(!admin2.buttons().some((b) => ['Approve plan', 'Approve anyway'].includes(b.textContent.trim())), 'no approval is offered while departments have sent nothing');
  assert.match(admin2.root.textContent, /No requirements from Engineering, Security yet, so there is no plan to approve\./);
  const bad = await pv.ui('resolveEscalation', { proposalId: third.proposalId, decision: 'approve', reason: 'Approve anyway' }, 'admin');
  assert.equal(bad.ok, false);
  assert.match(bad.error.message, /no resolved arbitration|plan/i);
  ok('an escalation without conditions offers no approval, says why, and the backend still refuses one');
  const admin3 = await open('admin');
  const sel3 = all(admin3.root, 'select').find((s) => s.textContent.includes('Third'));
  if (sel3) await admin3.change(sel3, third.proposalId);
  field(admin3, 'Reason').value = '';
  noCalls(await press(admin3, 'Reopen'), 'no reason');
  field(admin3, 'Reason').value = 'Let the departments change their conditions';
  const re = only(await press(admin3, 'Reopen'), 'resolveEscalation');
  assert.deepEqual([re.ok, re.payload.decision, re.res.state], [true, 'reopen', 'COLLECTING']);
  ok('an escalated proposal can be re-opened from the panel so departments change their conditions');
}

// ---------------------------------------------------------------- people and access
{
  const admin = await open('admin');
  noCalls(await press(admin, 'People & access'), 'tab');
  assert.match(admin.root.textContent, /Assign people to departments/);
  field(admin, 'Search people').value = 'alice';
  const s = only(await press(admin, 'Search'), 'searchUsers');
  assert.equal(s.ok, true);
  noCalls(await press(admin, 'Assign'), 'nobody picked');
  assert.match(admin.toast() ?? '', /pick a person/i);
  await choosePerson(pickerOf(admin, 'Search people'), 'Alice');
  const a = only(await press(admin, 'Assign'), 'addMember');
  assert.deepEqual([a.ok, a.res.added, a.payload.accountId], [true, true, 'alice_']);
  assert.match(admin.root.textContent, /Alice\s+Product/);
  assert.doesNotMatch(admin.root.textContent, /alice_/, 'people are shown by name, never by account id');
  noCalls(await press(admin, 'Remove', { nth: 0 }), 'first press only asks');
  const rm = only(await press(admin, 'Confirm'), 'removeMember');
  assert.equal(rm.res.removed, true);
  noCalls(await press(admin, 'Take all departments'), 'first press only asks');
  const all7 = only(await press(admin, 'Confirm'), 'assignMeAll');
  noCalls(await press(admin, 'Remove all my roles'), 'first press only asks');
  only(await press(admin, 'Confirm'), 'leaveAllRoles');
  noCalls(await press(admin, 'Take all departments'), 'first press only asks');
  only(await press(admin, 'Confirm'), 'assignMeAll');
  assert.equal(all7.res.departments.length, 7);
  const biz = only(await press(admin, 'Business: 48h / 24h / 8h'), 'setClock');
  assert.equal(biz.res.collectMinutes, 2880);
  const demo = only(await press(admin, 'Demo: 30 / 15 / 15 min'), 'setClock');
  assert.equal(demo.res.collectMinutes, 30);
  noCalls(await press(admin, 'Set stand-in'), 'no stand-in picked');
  field(admin, 'Stand-in: search').value = 'bob';
  only(await press(admin, 'Find', { where: pickerOf(admin, 'Stand-in: search') }), 'searchUsers');
  await choosePerson(pickerOf(admin, 'Stand-in: search'), 'Bob');
  const away = only(await press(admin, 'Set stand-in'), 'setDelegate');
  assert.equal(away.res.toAccountId, 'bob___');
  assert.match(admin.root.textContent, /handed to\s+Bob/);
  const back = only(await press(admin, 'End now'), 'clearDelegate');
  assert.equal(back.res.removed, true, JSON.stringify(back.res));
  noCalls(await press(admin, 'Add watcher'), 'nobody picked');
  field(admin, 'Watcher: search').value = 'quinn';
  only(await press(admin, 'Find', { where: pickerOf(admin, 'Watcher: search') }), 'searchUsers');
  await choosePerson(pickerOf(admin, 'Watcher: search'), 'Quinn');
  const aw = only(await press(admin, 'Add watcher'), 'addWatcher');
  assert.equal(aw.res.added, true);
  assert.match(admin.root.textContent, /Quinn\s+Remove watcher/);
  noCalls(await press(admin, 'Remove watcher'), 'first press only asks');
  const rw = only(await press(admin, 'Confirm'), 'removeWatcher');
  assert.equal(rw.res.removed, true);
  const upc = await press(admin, 'All releases');
  assert.ok(upc.some((c) => c.name === 'listUpcoming'), 'the all-releases view loads the list');
  assert.match(admin.root.textContent, /\d+ open releases?[\s\S]*Table view/);
  // every control on that view only changes what is shown or opens a release: none of them acts
  const onView = () => admin.buttons().filter((b) => ['stat', 'rowopen', 'textaction', 'quiet'].includes(b.className)).map((b) => b.textContent.trim());
  for (const label of onView()) {
    if (!onView().includes(label)) await press(admin, 'All releases');
    if (onView().includes(label)) noCalls((await press(admin, label)).filter((c) => !['listUpcoming', 'getIssueContext'].includes(c.name)), label);
    if (label !== 'Show all' && onView().includes('Show all')) await press(admin, 'Show all');
  }
  await press(admin, 'All releases');
  noCalls(await press(admin, 'People & access').then((c) => c.filter((x) => x.name !== 'listMembers')), 'tab');
  field(admin, 'Admin: search').value = 'sam';
  only(await press(admin, 'Find', { where: pickerOf(admin, 'Admin: search') }), 'searchUsers');
  await choosePerson(pickerOf(admin, 'Admin: search'), 'Sam');
  const ap = only(await press(admin, 'Appoint'), 'addAdmin');
  assert.equal(ap.res.added, true);
  noCalls(await press(admin, 'Remove', { nth: admin.buttons().filter((b) => b.textContent.trim() === 'Remove').length - 1 }), 'first press only asks');
  const rmAdmin = only(await press(admin, 'Confirm'), 'removeAdmin');
  assert.equal(rmAdmin.res.removed, true);
  const counted = await press(admin, 'Refresh count');
  assert.deepEqual(counted.map((c) => c.name), ['getUsage'], 'one read, no action');
  assert.equal(counted[0].res.available, true, JSON.stringify(counted[0].res));
  assert.match(admin.root.textContent, /Database use this month[\s\S]*Panel board loads: \d+[\s\S]*Database queries: 0 of 100,000/);
  const other = await open('visitor');
  noCalls(await press(other, 'People & access'), 'tab');
  assert.ok(!other.buttons().some((b) => b.textContent.trim() === 'Assign'), 'a visitor gets no admin controls');
  ok('People & access: search, assign, remove, demo mode, appoint and withdraw an administrator; visitors see no controls');
}

// ---------------------------------------------------------------- demo mode: ONE administrator holds every role (the video)
{
  const solo = buildPreview({ seed: false });
  const open2 = async (user) => { const page = await mountLive({ user, pv: solo }); for (const b of page.buttons()) seen.add(b.textContent.trim()); return page; };
  const press2 = async (page, label, opts) => { untickFlow(page); pressed.add(label); const calls = await page.click(label, opts); for (const b of page.buttons()) seen.add(b.textContent.trim()); return calls; };
  const admin = await open2('admin');
  assert.match(admin.root.textContent, /Try sample/);
  await press2(admin, 'People & access');
  noCalls(await press2(admin, 'Take all departments'), 'first press only asks');
  const all7 = only(await press2(admin, 'Confirm'), 'assignMeAll');
  assert.equal(all7.res.departments.length, 7);
  await press2(admin, 'Board');
  const title = all(admin.root, 'input').find((e) => (e.attrs.placeholder ?? '').includes('What is being released'));
  title.value = 'Solo walkthrough';
  const made = only(await press2(admin, 'Open request'), 'createProposal');
  assert.equal(made.ok, true);

  // every department's form is on screen at once: the admin answers for each, choosing which one by pressing its own button
  const timing = admin.buttons().filter((b) => b.textContent.trim() === 'Submit timing');
  assert.equal(timing.length, 1, 'engineering is the only release-window department on this proposal');
  const e = only(await press2(admin, 'Submit timing'), 'submitReleaseWindow');
  assert.deepEqual([e.ok, e.payload.dept], [true, 'engineering']);
  const lab = all(admin.root, 'label').find((x) => x.textContent.includes('Key rotation') && x.firstChild?.tag === 'input');
  lab.firstChild.checked = true;
  const sec = only(await press2(admin, 'Submit checks'), 'submitRequiredChecks');
  assert.deepEqual([sec.ok, sec.payload.dept], [true, 'security']);
  const leg = only(await press2(admin, 'Submit review'), 'submitReviewRequirement');
  assert.deepEqual([leg.ok, leg.payload.dept], [true, 'legal']);
  assert.match(admin.root.textContent, /Waiting for approval/);

  // three sign-off cards, one per role; Legal's is a person's confirmation (the admin is that person here)
  const approve = () => admin.buttons().filter((b) => ['Approve plan', 'Confirm approval'].includes(b.textContent.trim())).length;
  assert.equal(approve(), 3, 'one approval card per department');
  const depts = [];
  for (let i = 0; i < 3; i++) {
    const c = only(await press2(admin, 'Approve plan', { nth: 0 }), 'signOff');
    assert.equal(c.ok, true, JSON.stringify(c.res));
    depts.push(c.payload.dept);
  }
  assert.deepEqual(depts.sort(), ['engineering', 'legal', 'security']);
  const board = await pv_state(solo);
  assert.equal(board, 'COMMITTED');
  assert.match(stepNow(admin).join(), /^Release(?!d)/, 'decided: the last step is the current one, not yet "Released"');
  assert.ok(!/Waiting on:/.test(admin.root.textContent) && !all(admin.root, 'div').some((e) => e.className === 'blocker'), 'a committed plan: no department is shown as blocking and nothing is owed');
  assert.equal(solid(admin.root).length, 0, 'before the release time a committed proposal has no solid button');

  // the committed plan lists check tasks with a place to attach evidence, and a decision record that can be copied
  assert.match(admin.root.textContent, /No evidence attached yet/);
  noCalls(await press2(admin, 'Add evidence'), 'no link pasted');
  field(admin, 'result (https://').value = 'https://example.com/reports/key-rotation';
  const evd = only(await press2(admin, 'Add evidence'), 'attachEvidence');
  assert.equal(evd.res.duplicate, false, JSON.stringify(evd.res));
  assert.match(admin.root.textContent, /Evidence:/);
  const rec = all(admin.root, 'details').find((d) => d.textContent.includes('Record ✓'));
  rec.open = true;
  const before = admin.calls.length;
  await Promise.all((rec.listeners.toggle ?? []).map((f) => f()));
  await new Promise((r) => setTimeout(r, 60));
  assert.ok(admin.calls.slice(before).some((c) => c.name === 'getAuditReport'), 'opening the record loads it');
  assert.match(rec.textContent, /No entry has been changed \(\d+ entr/);
  assert.match(admin.root.textContent, /Attached evidence/);
  await press2(admin, 'Copy record');
  await press2(admin, 'Copy CSV');
  ok('demo mode: one administrator holding every role takes a proposal from creation to COMMITTED using only the panel');
}
async function pv_state(p) { const [prop] = await p.repo.listProposalsByIssue('DEMO-1'); return prop.state; }

// ---------------------------------------------------------------- reject options follow each department's own powers
{
  const solo = buildPreview({ seed: false });
  const open3 = async (user) => { const page = await mountLive({ user, pv: solo }); for (const b of page.buttons()) seen.add(b.textContent.trim()); return page; };
  const press3 = async (page, label, opts) => { untickFlow(page); pressed.add(label); const calls = await page.click(label, opts); for (const b of page.buttons()) seen.add(b.textContent.trim()); return calls; };
  const adm = await open3('admin');
  await press3(adm, 'People & access');
  await press3(adm, 'Take all departments');
  await press3(adm, 'Confirm');
  await press3(adm, 'Board');
  field(adm, 'What is being released').value = 'Reject options';
  await press3(adm, 'Open request');
  await press3(adm, 'Submit timing');
  const lab = all(adm.root, 'label').find((x) => x.textContent.includes('Key rotation') && x.firstChild?.tag === 'input');
  lab.firstChild.checked = true;
  await press3(adm, 'Submit checks');
  await press3(adm, 'Submit review');
  const kinds = () => all(adm.root, 'select').filter((sel) => sel.kids.some((o) => o.tag === 'option' && /cannot accept this/.test(o.textContent)));
  const optionTexts = (sel) => sel.kids.filter((o) => o.tag === 'option').map((o) => o.textContent);
  assert.equal(kinds().length, 3, 'one reject form per department');
  const byDept = kinds().map(optionTexts);
  assert.ok(byDept.some((o) => o.includes('The review must be longer')), 'Legal can ask for a longer review');
  assert.ok(byDept.filter((o) => o.includes('The review must be longer')).length === 1, 'only Legal');
  assert.ok(byDept.filter((o) => o.includes('A check is missing')).length === 2, 'Security and Legal can name a missing check; Engineering cannot');
  assert.ok(byDept.filter((o) => o.includes('It must not go out before…')).length === 1, 'only the timing department can set a not-before date');
  assert.ok(byDept.every((o) => o.some((t) => /ask a person/.test(t))), 'everyone can hand the decision to a person');
  const reasons = () => all(adm.root, 'input').filter((e) => (e.attrs.placeholder ?? '') === 'Reason for rejecting');
  const legalIdx = byDept.findIndex((o) => o.includes('The review must be longer'));
  // Legal: a longer review
  await adm.change(kinds()[legalIdx], 'review');
  reasons()[legalIdx].value = 'Needs a proper privacy review';
  const rv = only(await press3(adm, 'Reject', { nth: legalIdx }), 'signOff');
  assert.equal(rv.payload.dept, 'legal');
  const c = JSON.parse(rv.payload.newConstraintsJson)[0];
  assert.deepEqual([c.kind, c.type, c.min_hours >= 1], ['hard', 'review_duration', true]);
  // Engineering: hand it to a person
  const engIdx = byDept.findIndex((o) => !o.includes('A check is missing'));
  await adm.change(kinds()[engIdx], 'person');
  reasons()[engIdx].value = 'This needs the VP to decide';
  const esc = only(await press3(adm, 'Reject', { nth: engIdx }), 'requestEscalation');
  assert.match(esc.payload.reason, /VP to decide/);
  assert.equal(esc.res.state, 'ESCALATED');
  ok('reject form: options follow each department\'s powers; Legal asks for a longer review; anyone can hand the decision to a person');
}

// ---------------------------------------------------------------- first run, drafts and stand-in search
{
  const solo = buildPreview({ seed: false });
  const open4 = async (user) => { const page = await mountLive({ user, pv: solo }); for (const b of page.buttons()) seen.add(b.textContent.trim()); return page; };
  const press4 = async (page, label, opts) => { untickFlow(page); pressed.add(label); const calls = await page.click(label, opts); for (const b of page.buttons()) seen.add(b.textContent.trim()); return calls; };
  const nap = (ms) => new Promise((r) => setTimeout(r, ms));
  const urgency = (page) => all(page.root, 'select').find((sel) => sel.kids.some((o) => o.value === 'hotfix'));
  const picked = (sel) => sel.kids.find((o) => o.selected)?.value;

  const adm = await open4('admin');
  assert.match(adm.root.textContent, /Welcome to Concordia/);
  const calls = await press4(adm, 'Try sample');
  assert.deepEqual(acts(calls).map((c) => c.name), ['assignMeAll', 'createProposal', 'seedSampleSuggestions'], 'one click: take every department, open a sample proposal and add its labelled example suggestions');
  assert.match(adm.root.textContent, /Sample: Enterprise GenAI & Pricing Launch/);
  const pid = (await solo.repo.listProposalsByIssue('DEMO-1'))[0].id;

  // the sample's labelled example suggestions: dismiss one, use one as the department's own draft
  assert.match(adm.root.textContent, /Found in comments/);
  const marked = all(adm.root, 'div').filter((e) => e.className === 'deptpanel').map((e) => (e.textContent.match(/Sample sentence, not from Jira/g) || []).length);
  assert.deepEqual(marked, [1, 1, 1], 'three example suggestions, each department\'s marked as a sample once');
  // higher earned level first (design decision 2026-11-22): Security's sample record is L1, so Security is the department shown
  const securityPanel = all(adm.root, 'div').find((e) => e.className === 'deptpanel' && e.attrs['data-dept'] === 'security');
  assert.deepEqual(all(adm.root, 'div').filter((e) => e.className === 'deptpanel' && !e.hidden).map((e) => e.attrs['data-dept']), ['security']);
  only(await press4(adm, 'Use draft', { where: securityPanel }), 'adoptSuggestion');
  only(await press4(adm, 'Dismiss', { nth: 0 }), 'dismissSuggestion');
  const secDraft = await solo.repo.getDraft(pid, 'security', 'required_checks');
  assert.equal(secDraft?.fields.checks, 'key_rotation,pen_test', 'using a suggestion makes it this department\'s draft');
  assert.match(secDraft.fields.rationale, /From the sample sentence/);
  assert.equal((await solo.repo.listConstraints(pid)).length, 0, 'nothing is sent by using a suggestion');
  // B5: a suggestion is scored when it is sent: sending Security's draft as suggested gives +1 +2 (14 → 17, 30 checked) → L2
  assert.doesNotMatch(adm.root.textContent, /L2 · can use all/, 'using a suggestion alone does not raise the level');
  only(await press4(adm, 'Submit checks'), 'submitRequiredChecks');
  assert.match(adm.root.textContent, /L2 · can use all/);
  assert.match(adm.root.textContent, /max L1/, 'Legal shows its ceiling');
  only(await press4(adm, 'Turn AI off', { nth: 0 }), 'setAiSuggestions');
  assert.match(adm.root.textContent, /AI off/);
  only(await press4(adm, 'Turn AI on', { nth: 0 }), 'setAiSuggestions');

  // typing is kept automatically after a pause
  choose(urgency(adm), 'hotfix');
  await adm.change(urgency(adm), 'hotfix');
  await nap(900);
  assert.equal((await solo.repo.getDraft(pid, 'engineering', 'release_window'))?.fields.urgency, 'hotfix', 'autosaved');
  // and with the button
  const saved = only(await press4(adm, 'Save draft', { nth: 0 }), 'saveDraft');
  assert.equal(saved.res.saved, true);
  // a brand-new page (reload / another day) shows the draft, not a blank form
  const again = await open4('admin');
  assert.equal(picked(urgency(again)), 'hotfix', 'the draft survives a reload');
  assert.match(again.root.textContent, /Draft kept/);
  // discarding removes it
  only(await press4(again, 'Discard draft', { nth: 0 }), 'discardDraft');
  assert.equal(await solo.repo.getDraft(pid, 'engineering', 'release_window'), null);
  // submitting sends it and leaves no draft behind
  choose(urgency(again), 'hotfix');
  await again.change(urgency(again), 'hotfix');
  await nap(900);
  assert.ok(await solo.repo.getDraft(pid, 'engineering', 'release_window'));
  only(await press4(again, 'Submit timing'), 'submitReleaseWindow');
  assert.equal(await solo.repo.getDraft(pid, 'engineering', 'release_window'), null, 'submitting clears the draft');

  // withdrawing an open proposal needs a reason and a second press
  noCalls(await press4(again, 'Withdraw'), 'no reason given');
  field(again, 'Why is it being withdrawn?').value = 'Opened by mistake';
  await Promise.all((field(again, 'Why is it being withdrawn?').listeners.input ?? []).map((f) => f()));
  noCalls(await press4(again, 'Withdraw'), 'the first press only arms it');
  const wd = only(await press4(again, 'Confirm'), 'withdrawProposal');
  assert.equal(wd.res.withdrawn, true, JSON.stringify(wd.res));
  assert.equal((await solo.repo.getProposal(pid)).state, 'REJECTED');

  // stand-in: search by name
  await press4(again, 'People & access');
  field(again, 'search a person by name').value = 'alice';
  const found = only(await press4(again, 'Find', { where: pickerOf(again, 'Stand-in: search') }), 'searchUsers');
  assert.ok(found.res.users.length >= 1);
  ok('first run: one click gives a working sample; drafts autosave, survive a reload, can be discarded, and clear when submitted; stand-in search by name');
}

// ---------------------------------------------------------------- where it is stuck: a person's reminder
{
  const stuck = await pv.app.service.createProposal({ accountId: 'alice', via: 't', channel: 'ui' }, { issueKey: 'DEMO-1', title: 'Stuck one', requiredDepts: 'engineering,security' });
  const open1 = async () => {
    const page = await open('alice');
    const sel = all(page.root, 'select').find((x) => x.textContent.includes('Stuck one'));
    if (sel) await page.change(sel, stuck.proposalId);
    for (const b of page.buttons()) seen.add(b.textContent.trim());
    return page;
  };
  const alice = await open1();
  assert.match(alice.root.textContent, /Where it is stuck/);
  // Press the button of Security's own row.
  const securityRow = (page) => all(page.root, 'div').find((e) => e.className === 'blocker' && all(e, 'textarea').some((t) => t.attrs['aria-label'] === 'Reminder to Security'));
  const box = all(securityRow(alice), 'textarea')[0];
  assert.ok(box.value.includes('"Stuck one" is waiting for Security'), 'suggested wording is filled in');
  box.value = '';
  noCalls(await press(alice, 'Send reminder', { where: securityRow(alice) }), 'an empty reminder');
  const again = await open1();
  const sent = only(await press(again, 'Send reminder', { where: securityRow(again) }), 'sendReminder');
  assert.deepEqual([sent.ok, sent.payload.dept, sent.res.notified > 0], [true, 'security', true]);
  ok('a person sends the suggested reminder to the one department still owing; an empty one is not sent');
  const after = await open1();
  await after.refresh();
  const line = all(after.root, 'div').find((e) => /\bcannot\b/.test(e.className) && /reminded recently/.test(e.textContent));
  assert.ok(line, 'the pause is explained');
  assert.doesNotMatch(line.textContent, /\d{4}-\d\d-\d\dT\d\d:\d\d/, 'no raw UTC timestamp on screen');
  const when = all(line, 'time')[0];
  assert.match(when.attrs.datetime, /^\d{4}-\d\d-\d\dT/);
  assert.equal(when.textContent, new Date(when.attrs.datetime).toLocaleString('en-US', { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' }), 'the viewer\'s own clock');
  ok('the reminder pause says when, on the viewer\'s own clock');
}

// ---------------------------------------------------------------- open points from comments (the sample's example)
{
  const made = await pv.app.service.createProposal({ accountId: 'admin_', via: 't', channel: 'ui' }, { issueKey: 'DEMO-1', title: 'Sample: open point', requiredDepts: 'engineering,legal' }).catch(() => null);
  const adminUi = async (call, payload) => { const r = await pv.ui(call, payload, 'admin'); assert.notEqual(r.ok, false, `${call}: ${JSON.stringify(r.error)}`); return r.data ?? r; };
  await adminUi('assignMeAll', {});
  const openOne = async () => {
    const s = await adminUi('createProposal', { title: `Sample: open point ${n}${Math.random()}`.slice(0, 60), requiredDepts: 'engineering,legal' });
    await adminUi('seedSampleSuggestions', { proposalId: s.proposalId });
    const page = await open('admin');
    const sel = all(page.root, 'select').find((x) => x.kids.some((o) => o.attrs.value === s.proposalId));
    if (sel) await page.change(sel, s.proposalId);
    for (const b of page.buttons()) seen.add(b.textContent.trim());
    assert.match(page.root.textContent, /Open in comments \(\d+\)/);
    assert.match(page.root.textContent, /Sample sentence, not from Jira/);
    return page;
  };
  const row = (page) => all(page.root, 'div').find((e) => e.className === 'openpoint');
  for (const [label, how] of [['Mark settled', 'settled'], ['Drop point', 'not-open']]) {
    const page = await openOne();
    const done = only(await press(page, label, { where: row(page) }), 'settleOpenPoint');
    assert.deepEqual([done.ok, done.payload.how], [true, how]);
    assert.ok(!row(page), 'the point leaves the list');
  }
  const page = await openOne();
  assert.deepEqual(shown(page), ['panel-now']);
  noCalls(await press(page, 'Open points'), 'a link on the main card');
  assert.deepEqual(shown(page), ['panel-context'], 'the link shows Context, where the open points are');
  const calls = acts(await press(page, 'Ask Legal', { where: row(page) }));
  assert.deepEqual(calls.map((c) => [c.name, c.ok]), [['askDepartment', true], ['settleOpenPoint', true]]);
  ok('an open point can be asked about, settled or removed from the panel');
}

// ---------------------------------------------------------------- after the decision: the release result, and what was decided before
{
  let t = Date.parse('2026-12-01T08:00:00Z');
  const solo = buildPreview({ seed: false, clock: () => t });
  const open5 = async (user, width) => { const page = await mountLive({ user, pv: solo, width }); await page.refresh(); for (const b of page.buttons()) seen.add(b.textContent.trim()); return page; };
  const press5 = async (page, label, opts) => { untickFlow(page); pressed.add(label); const calls = await page.click(label, opts); await page.refresh(); for (const b of page.buttons()) seen.add(b.textContent.trim()); return calls; };
  const adm = await open5('admin');
  await press5(adm, 'Try sample');
  assert.doesNotMatch(adm.root.textContent, /What happened after|Decided before/, 'nothing is decided yet');
  await press5(adm, 'Submit timing');
  const lab = all(adm.root, 'label').find((x) => x.textContent.includes('Key rotation') && x.firstChild?.tag === 'input');
  lab.firstChild.checked = true;
  await press5(adm, 'Submit checks');
  await press5(adm, 'Submit review');
  for (let i = 0; i < 3; i++) await press5(adm, 'Approve plan', { nth: 0 });
  assert.equal(await pv_state(solo), 'COMMITTED');
  assert.match(adm.root.textContent, /Follow-up tasks/);
  assert.doesNotMatch(adm.root.textContent, /What happened after/, 'nothing has happened before the release time');
  assert.match(adm.root.textContent, /Preview data/, 'made-up statuses are labelled');
  assert.match(adm.root.textContent, /DEMO-1\d\d/, 'the sub-task keys are shown');
  assert.match(adm.root.textContent, /Already published\? Record it/);
  assert.ok(!adm.buttons().some((b) => b.textContent.trim() === 'Record result'), 'no result before the release time');
  noCalls(await press5(adm, 'Record early publish'), 'nothing is chosen for the person');

  const [made] = await solo.repo.listProposalsByIssue('DEMO-1');
  t = made.outcome.plan.release_at * 60_000 + 3_600_000;
  const later = await open5('admin', 380);
  assert.match(later.root.textContent, /What happened after/);
  assert.match(later.root.textContent, /done late/);
  assert.match(later.root.textContent, /overdue/);
  const pick = all(later.root, 'select').find((s) => s.attrs['aria-label'] === 'How the release went');
  pick.value = 'late';
  const noteBox = all(later.root, 'input').find((e) => e.attrs['aria-label'] === 'Note on the result');
  noteBox.value = 'Shipped one hour after the plan';
  pick.value = '';
  noCalls(await press5(later, 'Record result'), 'nothing is chosen for the person');
  assert.match(later.toast() ?? '', /choose how the release went/i);
  const pick2 = all(later.root, 'select').find((s) => s.attrs['aria-label'] === 'How the release went');
  pick2.value = 'late';
  for (const f of pick2.listeners.input ?? []) f();
  const calls = await press5(later, 'Record result');
  const rec = only(calls, 'recordResult');
  assert.deepEqual([rec.ok, rec.payload.result, rec.payload.note], [true, 'late', 'Shipped one hour after the plan'], JSON.stringify(rec.res));
  assert.ok(calls.some((c) => c.name === 'getHistory'), 'the card is read again after recording');
  assert.match(later.root.textContent, /Result: +Released late/);
  assert.match(later.root.textContent, /Record again/);

  // a second proposal on the issue sees the first decision, with what happened after it
  await solo.app.service.createProposal({ accountId: 'admin', via: 't', channel: 'ui' }, { issueKey: 'DEMO-1', title: 'Second release', requiredDepts: 'engineering,security' });
  const second5 = await open5('admin');
  const sel = all(second5.root, 'select').find((s) => s.textContent.includes('Second release'));
  const id = sel.kids.find((o) => o.textContent.includes('Second release')).attrs.value;
  await second5.change(sel, id);
  await second5.refresh();
  assert.match(second5.root.textContent, /Decided before \(1\)/);
  assert.match(second5.root.textContent, /Sample: Enterprise GenAI & Pricing Launch/);
  assert.match(second5.root.textContent, /Result note: “Shipped one hour after the plan”/);
  const earlier = () => all(second5.root, 'details').find((d) => d.textContent.includes('Decided before (1)'));
  assert.ok(earlier().attrs.open === undefined && earlier().open !== true, 'closed until a person opens it');
  noCalls(await press5(second5, 'Earlier decisions'), 'a link on the main card');
  assert.deepEqual(shown(second5), ['panel-context']);
  assert.equal(earlier().open, true, 'the press opens the fold');
  const reads = second5.calls.filter((c) => c.name === 'getHistory' && c.payload.proposalId === id).length;
  await second5.fire('visibilitychange');
  assert.equal(second5.calls.filter((c) => c.name === 'getHistory' && c.payload.proposalId === id).length, reads, 'kept: not read again without a change');
  ok('after a decision: sub-task status (labelled preview), a result recorded by a person, and a later proposal showing both');
}

// ---------------------------------------------------------------- sections and the department switch: one at a time, nothing lost
{
  const solo = buildPreview({ seed: false });
  const open6 = async () => { const page = await mountLive({ user: 'admin', pv: solo }); for (const b of page.buttons()) seen.add(b.textContent.trim()); return page; };
  const press6 = async (page, label, opts) => { pressed.add(label); const calls = await page.click(label, opts); for (const b of page.buttons()) seen.add(b.textContent.trim()); return calls; };
  await solo.ui('assignMeAll', {}, 'admin');
  await solo.ui('createProposal', { title: 'All seven', requiredDepts: 'product,engineering,qa,security,legal,marketing,support' }, 'admin');
  const page = await open6();
  const panels = () => all(page.root, 'div').filter((e) => e.className === 'deptpanel');
  const current = () => panels().filter((x) => !x.hidden).map((x) => x.attrs['data-dept']);
  assert.equal(panels().length, 7);
  assert.equal(current().length, 1, 'one department at a time');
  assert.equal(solid(page.root).length, 1, `exactly one solid button: ${solid(page.root).join(', ')}`);
  assert.ok(all(page.root, 'details').every((d) => d.attrs.open === undefined), 'no fold opens by itself');
  const box = all(panels()[0], 'input').find((e) => e.attrs.type === 'number');
  box.value = '36';
  const names = { product: 'Product', engineering: 'Engineering', qa: 'QA', security: 'Security', legal: 'Legal', marketing: 'Marketing', support: 'Support & Ops' };
  for (const [key, name] of Object.entries(names).reverse()) {
    noCalls(await press6(page, name), `switching to ${name}`);
    assert.deepEqual(current(), [key]);
    assert.equal(solid(page.root).length, 1, `${name}: one solid button, got ${solid(page.root).join(', ')}`);
    const pressedNow = page.buttons().filter((b) => b.attrs['aria-pressed'] === 'true' && b.className === 'deptpick').map((b) => b.textContent.trim());
    assert.deepEqual(pressedNow, [name]);
  }
  assert.equal(all(panels()[0], 'input').find((e) => e.attrs.type === 'number'), box, 'switching redraws nothing');
  assert.equal(box.value, '36', 'what was typed is still there');
  for (const [label, id] of [['Context', 'panel-context'], ['Record', 'panel-record'], ['Now', 'panel-now']]) {
    noCalls((await press6(page, label)).filter((c) => c.name !== 'getProgress'), label);
    assert.deepEqual(shown(page), [id]);
  }
  ok('sections and departments switch in place: one shown, one solid button, nothing typed is lost, nothing is sent');
}

// ---------------------------------------------------------------- the head button, the all-releases view, approving over the plan
{
  let t = Date.parse('2026-12-01T08:00:00Z');
  const solo = buildPreview({ seed: false, clock: () => t });
  const svc = solo.app.service;
  const person = (accountId) => ({ accountId, via: 't', channel: 'ui' });
  const open7 = async (user, width) => { const page = await mountLive({ user, pv: solo, width }); await page.refresh(); for (const b of page.buttons()) seen.add(b.textContent.trim()); return page; };
  const press7 = async (page, label, opts) => { pressed.add(label); const calls = await page.click(label, opts); await page.refresh(); for (const b of page.buttons()) seen.add(b.textContent.trim()); return calls; };
  const inside = (root, el) => root === el || (root?.kids ?? []).some((k) => k.nodeType === 1 && inside(k, el));
  const head = (page) => page.buttons().filter((b) => /\bprimary\b/.test(b.className));
  const jumps = async (page, label, where, solidButton = label) => {
    assert.deepEqual(head(page).map((b) => b.textContent.trim()), [solidButton], 'one solid button on the page');
    N.active = null;
    noCalls(await press7(page, label), `${label} only brings the person to the work`);
    const box = where(page);
    assert.ok(N.active && box && inside(box, N.active), `${label}: the keyboard is in the block it points at`);
  };
  const cls = (page, name) => all(page.root, 'div').find((e) => (e.className ?? '').split(' ').includes(name));
  const a = await svc.createProposal(person('alice'), { issueKey: 'DEMO-1', title: 'Jump', requiredDepts: 'engineering,security,legal' });
  await jumps(await open7('bob'), 'Add requirements', (p) => all(p.root, 'div').find((e) => e.className === 'deptpanel' && !e.hidden));
  await svc.askDepartment(person('alice'), { proposalId: a.proposalId, fromDept: 'engineering', toDept: 'security', question: 'Ready?' });
  await jumps(await open7('bob'), 'Answer question', (p) => cls(p, 'inbox'));
  const v = (await solo.repo.getProposal(a.proposalId)).version;
  await svc.proposeScope(person('alice'), { proposalId: a.proposalId, expectedVersion: v, addDepts: 'qa', removeDepts: '', handover: '', reason: 'QA should look', dept: 'engineering' });
  await jumps(await open7('quinn'), 'Answer change', (p) => cls(p, 'inbox'));
  assert.equal((await solo.ui('ackScope', { proposalId: a.proposalId, decision: 'ack', dept: 'qa' }, 'quinn')).ok !== false, true);
  await svc.withdrawProposal(person('alice'), { proposalId: a.proposalId, reason: 'start again' });
  const gone = await open7('alice');
  await jumps(gone, 'New request', (p) => cls(p, 'newprop') ?? all(p.root, 'details').find((d) => d.className.startsWith('card newprop')));
  assert.equal(all(gone.root, 'details').find((d) => d.className.startsWith('card newprop')).open, true, 'the form is opened');

  const b = await svc.createProposal(person('alice'), { issueKey: 'DEMO-1', title: 'Plan', requiredDepts: 'engineering,security' });
  const e = await svc.submitTyped('submit_release_window', person('alice'), { proposalId: b.proposalId, expectedVersion: b.version, urgency: 'normal' });
  await svc.submitTyped('submit_required_checks', person('bob'), { proposalId: b.proposalId, expectedVersion: e.version, checks: 'key_rotation' });
  // Waiting for approval: the solid button is the approval itself; the head's button leads to it.
  await jumps(await open7('bob'), 'Review plan', (p) => all(p.root, 'div').find((x) => x.className === 'deptpanel' && !x.hidden), 'Approve plan');

  // a decision-maker approves over the plan, with a reason
  await svc.requestEscalation(person('bob'), { proposalId: b.proposalId, reason: 'The checks need a person.' });
  await solo.ui('assignMeAll', {}, 'admin');
  const boss = await open7('admin');
  field(boss, 'Reason').value = 'Approved after a call';
  for (const f of field(boss, 'Reason').listeners.input ?? []) f();
  const done = only(await press7(boss, 'Approve anyway'), 'resolveEscalation');
  assert.deepEqual([done.ok, done.payload.decision], [true, 'approve'], JSON.stringify(done.res));

  // after the release time the head asks for the result
  const plan = (await solo.repo.getProposal(b.proposalId)).outcome.plan;
  t = plan.release_at * 60_000 + 3_600_000;
  const later = await open7('alice');
  await later.refresh();
  await jumps(later, 'Add result', (p) => all(p.root, 'details').find((d) => d.className === 'resultfold'));

  // the all-releases view: numbers filter, a row or its action opens the release; nothing is sent
  t = Date.parse('2026-12-01T08:00:00Z');
  await svc.createProposal(person('alice'), { issueKey: 'DEMO-1', title: 'Waiting one', requiredDepts: 'engineering,security' });
  await svc.createProposal(person('alice'), { issueKey: 'OTHER-2', title: 'Elsewhere', requiredDepts: 'engineering,security' });
  const over = await open7('bob');
  await press7(over, 'All releases');
  const stat = (name) => over.buttons().find((x) => x.textContent.trim().startsWith(name));
  for (const name of ['Stuck', 'I owe', 'In 7 days']) {
    const label = stat(name).textContent.trim();
    assert.equal(stat(name).attrs['aria-pressed'], 'false');
    noCalls((await press7(over, label)).filter((c) => c.name !== 'listUpcoming'), `${name} only filters`);
    assert.equal(stat(name).attrs['aria-pressed'], 'true', `${name} is pressed`);
    if (over.buttons().some((x) => x.textContent.trim() === 'Show all')) await press7(over, 'Show all');
    assert.equal(stat(name).attrs['aria-pressed'], 'false');
  }
  const rows = () => over.buttons().filter((x) => x.className === 'rowopen').map((x) => x.textContent.trim());
  assert.ok(rows().includes('Elsewhere') && rows().includes('Waiting one'), rows().join(', '));
  noCalls((await press7(over, 'Elsewhere')).filter((c) => c.name !== 'listUpcoming'), 'another issue is opened in Jira');
  assert.match(over.toast() ?? '', /Open OTHER-2 in Jira/);
  noCalls((await press7(over, 'Answer', { nth: over.buttons().filter((x) => x.textContent.trim() === 'Answer').length - 1 })).filter((c) => !['listUpcoming', 'getIssueContext'].includes(c.name)), 'an action in "Needs you" only opens it');
  await press7(over, 'All releases');
  for (const label of rows()) {
    if (!over.buttons().some((x) => x.textContent.trim() === label)) await press7(over, 'All releases');
    await press7(over, label);
  }
  await press7(over, 'All releases');
  await press7(over, 'Waiting one');
  assert.match(over.root.textContent, /Waiting one/);
  assert.ok(all(over.root, 'div').some((x) => x.className === 'guide'), 'the release of this issue opens on the board');
  ok('head button jumps to the work and takes the keyboard there; all-releases numbers filter and rows open; approving over the plan needs a reason');
}

// ---------------------------------------------------------------- a named approver: named in People & access, sent to, confirmed, receipt copied
{
  const solo = buildPreview({ seed: false });
  const open8 = async (user, width) => { const page = await mountLive({ user, pv: solo, width }); await page.refresh(); for (const b of page.buttons()) seen.add(b.textContent.trim()); return page; };
  const press8 = async (page, label, opts) => { pressed.add(label); const calls = await page.click(label, opts); await page.refresh(); for (const b of page.buttons()) seen.add(b.textContent.trim()); return calls; };
  await solo.ui('addMember', { accountId: 'visitor', dept: 'engineering' }, 'admin');
  const adm = await open8('admin');
  await press8(adm, 'People & access');
  const fold = () => all(adm.root, 'details').find((d) => d.textContent.trim().startsWith('Approvers'));
  assert.match(fold().textContent, /None: any member approves\./);
  noCalls((await press8(adm, 'Add approver')).filter((c) => c.name !== 'listMembers'), 'nobody picked');
  assert.match(adm.toast() ?? '', /pick a person first/i);
  const pickApprover = async () => {
    field(adm, 'Approver: search by name').value = 'visitor';
    for (const f of field(adm, 'Approver: search by name').listeners.input ?? []) f();
    await press8(adm, 'Find', { where: pickerOf(adm, 'Approver: search by name') });
    await choosePerson(pickerOf(adm, 'Approver: search by name'), 'Visitor');
    const dept = all(adm.root, 'select').find((x) => x.attrs['aria-label'] === 'Approver for department');
    choose(dept, 'engineering');
    return only((await press8(adm, 'Add approver')).filter((c) => c.name !== 'listMembers'), 'addApprover');
  };
  const added = await pickApprover();
  assert.deepEqual([added.ok, added.payload.accountId, added.payload.dept], [true, 'visitor', 'engineering'], JSON.stringify(added.res));
  assert.match(fold().textContent, /Engineering: +Visitor/);
  noCalls((await press8(adm, 'Remove', { where: fold() })).filter((c) => c.name !== 'listMembers'), 'the first press only asks');
  const removed = only((await press8(adm, 'Confirm', { where: fold() })).filter((c) => c.name !== 'listMembers'), 'removeApprover');
  assert.equal(removed.ok, true, JSON.stringify(removed.res));
  assert.match(fold().textContent, /None: any member approves\./);
  await pickApprover();
  ok('People & access: an administrator names and removes an approver; a removal asks twice');

  const person = (accountId) => ({ accountId, via: 't', channel: 'ui' });
  const r = await solo.app.service.createProposal(person('alice'), { issueKey: 'DEMO-1', title: 'Approver route', requiredDepts: 'engineering,security' });
  const form = await open8('alice');
  assert.ok(!form.root.textContent.includes('Approve automatically'), 'advance approval is not offered where an approver is named');
  const e = await solo.app.service.submitTyped('submit_release_window', person('alice'), { proposalId: r.proposalId, expectedVersion: r.version, urgency: 'normal' });
  await solo.app.service.submitTyped('submit_required_checks', person('bob'), { proposalId: r.proposalId, expectedVersion: e.version, checks: 'key_rotation' });
  const member = await open8('alice', 390);
  assert.deepEqual(solid(member.root), ['Send to Visitor'], 'the member\'s one solid button sends it on');
  const sent = only(await press8(member, 'Send to Visitor'), 'signOff');
  assert.equal(sent.ok, true, JSON.stringify(sent.res));
  assert.equal(sent.res.drafted, true, 'a member\'s approval is a draft');
  assert.match(member.root.textContent, /Sent to +Visitor/);
  assert.match(member.root.textContent, /then +Security/);
  assert.ok(!member.buttons().some((b) => /^(Approve plan|Confirm approval|Send to Visitor)$/.test(b.textContent.trim())), 'nothing left to press for the sender');
  assert.equal(solid(member.root).length, 0, solid(member.root).join(', '));
  const boss = await open8('visitor');
  if (boss.buttons().some((b) => b.textContent.trim() === 'Try 2h review')) await press8(boss, 'Try 2h review');
  if (boss.buttons().some((b) => b.textContent.trim() === 'Try urgent slot')) await press8(boss, 'Try urgent slot');
  assert.deepEqual(solid(boss.root), ['Confirm approval'], 'the approver\'s main button points at it');
  assert.match(boss.root.textContent, /Sent by +Alice +: confirm it here\./);
  noCalls(await press8(boss, 'Confirm draft'), 'the head button only brings the approver to the card');
  const done = only(await press8(boss, 'Confirm approval'), 'signOff');
  assert.equal(done.ok, true, JSON.stringify(done.res));
  assert.equal((await solo.app.service.getArbitrationStatus(person('visitor'), { proposalId: r.proposalId })).depts.engineering, 'ACK');
  await press8(boss, 'Record');
  const rec = all(boss.root, 'details').find((d) => d.textContent.includes('Record ✓'));
  rec.open = true;
  await Promise.all((rec.listeners.toggle ?? []).map((f) => f()));
  await new Promise((res) => setTimeout(res, 60));
  assert.match(rec.textContent, /Approval receipts/);
  assert.match(rec.textContent, /Engineering · plan version \d+ · +Visitor/);
  assert.match(rec.textContent, /Receipt fingerprint [0-9a-f]{64}/);
  assert.doesNotMatch(rec.textContent, /signature|signed|non-repudiat/i);
  noCalls(await press8(boss, 'Copy receipt'), 'copying sends nothing');
  assert.match(boss.toast() ?? '', /Receipt copied|select the text/);
  ok('named approver: a member sends it, the approver confirms with the one solid button, the receipt is read and copied');
}

// ---------------------------------------------------------------- colour theme: Auto → Light → Dark → Auto, no backend call
{
  const page = await open('alice');
  const mode = () => page.doc.documentElement.attrs['data-ui-mode'] ?? 'auto';
  assert.equal(mode(), 'auto', 'starts by following Jira');
  for (const [from, to] of [['Auto', 'light'], ['Light', 'dark'], ['Dark', 'auto']]) {
    const calls = await press(page, from);
    assert.equal(calls.length, 0, `${from}: changing the theme asks the backend nothing`);
    assert.equal(mode(), to, `${from} leads to ${to}`);
  }
  assert.equal(page.buttons().filter((b) => b.attrs.id === 'theme-mode').length, 1, 'one theme button');
  ok('colour theme: one header button cycles Auto, Light and Dark without a backend call');
}

// ---------------------------------------------------------------- the parts of Now: inner tabs, one shown at a time
{
  // Every inner tab label any page showed is pressed once, on a page that shows it; its own panel is then the one shown.
  const isSub = (b) => /\bsubtab\b/.test(b.className || '');
  const users = ['admin', 'alice', 'bob', 'carol', 'sam', 'quinn'];
  const wanted = () => [...seen].filter((l) => !pressed.has(l));
  const pressInner = async (page) => {
    for (const tab of page.buttons().filter(isSub)) {
      const label = tab.textContent.trim();
      if (!wanted().includes(label)) continue;
      noCalls(await press(page, label), `inner tab ${label}`);
      const panelId = tab.attrs['aria-controls'];
      const innerShown = all(page.root, 'div').filter((e) => e.attrs.role === 'tabpanel' && /^now-panel-/.test(e.attrs.id ?? '') && !e.hidden).map((e) => e.attrs.id);
      assert.deepEqual(innerShown, [panelId], `${label}: only its own part of Now is shown`);
    }
  };
  for (const user of users) {
    if (!wanted().length) break;
    const page = await open(user);
    await pressInner(page);
    // Each request on the issue in turn (the picker beside the title), since the parts of Now depend on its state.
    const picker = all(page.root, 'select').find((x) => /\bpicker\b/.test(x.className || ''));
    for (const id of (picker?.kids ?? []).map((o) => o.attrs.value).filter(Boolean)) {
      if (!wanted().length) break;
      const sel = all(page.root, 'select').find((x) => /\bpicker\b/.test(x.className || ''));
      if (!sel) break;
      await page.change(sel, id);
      for (const b2 of page.buttons()) seen.add(b2.textContent.trim());
      await pressInner(page);
    }
  }
  ok('parts of Now: each inner tab shows only its own part and asks the backend nothing');
}

// ---------------------------------------------------------------- office-form rule: tabs folded under “More”, and the language switch
{
  const page = await open('admin');
  const tabLabels = () => page.buttons().filter((b) => b.attrs.role === 'tab' && !b.hidden).map((b) => b.textContent.trim());
  const before = tabLabels();
  assert.ok(before.includes('Now') && before.includes('Record'), 'Now and Record are always shown');
  assert.ok(!before.includes('Context'), 'Context waits behind More');
  await press(page, 'More');
  assert.ok(tabLabels().includes('Context'), 'More shows the folded tabs');
  await press(page, 'Fewer');
  assert.ok(!tabLabels().includes('Context'), 'Fewer folds them again');
  assert.ok(![...seen].some((l) => l === '中文' || l === 'English'), 'there is no language button');
  ok('office-form rule: More folds the extra tabs; there is no language button');
}

// ---------------------------------------------------------------- coverage: every button that ever appeared was pressed
{
  const unpressed = [...seen].filter((l) => !pressed.has(l));
  assert.deepEqual(unpressed, [], `buttons shown but never pressed: ${unpressed.join(', ')}`);
  ok(`coverage: all ${seen.size} distinct buttons shown across the walkthrough were pressed (${[...seen].sort().join(' · ')})`);
}

console.log(`\nPASS panel.clickthrough.test.js (${n} checks)`);
