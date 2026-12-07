/**
 * Named approvers (2026-12-01; the route spec is an internal note), on both stores. Where an administrator names who
 * approves for a department: assistants and other members only draft; only that person or an active stand-in, pressing in
 * the panel, makes it count; the draft is sent once per plan version; half-way the approver and stand-in are reminded; at
 * the deadline the usual escalation; each approval that counts leaves a receipt read from the audit chain; erasure covers
 * the new data; and where nobody is named, nothing changes.
 */
import assert from 'node:assert/strict';
import { createApp } from '../src/app.js';
import { createAccessDirectory } from '../src/adapters/accessDirectory.js';
import { MemoryRepo } from '../src/adapters/memoryRepo.js';
import { ForgeSqlRepo } from '../src/adapters/forgeSqlRepo.js';
import { JsArbiter } from '../src/adapters/jsArbiter.js';
import { verifyChain } from '../src/core/auditChain.js';
import { ERASED, SETTINGS_KEY_MAX } from '../src/core/service.js';
import { approverKey, handoffKey } from '../src/core/approvers.js';
import { stepsModel, confluenceModel } from '../static/ui/src/panel.js';
import { sqliteClient } from './helpers/sqliteClient.js';

for (const l of ['log', 'info', 'warn']) console[l] = () => {};
let n = 0;
const ok = (m) => process.stdout.write(`  ok ${++n} ${m}\n`);
const MIN = 60_000;
const id = (k) => `712020:00000000-0000-4000-8000-${String(k).padStart(12, '0')}`;
const NAMES = ['Ada', 'Eli', 'Sam', 'Dana', 'Stan', 'Leo', 'Lena', 'Lex', 'Boss', 'Olga'];
const P = Object.fromEntries(NAMES.map((name, i) => [name.toLowerCase(), id(i + 1)]));
const { ada, eli, sam, dana, stan, leo, lena, lex, boss, olga } = P;
const NAME_OF = Object.fromEntries(NAMES.map((name) => [P[name.toLowerCase()], name]));
const MEMBERS = [[eli, 'engineering'], [sam, 'security'], [dana, 'security'], [leo, 'legal'], [lena, 'legal'], ...['engineering', 'security', 'legal'].map((d) => [olga, d])];
const FORBIDDEN_WORDS = /signature|signed|non-?repudiat/i;
const SIGN_TOOLS = ['approval_sent', 'approval_receipt'];

/** A store whose every statement (SQL) or call (memory) is counted. */
function store(kind) {
  const log = [];
  if (kind === 'sql') {
    const client = sqliteClient();
    const repo = new ForgeSqlRepo({ db: client.db, query: async (s, p) => { log.push(s); return client.query(s, p); }, exec: async (s, p) => { log.push(s); return client.exec(s, p); } });
    return { repo, log };
  }
  const real = new MemoryRepo();
  const repo = new Proxy(real, { get(target, key) { const v = target[key]; if (typeof v !== 'function') return v; return (...args) => { if (!String(key).startsWith('_')) log.push(String(key)); return v.apply(target, args); }; } });
  return { repo, log };
}

async function site(kind) {
  const clock = { t: Date.parse('2026-12-01T08:00:00Z') };
  const { repo, log } = store(kind);
  const notes = [];
  const jira = {
    failNext: false,
    comment: async () => {},
    notify: async (issueKey, ids, text) => { if (jira.failNext) { jira.failNext = false; throw new Error('jira is down'); } notes.push({ issueKey, ids: [...ids].sort(), text }); },
    onCommitted: async () => {}, onEscalated: async () => {},
  };
  const directory = createAccessDirectory({
    repo, lookupGroups: async (a) => (a === boss ? ['concordia-deciders'] : []), siteAdmin: async (a) => a === ada,
    lookupMembers: async (g) => (g === 'concordia-deciders' ? [boss] : []),
    lookupNames: async (ids) => Object.fromEntries(ids.filter((a) => NAME_OF[a]).map((a) => [a, NAME_OF[a]])), ttlMs: 0, clock: () => clock.t,
  });
  for (const [accountId, dept] of MEMBERS) await repo.addMember({ accountId, dept, addedBy: ada, addedAt: clock.t });
  const app = createApp({ repo, directory, arbiter: new JsArbiter(), jira, clock: () => clock.t, config: { collectMinutes: 240, signoffMinutes: 600, scopeMinutes: 60 } });
  const ui = (call, payload, as, issue = 'REL-1') => app.handleUiResolver({ call: { functionKey: call, payload }, context: { accountId: as, extension: { issue: { key: issue } } } });
  const must = async (...a) => { const r = await ui(...a); assert.notEqual(r.ok, false, `${a[0]} ${NAME_OF[a[2]]}: ${JSON.stringify(r.error)}`); return r; };
  const agent = (action, inputs, as) => app.handleAction({ action, inputs, context: { accountId: as } });
  const name = async (who, dept) => must('addApprover', { accountId: who, dept }, ada);
  /** A request that has its plan and waits for approval. */
  const planned = async (title, depts = 'engineering,security,legal', issue = 'REL-1', extra = {}) => {
    let r = await must('createProposal', { title, requiredDepts: depts }, eli, issue);
    const proposalId = r.proposalId;
    r = await must('submitReleaseWindow', { proposalId, expectedVersion: r.version, dept: 'engineering', urgency: 'normal' }, eli, issue);
    if (depts.includes('legal')) r = await must('submitReviewRequirement', { proposalId, expectedVersion: r.version, dept: 'legal', minReviewHours: 4, preferredReviewHours: 4 }, leo, issue);
    r = await must('submitRequiredChecks', { proposalId, expectedVersion: r.version, dept: 'security', checks: 'key_rotation', ...extra.security }, extra.securityBy ?? sam, issue);
    return { proposalId, issue };
  };
  const status = async (x) => must('getStatus', { proposalId: x.proposalId }, eli, x.issue);
  const sign = async (x, dept, who, channel = 'ui') => {
    const s = await status(x);
    const payload = { proposalId: x.proposalId, solutionId: s.arbitration.chosen.id, dept, decision: 'ack', expectedVersion: s.version };
    return channel === 'ui' ? ui('signOff', payload, who, x.issue) : agent('sign-off-action', payload, who);
  };
  const board = async (who, issue = 'REL-1') => must('getBoard', { heartbeat: false }, who, issue);
  const audit = async (x) => repo.listAudit(x.proposalId);
  const sent = (x, re = /^Approval needed/) => notes.filter((m) => re.test(m.text) && (!x || m.issueKey === x.issue));
  return { kind, clock, repo, log, jira, notes, app, ui, must, agent, name, planned, status, sign, board, audit, sent };
}

/** The same walk on a site where approvers were never named, or named and then removed: everything it returns. */
async function unsetTrace(kind, named) {
  const s = await site(kind);
  if (named) for (const [who, dept] of [[dana, 'security'], [lena, 'legal']]) { await s.name(who, dept); await s.must('removeApprover', { accountId: who, dept }, ada); }
  const trace = [];
  const keep = (label, value) => { trace.push([label, value]); return value; };
  const x = await s.planned('Unset', 'engineering,security,legal', 'REL-1', { security: { autoApprove: true } });
  keep('after plan (advance approval applies)', await s.status(x));
  const draft = keep('legal agent draft', await s.agent('draft-signoff-action', { proposalId: x.proposalId, solutionId: (await s.status(x)).arbitration.chosen.id, expectedVersion: (await s.status(x)).version }, leo));
  assert.equal(draft.message, `legal sign-off drafted. A human must confirm it in the Concordia panel on REL-1.`);
  assert.deepEqual(Object.keys(draft), ['proposalId', 'drafted', 'version', 'message'], 'the draft answer has the same fields');
  for (const who of [leo, eli]) {
    keep('board', await s.board(who));
    keep('upcoming', await s.must('listUpcoming', {}, who));
    keep('blockers', await s.must('getBlockers', { proposalId: x.proposalId }, who));
    keep('progress', await s.must('getProgress', { proposalId: x.proposalId }, who));
  }
  keep('pending', await s.agent('list-pending-action', { dept: 'legal' }, leo));
  s.clock.t += 301 * MIN;
  keep('sweep half-way', await s.app.service.sweepTimeouts());
  keep('confirm', await s.sign(x, 'legal', leo));
  keep('last approval', await s.sign(x, 'engineering', eli, 'api'));
  const trail = keep('audit', await s.agent('get-audit-action', { proposalId: x.proposalId }, eli));
  const report = keep('report', await s.must('getAuditReport', { proposalId: x.proposalId }, eli));
  const members = await s.must('listMembers', {}, ada);
  const b = await s.board(eli);
  assert.equal(b.proposals[0].state, 'COMMITTED');
  assert.ok(b.config.departments.every((d) => !('approver' in d)), 'no approver on any department');
  assert.ok(b.proposals.every((p) => !('handoff' in p)));
  assert.ok(!('receipts' in trail) && !('receipts' in report) && !('receipts' in report.export) && !('approvers' in members));
  assert.ok(!trail.events.some((e) => SIGN_TOOLS.includes(e.tool)), 'no send and no receipt entry');
  assert.ok(!s.notes.some((m) => /approver|^Approval needed/i.test(m.text)));
  keep('notes', s.notes);
  // Random ids, references and hashes differ from run to run; everything else must not.
  const seen = new Map();
  return JSON.stringify(trace)
    .replace(/\b(prp|arb|req|sig|evt|scp)_[0-9a-f-]{6,}/g, (m, k) => { if (!seen.has(m)) seen.set(m, `${k}_${seen.size}`); return seen.get(m); })
    .replace(/\bu_[0-9a-f]{20}\b/g, 'u_X').replace(/\b[0-9a-f]{64}\b/g, 'HASH').replace(/\b[0-9a-f]{16}\b/g, 'H16').replace(/\b[0-9a-f]{12}\b/g, 'H12')
    .replace(/concordia-REL-1-prp_[0-9a-f]+/g, 'concordia-REL-1').replace(/"change":("[^"]*"|null)/g, '"change":0');
}

assert.ok(approverKey('x'.repeat(32)).length <= SETTINGS_KEY_MAX && handoffKey(id(1), 'x'.repeat(32)).length <= SETTINGS_KEY_MAX, 'setting keys fit settings.k');
// ---------------------------------------------------------------- the picture: who holds it, how long, who is next
{
  const now = Date.parse('2026-12-01T12:00:00Z');
  const p = { state: 'PENDING_SIGNOFF', requiredDepts: ['security', 'legal'], depts: { security: 'DRAFT', legal: 'SUBMITTED' }, dueAt: '2026-12-01T18:00:00Z', requests: [] };
  const handoffs = { security: { to: 'Dana', since: '2026-12-01T09:00:00Z' } };
  const names = { security: 'Security', legal: 'Legal' };
  const node = confluenceModel(p, null, now, { names, handoffs }).nodes[0];
  assert.deepEqual([node.status, node.sentTo, node.waited, node.kind], ['Sent to Dana', 'Dana', '3 h', 'draft']);
  const line = (x) => stepsModel(x, { names, handoffs, now })[3].note.join('');
  assert.equal(line(p), '0 of 2 approved · Sent to Dana · then Legal');
  assert.equal(line({ ...p, depts: { security: 'DRAFT', legal: 'ACK' } }), '1 of 2 approved · Sent to Dana · then release');
  assert.equal(line({ ...p, dueAt: '2026-12-01T11:00:00Z' }), '0 of 2 approved · Sent to Dana · then decision-maker');
  assert.equal(stepsModel(p, { names, now })[3].note.join(''), '0 of 2 approved · waiting: Security, Legal', 'unchanged with nobody named');
  ok('[panel] the department node says who holds it and for how long; the step line says who is next');
}

for (const kind of ['memory', 'sql']) {
  // ---------------------------------------------------------------- nobody named: unchanged
  {
    const never = await unsetTrace(kind, false), removed = await unsetTrace(kind, true);
    assert.equal(removed, never, `${kind}: naming and removing an approver leaves every answer as on a site that never had one`);
    ok(`[${kind}] with no approver named, answers, board, reminders and record are the same, with no new field or entry`);
  }

  // ---------------------------------------------------------------- who may name one
  const s = await site(kind);
  {
    for (const [who, why] of [[eli, 'not an administrator'], [dana, 'the approver herself']]) assert.equal((await s.ui('addApprover', { accountId: dana, dept: 'security' }, who)).error?.code, 'E_FORBIDDEN', why);
    await assert.rejects(s.app.service.addApprover({ accountId: ada, via: 'agent', channel: 'api' }, { accountId: dana, dept: 'security' }), /by a person in the Concordia panel/);
    assert.equal((await s.agent('add-approver-action', { accountId: dana, dept: 'security' }, ada)).ok, false, 'no agent action exists for it');
    const outsider = await s.ui('addApprover', { accountId: stan, dept: 'security' }, ada);
    assert.match(outsider.error.message, /add this person to security first/i, 'naming never hands out a department');
    assert.equal((await s.name(dana, 'security')).added, true);
    assert.equal((await s.name(dana, 'security')).added, false);
    await s.name(lena, 'legal');
    const list = await s.must('listMembers', {}, ada);
    assert.deepEqual([...list.approvers].sort((a, b) => a.dept.localeCompare(b.dept)), [{ dept: 'legal', accountId: lena, canAct: true }, { dept: 'security', accountId: dana, canAct: true }]);
    const global = await s.repo.listAudit(null);
    assert.equal(global.filter((e) => e.tool === 'approver_add').length, 2, 'each change is in the record');
    assert.ok(!JSON.stringify(global).includes(dana), 'the record stores a reference, not the account id');
    ok(`[${kind}] only an administrator in the panel names an approver, only from the department, and it is recorded`);
  }

  // ---------------------------------------------------------------- drafts, sending, views
  const x = await s.planned('Payments release', 'engineering,security,legal', 'REL-1', { security: { autoApprove: true } });
  {
    assert.equal((await s.status(x)).depts.security, 'SUBMITTED', 'no advance approval where an approver is named');
    const before = s.notes.length;
    const a = await s.sign(x, 'security', sam, 'api');
    assert.deepEqual([a.drafted, a.sentTo], [true, [dana]]);
    assert.match(a.message, /security|Security/);
    assert.match(a.message, /Sent to Dana to confirm in the Concordia panel on REL-1\./);
    const mails = s.notes.slice(before);
    assert.equal(mails.length, 1, 'sent at once, one mention');
    assert.deepEqual(mails[0].ids, [dana]);
    const arbVersion = (await s.repo.getLatestArbitration(x.proposalId)).version;
    for (const part of ['"Payments release"', 'REL-1', `plan version ${arbVersion}`, 'Sent by an assistant for Sam', 'Approve before 2026-12-01', 'Concordia panel on REL-1']) assert.ok(mails[0].text.includes(part), `the mention says ${part}: ${mails[0].text}`);
    const again = await Promise.all([s.sign(x, 'security', sam), s.sign(x, 'security', sam, 'api')]);
    assert.ok(again.every((r) => r.drafted));
    assert.equal((await s.sign(x, 'security', dana, 'api')).drafted, true, 'the approver\'s own assistant only drafts');
    assert.equal((await s.sign(x, 'security', olga, 'api')).drafted, true);
    assert.equal(s.sent(x).filter((m) => m.ids.includes(dana)).length, 1, 'one mention per plan version');
    assert.equal((await s.sign(x, 'security', olga)).drafted, true, 'a member who is not the approver only drafts, in the panel too');
    assert.equal((await s.status(x)).depts.security, 'DRAFT');
    // Legal keeps its own rule and adds this one
    for (const [who, channel] of [[leo, 'api'], [leo, 'ui'], [lena, 'api'], [olga, 'ui']]) assert.equal((await s.sign(x, 'legal', who, channel)).drafted, true, `${NAME_OF[who]} ${channel}`);
    assert.equal(s.sent(x).filter((m) => m.ids.includes(lena)).length, 1);
    assert.equal((await s.sign(x, 'security', eli)).error.code, 'E_NOT_DEPT_MEMBER', 'someone outside the department is refused as before');
    const state = await s.status(x);
    assert.deepEqual([state.state, state.depts.security, state.depts.legal], ['PENDING_SIGNOFF', 'DRAFT', 'DRAFT'], 'nothing counted');
    assert.deepEqual((await s.repo.listSignoffs((await s.repo.getLatestArbitration(x.proposalId)).id)).filter((g) => g.status === 'final'), []);
    assert.equal((await s.audit(x)).filter((e) => e.tool === 'approval_sent').length, 2, 'one record per send');
    assert.equal((await s.audit(x)).filter((e) => e.tool === 'approval_receipt').length, 0);
    ok(`[${kind}] assistants and other members only draft; the approver is mentioned once per plan version, with request, version, sender, due time and place`);
  }
  {
    const forDana = await s.board(dana), forSam = await s.board(sam);
    const dept = (b, k) => b.config.departments.find((d) => d.key === k);
    assert.deepEqual(dept(forDana, 'security').approver, { ids: [dana], standIns: [], you: true });
    assert.equal(dept(forSam, 'security').approver.you, false);
    assert.ok(!('approver' in dept(forSam, 'engineering')));
    assert.deepEqual(forSam.proposals[0].handoff.security, { since: new Date(s.clock.t).toISOString(), by: sam, sent: true });
    assert.equal(forSam.names[dana], 'Dana');
    const mineOf = async (who) => (await s.must('listUpcoming', {}, who)).items.find((i) => i.proposalId === x.proposalId);
    assert.deepEqual((await mineOf(dana)).yourTurn.map((y) => [y.dept, y.what]), [['security', 'confirm']], 'it needs the approver');
    assert.equal((await mineOf(sam)).waitingOnYou, false, 'the sender is no longer waited for');
    assert.equal((await mineOf(lena)).waitingOnYou, true);
    assert.equal((await mineOf(leo)).waitingOnYou, false);
    const stuck = (await s.must('getBlockers', { proposalId: x.proposalId }, sam)).blockers.find((b) => b.dept === 'security');
    assert.deepEqual([stuck.kind, stuck.approverOnly, stuck.people.map((p) => p.accountId)], ['confirm', true, [dana]]);
    const next = (await s.must('getProgress', { proposalId: x.proposalId }, sam)).proposals[0].personal.nextActions;
    assert.ok(next.some((a) => a.dept === 'security' && a.tool === 'panel' && /approver/.test(a.why)));
    const pending = (await s.agent('list-pending-action', { dept: 'security' }, sam)).items.find((i) => i.proposalId === x.proposalId);
    assert.deepEqual([pending.action, /approver/.test(pending.note)], ['CONFIRM_IN_PANEL', true]);
    ok(`[${kind}] the board says who holds it and since when; "Needs you", the stuck list and the next step point at the approver`);
  }

  // ---------------------------------------------------------------- a new plan voids the drafts and sends again
  {
    const before = await s.status(x);
    const old = (await s.repo.getLatestArbitration(x.proposalId)).version;
    await s.must('signOff', { proposalId: x.proposalId, solutionId: before.arbitration.chosen.id, dept: 'engineering', decision: 'reject', reason: 'Not before tomorrow', expectedVersion: before.version, newConstraintsJson: JSON.stringify([{ kind: 'hard', type: 'release_window', earliest: new Date(s.clock.t + 26 * 3600_000).toISOString(), latest: new Date(s.clock.t + 90 * 86400_000).toISOString() }]) }, eli);
    const now = await s.status(x);
    const fresh = (await s.repo.getLatestArbitration(x.proposalId)).version;
    assert.notEqual(fresh, old, 'a new plan');
    assert.deepEqual([now.depts.security, now.depts.legal], ['SUBMITTED', 'SUBMITTED'], 'the old drafts no longer count');
    assert.ok(!('handoff' in (await s.board(sam)).proposals[0]));
    await s.sign(x, 'security', sam);
    const mails = s.sent(x).filter((m) => m.ids.includes(dana));
    assert.equal(mails.length, 2, 'the new plan is sent again, once');
    assert.ok(mails[1].text.includes(`plan version ${fresh}`) && /Sent by Sam\./.test(mails[1].text));
    ok(`[${kind}] after a re-plan the old drafts are void and the new one is sent once`);
  }

  // ---------------------------------------------------------------- the approver confirms: receipts
  {
    const done = await s.sign(x, 'security', dana);
    assert.equal(done.drafted, undefined, JSON.stringify(done));
    assert.equal((await s.status(x)).depts.security, 'ACK');
    assert.equal((await s.sign(x, 'security', sam)).error.code, 'E_STATE_INVALID', 'nothing is sent after the approval');
    s.clock.t += MIN;
    assert.equal((await s.sign(x, 'legal', lena)).state, 'PENDING_SIGNOFF');
    assert.equal((await s.sign(x, 'engineering', eli, 'api')).state, 'COMMITTED', 'a department with no approver approves as before');
    const trail = await s.agent('get-audit-action', { proposalId: x.proposalId }, sam);
    const stored = await s.audit(x);
    assert.equal(verifyChain(stored).valid, true);
    assert.equal(trail.chain.valid, true);
    assert.equal(trail.receipts.length, 2);
    for (const r of trail.receipts) assert.deepEqual(Object.keys(r), ['proposal', 'planVersion', 'department', 'approver', 'approvedAt', 'recordHash'], 'fixed fields in a fixed order');
    const entry = stored.find((e) => e.tool === 'approval_receipt' && String(e.result).startsWith('security '));
    const version = (await s.repo.getLatestArbitration(x.proposalId)).version;
    assert.deepEqual(trail.receipts[0], { proposal: x.proposalId, planVersion: version, department: 'security', approver: dana, approvedAt: new Date(entry.at).toISOString(), recordHash: entry.hash });
    assert.deepEqual([trail.receipts[1].department, trail.receipts[1].approver], ['legal', lena]);
    const report = await s.must('getAuditReport', { proposalId: x.proposalId }, sam);
    assert.deepEqual([report.receipts[0].department, report.receipts[0].approver, report.receipts[0].recordHash], ['Security', 'Dana', entry.hash]);
    assert.equal(report.export.receipts[0], ['Approval receipt (system record)', `Request: ${x.proposalId}`, `Plan version: ${version}`, 'Department: Security', 'Approver: Dana', `Approved at: ${new Date(entry.at).toISOString()}`, `Record hash: ${entry.hash}`].join('\n'));
    assert.ok(report.export.markdown.includes('## Approval receipts') && report.export.markdown.includes(entry.hash));
    assert.ok(report.entries.some((e) => /^Sent for approval — Security, plan version \d+ sent to Dana$/.test(e.what)), report.entries.map((e) => e.what).join('\n'));
    assert.ok(report.entries.some((e) => /^Approval receipt — Security approved plan version \d+$/.test(e.what)));
    for (const text of [JSON.stringify(trail.receipts), JSON.stringify(report), ...s.notes.map((m) => m.text)]) assert.doesNotMatch(text, FORBIDDEN_WORDS);
    ok(`[${kind}] the approver's press counts and leaves a receipt: fixed fields, the record chain's hash, in get-audit and the panel record`);
  }

  // ---------------------------------------------------------------- self only, and a mention Jira refuses
  {
    const y = await s.planned('Only me', 'engineering,security', 'REL-2');
    const before = s.notes.length;
    const mine = await s.sign(y, 'security', dana, 'api');
    assert.deepEqual([mine.drafted, mine.sentTo], [true, []]);
    assert.match(mine.message, /You are its approver/);
    await s.sign(y, 'security', dana, 'api');
    assert.equal(s.notes.length, before, 'the only approver is not mentioned about their own draft');
    assert.equal((await s.audit(y)).filter((e) => e.tool === 'approval_sent').length, 1);
    const z = await s.planned('Jira down', 'engineering,security', 'REL-3');
    s.jira.failNext = true;
    const failed = await s.sign(z, 'security', sam);
    assert.deepEqual([failed.drafted, failed.sentTo], [true, []]);
    assert.match(failed.message, /did not take the mention/);
    assert.equal((await s.audit(z)).filter((e) => e.tool === 'approval_sent').length, 0, 'not recorded as sent');
    assert.equal((await s.board(sam, 'REL-3')).proposals[0].handoff.security.sent, false, 'the panel does not say it was sent');
    assert.deepEqual((await s.sign(z, 'security', sam)).sentTo, [dana]);
    assert.equal(s.sent(z).length, 1);
    assert.equal((await s.board(sam, 'REL-3')).proposals[0].handoff.security.sent, true);
    ok(`[${kind}] no mention to oneself; a mention Jira refused is not recorded as sent and the next draft sends it`);
  }

  // ---------------------------------------------------------------- half-way: approver and stand-in; stand-in approves
  {
    await s.must('setDelegate', { toAccountId: stan, hours: 48 }, dana);
    const y = await s.planned('Stand-in', 'engineering,security,legal', 'REL-4');
    await s.sign(y, 'security', sam);
    await s.sign(y, 'engineering', eli);
    assert.deepEqual(s.sent(y).map((m) => m.ids), [[dana]], 'the draft goes to the approver');
    s.clock.t += 301 * MIN;
    await s.app.service.sweepTimeouts();
    await s.app.service.sweepTimeouts();
    const reminders = s.notes.filter((m) => m.issueKey === 'REL-4' && /^Reminder: .*approval of "Stand-in"/.test(m.text));
    const sec = reminders.filter((m) => /Security/.test(m.text)), law = reminders.filter((m) => /Legal/.test(m.text));
    assert.equal(sec.length, 1);
    assert.deepEqual(sec[0].ids, [dana, stan].sort(), 'approver and stand-in only, once the draft waits');
    assert.equal(law.length, 1);
    assert.deepEqual(law[0].ids, [leo, lena, olga].sort(), 'nothing drafted yet: the department too');
    assert.equal((await s.board(stan, 'REL-4')).config.departments.find((d) => d.key === 'security').approver.you, true);
    const needs = (await s.must('listUpcoming', {}, stan)).items.find((i) => i.proposalId === y.proposalId);
    assert.equal(needs.waitingOnYou, true);
    assert.equal((await s.sign(y, 'security', stan, 'api')).drafted, true, 'the stand-in\'s assistant only drafts');
    assert.equal((await s.sign(y, 'security', stan)).drafted, undefined);
    assert.equal((await s.status(y)).depts.security, 'ACK');
    assert.equal((await s.agent('get-audit-action', { proposalId: y.proposalId }, eli)).receipts[0].approver, stan, 'the receipt names who approved');
    // Legal: only an administrator's stand-in counts
    assert.equal((await s.ui('setDelegate', { toAccountId: lex, hours: 48 }, lena)).error.code, 'E_FORBIDDEN');
    await s.repo.setDelegation({ fromAccount: lena, toAccount: lex, untilAt: s.clock.t + 3600_000, setBy: lena, createdAt: s.clock.t });
    s.clock.t += 31_000;
    assert.equal((await s.sign(y, 'legal', lex)).ok, false, 'a stand-in no administrator set does not reach Legal');
    await s.must('setDelegate', { toAccountId: lex, fromAccountId: lena, hours: 1 }, ada);
    s.clock.t += 31_000;
    assert.equal((await s.sign(y, 'legal', lex)).state, 'COMMITTED');
    // an ended stand-in
    s.clock.t += 49 * 3600_000;
    const z = await s.planned('Expired', 'engineering,security', 'REL-5');
    assert.equal((await s.sign(z, 'security', stan)).error.code, 'E_NOT_DEPT_MEMBER');
    ok(`[${kind}] half-way the approver and stand-in are reminded once; an active stand-in approves; Legal needs an administrator's stand-in; an ended one does not count`);
  }

  // ---------------------------------------------------------------- the deadline, and approving over the plan
  {
    const y = await s.planned('Overdue', 'engineering,security', 'REL-6');
    await s.sign(y, 'security', sam);
    await s.sign(y, 'engineering', eli);
    s.clock.t += 601 * MIN;
    await s.app.service.sweepTimeouts();
    assert.equal((await s.status(y)).state, 'ESCALATED', 'the usual escalation to those who decide');
    assert.ok(s.notes.some((m) => m.issueKey === 'REL-6' && /^Decision needed/.test(m.text) && m.ids.includes(boss)));
    const around = await s.ui('resolveEscalation', { proposalId: y.proposalId, decision: 'approve', reason: 'ship it' }, olga, 'REL-6');
    assert.equal(around.error?.code, 'E_FORBIDDEN', 'holding every department does not go around the approver');
    assert.match(around.error.message, /named approver/);
    const who = (await s.must('getBlockers', { proposalId: y.proposalId }, olga, 'REL-6')).blockers[0].approvers.map((p) => p.accountId);
    assert.ok(who.includes(boss) && !who.includes(olga), who.join(', '));
    assert.equal((await s.must('resolveEscalation', { proposalId: y.proposalId, decision: 'approve', reason: 'agreed by phone' }, boss, 'REL-6')).state, 'COMMITTED');
    assert.equal((await s.agent('get-audit-action', { proposalId: y.proposalId }, eli)).receipts, undefined, 'an override is not the approver\'s approval: no receipt');
    const z = await s.planned('Legal waits', 'engineering,security,legal', 'REL-7');
    await s.sign(z, 'engineering', eli);
    await s.sign(z, 'security', dana);
    await s.sign(z, 'legal', leo, 'api');
    s.clock.t += 601 * MIN;
    await s.app.service.sweepTimeouts();
    const waits = s.notes.filter((m) => m.issueKey === 'REL-7' && /^Only your confirmation is missing/.test(m.text));
    assert.deepEqual(waits.map((m) => m.ids), [[lena]], 'Legal\'s one extra window goes to the approver');
    ok(`[${kind}] at the deadline the usual escalation; only a decision-maker approves over a named approver`);
  }

  // ---------------------------------------------------------------- an advance approval given before the approver was named
  {
    const t = await site(kind);
    let r = await t.must('createProposal', { title: 'Before naming', requiredDepts: 'engineering,security' }, eli);
    const proposalId = r.proposalId;
    r = await t.must('submitRequiredChecks', { proposalId, expectedVersion: r.version, dept: 'security', checks: 'key_rotation', autoApprove: true }, sam);
    await t.name(dana, 'security');
    r = await t.must('submitReleaseWindow', { proposalId, expectedVersion: r.version, dept: 'engineering', urgency: 'normal' }, eli);
    assert.equal(r.autoApproved, undefined);
    assert.equal((await t.status({ proposalId, issue: 'REL-1' })).depts.security, 'SUBMITTED');
    ok(`[${kind}] an advance approval given before an approver was named no longer applies`);
  }

  // ---------------------------------------------------------------- erasure
  {
    const y = await s.planned('Erase', 'engineering,security', 'REL-8');
    await s.sign(y, 'security', sam);
    const key = handoffKey(y.proposalId, 'security');
    assert.ok(JSON.stringify(await s.repo.getSetting(key)).includes(dana));
    await s.app.service.reportPersonalData({ report: async (accounts) => accounts.map((a) => ({ accountId: a.accountId, status: a.accountId === dana ? 'closed' : 'updated' })) });
    s.clock.t += 31_000;
    assert.ok(!(await s.repo.listStoredAccountIds()).includes(dana));
    for (const prefix of ['apr:', 'aps:']) assert.ok(!JSON.stringify([...(await s.repo.listSettingsPrefix(prefix))]).includes(dana), `${prefix} keeps no erased id`);
    const trail = await s.agent('get-audit-action', { proposalId: x.proposalId }, sam);
    assert.equal(trail.chain.valid, true);
    assert.equal(trail.receipts[0].approver, ERASED);
    const report = await s.must('getAuditReport', { proposalId: x.proposalId }, sam);
    assert.equal(report.receipts[0].approver, 'Former user');
    assert.ok(!JSON.stringify([trail, report]).includes(dana));
    const list = await s.must('listMembers', {}, ada);
    assert.deepEqual(list.approvers.find((a) => a.dept === 'security'), { dept: 'security', accountId: ERASED, canAct: false });
    const only = await s.sign(y, 'security', sam);
    assert.equal(only.drafted, true, 'an erased approver does not open the department to everyone');
    const stuck = (await s.must('getBlockers', { proposalId: y.proposalId }, eli, 'REL-8')).blockers.find((b) => b.dept === 'security');
    assert.deepEqual([stuck.noOne, stuck.help.type, /No approver/.test(stuck.help.text)], [true, 'assign', true]);
    assert.equal((await s.must('removeApprover', { accountId: ERASED, dept: 'security' }, ada)).removed, true);
    assert.equal((await s.sign(y, 'security', sam)).drafted, undefined, 'once an administrator removes it, members approve again');
    ok(`[${kind}] erasure covers the approver list and the send record; receipts show "Former user"; the department stays closed until an administrator changes it`);
  }

  // ---------------------------------------------------------------- reads do not grow with rows
  {
    const t = await site(kind);
    await t.name(dana, 'security');
    await t.name(lena, 'legal');
    await t.must('setDelegate', { toAccountId: stan, hours: 100 }, dana);
    const add = async (k) => { const y = await t.planned(`Release ${k}`, 'engineering,security,legal', 'REL-1'); await t.sign(y, 'security', sam); return y; };
    const first = await add(1);
    const measure = async (call, payload, who) => { t.clock.t += 31_000; t.log.length = 0; await t.must(call, payload, who); return t.log.length; };
    const reads = async () => ({ board: await measure('getBoard', { heartbeat: false }, dana), upcoming: await measure('listUpcoming', {}, dana), blockers: await measure('getBlockers', { proposalId: first.proposalId }, dana) });
    /** The same three reads with every approver taken off, then named again. */
    const without = async () => {
      for (const [who, dept] of [[dana, 'security'], [lena, 'legal']]) await t.must('removeApprover', { accountId: who, dept }, ada);
      const plain = await reads();
      await t.name(dana, 'security');
      await t.name(lena, 'legal');
      return plain;
    };
    const few = await reads(), fewPlain = await without();
    for (let k = 2; k <= 5; k += 1) await add(k);
    const many = await reads(), manyPlain = await without();
    const extra = (a, b) => Object.fromEntries(Object.keys(a).map((k) => [k, a[k] - b[k]]));
    assert.deepEqual(extra(many, manyPlain), extra(few, fewPlain), `${kind}: naming approvers adds the same reads for 1 release (${JSON.stringify([few, fewPlain])}) and 5 (${JSON.stringify([many, manyPlain])})`);
    assert.deepEqual([many.upcoming, many.blockers], [few.upcoming, few.blockers], `${kind}: all releases and the stuck list do not grow: ${JSON.stringify([few, many])}`);
    // The memory store has no batched board read; the real store does.
    if (kind === 'sql') assert.equal(many.board, few.board, `board: ${few.board} statements for 1 release, ${many.board} for 5`);
    const added = extra(many, manyPlain);
    ok(`[${kind}] named approvers add a fixed number of reads however many releases (board ${added.board}, all releases ${added.upcoming}, stuck list ${added.blockers}); totals with 5: ${many.board}, ${many.upcoming}, ${many.blockers}`);
  }
}

process.stdout.write(`PASS approval.route.test.js (${n} checks)\n`);
