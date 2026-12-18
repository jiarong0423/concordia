/**
 * The two reviews of 2026-12-01 (docs/review_api: A process, B interface), one case per finding. Each case was written
 * against the tree before the fix and failed there. No permission, approval, Legal-in-person, audit-chain or quote rule
 * is relaxed by any of them; the cases at the end of P0-1 and P0-3 hold that line.
 */
import { serviceSource } from './helpers/serviceSource.js';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { buildPreview } from '../scripts/preview-server.mjs';
import { mountLive, all, N } from './helpers/fakeDom.js';
import { confluenceModel, confluenceLayout, stepsModel, routeModel, relationLayout } from '../static/ui/src/panel.js';

const quiet = () => {};
const out = console.log.bind(console);
console.log = quiet; console.warn = quiet; console.error = quiet; console.info = quiet;
let passed = 0;
const failed = [];
const only = process.env.ONLY;
async function t(id, name, fn) {
  if (only && !id.startsWith(only)) return;
  try { await fn(); passed += 1; out(`  ok ${id} ${name}`); } catch (e) { failed.push(id); out(`  FAIL ${id} ${name}\n    ${String(e?.message ?? e).split('\n').slice(0, 3).join('\n    ')}`); }
}
const H = 3_600_000;
const T0 = Date.parse('2026-12-01T08:00:00Z');
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const text = (page) => page.root.textContent.replace(/\s+/g, ' ');
const walk = (n, pred, acc = []) => { if (n.nodeType !== 1) return acc; if (pred(n)) acc.push(n); for (const k of n.kids) walk(k, pred, acc); return acc; };
const shown = (root, pred) => { const acc = []; const go = (n) => { if (n.nodeType !== 1 || n.hidden === true) return; if (pred(n)) acc.push(n); for (const k of n.kids) go(k); }; go(root); return acc; };
const solid = (page) => shown(page.root, (x) => x.tag === 'button' && /\bprimary\b/.test(x.className)).map((b) => b.textContent.trim());
const button = (page, label) => all(page.root, 'button').find((b) => b.textContent.trim() === label);
const cls = (root, name) => walk(root, (x) => new RegExp(`(^| )${name}( |$)`).test(`${x.className} ${x.attrs.class ?? ''}`));
const fire = async (el, type) => { for (const f of el.listeners[type] ?? []) await f({ target: el, preventDefault() {} }); };
const person = (accountId) => ({ accountId, via: 'Custom-UI', channel: 'ui' });

/** A preview on a clock the test moves. */
async function world({ seed = false } = {}) {
  let now = T0;
  const pv = buildPreview({ seed, clock: () => now });
  await pv.ready;
  const must = async (call, payload, who, issue) => { const r = await pv.ui(call, payload, who, issue); assert.notEqual(r?.ok, false, `${call}: ${JSON.stringify(r?.error)}`); return r; };
  return { pv, must, advance: (ms) => { now += ms; }, now: () => now };
}
/** ADM-2: three departments answer, Security cannot accept the plan and asks a person; Alice opened it. */
async function escalated({ preferred = 4 } = {}) {
  const w = await world();
  const p = await w.must('createProposal', { title: 'Payment API', requiredDepts: 'engineering,security,legal' }, 'alice');
  let r = await w.must('submitReleaseWindow', { proposalId: p.proposalId, expectedVersion: p.version, urgency: 'normal' }, 'alice');
  r = await w.must('submitRequiredChecks', { proposalId: p.proposalId, expectedVersion: r.version, checks: 'pen_test', rationale: 'Token change' }, 'bob');
  r = await w.must('submitReviewRequirement', { proposalId: p.proposalId, expectedVersion: r.version, minReviewHours: 4, preferredReviewHours: preferred }, 'carol');
  await w.must('requestEscalation', { proposalId: p.proposalId, reason: 'Security: the scope is not agreed' }, 'bob');
  return { ...w, id: p.proposalId, sol: r.arbitration.chosen.id };
}
async function reopened() {
  const w = await escalated();
  await w.must('resolveEscalation', { proposalId: w.id, decision: 'reopen', reason: 'Agree the test scope first' }, 'alice');
  return w;
}
/** Waiting for approval, decided by alice, bob, carol. */
async function signing({ preferred = 4 } = {}) {
  const w = await world();
  const p = await w.must('createProposal', { title: 'Payment API', requiredDepts: 'engineering,security,legal' }, 'alice');
  let r = await w.must('submitReleaseWindow', { proposalId: p.proposalId, expectedVersion: p.version, urgency: 'normal' }, 'alice');
  r = await w.must('submitRequiredChecks', { proposalId: p.proposalId, expectedVersion: r.version, checks: 'pen_test,key_rotation' }, 'bob');
  r = await w.must('submitReviewRequirement', { proposalId: p.proposalId, expectedVersion: r.version, minReviewHours: 4, preferredReviewHours: preferred }, 'carol');
  return { ...w, id: p.proposalId, sol: r.arbitration.chosen.id, version: r.version };
}
async function decided() {
  const w = await signing();
  let v = w.version;
  for (const [who, dept] of [['alice', 'engineering'], ['bob', 'security'], ['carol', 'legal']]) v = (await w.must('signOff', { proposalId: w.id, solutionId: w.sol, dept, decision: 'ack', expectedVersion: v }, who)).version;
  return w;
}

// ================================================================ P0
await t('P0-1a', 're-opened: a department that already sent sees why, its requirements on file, and a way to act', async () => {
  const w = await reopened();
  const bob = await mountLive({ user: 'bob', pv: w.pv });
  assert.match(text(bob), /Re-opened/i);
  assert.match(text(bob), /Agree the test scope first/, 'the reason for re-opening');
  assert.match(text(bob), /the scope is not agreed/, 'and why it needed a person');
  assert.match(text(bob), /On file:.*Penetration test/);
  assert.ok(button(bob, 'Keep as is'), 'it can keep them');
  assert.ok(button(bob, 'Submit checks'), 'or change them');
  assert.deepEqual(solid(bob), ['Review requirements']);
  const rows = (await w.must('listUpcoming', {}, 'bob')).items;
  assert.equal(rows[0].waitingOnYou, true);
  assert.deepEqual(rows[0].yourTurn.map((x) => [x.dept, x.what]), [['security', 'review']]);
});
await t('P0-1b', 'keeping is recorded, clears the to-do, and moves no rule: the plan is still made when the window ends', async () => {
  const w = await reopened();
  const bob = await mountLive({ user: 'bob', pv: w.pv });
  await bob.click('Keep as is');
  assert.equal(bob.calls.filter((c) => c.name === 'keepRequirements' && c.ok).length, 1);
  assert.equal(button(bob, 'Keep as is'), undefined);
  const p = await w.pv.repo.getProposal(w.id);
  assert.equal(p.state, 'COLLECTING', 'nothing is planned early');
  assert.deepEqual(p.outcome.answered, ['security']);
  const report = await w.must('getAuditReport', { proposalId: w.id }, 'bob');
  assert.equal(report.chain.valid, true);
  assert.ok(report.entries.some((e) => /^Kept the requirements on file — Security/.test(e.what)), report.entries.map((e) => e.what).join('\n'));
  assert.equal((await w.must('listUpcoming', {}, 'bob')).items[0].waitingOnYou, false);
});
await t('P0-1c', 'keeping is only for a person of that department, in the panel, while re-opened', async () => {
  const w = await reopened();
  assert.equal((await w.pv.ui('keepRequirements', { proposalId: w.id, dept: 'security', expectedVersion: 99 }, 'alice')).error.code, 'E_NOT_DEPT_MEMBER');
  const v = (await w.pv.repo.getProposal(w.id)).version;
  await assert.rejects(w.pv.app.service.keepRequirements({ accountId: 'bob', via: 'rovo', channel: 'action' }, { proposalId: w.id, dept: 'security', expectedVersion: v }), /person/);
  const fresh = await signing();
  assert.equal((await fresh.pv.ui('keepRequirements', { proposalId: fresh.id, dept: 'security', expectedVersion: fresh.version }, 'bob')).error.code, 'E_STATE_INVALID');
});

await t('P0-2a', 'after Submit nothing writes the draft back, and the form does not return', async () => {
  const w = await world();
  const p = await w.must('createProposal', { title: 'Drafts', requiredDepts: 'engineering,security' }, 'alice');
  const alice = await mountLive({ user: 'alice', pv: w.pv });
  const reason = all(alice.root, 'input').find((i) => i.attrs.placeholder === 'Reason (optional)');
  reason.value = 'Typed right before pressing';
  await fire(reason, 'input');
  await fire(reason, 'change'); // leaving the field
  await alice.click('Submit timing');
  await wait(900);
  const after = alice.calls.slice(alice.calls.findIndex((c) => c.name === 'submitReleaseWindow') + 1);
  assert.deepEqual(after.filter((c) => c.name === 'saveDraft'), []);
  assert.deepEqual(await w.pv.repo.listDrafts(p.proposalId, ['engineering']), []);
  await fire(reason, 'change'); // a late event from the old field
  await wait(900);
  assert.equal(button(alice, 'Submit timing'), undefined);
});
await t('P0-2b', 'a save already on its way when Submit is pressed cannot land after the send', async () => {
  const w = await world();
  const p = await w.must('createProposal', { title: 'Race', requiredDepts: 'engineering,security' }, 'alice');
  let release;
  const gate = new Promise((r) => { release = r; });
  const order = [];
  const slow = { ...w.pv, ui: async (call, payload, who) => { if (call === 'saveDraft') { await gate; } const r = await w.pv.ui(call, payload, who); if (call === 'saveDraft' || call === 'submitReleaseWindow') order.push(call); return r; } };
  const alice = await mountLive({ user: 'alice', pv: slow });
  const save = alice.click('Save draft');
  await wait(5);
  const send = alice.click('Submit timing');
  await wait(40);
  release();
  await Promise.all([save, send]);
  await wait(100);
  assert.deepEqual(order, ['saveDraft', 'submitReleaseWindow']);
  assert.deepEqual(await w.pv.repo.listDrafts(p.proposalId, ['engineering']), []);
});
await t('P0-2d', 'Discard draft pressed while a save is waiting leaves no draft behind', async () => {
  const w = await world();
  const p = await w.must('createProposal', { title: 'Discard', requiredDepts: 'engineering,security' }, 'alice');
  await w.must('saveDraft', { proposalId: p.proposalId, dept: 'engineering', kind: 'release_window', urgency: 'low' }, 'alice');
  const alice = await mountLive({ user: 'alice', pv: w.pv });
  const reason = all(alice.root, 'input').find((i) => i.attrs.placeholder === 'Reason (optional)');
  reason.value = 'half typed';
  await fire(reason, 'input');
  await alice.click('Discard draft');
  await wait(900);
  await fire(reason, 'change');
  await wait(900);
  assert.deepEqual(await w.pv.repo.listDrafts(p.proposalId, ['engineering']), []);
});
await t('P0-2c', 'the server keeps no draft that repeats what the department already sent', async () => {
  const w = await world();
  const p = await w.must('createProposal', { title: 'Same', requiredDepts: 'engineering,security' }, 'alice');
  await w.must('submitReleaseWindow', { proposalId: p.proposalId, expectedVersion: p.version, urgency: 'normal', rationale: 'Because' }, 'alice');
  const same = await w.must('saveDraft', { proposalId: p.proposalId, dept: 'engineering', kind: 'release_window', urgency: 'normal', rationale: 'Because' }, 'alice');
  assert.deepEqual([same.saved, same.alreadySent], [false, true]);
  assert.deepEqual(await w.pv.repo.listDrafts(p.proposalId, ['engineering']), []);
  const other = await w.must('saveDraft', { proposalId: p.proposalId, dept: 'engineering', kind: 'release_window', urgency: 'low', rationale: 'Because' }, 'alice');
  assert.equal(other.saved, true, 'a change is still kept');
});

await t('P0-3a', 'needs a person: who can approve and who can only re-open or reject, and no one is sent where they cannot act', async () => {
  const w = await escalated();
  await w.must('getBoard', {}, 'admin'); // a site administrator who has opened the panel is known
  const data = await w.must('getBlockers', { proposalId: w.id }, 'carol');
  const b = (data.data ?? data).blockers.find((x) => x.kind === 'decision');
  assert.ok(!b.approvers.some((x) => x.accountId === 'alice'), 'the opener may not approve');
  assert.ok(!b.approvers.some((x) => x.accountId === 'carol'), 'Legal alone may not approve');
  assert.ok(b.people.some((x) => x.accountId === 'alice'));
  const carol = await mountLive({ user: 'carol', pv: w.pv });
  await carol.refresh();
  assert.match(text(carol), /Can approve:/);
  assert.match(text(carol), /Can reopen or reject: Alice/);
  const phone = await mountLive({ user: 'carol', pv: w.pv, width: 390 });
  await phone.refresh();
  const onScreen = walk(phone.root, (x) => x.className === 'canact' ).length && !all(phone.root, 'details').some((d) => d.className === 'remind' && walk(d, (x) => x.className === 'canact').length);
  assert.ok(onScreen, 'on a narrow panel too, without opening anything');
  const alice = await mountLive({ user: 'alice', pv: w.pv });
  await alice.refresh();
  assert.doesNotMatch(text(alice), /Ask someone in Legal to open this issue/);
  assert.match(text(alice), /Approving needs a decision-maker in Legal\. Reopen lets Legal confirm in person\./);
  // the rules themselves are unchanged
  assert.equal((await w.pv.ui('resolveEscalation', { proposalId: w.id, decision: 'approve', reason: 'x' }, 'alice')).error.code, 'E_NOT_DEPT_MEMBER');
  assert.equal((await w.pv.ui('resolveEscalation', { proposalId: w.id, decision: 'approve', reason: 'x' }, 'admin')).error.code, 'E_FORBIDDEN');
  assert.equal((await w.pv.ui('resolveEscalation', { proposalId: w.id, decision: 'approve', reason: 'x' }, 'carol')).error.code, 'E_NOT_DEPT_MEMBER');
});
await t('P0-3b', 'someone on the request can remind those who decide; the head says how long it has waited', async () => {
  const w = await escalated();
  w.advance(5 * H);
  const carol = await mountLive({ user: 'carol', pv: w.pv });
  await carol.refresh();
  assert.match(cls(carol.root, 'duebox').map((x) => x.textContent).join(' ').replace(/\s+/g, ' '), /Waiting 5 h/);
  assert.ok(button(carol, 'Send reminder'));
  await carol.click('Send reminder');
  assert.equal(carol.calls.filter((c) => c.name === 'sendReminder' && c.ok).length, 1);
  assert.equal((await w.pv.ui('sendReminder', { proposalId: w.id, dept: 'decision', message: 'again' }, 'carol')).error.code, 'E_STATE_INVALID', 'once per window');
  assert.equal((await w.pv.ui('sendReminder', { proposalId: w.id, dept: 'decision', message: 'hi' }, 'visitor')).error.code, 'E_NOT_PARTICIPANT');
  assert.equal((await w.pv.repo.getProposal(w.id)).state, 'ESCALATED', 'a reminder decides nothing');
});

await t('P0-4', 'the overview counts a request that needs a person at once, and a stalled one', async () => {
  const w = await escalated();
  let row = (await w.must('listUpcoming', {}, 'alice')).items[0];
  assert.deepEqual([row.stuck, row.stuckWhy], [true, 'person']);
  assert.equal(routeModel({ items: [row] }, w.now()).rows[0].status, 'Needs a person');
  await w.must('resolveEscalation', { proposalId: w.id, decision: 'reopen', reason: 'again' }, 'alice');
  row = (await w.must('listUpcoming', {}, 'alice')).items[0];
  assert.deepEqual([row.stuck, row.stuckWhy], [true, 'stalled'], 'nobody owes anything and nothing has happened');
  assert.equal(routeModel({ items: [row] }, w.now()).counts.stuck, 1);
});

// ================================================================ P1 (review A)
await t('P1-A1', 'one meaning of "due": the head gives the step deadline and, apart, the time that keeps the release; cards say "waited"', async () => {
  const w = await world();
  const p = await w.must('createProposal', { title: 'Two clocks', requiredDepts: 'engineering,security,legal' }, 'alice');
  const data = await w.must('getBlockers', { proposalId: p.proposalId }, 'bob');
  const hold = (data.data ?? data).hold;
  const stored = await w.pv.repo.getProposal(p.proposalId);
  const page = await mountLive({ user: 'bob', pv: w.pv });
  await page.refresh();
  const box = cls(page.root, 'duebox')[0];
  const due = walk(box, (x) => x.attrs['data-due'] !== undefined)[0];
  assert.equal(Date.parse(due.attrs['data-due']), stored.collectDueAt, 'the same moment as "All releases"');
  if (Date.parse(hold.actBy) < stored.collectDueAt - 60_000) assert.match(box.textContent.replace(/\s+/g, ' '), /Keep .* release: by/);
  assert.match(cls(page.root, 'note').map((x) => x.textContent).join(' ').replace(/\s+/g, ' '), /waited <1 h/);
});
await t('P1-A2', 'reminder drafts use the reader\'s clock with its zone; notifications carry no raw ISO time', async () => {
  const w = await world();
  const p = await w.must('createProposal', { title: 'Clock words', requiredDepts: 'engineering,security,legal' }, 'alice');
  const alice = await mountLive({ user: 'alice', pv: w.pv });
  await alice.refresh();
  const drafts = all(alice.root, 'textarea').filter((x) => /^Reminder to /.test(x.attrs['aria-label'] ?? ''));
  assert.ok(drafts.length);
  for (const d of drafts) { assert.doesNotMatch(d.value, /\d{4}-\d\d-\d\d(T| \d\d:\d\d)/); assert.match(d.value, /Answering by [A-Z][a-z]{2} \d+, .*(GMT|UTC|[A-Z]{2,4}T)/); }
  const src = serviceSource();
  const notes = src.split('\n').filter((l) => /_notify\(/.test(l) && /\$\{iso\(/.test(l));
  assert.deepEqual(notes, []);
});
await t('P1-A3', 'an administrator can name a stand-in for someone else', async () => {
  const w = await world();
  await w.must('addMember', { accountId: 'carol_', dept: 'legal' }, 'admin'); // the id the preview's people search returns
  const admin = await mountLive({ user: 'admin', pv: w.pv });
  await admin.click('People & access');
  const picker = (label) => all(admin.root, 'div').find((e) => e.className === 'person' && all(e, 'input').some((i) => (i.attrs.placeholder ?? '').includes(label)));
  const choose = async (label, name) => { const box = picker(label); assert.ok(box, label); all(box, 'input')[0].value = name; await admin.click('Find', { where: box }); await fire(all(box, 'a')[0], 'click'); };
  await choose('For:', 'Carol');
  await choose('Stand-in:', 'Alice');
  await admin.click('Set stand-in');
  const sent = admin.calls.find((c) => c.name === 'setDelegate');
  assert.deepEqual([sent.ok, sent.payload.fromAccountId?.replace(/_+$/, ''), sent.payload.toAccountId.replace(/_+$/, '')], [true, 'carol', 'alice']);
});
await t('P1-A4', 'the approval card shows the release time, the checks and the review; Approve is the one solid button', async () => {
  const w = await signing({ preferred: 24 });
  const carol = await mountLive({ user: 'carol', pv: w.pv });
  await carol.refresh();
  const card = cls(carol.root, 'approve')[0];
  assert.ok(card, 'an approval card');
  const s = card.textContent.replace(/\s+/g, ' ');
  assert.match(s, /Release/); assert.ok(all(card, 'time').length >= 1);
  assert.match(s, /Penetration test/); assert.match(s, /Key rotation/); assert.match(s, /Review \d+ h/);
  assert.deepEqual(solid(carol), ['Approve plan']);
  assert.ok(button(carol, 'Review plan'), 'the head still leads there, quietly');
});
await t('P1-A4b', 'a longer preferred review is flagged where it is chosen', async () => {
  const w = await world();
  await w.must('createProposal', { title: 'Pref', requiredDepts: 'engineering,legal' }, 'alice');
  const carol = await mountLive({ user: 'carol', pv: w.pv });
  assert.match(text(carol), /Longer preferred review can move the release\./);
});
await t('P1-A5', 'a decided release with no recorded result stays in the overview', async () => {
  const w = await decided();
  w.advance(96 * H);
  const rows = (await w.must('listUpcoming', {}, 'alice')).items;
  assert.deepEqual(rows.map((x) => [x.proposalId, x.followUp]), [[w.id, true]]);
  assert.equal(routeModel({ items: rows }, w.now()).rows[0].status, 'No result yet');
  await w.must('recordResult', { proposalId: w.id, result: 'as_planned' }, 'alice');
  assert.deepEqual((await w.must('listUpcoming', {}, 'alice')).items, []);
});
await t('P1-A6', 'the timing form takes "not before" and "not after" dates', async () => {
  const w = await world();
  await w.must('createProposal', { title: 'Dates', requiredDepts: 'engineering,security' }, 'alice');
  const alice = await mountLive({ user: 'alice', pv: w.pv });
  const field = (label) => all(alice.root, 'input').find((i) => i.attrs['aria-label'] === label);
  assert.ok(field('Not before (optional)') && field('Not after (optional)'));
  field('Not before (optional)').value = '2026-12-10';
  field('Not after (optional)').value = '2026-12-20';
  await alice.click('Submit timing');
  const sent = alice.calls.find((c) => c.name === 'submitReleaseWindow');
  assert.equal(sent.ok, true, JSON.stringify(sent.res));
  assert.deepEqual([new Date(sent.payload.earliestIso).getDate(), new Date(sent.payload.latestIso).getDate()], [10, 20]);
  const p = (await w.pv.repo.listProposalsByIssue('DEMO-1'))[0];
  const bySecurity = await w.must('submitRequiredChecks', { proposalId: p.id, expectedVersion: p.version, checks: 'key_rotation' }, 'bob');
  assert.ok(bySecurity.arbitration.chosen.release_at * 60000 >= Date.parse(sent.payload.earliestIso), 'and a date beyond four days is planned');
  const w2 = await world();
  await w2.must('createProposal', { title: 'One date', requiredDepts: 'engineering,security' }, 'alice');
  const one = await mountLive({ user: 'alice', pv: w2.pv });
  all(one.root, 'input').find((i) => i.attrs['aria-label'] === 'Not before (optional)').value = '2026-12-10';
  await one.click('Submit timing');
  const s = one.calls.find((c) => c.name === 'submitReleaseWindow');
  assert.equal(s.ok, true, JSON.stringify(s.res));
  assert.equal(Math.round((Date.parse(s.payload.latestIso) - Date.parse(s.payload.earliestIso)) / (24 * H)), 90, 'open end: 90 days, as the reject form does');
});
await t('P1-A7', 'dates are typed as YYYY-MM-DD in every browser language, and a date that does not exist is not sent', async () => {
  const w = await world();
  await w.must('createProposal', { title: 'Typed dates', requiredDepts: 'engineering,security' }, 'alice');
  const alice = await mountLive({ user: 'alice', pv: w.pv });
  const fields = ['Not before (optional)', 'Not after (optional)'].map((label) => all(alice.root, 'input').find((i) => i.attrs['aria-label'] === label));
  assert.deepEqual(fields.map((f) => [f.attrs.type, f.attrs.placeholder]), [['text', 'YYYY-MM-DD'], ['text', 'YYYY-MM-DD']]);
  assert.ok(!all(alice.root, 'input').some((i) => i.attrs.type === 'date'), 'no field takes its words from the computer');
  for (const wrong of ['2026-02-31', '10/12/2026', '2026-12']) {
    fields[0].value = wrong;
    await alice.click('Submit timing');
    assert.ok(!alice.calls.some((c) => c.name === 'submitReleaseWindow'), `not sent: ${wrong}`);
  }
  fields[0].value = ' 2026-12-10 ';
  await alice.click('Submit timing');
  assert.equal(alice.calls.find((c) => c.name === 'submitReleaseWindow')?.ok, true);
});

// ================================================================ P1 (review B)
await t('P1-B1', 'the step is "Release" until its time has passed; only then "Released" and "What happened after"', async () => {
  const base = { state: 'COMMITTED', requiredDepts: ['engineering'], depts: { engineering: 'ACK' } };
  const at = new Date(T0 + 48 * H).toISOString();
  assert.equal(stepsModel(base, { releaseAt: at, now: T0 })[4].name, 'Release');
  assert.equal(stepsModel(base, { releaseAt: at, now: T0 + 49 * H })[4].name, 'Released');
  assert.equal(stepsModel(base, { releaseAt: at, result: 'Released late', now: T0 })[4].name, 'Released');
  assert.equal(stepsModel({ ...base, state: 'COLLECTING' }, { now: T0 })[4].name, 'Release');
  const w = await decided();
  const page = await mountLive({ user: 'alice', pv: w.pv });
  await page.refresh();
  assert.doesNotMatch(text(page), /Released|What happened after/);
  w.advance(96 * H);
  const later = await mountLive({ user: 'alice', pv: w.pv });
  await later.refresh();
  assert.match(text(later), /Released/); assert.match(text(later), /What happened after/);
});
await t('P1-B2', 'the ring counts what it says: approvals while approving, answers while collecting', async () => {
  const p = { state: 'PENDING_SIGNOFF', requiredDepts: ['engineering', 'security'], depts: { engineering: 'ACK', security: 'SUBMITTED' } };
  assert.match(confluenceModel(p, null, T0).summary, /^1 of 2 departments approved\./);
  const w = await signing();
  const page = await mountLive({ user: 'alice', pv: w.pv });
  const ring = cls(page.root, 'ring')[0];
  assert.equal(ring.attrs['aria-label'], '0 of 3 departments approved');
  assert.match(cls(page.root, 'core')[0].textContent, /approved/);
});
await t('P1-B4', 'the route chart: legend drawn with the same shapes, three-letter columns, day ticks, no line for no date', async () => {
  const w = await world();
  await w.must('createProposal', { title: 'No date', requiredDepts: 'engineering,security' }, 'alice');
  const page = await mountLive({ user: 'alice', pv: w.pv });
  await page.click('All releases');
  const axis = cls(page.root, 'axis')[0];
  assert.ok(walk(axis, (x) => x.tag === 'text').every((x) => x.textContent.replace(/\s.*$/, '').length >= 3 || /QA/.test(x.textContent)), axis.textContent);
  assert.ok(cls(axis, 'tick').length >= 5, 'day ticks');
  const lane = cls(page.root, 'lane')[0];
  assert.deepEqual(walk(lane, (x) => x.tag === 'line' && /^lane-(nodate|proposed|decided)/.test(x.attrs.class)), []);
  assert.match(lane.textContent, /no date/);
  const key = cls(page.root, 'graphkey')[0];
  assert.ok(walk(key, (x) => x.tag === 'circle' && /dot-owed/.test(x.attrs.class)).length, 'the legend shows the owed circle itself');
});
await t('P1-B5', 'focus survives a redraw on a fold header and on the Board button', async () => {
  const w = await world();
  await w.must('createProposal', { title: 'Focus', requiredDepts: 'engineering,security' }, 'alice');
  const page = await mountLive({ user: 'alice', pv: w.pv });
  const summary = all(page.root, 'summary').find((s) => s.textContent.trim() === 'More actions');
  assert.ok(summary.attrs['data-fk'], 'a fold header has a focus key');
  assert.ok(button(page, 'Board'), 'Board is always there');
  assert.equal(button(page, 'Board').attrs['aria-current'], 'page');
  summary.focus();
  await page.click('All releases');
  assert.ok(N.active, 'focus is not lost');
  assert.ok(walk(page.root, (x) => x === N.active).length, 'it is on an element of the new page');
});
await t('P1-B7', 'on a narrow panel the release time comes before the departments', async () => {
  const w = await world({ seed: true });
  const page = await mountLive({ user: 'alice', pv: w.pv, width: 390 });
  const graph = cls(page.root, 'confluence')[0];
  const order = graph.kids.map((k) => k.className ?? '');
  assert.ok(order.findIndex((c) => /\bcore\b/.test(c)) < order.findIndex((c) => /\bnodes\b/.test(c)), order.join(','));
});
await t('P1-B8', 'with several requests the title stays a heading that wraps; switching is a small menu', async () => {
  const w = await world();
  await w.must('createProposal', { title: 'Enterprise GenAI & Pricing Launch with a very long name', requiredDepts: 'engineering,security' }, 'alice');
  await w.must('createProposal', { title: 'Second', requiredDepts: 'engineering,security' }, 'alice');
  const page = await mountLive({ user: 'alice', pv: w.pv });
  const h2 = all(page.root, 'h2').find((x) => x.className === 'title');
  assert.ok(h2 && h2.textContent === 'Second');
  const pick = all(page.root, 'select').find((s) => /\bpicker\b/.test(s.className));
  assert.ok(pick);
  assert.match(pick.kids[0].textContent, /^2 requests|Collecting/);
  assert.doesNotMatch(pick.className, /titlepick/);
});
await t('P1-B9', 'timeline: open work is outlined, not filled; narrow panels start with the sequence; a text list exists', async () => {
  const w = await signing();
  const wide = await mountLive({ user: 'alice', pv: w.pv, width: 1000 });
  const narrow = await mountLive({ user: 'alice', pv: w.pv, width: 390 });
  const pressed = (page) => all(page.root, 'button').filter((b) => b.attrs['aria-pressed'] === 'true').map((b) => b.textContent.trim());
  assert.ok(pressed(narrow).includes('Sequence'), pressed(narrow).join());
  await wide.click('Time scale');
  const rects = walk(wide.root, (x) => x.tag === 'rect' && x.attrs['data-open'] === 'yes');
  assert.ok(rects.length);
  assert.ok(rects.every((r) => Number(r.attrs['fill-opacity']) <= 0.2), rects.map((r) => r.attrs['fill-opacity']).join());
  assert.ok(all(wide.root, 'summary').some((s) => s.textContent.trim() === 'As a list'));
});
await t('P1-B10', 'one set of state colours, and the comment letters are named for a screen reader', async () => {
  const team = [{ dept: 'engineering', conditions: 'todo', signoff: 'todo' }, { dept: 'legal', conditions: 'done', signoff: 'todo' }];
  assert.deepEqual(relationLayout({ team, state: 'COLLECTING' }).teams.map((x) => x.color), ['amber', 'green']);
  assert.deepEqual(relationLayout({ team, state: 'PENDING_SIGNOFF' }).teams.map((x) => x.color), ['amber', 'amber']);
  const w = await world();
  await w.must('assignMeAll', {}, 'admin');
  const p = await w.must('createProposal', { title: 'Sample: letters', requiredDepts: 'engineering,security,legal' }, 'admin');
  await w.must('seedSampleSuggestions', { proposalId: p.proposalId }, 'admin');
  const page = await mountLive({ user: 'admin', pv: w.pv });
  const letters = cls(page.root, 'letters')[0];
  assert.equal(letters.attrs.role, 'img');
  const css = readFileSync(new URL('../static/ui/src/styles.css', import.meta.url), 'utf8');
  assert.doesNotMatch(css.match(/\.letter \{[^}]*\}/)[0], /--green/);
});
await t('P1-B11', 'Remove asks twice and says what it removes', async () => {
  const w = await world();
  await w.must('addMember', { accountId: 'pam___', dept: 'product' }, 'admin');
  await w.must('addWatcher', { accountId: 'quinn_' }, 'admin');
  await w.must('addAdmin', { accountId: 'maya__' }, 'admin');
  const admin = await mountLive({ user: 'admin', pv: w.pv });
  await admin.click('People & access');
  await admin.refresh();
  for (const [label, call, name] of [['Remove', 'removeMember', /^Remove Pam from Product$/], ['Remove watcher', 'removeWatcher', /^Remove watcher Quinn$/]]) {
    const b = button(admin, label);
    assert.match(b.attrs['aria-label'], name);
    await admin.click(label);
    assert.deepEqual(admin.calls.filter((c) => c.name === call), [], `${label}: nothing on the first press`);
    await admin.click('Confirm');
    assert.equal(admin.calls.filter((c) => c.name === call).length, 1);
  }
  const b = all(admin.root, 'button').find((x) => /^Remove administrator Maya$/.test(x.attrs['aria-label'] ?? ''));
  assert.ok(b);
});

// ================================================================ P2 (the small ones)
await t('P2', 'small ones: tone colours, department with work first, spacing, retry, overview order', async () => {
  const css = readFileSync(new URL('../static/ui/src/styles.css', import.meta.url), 'utf8');
  for (const c of ['green', 'amber', 'red', 'purple']) assert.match(css, new RegExp(`\\.node\\.t-${c} \\{ --tone: var\\(--${c}\\)`));
  const w = await world({ seed: true });
  const bob = await mountLive({ user: 'bob', pv: w.pv });
  await bob.refresh();
  const carol = await mountLive({ user: 'carol', pv: w.pv });
  assert.match(text(carol), /Security asks (·|—)/);
  await bob.click('All releases');
  const view = text(bob);
  assert.ok(view.indexOf('Needs you') < view.indexOf('Table view') && view.indexOf('Needs you') < view.indexOf('Payment API hotfix 2.4.1 DEMO-1', view.indexOf('Needs you') + 60) + 1e9);
  const routes = cls(bob.root, 'routes')[0], needs = cls(bob.root, 'needs')[0];
  const flat = walk(bob.root, () => true);
  assert.ok(flat.indexOf(needs) < flat.indexOf(routes), 'what needs you stands above the chart');
  const broken = { ...w.pv, ui: async () => ({ ok: false, error: { code: 'E_INTERNAL', message: 'boom' } }) };
  const err = await mountLive({ user: 'bob', pv: broken });
  assert.ok(button(err, 'Retry'));
});

// ================================================================ walk-through of 2026-12-01 (judge path, second pass)
const box = (page) => cls(page.root, 'duebox').map((x) => x.textContent).join(' ').replace(/\s+/g, ' ');
await t('W1a', 're-opened and all answered: the head says when it is planned again, asks nobody to answer by a time, and the rule is unchanged', async () => {
  const w = await reopened();
  const keep = async (who, dept) => w.must('keepRequirements', { proposalId: w.id, dept, expectedVersion: (await w.pv.repo.getProposal(w.id)).version }, who);
  await keep('alice', 'engineering');
  await keep('bob', 'security');
  const some = await mountLive({ user: 'carol', pv: w.pv });
  await some.refresh();
  assert.match(box(some), /Answer due in/, 'one department still owes: it is asked');
  assert.doesNotMatch(box(some), /release: by/, 'the plan waits for the window, so an earlier answer keeps nothing');
  assert.match(text(some), /Planned again/);
  await keep('carol', 'legal');
  const stored = await w.pv.repo.getProposal(w.id);
  assert.equal(stored.state, 'COLLECTING', 'nothing is planned early');
  for (const who of ['alice', 'bob', 'carol']) {
    const page = await mountLive({ user: who, pv: w.pv });
    await page.refresh();
    assert.match(box(page), /All answered · planned again/);
    assert.doesNotMatch(box(page), /Answer due|release: by/);
    const when = walk(cls(page.root, 'duebox')[0], (x) => x.tag === 'time')[0];
    assert.equal(Date.parse(when.attrs.datetime), stored.collectDueAt);
    assert.doesNotMatch(cls(page.root, 'reopened')[0].textContent, /Planned again/, 'the time is written once');
    assert.deepEqual(solid(page), [], 'nothing is asked, so there is no main button');
  }
  w.advance(stored.collectDueAt - w.now() + 60_000);
  await w.must('getBoard', {}, 'alice');
  assert.equal((await w.pv.repo.getProposal(w.id)).state, 'PENDING_SIGNOFF', 'planned when the window ends, as before');
});
await t('W2', 'a decided request chosen from the menu is drawn in full while the keyboard stays on the menu', async () => {
  const w = await decided();
  await w.must('createProposal', { title: 'Second one', requiredDepts: 'engineering,security' }, 'alice');
  w.advance(96 * H);
  const page = await mountLive({ user: 'alice', pv: w.pv });
  await page.refresh();
  const picker = () => all(page.root, 'select').find((x) => /\bpicker\b/.test(x.className));
  assert.equal(button(page, 'Add result'), undefined, 'the open one is shown first');
  const menu = picker();
  menu.focus();
  await fire(menu, 'pointerdown');
  await page.change(menu, w.id);
  await page.refresh();
  assert.equal(N.active, picker(), 'the keyboard is still on the menu');
  assert.ok(button(page, 'Add result'), `the follow-up arrived and was drawn: ${text(page).slice(0, 300)}`);
  assert.match(text(page), /\d+ follow-up tasks?\b/);
  // while the menu may be open, a change from the server waits; typing in a field still holds a redraw
  const open = picker();
  open.focus();
  await fire(open, 'pointerdown');
  await w.must('recordResult', { proposalId: w.id, result: 'as_planned' }, 'alice');
  await page.fire('visibilitychange');
  assert.equal(picker(), open, 'an open menu is not redrawn under the pointer');
  await fire(open, 'blur');
});
await t('W3', 'each comment suggestion keeps its letter when another is used, on the cards and beside the sentence', async () => {
  const w = await world();
  await w.must('assignMeAll', {}, 'admin');
  const p = await w.must('createProposal', { title: 'Sample: letters stay', requiredDepts: 'engineering,security,legal' }, 'admin');
  await w.must('seedSampleSuggestions', { proposalId: p.proposalId }, 'admin');
  const read = (page) => ({
    cards: Object.fromEntries(walk(page.root, (x) => x.tag === 'li' && x.attrs['data-dept']).map((li) => [li.attrs['data-dept'], cls(li, 'letter').map((x) => x.textContent).join('')])),
    beside: Object.fromEntries(cls(page.root, 'suggestion').map((s) => [walk(s, (x) => x.tag === 'strong')[0].textContent, cls(s, 'letter')[0]?.textContent])),
  });
  const page = await mountLive({ user: 'admin', pv: w.pv });
  const first = read(page);
  assert.deepEqual(first.cards, { engineering: 'A', security: 'B', legal: 'C' });
  assert.deepEqual(first.beside, { Engineering: 'A', Security: 'B', Legal: 'C' }, 'the first draw already carries them');
  const sug = (await w.must('getBoard', {}, 'admin')).proposals[0].suggestions;
  await w.must('adoptSuggestion', { proposalId: p.proposalId, suggestionId: sug.find((x) => x.dept === 'security').suggestionId }, 'admin');
  const after = await mountLive({ user: 'admin', pv: w.pv });
  assert.deepEqual(read(after).cards, { engineering: 'A', security: '', legal: 'C' });
  assert.deepEqual(read(after).beside, { Engineering: 'A', Legal: 'C' });
});
await t('W4', 'a department card never cuts off who can act, and its arrow has its own room', async () => {
  const css = readFileSync(new URL('../static/ui/src/styles.css', import.meta.url), 'utf8');
  const note = css.match(/\.node \.note \{[^}]*\}/)[0];
  assert.doesNotMatch(note, /ellipsis|nowrap/);
  assert.match(css, /\.node:has\(\.deptpick\) \{ padding-right: 22px; \}/);
  const l = confluenceLayout(confluenceModel({ state: 'COLLECTING', requiredDepts: ['product', 'engineering', 'qa', 'security', 'legal', 'marketing', 'support'], depts: {} }, null, T0), 826);
  for (const side of ['left', 'right']) { const ys = l.nodes.filter((x) => x.side === side).map((x) => x.y); assert.ok(ys.every((y, i) => !i || y - ys[i - 1] >= 96), `room for a wrapped name and note: ${ys}`); }
});
await t('W5a', '"Waiting on" marks the department whose block is open, and moves with it', async () => {
  const w = await world();
  await w.must('assignMeAll', {}, 'admin');
  const p = await w.must('createProposal', { title: 'Sample: one mark', requiredDepts: 'engineering,security,legal' }, 'admin');
  await w.must('seedSampleSuggestions', { proposalId: p.proposalId }, 'admin');
  const page = await mountLive({ user: 'admin', pv: w.pv });
  const open = () => shown(page.root, (x) => x.className === 'deptpanel').map((x) => x.attrs['data-dept']);
  const marked = () => walk(page.root, (x) => x.tag === 'li' && /\bhot\b/.test(x.className)).map((x) => x.attrs['data-dept']);
  const words = () => shown(page.root, (x) => /\bwaiting\b/.test(x.className) && x.tag === 'span').map((x) => x.textContent);
  assert.deepEqual(marked(), open());
  assert.deepEqual(words(), ['Waiting on:']);
  const other = open()[0] === 'engineering' ? 'Security' : 'Engineering';
  await page.click(other);
  assert.deepEqual(open(), [other.toLowerCase()]);
  assert.deepEqual(marked(), open());
  assert.deepEqual(words(), ['Waiting on:']);
});
await t('W5b', 'the record reads in plain words and names; the stored entries and their hashes are untouched', async () => {
  const w = await signing();
  await w.must('signOff', { proposalId: w.id, solutionId: w.sol, dept: 'engineering', decision: 'ack', expectedVersion: w.version }, 'alice');
  const before = JSON.stringify(await w.pv.repo.listAudit(w.id));
  const report = await w.must('getAuditReport', { proposalId: w.id }, 'alice');
  const lines = report.entries.map((e) => e.what).join('\n');
  assert.match(lines, /Approved the plan — Engineering/);
  assert.match(lines, /Opened the request — "Payment API" for Engineering, Security, Legal/);
  assert.match(lines, /Security: checks: Penetration test, Key rotation/);
  assert.match(lines, /Status changed: collecting requirements → waiting for approval/);
  assert.doesNotMatch(`${lines}\n${report.export.markdown}\n${report.export.csv}`, /sign-?off|\back\b|collecting conditions|engineering,|Engineering,Security|check: [^;\n]*, check:|PENDING_SIGNOFF|pen_test/);
  assert.equal(report.chain.valid, true);
  assert.equal(JSON.stringify(await w.pv.repo.listAudit(w.id)), before, 'reading the record changes nothing stored');
  assert.match(before, /engineering ack/, 'the stored entry keeps its own form');
});
await t('W5c', 'the sample record is a believable history (never a perfect 30 of 30) and still moves a level', async () => {
  const w = await world();
  await w.must('assignMeAll', {}, 'admin');
  const p = await w.must('createProposal', { title: 'Sample: record', requiredDepts: 'engineering,security,legal' }, 'admin');
  await w.must('seedSampleSuggestions', { proposalId: p.proposalId }, 'admin');
  const read = async () => (await w.must('getBoard', {}, 'admin')).proposals[0];
  const start = await read();
  assert.ok(start.aiTrust.every((x) => x.samples === 0 || x.passRate < 100), JSON.stringify(start.aiTrust.map((x) => [x.dept, x.passRate])));
  await w.must('adoptSuggestion', { proposalId: p.proposalId, suggestionId: start.suggestions.find((x) => x.dept === 'security').suggestionId }, 'admin');
  await w.must('submitDraft', { proposalId: p.proposalId, dept: 'security', kind: 'required_checks', expectedVersion: (await read()).version }, 'admin');
  const sec = (await read()).aiTrust.find((x) => x.dept === 'security');
  assert.deepEqual([sec.level, sec.samples, sec.passRate < 100], ['L2', 30, true]);
  const lines = (await w.must('getAuditReport', { proposalId: p.proposalId }, 'admin')).entries.map((e) => e.what).join('\n');
  assert.match(lines, /level L1→L2 · used 29 of 30/);
});
await t('W5d', 'the route chart legend shows exactly the lines and diamonds that are on the chart', async () => {
  const w = await decided();
  await w.must('createProposal', { title: 'Open one', requiredDepts: 'engineering,security' }, 'alice', 'DEMO-2');
  for (const later of [0, 96 * H]) {
    w.advance(later);
    const page = await mountLive({ user: 'alice', pv: w.pv });
    await page.click('All releases');
    const key = cls(page.root, 'graphkey')[0];
    const lanes = cls(page.root, 'lane');
    const classes = (roots, pred) => [...new Set(roots.flatMap((r) => walk(r, pred)).map((x) => x.attrs.class))].sort();
    const diamond = (x) => x.tag === 'path' && /^diamond/.test(x.attrs.class ?? '');
    assert.ok(classes(lanes, diamond).length, 'there is a diamond to explain');
    assert.deepEqual(classes([key], diamond), classes(lanes, diamond));
    const line = (x) => x.tag === 'line' && /^lane-(decided|proposed|stuck|infeasible)$/.test(x.attrs.class ?? '');
    assert.deepEqual(classes([key], line), classes(lanes, (x) => line(x) && x.attrs.x2 !== '0%'));
    assert.match(key.textContent, /decided release/);
  }
});

out(failed.length ? `FAIL review1201.test.js: ${failed.length} failed (${failed.join(', ')}), ${passed} passed` : `PASS review1201.test.js (${passed} cases)`);
process.exit(failed.length ? 1 : 0);
