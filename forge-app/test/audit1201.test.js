/**
 * Regressions found on the judge's path (audit 2026-12-01, B1–B6): the decision record's wording, departments with two
 * kinds of condition, re-opening an escalation, the reason shown for the release time, and the sample's wording.
 */
import assert from 'node:assert/strict';
import { buildPreview } from '../scripts/preview-server.mjs';
import { mountLive, all } from './helpers/fakeDom.js';
import { glanceFacts, pipelineModel } from '../static/ui/src/panel.js';
import { readFileSync } from 'node:fs';
import { recordRows } from '../src/core/service.js';
import { releaseHold } from '../src/core/blockers.js';
import { JsArbiter } from '../src/adapters/jsArbiter.js';

let n = 0;
const ok = (m) => console.log(`  ok ${++n} ${m}`);
const person = (id) => ({ accountId: id, via: 't', channel: 'ui' });

// ---- B1 + B6: the sample path
{
  const pv = buildPreview({ seed: false });
  await pv.ready;
  const must = async (call, payload) => { const r = await pv.ui(call, payload, 'admin'); assert.notEqual(r.ok, false, `${call}: ${JSON.stringify(r.error)}`); return r.data ?? r; };
  await must('assignMeAll', {});
  const p = await must('createProposal', { title: 'Sample: launch', requiredDepts: 'engineering,security,legal' });
  await must('seedSampleSuggestions', { proposalId: p.proposalId });

  const page = await mountLive({ user: 'admin', pv });
  assert.match(page.root.textContent, /Examples only: these sentences were written for the sample\. No comment was read and no quote check ran\./);
  assert.ok(!page.root.textContent.includes('An assistant read this work item'), 'the sample never says comments were read');
  // all three examples used (on a second sample): there is still no real suggestion, so still nothing was read
  const used = buildPreview({ seed: false });
  await used.ready;
  await used.ui('assignMeAll', {}, 'admin');
  const u = await used.ui('createProposal', { title: 'Sample: used', requiredDepts: 'engineering,security,legal' }, 'admin');
  await used.ui('seedSampleSuggestions', { proposalId: u.proposalId }, 'admin');
  const after = await mountLive({ user: 'admin', pv: used });
  for (let i = 0; i < 3; i++) await after.click('Use draft', { nth: 0 });
  assert.ok(!after.buttons().some((b) => b.textContent.trim() === 'Use draft'), 'every example was used');
  assert.match(after.root.textContent, /Examples only: these sentences were written for the sample\. No comment was read and no quote check ran\./);
  assert.ok(!after.root.textContent.includes('An assistant read this work item'), 'also after the examples were used');
  ok('B6: with only sample examples on show, the card says nothing was read or checked');

  const board = await must('getBoard', {});
  const find = (o, out = []) => { if (o && typeof o === 'object') { if (o.suggestionId && o.dept === 'security') out.push(o); for (const v of Object.values(o)) find(v, out); } return out; };
  await must('adoptSuggestion', { proposalId: p.proposalId, suggestionId: find(board)[0].suggestionId });
  await must('submitRequiredChecks', { proposalId: p.proposalId, dept: 'security', expectedVersion: p.version, checks: 'key_rotation,pen_test' });
  await pv.app.service._audit(p.proposalId, person('admin'), 'submit_required_checks', 'E_VERSION_CONFLICT');
  await pv.app.service._audit(p.proposalId, person('admin'), 'confirm_wait', 'waiting for a person to confirm: legal');
  const report = await must('getAuditReport', { proposalId: p.proposalId });
  const lines = report.entries.map((e) => e.what);
  assert.ok(lines.some((x) => /^AI record updated — sample Security required checks \+\d/.test(x)), lines.join('\n'));
  assert.deepEqual(lines.filter((x) => x.includes('not accepted')), ['Submitted required checks: not accepted (the page was out of date)']);
  assert.ok(lines.includes('Waiting for a person — waiting for a person to confirm: Legal'));
  ok('B1: events Concordia records in words are shown as they happened; only error codes read as refused');
}

// ---- B2 + B3: a department with two kinds of condition
{
  const pv = buildPreview({ seed: false });
  await pv.ready;
  const svc = pv.app.service;
  const p = await svc.createProposal(person('maya'), { issueKey: 'DEMO-1', title: 'Campaign', requiredDepts: 'marketing,legal' });
  let page = await mountLive({ user: 'maya', pv });
  for (const t of ['Marketing input — timing', 'Marketing input — required checks', 'Submit timing', 'Submit checks']) assert.ok(page.root.textContent.includes(t), t);
  ok('B2: Marketing is offered both its forms');

  const a = await svc.submitTyped('submit_release_window', person('maya'), { proposalId: p.proposalId, expectedVersion: p.version, urgency: 'planned', prepHours: 48 });
  page = await mountLive({ user: 'maya', pv });
  assert.ok(page.root.textContent.includes('Submit checks') && !page.root.textContent.includes('Submit timing'), 'only the kind not yet on file is offered');
  const b = await svc.submitTyped('submit_required_checks', person('maya'), { proposalId: p.proposalId, expectedVersion: a.version, checks: 'brand_review' });
  const typesOf = async () => (await pv.repo.listConstraints(p.proposalId)).find((c) => c.dept === 'marketing').constraints.map((c) => c.type).sort();
  assert.deepEqual(await typesOf(), ['prep_after_release', 'release_target', 'required_check']);
  ok('B3: sending checks keeps the timing already sent');

  const c = await svc.submitTyped('submit_required_checks', person('maya'), { proposalId: p.proposalId, expectedVersion: b.version, checks: 'pricing_approval' });
  assert.deepEqual((await pv.repo.listConstraints(p.proposalId))[0].constraints.filter((x) => x.type === 'required_check').map((x) => x.key), ['pricing_approval']);
  assert.ok((await typesOf()).includes('prep_after_release'));
  await svc.submitConstraints(person('maya'), { proposalId: p.proposalId, dept: 'marketing', expectedVersion: c.version, constraintsJson: JSON.stringify([{ kind: 'hard', type: 'required_check', key: 'brand_review' }]) }, undefined);
  assert.deepEqual(await typesOf(), ['required_check']);
  ok('B3: sending a kind again replaces only that kind; the full submit still replaces everything');

  page = await mountLive({ user: 'maya', pv });
  await svc.saveDraft(person('maya'), { proposalId: p.proposalId, dept: 'marketing', kind: 'required_checks', checks: 'launch_announcement' });
  page = await mountLive({ user: 'maya', pv });
  assert.ok(page.root.textContent.includes('Submit checks'), 'a kept draft of a kind already sent is shown');
  ok('B2: a draft of a kind already sent can still be seen and sent');
}

// ---- B4: the opener of an escalated proposal
{
  const pv = buildPreview({ seed: false });
  await pv.ready;
  const svc = pv.app.service;
  const p = await svc.createProposal(person('alice'), { issueKey: 'DEMO-1', title: 'Escalated one', requiredDepts: 'engineering,security' });
  await svc.requestEscalation(person('alice'), { proposalId: p.proposalId, reason: 'stuck' });
  const alice = await mountLive({ user: 'alice', pv });
  const labels = alice.buttons().map((x) => x.textContent.trim());
  assert.ok(labels.includes('Reopen') && labels.includes('Reject request') && !labels.includes('Approve anyway') && !labels.includes('Approve plan'), labels.join(', '));
  const bob = await mountLive({ user: 'bob', pv });
  assert.ok(!bob.buttons().some((x) => x.textContent.trim() === 'Reopen'), 'one department alone cannot decide');
  ok('B4: the opener can re-open or reject, not approve; one department alone is offered neither');
}

// ---- B5: why this time
{
  const pv = buildPreview({ seed: false });
  await pv.ready;
  const svc = pv.app.service;
  const p = await svc.createProposal(person('alice'), { issueKey: 'DEMO-1', title: 'Why', requiredDepts: 'engineering,security,legal' });
  let r = await svc.submitTyped('submit_release_window', person('alice'), { proposalId: p.proposalId, expectedVersion: p.version, urgency: 'hotfix' });
  r = await svc.submitTyped('submit_required_checks', person('bob'), { proposalId: p.proposalId, expectedVersion: r.version, checks: 'pen_test' });
  r = await svc.submitTyped('submit_review_requirement', person('carol'), { proposalId: p.proposalId, expectedVersion: r.version, minReviewHours: 24 });
  const why = r.arbitration.why;
  assert.match(why, /Earliest time that meets every hard condition\. Work that has to fit first: 24h review \(Legal\) \+ .* 24h \(Security\)\./);
  assert.equal(glanceFacts({ state: 'PENDING_SIGNOFF', arbitration: r.arbitration }).why, why);
  ok('B5: the glance card says what has to fit before the release time, and whose condition it is');

  const q = await svc.createProposal(person('alice'), { issueKey: 'DEMO-2', title: 'Later', requiredDepts: 'engineering,security' });
  let s = await svc.submitTyped('submit_release_window', person('alice'), { proposalId: q.proposalId, expectedVersion: q.version, urgency: 'planned', latestIso: new Date(Date.now() + 30 * 86400000).toISOString(), earliestIso: new Date(Date.now()).toISOString() });
  s = await svc.submitTyped('submit_required_checks', person('bob'), { proposalId: q.proposalId, expectedVersion: s.version, checks: 'key_rotation' });
  assert.match(s.arbitration.why, /^Not the earliest possible: \d{4}-\d\d-\d\d \d\d:\d\d UTC also meets every hard condition, but suits Engineering less\.$/);
  ok('B5: a later time names whose preference moved it');

  const d = await svc.createProposal(person('alice'), { issueKey: 'DEMO-3', title: 'Dated', requiredDepts: 'engineering,security' });
  let u = await svc.submitTyped('submit_release_window', person('alice'), { proposalId: d.proposalId, expectedVersion: d.version, urgency: 'hotfix', earliestIso: new Date(Date.now() + 48 * 3600000).toISOString(), latestIso: new Date(Date.now() + 90 * 3600000).toISOString() });
  u = await svc.submitTyped('submit_required_checks', person('bob'), { proposalId: d.proposalId, expectedVersion: u.version, checks: 'key_rotation' });
  assert.equal(u.arbitration.why, 'Earliest time that meets every hard condition: earlier times break the dates or preparation time of Engineering.');
  ok('B5: when a date holds the release back, the reason names the date, not the work');
}

// ---- G1: the time to answer by is never later than the moment the step closes
{
  const now = Date.parse('2026-12-01T05:00:00Z'), H = 3_600_000;
  const late = releaseHold({ releaseMs: now + 48 * H, leadHours: 24, dueMs: now + H }, now);
  assert.equal(late.actBy, new Date(now + H).toISOString());
  assert.equal(releaseHold({ releaseMs: now + 48 * H, leadHours: 47, dueMs: now + 4 * H }, now).actBy, new Date(now + H).toISOString(), 'an earlier work start still counts');
  const m = pipelineModel({ state: 'COLLECTING', requiredDepts: ['legal'], depts: { legal: 'WAITING' }, dueAt: new Date(now + H).toISOString() }, { blockers: [], hold: { releaseAt: new Date(now + 48 * H).toISOString(), actBy: new Date(now + H + 120000).toISOString() } }, now);
  assert.equal(m.runway.actBy, new Date(now + H).toISOString(), 'the panel caps an older blocker list too');
  ok('G1: answers are asked for no later than the collection or sign-off deadline');
}

// ---- G2, G4, G6, G7, G8: the sample path to a decision, its feed, its record and the next proposal
{
  const pv = buildPreview({ seed: false });
  await pv.ready;
  const must = async (call, payload) => { const r = await pv.ui(call, payload, 'admin'); assert.notEqual(r.ok, false, `${call}: ${JSON.stringify(r.error)}`); return r.data ?? r; };
  const page = await mountLive({ user: 'admin', pv });
  await page.click('Try sample');
  assert.equal(page.toast(), 'Sample ready: you hold every department, so you can answer for each one');
  assert.match(page.root.textContent, /Review time: at least 24 hours · DPIA/);
  ok('G6: one "Sample ready" message stays on screen, and the Legal example asks for the DPIA its sentence names');

  const board = async () => (await must('getBoard', { issueKey: 'DEMO-1' })).proposals[0];
  for (const x of (await board()).suggestions) await must('adoptSuggestion', { proposalId: x.proposalId ?? (await board()).proposalId, suggestionId: x.suggestionId });
  const draft = (await board()).drafts.legal.review_requirement.fields;
  assert.deepEqual([draft.dpia, draft.gdprImpact], [true, false]);
  const form = await mountLive({ user: 'admin', pv });
  const dpia = all(form.root, 'label').find((l) => l.textContent.trim() === 'DPIA' && l.firstChild?.tag === 'input');
  assert.equal(dpia.firstChild.checked, true, 'the draft has DPIA ticked');
  const hourRow = all(form.root, 'span').find((x) => x.kids[0]?.text?.startsWith('Minimum review'));
  assert.deepEqual([hourRow.kids[0].text, hourRow.kids.at(-1).text], ['Minimum review ', ' h']);
  const pid = (await board()).proposalId;
  for (const [dept, kind] of [['engineering', 'release_window'], ['security', 'required_checks'], ['legal', 'review_requirement']]) await must('submitDraft', { proposalId: pid, dept, kind, expectedVersion: (await board()).version });
  const planned = await board();
  assert.match(planned.arbitration.why, /24h review \(Legal\).*\(Security\)/);
  for (const dept of planned.requiredDepts) { const b = await board(); await must('signOff', { proposalId: pid, solutionId: b.arbitration.chosen.id, dept, decision: 'ack', expectedVersion: b.version }); }
  const done = await board();
  const feed = done.activity.map((a) => a.text);
  assert.equal(feed.filter((x) => x === 'A plan was calculated and sent for sign-off').length, 1, feed.join('\n'));
  assert.equal(feed.filter((x) => x === 'Everyone approved: the plan is committed').length, 1, feed.join('\n'));
  assert.ok(done.outcome.plan.tasks.every((t) => !/\d\d:\d\d/.test(t.title) || / UTC\b/.test(t.title)), 'a time in a task title says UTC');
  ok('G2: the feed shows one plan and one commit');

  const stored = await pv.repo.listAudit(pid);
  const before = JSON.stringify(stored);
  const report = await must('getAuditReport', { proposalId: pid });
  assert.equal(JSON.stringify(await pv.repo.listAudit(pid)), before, 'reading the record changes nothing stored');
  assert.equal(report.chain.valid, true);
  assert.equal(stored.filter((e) => ['submit_constraints', 'submit_draft', 'submit_release_window', 'submit_required_checks', 'submit_review_requirement'].includes(e.tool)).length, 9, 'all stored entries stay');
  const lines = report.entries.map((e) => e.what);
  const sends = lines.filter((x) => x.startsWith('Submitted'));
  assert.deepEqual(sends.map((x) => x.split(' — ')[0]), ['Submitted timing from a kept draft', 'Submitted required checks from a kept draft', 'Submitted a review requirement from a kept draft'], lines.join('\n'));
  assert.equal(sends[0].split(' — ')[1], 'Engineering: as soon as possible within 72 h (preferred)');
  assert.equal(sends[2].split(' — ')[1], 'Legal: review of at least 24 h; check: Data protection impact assessment (DPIA)');
  assert.doesNotMatch(report.export.markdown + report.export.csv, /sug_|soft asap|Submitted conditions|Sent a kept draft/);
  assert.ok(lines.indexOf(sends[2]) < lines.findIndex((x) => x.startsWith('Status changed: collecting requirements')), 'the send comes before the status change it caused');
  ok('G7: the record shows one row per send, in words, without internal ids, before the status change; the chain is untouched');

  // A random id whose digits look like a phone number is masked when the entry is written; no half id reaches a reader.
  for (const [i, half] of ['[REDACTED:pii]f5479e', '2e8a43d[REDACTED:pii]', '2e[REDACTED:pii]4d'].entries()) await pv.repo.appendAudit({ id: `evt_half${i}`, proposalId: pid, at: Date.now(), actor: 'admin', via: 'test', tool: 'adopt_suggestion', result: `ok · Legal used suggestion sug_${half} as its draft`, version: null });
  const halves = (await must('getAuditReport', { proposalId: pid })).entries.map((e) => e.what).filter((x) => /Legal used a suggestion as its draft$/.test(x));
  assert.equal(halves.length, 4, 'the real entry and the three with a masked id read the same');
  ok('G7: an id the personal-data filter cut in half is still left out of the record people read');

  await must('createProposal', { title: 'Next one', requiredDepts: 'engineering,security' });
  const next = await mountLive({ user: 'admin', pv });
  assert.match(next.root.textContent, /\d+ open\.\s+The release time has not come/);
  ok('G4: the "Decided before" summary ends its sentence');

  // G5: the timing line belongs to a department that takes part
  const empty = buildPreview({ seed: false });
  await empty.ready;
  await empty.ui('assignMeAll', {}, 'admin');
  const blank = await mountLive({ user: 'admin', pv: empty });
  const row = all(blank.root, 'label').find((l) => l.textContent.includes('Also send Product'));
  const product = all(blank.root, 'input').find((i) => i.attrs.type === 'checkbox' && i.value === 'product');
  const tick = (on) => { product.checked = on; for (const f of product.listeners.change ?? []) f({ target: product }); };
  tick(false);
  assert.deepEqual([row.hidden, row.firstChild.checked], [true, false]);
  tick(true);
  assert.deepEqual([row.hidden, row.firstChild.checked], [false, false], 'offered, and nothing is ticked for the person');
  row.firstChild.checked = true;
  tick(false);
  assert.deepEqual([row.hidden, row.firstChild.checked], [true, false], 'leaving Product out unticks what was ticked');
  tick(true);
  assert.deepEqual([row.hidden, row.firstChild.checked], [false, false], 'offered again, still not ticked for them');
  ok('G5: unticking Product hides and unticks "Also send Product\'s timing"');
}

// ---- G3: an escalation nobody answered
{
  const pv = buildPreview({ seed: false });
  await pv.ready;
  await pv.ui('assignMeAll', {}, 'admin');
  const p = await pv.ui('createProposal', { title: 'Silent', requiredDepts: 'engineering,security' }, 'admin');
  await pv.app.service.requestEscalation(person('admin'), { proposalId: p.proposalId, reason: 'nobody answered' });
  const refusing = { ...pv, ui: (call, payload, who) => (call === 'resolveEscalation' ? Promise.resolve({ ok: false, error: { code: 'E_STATE_INVALID', message: 'Not now.' } }) : pv.ui(call, payload, who)) };
  const page = await mountLive({ user: 'admin', pv: refusing });
  const discuss = all(page.root, 'li').find((l) => l.textContent.includes('Requirements') && /^g-/.test(l.className));
  assert.equal(discuss.className, 'g-next', 'a step nobody completed is not ticked');
  const buttons = page.buttons().map((b) => b.textContent.trim());
  assert.ok(!buttons.includes('Approve plan') && !buttons.includes('Approve anyway'), buttons.join(', '));
  assert.equal(page.buttons().find((b) => b.textContent.trim() === 'Reopen').className, 'lead', 'reopening is the marked way on');
  assert.deepEqual(page.buttons().filter((b) => /\bprimary\b/.test(b.className)).map((b) => b.textContent.trim()), ['Decide now'], 'one solid button, in the head');
  const field = () => all(page.root, 'input').find((i) => i.attrs.placeholder === 'Reason');
  field().value = 'Give them more time';
  for (const f of field().listeners.input ?? []) f();
  await page.click('Reopen');
  assert.equal(page.toast(), 'Not now.');
  assert.equal(field().value, 'Give them more time', 'a refusal keeps the typed reason');
  const refusal = await pv.ui('resolveEscalation', { proposalId: p.proposalId, decision: 'approve', reason: 'x' }, 'admin');
  assert.equal(refusal.error.message, 'Cannot approve: Engineering, Security never submitted conditions, so a plan would ignore them. Re-open it so they can submit, or reject it.');
  ok('G3: no tick, no approval that would be refused, plain refusal words, and the reason survives');
}

// ---- G7 limits + G8: what is merged or moved, names in the arbiter's words, and the reminder's own line
{
  const e = (tool, result, extra = {}) => ({ tool, result, actor: 'a', via: 'ui', version: 2, at: 1000, ...extra });
  assert.equal(recordRows([e('submit_constraints', 'ok · legal: hard review 4-4h'), e('submit_review_requirement', 'ok', { actor: 'b' })]).length, 2, 'two people stay two rows');
  assert.equal(recordRows([e('submit_constraints', 'E_VERSION_CONFLICT', { version: null }), e('submit_required_checks', 'E_VERSION_CONFLICT', { version: null })]).length, 1);
  assert.equal(recordRows([e('submit_constraints', 'ok · x: y'), e('submit_required_checks', 'E_SCHEMA', { version: null })]).length, 2);
  const apart = recordRows([e('transition', 'COLLECTING→ARBITRATED→PENDING_SIGNOFF', { actor: 'system' }), e('transition', 'PENDING_SIGNOFF→COLLECTING (round 2)', { actor: 'system' }), e('submit_constraints', 'ok · x: y')]);
  assert.equal(apart.at(-1).event.tool, 'submit_constraints', 'a send after collection reopened stays where it is');
  const far = recordRows([e('transition', 'COLLECTING→ARBITRATED→PENDING_SIGNOFF', { actor: 'system' }), e('submit_constraints', 'ok · x: y', { at: 1000 + 3_600_000 })]);
  assert.equal(far[0].event.tool, 'transition');

  const hard = (dept, earliest, latest) => ({ dept, constraints: [{ kind: 'hard', type: 'release_window', earliest, latest }] });
  const r = await new JsArbiter().arbitrate({ proposal_id: 'p', version: 1, now: 0, slots: [600, 1200], review_options_hours: [4], submissions: [hard('engineering', 0, 700), hard('data', 1100, 1300)], dept_names: { data: 'Data & Privacy' } });
  assert.match(r.explanation, /The conflict is between Data & Privacy, Engineering\./);
  assert.deepEqual(r.conflicts[0].depts, ['data', 'engineering'].sort(), 'structured results keep the keys');
  const css = readFileSync(new URL('../static/ui/src/styles.css', import.meta.url), 'utf8');
  assert.match(css, /\.blocker details\.remind \{ flex: 1 0 100%; margin: 0; \}/);
  assert.doesNotMatch(css, /details\.remind\[open\]/);
  assert.match(css, /\.node \{[^}]*align-items: baseline;/);
  ok('G7/G8: rows merge only for one send; the arbiter writes department names; opening a reminder moves nothing above it');
}

assert.ok(typeof all === 'function');
console.log(`PASS audit1201.test.js (${n} groups)`);
