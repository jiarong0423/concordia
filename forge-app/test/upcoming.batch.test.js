/**
 * The overview of all releases from the server (2026-12-01), on both stores: each row says where every department stands,
 * what is owed longest and whether the caller is waited for; the same people see the same releases as before; and the
 * number of reads does not grow with the number of releases.
 */
import assert from 'node:assert/strict';
import { createApp } from '../src/app.js';
import { createAccessDirectory } from '../src/adapters/accessDirectory.js';
import { MemoryRepo } from '../src/adapters/memoryRepo.js';
import { ForgeSqlRepo } from '../src/adapters/forgeSqlRepo.js';
import { JsArbiter } from '../src/adapters/jsArbiter.js';
import { sqliteClient } from './helpers/sqliteClient.js';

const report = [];
for (const l of ['log', 'info']) console[l] = () => {};
console.warn = () => {};
let n = 0;
const ok = (m) => process.stdout.write(`  ok ${++n} ${m}\n`);
const H = 3_600_000;
const GROUPS = { eli: ['concordia-eng'], raj: ['concordia-sec'], lee: ['concordia-legal'], sam: ['concordia-support'], boss: ['concordia-deciders'] };
const HIDDEN = new Set(['raj|SEC-9']);

/** A store whose every statement (SQL) or call (memory) is counted. */
function counted(kind) {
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

for (const kind of ['memory', 'sql']) {
  let t = Date.parse('2026-12-01T08:00:00Z');
  const { repo, log } = counted(kind);
  const directory = createAccessDirectory({ repo, lookupGroups: async (id) => GROUPS[id] ?? [], siteAdmin: async () => false, lookupMembers: async (g) => Object.keys(GROUPS).filter((id) => GROUPS[id].includes(g)), lookupNames: async () => ({}), ttlMs: 0, clock: () => t });
  const issueAccess = { check: async (who, key) => ({ browse: !HIDDEN.has(`${who}|${key}`), comment: true, create: true, assign: true }) };
  const app = createApp({ repo, directory, arbiter: new JsArbiter(), issueAccess, clock: () => t, config: { collectMinutes: 96 * 60, signoffMinutes: 48 * 60, scopeMinutes: 60 } });
  const ui = (call, payload, as, issue = 'REL-1') => app.handleUiResolver({ call: { functionKey: call, payload }, context: { accountId: as, extension: { issue: { key: issue } } } });
  const must = async (...a) => { const r = await ui(...a); assert.notEqual(r.ok, false, `${a[0]}: ${JSON.stringify(r.error)}`); return r; };
  const open = (title, issue, depts, who = 'eli') => must('createProposal', { title, requiredDepts: depts }, who, issue);

  // A: collecting, engineering answered; marketing has nobody to ask
  const a = await open('Alpha', 'REL-1', 'engineering,security,marketing');
  await must('submitReleaseWindow', { proposalId: a.proposalId, expectedVersion: a.version, urgency: 'normal' }, 'eli');
  // B: waiting for approval
  const b = await open('Bravo', 'REL-2', 'engineering,security');
  let r = await must('submitReleaseWindow', { proposalId: b.proposalId, expectedVersion: b.version, urgency: 'normal' }, 'eli', 'REL-2');
  r = await must('submitRequiredChecks', { proposalId: b.proposalId, expectedVersion: r.version, checks: 'key_rotation' }, 'raj', 'REL-2');
  const chosen = r.arbitration.chosen;
  // C: waiting for a person
  const c = await open('Charlie', 'REL-3', 'engineering,security');
  await must('requestEscalation', { proposalId: c.proposalId, reason: 'The checks need a person.' }, 'raj', 'REL-3');
  // D: a release raj's Jira permissions hide; E: a release without raj's department
  await open('Hidden', 'SEC-9', 'engineering,security');
  await open('Elsewhere', 'REL-4', 'engineering,legal');

  const list = async (who) => must('listUpcoming', {}, who);
  const rowsOf = (res) => Object.fromEntries(res.items.map((x) => [x.title, x]));

  let rows = rowsOf(await list('raj'));
  assert.deepEqual(Object.keys(rows).sort(), ['Alpha', 'Bravo', 'Charlie'], `${kind}: only releases raj takes part in and can see in Jira`);
  assert.ok(!JSON.stringify(await list('raj')).includes('SEC-9') && !JSON.stringify(await list('raj')).includes('Elsewhere'), 'nothing about a release that is not shown');
  assert.deepEqual(rows.Alpha.deptStates, [{ dept: 'engineering', state: 'in' }, { dept: 'security', state: 'owed' }, { dept: 'marketing', state: 'nobody' }]);
  assert.deepEqual([rows.Alpha.waitingOnYou, rows.Alpha.stuck, rows.Alpha.stuckWhy], [true, true, 'nobody']);
  assert.deepEqual(rows.Alpha.yourTurn.map((x) => [x.dept, x.what]), [['security', 'conditions']]);
  assert.deepEqual([rows.Bravo.waitingOnYou, rows.Bravo.stuck, rows.Bravo.deptStates.map((x) => x.state)], [true, false, ['owed', 'owed']]);
  assert.equal(rows.Bravo.releaseAt, new Date(chosen.release_at * 60000).toISOString());
  assert.equal(rows.Bravo.yourTurn[0].what, 'signoff');
  assert.deepEqual([rows.Charlie.state, rows.Charlie.dueAt, rows.Charlie.reason, rows.Charlie.waitingOnYou], ['ESCALATED', null, 'The checks need a person.', false], 'raj neither opened it nor decides: it keeps no old deadline');
  assert.equal(rows.Charlie.oldestOwed.what, 'decision');
  assert.equal(rowsOf(await list('eli')).Charlie.waitingOnYou, true, 'the person who opened it decides');
  assert.equal(rowsOf(await list('eli')).Alpha.waitingOnYou, false, 'engineering has answered');
  const watcher = rowsOf(await list('sam'));
  assert.ok(watcher.Elsewhere && Object.values(watcher).every((x) => x.waitingOnYou === false), 'a watcher sees them and is waited for by none');
  assert.equal((await ui('listUpcoming', {}, 'nobody')).ok, false);
  const viaAgent = await app.handleAction({ action: 'list-upcoming-action', inputs: {}, context: { accountId: 'raj' } });
  assert.deepEqual(viaAgent.items.map((x) => x.title).sort(), ['Alpha', 'Bravo', 'Charlie'], 'the same releases through the agent tool');
  ok(`[${kind}] department states, longest owed item and "waiting for you" per row; same visibility as before, also through the agent tool`);

  t += 25 * H;
  rows = rowsOf(await list('raj'));
  assert.deepEqual([rows.Bravo.stuck, rows.Bravo.stuckWhy], [true, 'waiting'], 'owed for more than a day');
  t += 30 * H;
  assert.equal(rowsOf(await list('raj')).Bravo.stuckWhy, 'overdue');
  t -= 55 * H;
  ok(`[${kind}] stuck: nobody to ask, past its time, or owed for more than a day`);

  // Seen on the development site 2026-12-04: a plan that went to a person during approval lost its time in the list while
  // the issue's own page still showed it. The list keeps the planned time the issue shows.
  const f = await open('Foxtrot', 'REL-5', 'engineering,security');
  const fw = await must('submitReleaseWindow', { proposalId: f.proposalId, expectedVersion: f.version, urgency: 'normal' }, 'eli', 'REL-5');
  const fc = await must('submitRequiredChecks', { proposalId: f.proposalId, expectedVersion: fw.version, checks: 'key_rotation' }, 'raj', 'REL-5');
  await must('requestEscalation', { proposalId: f.proposalId, reason: 'A person should look.' }, 'raj', 'REL-5');
  const fox = rowsOf(await list('raj')).Foxtrot;
  assert.equal(fox.state, 'ESCALATED');
  assert.equal(fox.releaseAt, new Date(fc.arbitration.chosen.release_at * 60000).toISOString(), `${kind}: waiting for a person keeps the planned time`);
  assert.equal(rowsOf(await list('raj')).Charlie.releaseAt, null, `${kind}: sent to a person before any plan: still no time`);
  ok(`[${kind}] a plan sent to a person during approval keeps its planned time in the list`);

  const measure = async () => { t += 31_000; log.length = 0; const res = await list('eli'); return { count: log.length, rows: res.items.length, log: [...log] }; };
  const few = await measure();
  for (let i = 0; i < 12; i++) {
    const who = i % 2 ? 'eli' : 'raj'; // one person may have 15 requests open at once
    const p = await open(`More ${i}`, `MORE-${i}`, 'engineering,security', who);
    if (i % 3 === 0) await must('requestEscalation', { proposalId: p.proposalId, reason: 'x' }, who, `MORE-${i}`);
    if (i % 3 === 1) { const s = await must('submitReleaseWindow', { proposalId: p.proposalId, expectedVersion: p.version, urgency: 'normal' }, 'eli', `MORE-${i}`); await must('submitRequiredChecks', { proposalId: p.proposalId, expectedVersion: s.version, checks: 'pen_test' }, 'raj', `MORE-${i}`); }
  }
  const many = await measure();
  assert.ok(many.rows >= few.rows + 12, `${few.rows} -> ${many.rows}`);
  assert.equal(many.count, few.count, `${kind}: ${few.rows} rows took ${few.count} reads, ${many.rows} rows took ${many.count}:\n${many.log.join('\n')}`);
  assert.ok(many.count <= 14, `${kind}: at most 14 reads, got ${many.count}:\n${many.log.join('\n')}`);
  report.push(`${kind} ${many.count}`);
  ok(`[${kind}] ${many.count} reads for ${few.rows} releases and for ${many.rows}: they do not grow with the list`);
}

// both stores give the batch the single reads would give
{
  let t = Date.parse('2026-12-01T08:00:00Z');
  const repo = new ForgeSqlRepo(sqliteClient());
  const directory = createAccessDirectory({ repo, lookupGroups: async (id) => GROUPS[id] ?? [], siteAdmin: async () => false, lookupNames: async () => ({}), clock: () => t });
  const app = createApp({ repo, directory, arbiter: new JsArbiter(), clock: () => t });
  const act = (k, i, w) => app.handleAction({ action: k, inputs: i, context: { accountId: w } });
  const p = await act('create-proposal-action', { issueKey: 'REL-1', title: 'One', requiredDepts: 'engineering,security' }, 'eli');
  const s = await act('submit-release-window-action', { proposalId: p.proposalId, expectedVersion: p.version, urgency: 'normal' }, 'eli');
  await act('submit-required-checks-action', { proposalId: p.proposalId, expectedVersion: s.version, checks: 'key_rotation' }, 'raj');
  const b = (await repo.upcomingBundle([p.proposalId])).get(p.proposalId);
  assert.deepEqual(b.constraints, await repo.listConstraints(p.proposalId));
  assert.deepEqual(b.arbitration, await repo.getLatestArbitration(p.proposalId));
  assert.deepEqual(b.signoffs, await repo.listSignoffs(b.arbitration.id));
  assert.deepEqual(b.requests, await repo.listRequests({ proposalId: p.proposalId, status: 'OPEN' }));
  assert.equal((await repo.upcomingBundle([])).size, 0);
  const board = await app.handleUiResolver({ call: { functionKey: 'getBoard', payload: {} }, context: { accountId: 'eli', extension: { issue: { key: 'REL-1' } } } });
  const basis = board.proposals[0].arbitration.basis;
  assert.deepEqual(basis.checks, [{ key: 'key_rotation', hours: basis.checks[0].hours, depts: ['security'] }]);
  assert.ok(basis.checks[0].hours > 0 && basis.signoffMinutes > 0);
  ok('the batch equals the single reads; the plan carries the stored facts it had to fit (checks, who required them, approval window)');
}
process.stdout.write(`INFO listUpcoming reads: ${report.join(', ')}\nPASS upcoming.batch.test.js\n`);
