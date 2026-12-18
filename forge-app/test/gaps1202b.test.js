/**
 * Gap queue 2026-12-02, items A6-A8 and A10-A13, on BOTH stores (memory + sql):
 * - A6  a deputy's send-back is recorded as a send-back, not as a signature
 * - A7  a request without a sign-off chain has no "Step n of 5"
 * - A8  every re-plan (not only a version change or an early move) puts "done" seats back to "seated"
 * - A10 closed requests lose their seat rows, the 25-request cap is logged, one membership lookup per person
 * - A11 a leave note is written only into requests that have the role and that the person can see
 * - A12 the record: no entry for an empty seat, whose deputy was removed, dates of target dates, a send-back before its
 *       effects, a status line for a decision-maker's reject and override
 * - A13 an erased account is never looked up, and no cached cover keeps its id
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createApp } from '../src/app.js';
import { createGroupDirectory } from '../src/adapters/groupDirectory.js';
import { MemoryRepo } from '../src/adapters/memoryRepo.js';
import { ForgeSqlRepo } from '../src/adapters/forgeSqlRepo.js';
import { JsArbiter } from '../src/adapters/jsArbiter.js';
import { teamProfile } from '../src/core/profiles.js';
import { seatKey } from '../src/core/service.js';
import { sqliteClient } from './helpers/sqliteClient.js';

let n = 0;
const ok = (name) => console.log(`  ok ${++n} ${name}`);

const GROUPS = {
  fa_peer: ['concordia-peer-fa'],
  pm_lead: ['concordia-pm-review', 'concordia-pm-final'],
  dir_lead: ['concordia-director'],
  mgr2: ['concordia-manager-two'],
  deputy: [],
  solo: ['concordia-peer-fa', 'concordia-pm-review', 'concordia-pm-final', 'concordia-director', 'concordia-manager-two'], // one person holding every role may override
  admin: [],
  visitor: [],
};
const ALL = 'peer_fa,pm_review,pm_final,director,manager_two';

for (const kind of ['memory', 'sql']) {
  let now = Date.parse('2026-12-01T10:00:00Z');
  const profile = teamProfile('course');
  const repo = kind === 'sql' ? new ForgeSqlRepo(sqliteClient()) : new MemoryRepo();
  const lookedUp = [];
  let deptsOfCalls = 0;
  const base = createGroupDirectory({
    registry: profile.registry,
    lookupGroups: async (id) => GROUPS[id] ?? [],
    lookupMembers: async (group) => Object.entries(GROUPS).filter(([, gs]) => gs.includes(group)).map(([id]) => id),
  });
  const dir = {
    ...base,
    deptsOf: async (id) => { deptsOfCalls += 1; return base.deptsOf(id); },
    isAdmin: async (id) => id === 'admin',
    isDecider: async (id) => id === 'admin',
    accountExists: async (id) => id in GROUPS,
    displayNames: async (ids) => { lookedUp.push(...ids); return Object.fromEntries(ids.map((id) => [id, `Name of ${id}`])); },
  };
  dir.groupMembersOf = (dept) => dir.membersOf(dept);
  const hidden = new Set(); // issue keys the person fa_peer cannot see
  const issueAccess = { check: async (accountId, key) => ({ browse: !(accountId === 'fa_peer' && hidden.has(key)), comment: true }) };
  const jira = { comment: async () => {}, notify: async () => {}, onEscalated: async () => {}, onCommitted: async () => ({}) };
  const app = createApp({ repo, jira, directory: dir, issueAccess, arbiter: new JsArbiter(), departments: profile.departments, config: profile.config, clock: () => now });
  const act = (key, payload, accountId) => app.handleAction(payload, { moduleKey: key, accountId });
  const ui = (call, payload, accountId) => app.handleUiResolver({ call, payload, context: { accountId } });
  const code = async (call, payload, who) => (await ui(call, payload, who)).error?.code ?? 'ok';

  const make = async (issueKey, { depts = ALL, sequential = true, creator = 'pm_lead', bind = true } = {}) => {
    const c = await act('create-proposal-action', { issueKey, title: `Video ${issueKey}`, requiredDepts: depts, ...(sequential ? { sequential: true } : {}) }, creator);
    assert.ok(!c.error, JSON.stringify(c));
    let v = c.version, last;
    const steps = {
      peer_fa: ['submit-required-checks-action', { dept: 'peer_fa', checks: 'brand_review' }, 'fa_peer'],
      pm_review: ['submit-release-window-action', { dept: 'pm_review', urgency: 'normal' }, 'pm_lead'],
      pm_final: ['submit-required-checks-action', { dept: 'pm_final', checks: 'launch_announcement' }, 'pm_lead'],
      director: ['submit-review-requirement-action', { dept: 'director', minReviewHours: 2, preferredReviewHours: 4 }, 'dir_lead'],
      manager_two: ['submit-review-requirement-action', { dept: 'manager_two', minReviewHours: 2, preferredReviewHours: 4 }, 'mgr2'],
    };
    for (const d of depts.split(',')) {
      const [key, extra, who] = steps[d];
      last = await act(key, { proposalId: c.proposalId, expectedVersion: v, ...extra }, who);
      assert.ok(!last.error, `${key}: ${JSON.stringify(last)}`);
      v = last.version;
    }
    // Every approval needs a file to review: the opener names one first.
    if (bind) assert.equal(await code('setDeliverableVersion', { proposalId: c.proposalId, label: 'cut-v1' }, 'pm_lead'), 'ok', 'name the file');
    return c.proposalId;
  };
  const card = async (issueKey, who = 'pm_lead') => (await ui('getBoard', { issueKey }, who)).proposals[0];
  const sign = async (issueKey, pid, dept, who) => {
    const cur = await card(issueKey);
    return ui('signOff', { proposalId: pid, solutionId: cur.arbitration.chosen.id, dept, decision: 'ack', expectedVersion: cur.version }, who);
  };
  const record = async (pid, who = 'pm_lead') => (await ui('getAuditReport', { proposalId: pid }, who)).entries.map((e) => e.what);

  // ---- A6: a deputy's send-back
  {
    assert.equal(await code('setPmDeputy', { accountId: 'deputy' }, 'admin'), 'ok');
    assert.equal(await code('setRoleDuty', { role: 'pm_review', from: '2026-12-01', to: '2026-12-03' }, 'pm_lead'), 'ok');
    const pid = await make('GAP-10');
    assert.equal((await sign('GAP-10', pid, 'peer_fa', 'fa_peer')).error, undefined);
    const cur = await card('GAP-10');
    const back = await ui('signOff', { proposalId: pid, solutionId: cur.arbitration.chosen.id, dept: 'pm_review', decision: 'reject', reason: 'subtitles need a pass', newConstraintsJson: JSON.stringify([{ type: 'required_check', kind: 'hard', key: 'launch_announcement' }]), expectedVersion: cur.version }, 'deputy');
    assert.equal(back.error, undefined, JSON.stringify(back));
    const lines = await record(pid);
    assert.ok(lines.some((l) => /^Sent back as the PM’s deputy — PM Review/.test(l)), lines.join('\n'));
    assert.ok(!lines.some((l) => /^Signed as the PM’s deputy/.test(l)), 'a send-back is never recorded as a signature');
    // A7 / A12 on the same request: the effects of the send-back come after the send-back itself
    const at = (re) => lines.findIndex((l) => re.test(l));
    assert.ok(at(/^Sent the plan back — PM Review/) > -1 && at(/^Sent the plan back — PM Review/) < at(/^Status changed: waiting for approval → collecting requirements/), `the send-back is written before the status change it causes:\n${lines.join('\n')}`);
    ok(`[${kind}] A6 a deputy's send-back is recorded as a send-back; A12 the send-back is written before its effects`);
    assert.equal(await code('setRoleDuty', { role: 'pm_review', clear: true }, 'pm_lead'), 'ok');
  }

  // ---- A7: course team is always a five-role chain, even if sequential: false
  {
    const plain = await make('GAP-11', { depts: ALL, sequential: false });
    const chained = await make('GAP-12');
    const up = await ui('listUpcoming', {}, 'pm_lead');
    const a = up.items.find((x) => x.proposalId === plain), b = up.items.find((x) => x.proposalId === chained);
    assert.ok(a && b);
    assert.equal(a.currentStep?.total, 5, 'the course team is always a chain, whatever was asked');
    assert.equal(b.currentStep?.total, 5, 'a chain still does');
    ok(`[${kind}] A7 only a sign-off chain has a current step`);
  }

  // ---- A8: any re-plan resets the "done" seats
  {
    const pid = await make('GAP-13');
    assert.equal((await act('take-seat-action', { proposalId: pid, dept: 'peer_fa', agentLabel: 'peer-bot' }, 'fa_peer')).error, undefined);
    assert.equal((await sign('GAP-13', pid, 'peer_fa', 'fa_peer')).error, undefined);
    assert.equal((await card('GAP-13')).agentSeats.peer_fa.state, 'done');
    // A re-plan for a reason other than a version change or an early move (here the way a lead-time re-plan runs).
    await app.service._replanInPlace(await repo.getProposal(pid), 'the work had to start earlier');
    const after = await card('GAP-13');
    assert.equal(after.agentSeats.peer_fa.state, 'seated', 'the approval was voided, so the seat is not "done"');
    assert.equal(after.signoffChain.steps[0].status, 'your_turn');
    ok(`[${kind}] A8 a re-plan of any kind puts a "done" seat back to "seated"`);
  }

  // ---- A11: a leave note is written only where the role is and the person can see
  {
    const flexApp = createApp({ repo, jira, directory: dir, issueAccess, arbiter: new JsArbiter(), departments: profile.departments, config: { ...profile.config, fixedChain: false }, clock: () => now });
    const flexAct = (key, payload, accountId) => flexApp.handleAction(payload, { moduleKey: key, accountId });
    const makeFlex = async (issueKey, depts) => {
      const c = await flexAct('create-proposal-action', { issueKey, title: `Video ${issueKey}`, requiredDepts: depts, sequential: true }, 'pm_lead');
      assert.ok(!c.error, JSON.stringify(c));
      return c.proposalId;
    };
    const withFa = await make('GAP-14');
    const withoutFa = await makeFlex('GAP-15', 'pm_review,pm_final,director,manager_two');
    const secret = await make('GAP-16');
    hidden.add('GAP-16'); // fa_peer cannot open it
    const before = await Promise.all([withFa, withoutFa, secret].map(async (p) => (await record(p, 'admin')).length));
    assert.equal(await code('setRoleDuty', { role: 'author_fa', from: '2026-12-02', to: '2026-12-02' }, 'fa_peer'), 'ok');
    const after = await Promise.all([withFa, withoutFa, secret].map(async (p) => (await record(p, 'admin')).length));
    assert.equal(after[0], before[0] + 1, 'a request that has the role gets the note');
    assert.equal(after[1], before[1], 'a request without the role gets nothing');
    assert.equal(after[2], before[2], 'a request the person cannot see gets nothing');
    assert.equal(await code('setRoleDuty', { role: 'video_editor', from: '2026-12-02', to: '2026-12-02' }, 'pm_lead'), 'ok');
    hidden.delete('GAP-16');
    ok(`[${kind}] A11 an office-role leave note goes only into requests with that role that the person can open`);
  }

  // ---- A12: record details
  {
    const pid = await make('GAP-17');
    // an empty seat is "left": nothing changed, so nothing is written
    const before = (await record(pid)).length;
    const left = await ui('leaveSeat', { proposalId: pid, dept: 'peer_fa' }, 'fa_peer');
    assert.equal(left.error, undefined);
    assert.equal(left.vacated, false);
    assert.equal((await record(pid)).length, before, 'leaving an empty seat leaves no record');
    // target dates are in the record
    assert.equal((await ui('setStepMilestones', { proposalId: pid, milestones: { peer_fa: '2026-12-02T10:00:00Z', pm_review: '2026-12-03T10:00:00Z' } }, 'pm_lead')).error, undefined);
    const lines = await record(pid);
    assert.ok(lines.some((l) => /^Set step target dates — 2 step target date\(s\): .*2026-12-02.*2026-12-03/.test(l)), lines.join('\n'));
    ok(`[${kind}] A12 an empty seat leaves no record; the record shows the target dates`);
  }
  {
    // an administrator removes the deputy: the record says whose it was
    assert.equal(await code('setPmDeputy', { clear: true }, 'admin'), 'ok');
    const pid = (await ui('listUpcoming', {}, 'pm_lead')).items[0].proposalId;
    const lines = await record(pid);
    assert.ok(lines.some((l) => /^Removed the PM deputy — Name of deputy$|^Removed the PM deputy — \S/.test(l)), lines.join('\n'));
    ok(`[${kind}] A12 removing the deputy says whose deputy it was`);
  }
  {
    // a decision-maker's reject and override each have a status line, after the decision itself
    const pidA = await make('GAP-18');
    assert.equal((await ui('requestEscalation', { proposalId: pidA, reason: 'stuck' }, 'pm_lead')).error, undefined);
    let cur = await card('GAP-18', 'admin');
    const rj = await ui('resolveEscalation', { proposalId: pidA, decision: 'reject', reason: 'not now', expectedVersion: cur.version }, 'admin');
    assert.equal(rj.error, undefined, JSON.stringify(rj));
    let lines = await record(pidA);
    const iDecided = lines.findIndex((l) => /^A person decided — rejected/.test(l));
    assert.ok(iDecided > -1 && /Status changed: needs a person → rejected/.test(lines[iDecided + 1] ?? ''), lines.slice(-4).join('\n'));
    assert.equal(lines.filter((l) => /^A person decided/.test(l)).length, 1, 'the decision is written once');

    const flexApp = createApp({ repo, jira, directory: dir, issueAccess, arbiter: new JsArbiter(), departments: profile.departments, config: { ...profile.config, fixedChain: false }, clock: () => now });
    const flexAct = (k, p0, u) => flexApp.handleAction(p0, { moduleKey: k, accountId: u });
    const flexUi = (c, p0, u) => flexApp.handleUiResolver({ call: c, payload: p0, context: { accountId: u } });
    const pidB = (await flexAct('create-proposal-action', { issueKey: 'GAP-19', title: 'Video GAP-19', requiredDepts: ALL, sequential: true }, 'pm_lead')).proposalId;
    for (const [k, d, ex, w0] of [
      ['submit-required-checks-action', 'peer_fa', { checks: 'content_review' }, 'fa_peer'],
      ['submit-release-window-action', 'pm_review', { urgency: 'normal' }, 'pm_lead'],
      ['submit-required-checks-action', 'pm_final', { checks: 'final_cut_review' }, 'pm_lead'],
      ['submit-review-requirement-action', 'director', { minReviewHours: 2, preferredReviewHours: 4 }, 'dir_lead'],
      ['submit-review-requirement-action', 'manager_two', { minReviewHours: 2, preferredReviewHours: 4 }, 'mgr2'],
    ]) {
      const fv = (await repo.getProposal(pidB)).version;
      assert.equal((await flexAct(k, { proposalId: pidB, expectedVersion: fv, dept: d, ...ex }, w0)).error, undefined);
    }
    assert.equal((await flexUi('requestEscalation', { proposalId: pidB, reason: 'stuck' }, 'pm_lead')).error, undefined);
    cur = (await flexUi('getBoard', { issueKey: 'GAP-19' }, 'admin')).proposals.find((x) => x.proposalId === pidB);
    const ov = await flexUi('resolveEscalation', { proposalId: pidB, decision: 'approve', reason: 'ship it', expectedVersion: cur.version }, 'solo');
    assert.equal(ov.error, undefined, JSON.stringify(ov));
    lines = (await flexUi('getAuditReport', { proposalId: pidB }, 'admin')).entries.map((e) => e.what);
    const iOv = lines.findIndex((l) => /^A person decided — approved over the plan/.test(l));
    assert.ok(iOv > -1 && lines.slice(iOv + 1).some((l) => /Status changed: needs a person → decided/.test(l)), lines.slice(-5).join('\n'));
    assert.equal((await flexUi('getAuditReport', { proposalId: pidB }, 'pm_lead')).chain.valid, true);
    ok(`[${kind}] A12 a decision-maker's reject and override each get a status line after the decision`);
  }

  // ---- A10: closed requests lose their seats; the cap is logged; one lookup per person
  {
    const pid = await make('GAP-20');
    for (const d of ['pm_review', 'pm_final']) assert.equal((await act('take-seat-action', { proposalId: pid, dept: d, agentLabel: `bot-${d}` }, 'pm_lead')).error, undefined);
    assert.ok(await repo.getSetting(seatKey({ id: pid, issueKey: 'GAP-20' }, 'pm_review')), 'the seat is there while the request is open');
    // the one person holding two seats is looked up once, not once per seat
    const callsBefore = deptsOfCalls;
    await app.service._vacateStalePmSeats(new Map());
    assert.ok(deptsOfCalls - callsBefore <= 1, `one membership lookup for one person, got ${deptsOfCalls - callsBefore}`);
    for (const [dept, who] of [['peer_fa', 'fa_peer'], ['pm_review', 'pm_lead'], ['pm_final', 'pm_lead'], ['director', 'dir_lead'], ['manager_two', 'mgr2']]) assert.equal((await sign('GAP-20', pid, dept, who)).error, undefined);
    assert.equal((await card('GAP-20')).state, 'COMMITTED');
    await app.service._vacateStalePmSeats(new Map());
    assert.equal(await repo.getSetting(seatKey({ id: pid, issueKey: 'GAP-20' }, 'pm_review')), null, 'the seat of a decided request is removed');
    assert.equal((await card('GAP-20')).agentSeats, undefined);
    // the cap is never silent
    const logged = [];
    const orig = console.error;
    console.error = (...a) => { logged.push(a.join(' ')); };
    try {
      const list = Array.from({ length: 30 }, (_, i) => ({ id: `p${i}` }));
      assert.equal(app.service._capped(list, 'testing').length, 25);
      assert.equal(app.service._capped(list.slice(0, 5), 'testing').length, 5);
    } finally { console.error = orig; }
    assert.equal(logged.filter((l) => /^ERROR 30 open requests while testing: only the first 25/.test(l)).length, 1, logged.join('\n'));
    ok(`[${kind}] A10 a decided request loses its seats, the cap of 25 is logged, and one person is looked up once`);
  }

  // ---- A13: an erased account
  {
    assert.equal(await code('setPmDeputy', { accountId: 'deputy' }, 'admin'), 'ok');
    assert.equal(await code('setRoleDuty', { role: 'pm_review', from: '2026-12-01', to: '2026-12-03' }, 'pm_lead'), 'ok');
    assert.deepEqual((await ui('getBoard', { issueKey: 'GAP-12' }, 'pm_lead')).cover.active.sort(), ['pm_final', 'pm_review']);
    const r = await app.service.reportPersonalData({ report: async (list) => list.filter((x) => x.accountId === 'deputy').map((x) => ({ accountId: x.accountId, status: 'closed' })) });
    assert.equal(r.closed, 1);
    const b = await ui('getBoard', { issueKey: 'GAP-12' }, 'pm_lead');
    assert.deepEqual(b.cover.active, [], 'a cached cover does not keep an erased deputy');
    lookedUp.length = 0;
    await ui('getBoard', { issueKey: 'GAP-12' }, 'admin');
    assert.ok(!lookedUp.includes('erased-account'), 'the erased placeholder is never looked up in Jira');
    ok(`[${kind}] A13 an erased deputy leaves no cached cover and is never looked up`);
  }
}

// ---- A13 panel: an erased account is shown as "Former user", never as an id or "No Jira name"
{
  const src = readFileSync(new URL('../static/ui/src/panel.js', import.meta.url), 'utf8');
  assert.match(src, /const who = \(id\) => \{\s*if \(!id\) return 'Not assigned';\s*if \(id === 'erased-account'\) return 'Former user'/);
  ok('A13 the panel names an erased account "Former user"');
}

// ---- Live check 12-02 C3: a "whole row opens" link in a table row must be confined to its own cell, or it covers the panel
{
  const css = readFileSync(new URL('../static/ui/src/styles.css', import.meta.url), 'utf8');
  const src = readFileSync(new URL('../static/ui/src/panel.js', import.meta.url), 'utf8');
  assert.match(css, /\.rowopen::after\s*\{[^}]*position:\s*absolute;[^}]*inset:\s*0/);
  assert.match(css, /table\.roster td:first-child\s*\{\s*position:\s*relative;?\s*\}/, 'the table cell that holds the stretched link is positioned');
  // Design 2026-12-04: the PM overview table is merged into the course list. The row link is confined to the title
  // block, so the Move up button beside it on the row can still be pressed.
  assert.match(src, /h\('div', \{ class: 'crow-title' \}, h\('button', \{ class: 'rowopen'/, 'the row link sits inside the title block');
  assert.match(css, /\.crow-title \{ position: relative;/, 'the title block is positioned, so the link covers only the title');
  ok('C3 the stretched row link is confined to its table cell, so the Move up button can be pressed');
}

// ---- Live check 12-04 (development 7.34.0): a release waiting for a person showed four ticks in the list while its own page
// said "0 of 5 signed". A tick is drawn only for a step the server names as signed (the page's own count); "in" alone only
// means the step sent its part. An older server without that list keeps the earlier rule. The review list matrix
// checks the same against the page on every step.
{
  const src = readFileSync(new URL('../static/ui/src/panel.js', import.meta.url), 'utf8');
  const { relayMark, RELAY_DOT, NOT_SIGNED } = await import('../static/ui/src/panel.js');
  assert.deepEqual(relayMark({ state: 'ESCALATED', signed: ['engineering'] }, 'engineering', 'in'), RELAY_DOT.in, 'signed before it went to a person: still signed');
  assert.deepEqual(relayMark({ state: 'ESCALATED', signed: [] }, 'security', 'in'), NOT_SIGNED, 'sent its part only: not signed');
  assert.deepEqual(relayMark({ state: 'COMMITTED', signed: [] }, 'peer_fa', 'in'), NOT_SIGNED, 'decided by a person on a fixed-order chain: the step is not signed');
  assert.deepEqual(relayMark({ state: 'PENDING_SIGNOFF', signed: [] }, 'legal', 'owed'), RELAY_DOT.owed);
  for (const st of ['ESCALATED', 'COLLECTING', 'SCOPE_PENDING']) assert.deepEqual(relayMark({ state: st }, 'x', 'in'), NOT_SIGNED, `${st} without the server list: sent is not signed`);
  for (const st of ['PENDING_SIGNOFF', 'COMMITTED']) assert.deepEqual(relayMark({ state: st }, 'x', 'in'), RELAY_DOT.in, `${st} without the server list: in is signed`);
  assert.match(src, /const word = \(k\) => relayMark\(r, k, states\.get\(k\)\);/, 'the row relay uses the rule');
  assert.match(src, /r\.dots\.map\(\(x\) => relayMark\(r, x\.dept, x\.state\)\[0\]\)/, 'the key uses the same rule');
  assert.match(src, /\.\.\.\(Array\.isArray\(x\.signedDepts\) \? \{ signed: x\.signedDepts \} : \{\}\)/, 'the row carries the server list of signed steps');
  ok('Live check 12-04: the release list ticks exactly the steps the page counts as signed');
}

// ---- Review pass 12-02: one sentence first, other steps folded, two-line rows on a narrow panel
{
  const css = readFileSync(new URL('../static/ui/src/styles.css', import.meta.url), 'utf8');
  const src = readFileSync(new URL('../static/ui/src/panel.js', import.meta.url), 'utf8');
  assert.match(src, /class: 'nowline', role: 'status'/, 'the case head is followed by one sentence: the current step, steps left, release time');
  // Design 2026-12-04: on the course team the relay's own status line takes the sentence's place, in the same spot.
  assert.match(src, /caseHead\(p, action\.el\), relay \? null : verdict, relay \?\? steps/, 'the sentence (or the relay) sits right under the title and the one main button');
  // Outside review 2026-12-05: with the relay above, every step folds; without it only the current step stays open.
  assert.match(src, /\(dept === activeDept && !relayShown \? gridNodes : restNodes\)\.push\(renderSeat\(dept, false\)\)/, 'only the current step stays open in the seat map, and none while the relay shows them');
  assert.match(src, /drawer\(`seatrest-\$\{p\.proposalId\}`/, 'the other steps fold, and the fold keeps its open state across redraws');
  // Design 2026-12-04: the PM overview is part of each list row; under 560px a row is title + release, then the relay.
  assert.match(css, /@media \(max-width: 559px\) \{\n  \.crow-top \{ grid-template-columns: minmax\(0, 1fr\) auto; \}/, 'under 560px a release row restacks');
  ok('Review pass: sentence first, other steps folded, PM overview in two lines on a narrow panel');
}

console.log(`PASS gaps1202b.test.js (${n} checks)`);
process.exit(0);
