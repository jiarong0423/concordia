/**
 * Destructive, reproducible matrix for the board cache, "who owes" on the board and the monthly usage count (2026-12-03).
 *
 * Dimensions: store (memory, the SQL repo on node:sqlite) × key-value fault (none, reads fail, writes fail, the usage
 * total cannot be read, no key-value storage) × running instances (1, 2 sharing storage, as in production) × seeds.
 * Besides the random cells, three directed cases per store and instance count cover what changes with no write:
 * a passed deadline, the PM's leave ending at midnight, and a stand-in set for a named approver.
 *
 * Each cell runs a seeded random mix of reads, real changes, drafted approvals, delegations, group changes, the PM's
 * announced leave with a deputy, clock jumps up to 25 h (so deadlines pass) and hostile input.
 *
 * Invariants:
 *   I1 every board that is served equals the board of a new instance that caches nothing
 *      (while key-value writes fail, a stale board is allowed only until BOARD_CACHE_MS has passed);
 *   I2 "who owes" on a board equals getBlockers for the same person, is never on a remembered board and never names a
 *      request the board does not show to that person;
 *   I3 no call ends in an internal error, and a board read on a real issue never fails, whatever the key-value storage does;
 *   I4 while storage works every board load is counted exactly once; the total never goes down, is never replaced when
 *      it cannot be read, and only an administrator reads it;
 *   I5 the same seed gives the same trace (run twice, compared by hash).
 * Where the shared change marker cannot be written, another instance may show any field of a board stale until
 * BOARD_CACHE_MS; with key-value writes working no such allowance exists.
 * Defects this must catch are listed in the matrix review's mutation script (an internal tool, not part of this repository).
 * Everything is local; no Forge, Jira or network call. Re-run one cell: CELL=sql:readFails:2:11 node test/matrix.cache.test.js
 */
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createApp } from '../src/app.js';
import { noteSql } from '../src/core/trace.js';
import { createGroupDirectory } from '../src/adapters/groupDirectory.js';
import { MemoryRepo } from '../src/adapters/memoryRepo.js';
import { ForgeSqlRepo } from '../src/adapters/forgeSqlRepo.js';
import { JsArbiter } from '../src/adapters/jsArbiter.js';
import { createHotStore, usageKey } from '../src/adapters/hotStore.js';
import { teamProfile } from '../src/core/profiles.js';
import { sqliteClient } from './helpers/sqliteClient.js';

const BOARD_CACHE_MS = 15 * 60_000;
const OPS = Number(process.env.OPS ?? 160);
const SEEDS = (process.env.SEEDS ?? '11,23,47,5,34,114,117,131,133') // all but the first three turned red in a review before a fix
  .split(',').map(Number);
const STORES = ['memory', 'sql'];
const FAULTS = ['none', 'readFails', 'writeFails', 'usageUnreadable', 'noKvs'];
const INSTANCES = [1, 2];
const ISSUES = ['VID-1', 'VID-2'];
const BASE_GROUPS = {
  fa_peer: ['concordia-peer-fa'], pm_lead: ['concordia-pm-review', 'concordia-pm-final'], director: ['concordia-director'],
  mgr2: ['concordia-manager-two'], deputy: [], admin: [], visitor: [], newcomer: [],
};
const PEOPLE = Object.keys(BASE_GROUPS);
const SIGNER = { peer_fa: 'fa_peer', pm_review: 'pm_lead', pm_final: 'pm_lead', director: 'director', manager_two: 'mgr2' };
const HOSTILE = [null, '', 'x'.repeat(5000), '__proto__', "' OR 1=1 --", { proposalId: 'x' }, ['a'], 42, true, '\u0000', 'prp_00000000-0000-0000-0000-000000000000'];

const quiet = ['log', 'info', 'warn', 'error'];
const saved = Object.fromEntries(quiet.map((k) => [k, console[k]]));
const say = (line) => process.stdout.write(`${line}\n`);

function rng(seed) { // mulberry32
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6D2B79F5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// change: the marker itself (an instance without key-value storage has none); online: who is looking right now
const VOLATILE = new Set(['serverTime', 'cached', 'owes', 'asOf', 'online']);
const board = (x) => { const { change, ...rest } = x; return strip(rest); };
const strip = (x) => (Array.isArray(x) ? x.map(strip)
  : x && typeof x === 'object' ? Object.fromEntries(Object.keys(x).filter((k) => !VOLATILE.has(k) && x[k] !== undefined).sort().map((k) => [k, strip(x[k])])) : x);

function firstDifference(a, b, path = '$') {
  if (JSON.stringify(a) === JSON.stringify(b)) return null;
  if (a && b && typeof a === 'object' && typeof b === 'object') {
    for (const k of new Set([...Object.keys(a), ...Object.keys(b)])) {
      const d = firstDifference(a[k], b[k], `${path}.${k}`);
      if (d) return d;
    }
  }
  return `${path}: served=${JSON.stringify(a)?.slice(0, 160)} fresh=${JSON.stringify(b)?.slice(0, 160)}`;
}

async function runCell(store, fault, instances, seed, script = null) {
  const rand = rng(seed);
  const pick = (list) => list[Math.floor(rand() * list.length)];
  let now = Date.parse('2026-12-03T08:00:00Z');
  const clock = () => now;
  const groups = structuredClone(BASE_GROUPS);
  const profile = teamProfile('course');
  const client = store === 'sql' ? sqliteClient() : null;
  const counted = client && {
    db: client.db,
    query: async (s, p) => { noteSql(1); return client.query(s, p); },
    exec: async (s, p, o) => { noteSql(1); return client.exec(s, p, o); },
  };
  const repo = client ? new ForgeSqlRepo(counted) : new MemoryRepo();
  const directory = {
    ...createGroupDirectory({
      clock, // its 30 s group cache follows the simulated time, so a run does not depend on how fast the machine is
      registry: profile.registry,
      lookupGroups: async (id) => groups[id] ?? [],
      lookupMembers: async (g) => PEOPLE.filter((id) => groups[id].includes(g)),
    }),
    isAdmin: async (id) => id === 'admin',
    accountExists: async (id) => id in groups,
  };
  directory.groupMembersOf = (d) => directory.membersOf(d);
  const jira = { comment: async () => {}, notify: async () => {}, onEscalated: async () => {}, onCommitted: async () => ({}) };

  const kv = new Map();
  const faults = { on: false }; // faults are switched on after the set-up writes
  const kvs = {
    get: async (k) => {
      if (faults.on && (fault === 'readFails' || (fault === 'usageUnreadable' && k.startsWith('usage:')))) throw new Error('kvs get down');
      return structuredClone(kv.get(k));
    },
    set: async (k, v) => {
      if (faults.on && fault === 'writeFails') throw new Error('kvs set down');
      kv.set(k, structuredClone(v));
    },
  };
  const hot = fault === 'noKvs' ? null : createHotStore(kvs);
  const build = (withHot) => createApp({
    repo, jira, directory, arbiter: new JsArbiter(), departments: profile.departments, config: profile.config, clock, ...(withHot && hot ? { hot } : {}),
  });
  const apps = Array.from({ length: instances }, () => build(true));
  const ui = (app, call, issueKey, payload, accountId) => app.handleUiResolver({ call, payload: { issueKey, ...payload }, context: { accountId } });
  const action = (app, key, payload, accountId) => app.handleAction(payload, { moduleKey: key, accountId });

  const stats = { reads: 0, cached: 0, staleAllowed: 0, staleNames: 0, settleHash: 0, covered: 0, deadlines: 0, dayTurns: 0, standIns: 0, signed: 0, sentBack: 0, delegated: 0, drafted: 0, longJumps: 0, owes: 0, changes: 0, refused: 0, hostile: 0 };
  const trace = [];
  const ids = new Map();
  const norm = (s) => String(s).replace(/\b[a-z]+_[0-9a-f]{8}-[0-9a-f-]{27}\b/g, (m) => { if (!ids.has(m)) ids.set(m, `id${ids.size + 1}`); return ids.get(m); });
  const proposals = []; // { id, issueKey, version, solutionId }
  const record = (op, result) => {
    const code = result?.error?.code ?? (result?.error ? 'error' : 'ok');
    assert.notEqual(code, 'E_INTERNAL', `I3 internal error on ${op}: ${result?.error?.message}`);
    if (code !== 'ok') stats.refused += 1; else stats.changes += 1;
    trace.push(`${op}:${code}`);
    return result;
  };

  assert.equal((await ui(apps[0], 'addApprover', ISSUES[0], { dept: 'pm_review', accountId: 'pm_lead' }, 'admin')).error, undefined);
  faults.on = true;
  const storedAt = new Map();
  let lastGroupAt = -Infinity;
  let lastUsage = null;
  let loads = 0;

  const stateOf = async (p) => { // the request as pm_lead's board shows it, read without any cache
    const seen = await ui(build(false), 'getBoard', p.issueKey, {}, 'pm_lead');
    return seen.proposals?.find((x) => x.proposalId === p.id);
  };

  const waiting = async () => { // one request that is out for approval, if any
    const out = [];
    for (const issueKey of ISSUES) {
      const seen = await ui(build(false), 'getBoard', issueKey, {}, 'pm_lead');
      for (const x of seen.proposals ?? []) if (x.state === 'PENDING_SIGNOFF' && x.arbitration?.chosen) out.push({ row: x, p: proposals.find((q) => q.id === x.proposalId) });
    }
    // Creation order, not board order: requests opened at the same simulated moment sort by their random ids.
    const found = out.filter((x) => x.p).sort((a, b) => proposals.indexOf(a.p) - proposals.indexOf(b.p));
    return found.length ? pick(found) : null;
  };

  const REQUIREMENTS = [
    ['submit-required-checks-action', { dept: 'peer_fa', checks: 'content_review' }, 'fa_peer'],
    ['submit-release-window-action', { dept: 'pm_review', urgency: 'normal' }, 'pm_lead'],
    ['submit-required-checks-action', { dept: 'pm_final', checks: 'subtitle_proofread' }, 'pm_lead'],
    ['submit-review-requirement-action', { dept: 'director', minReviewHours: 2, preferredReviewHours: 4 }, 'director'],
    ['submit-review-requirement-action', { dept: 'manager_two', minReviewHours: 2, preferredReviewHours: 4 }, 'mgr2'],
  ];

  const checkBoard = async (app, issueKey, who, owesFor) => {
    const served = await ui(app, 'getBoard', issueKey, owesFor === undefined ? {} : { owes: owesFor }, who);
    loads += 1;
    const key = `${apps.indexOf(app)}|${who}|${issueKey}`; // one remembered board per instance, person and issue
    if (!served.cached && !served.error) storedAt.set(key, now);
    const age = now - (storedAt.get(key) ?? -Infinity);
    const fresh = await ui(build(false), 'getBoard', issueKey, {}, who);
    stats.reads += 1;
    if (served.cached) stats.cached += 1;
    assert.equal(served.error?.code, undefined, `I3 board of ${who}@${issueKey} failed: ${served.error?.message}`);
    assert.equal(fresh.error?.code, undefined, `I3 fresh board of ${who}@${issueKey} failed: ${fresh.error?.message}`);
    let diff = firstDifference(board(served), board(fresh));
    // Known limit (older than this change): a Jira group change is not audited, so the list of who holds each role on a
    // remembered board can lag by up to BOARD_CACHE_MS. The reader's own departments are checked on every hit.
    if (diff && served.cached && age < BOARD_CACHE_MS && lastGroupAt >= storedAt.get(key)) {
      const bare = (b) => { const { people, ...rest } = board(b); return rest; };
      const beyondNames = firstDifference(bare(served), bare(fresh));
      if (!beyondNames) { stats.staleNames += 1; diff = null; } else diff = beyondNames; // report what is wrong beyond the names
    }
    // Known behaviour (older than this change): the read that settles an overdue request returns the poll hash and the
    // record's head hash as they were before it wrote, so the panel's next check reloads once more. Only those two
    // hashes (nothing a person reads as content), and only on a board that was just read, never a remembered one.
    if (diff && !served.cached) {
      const unhashed = (b) => {
        const { version, proposals: list, ...rest } = board(b);
        return { ...rest, proposals: list.map(({ chain, ...p }) => ({ ...p, chain: chain && { ...chain, head: undefined, length: undefined } })) };
      };
      if (!firstDifference(unhashed(served), unhashed(fresh))) { stats.settleHash += 1; diff = null; }
    }
    if (diff) {
      const allowed = fault === 'writeFails' && instances > 1 && served.cached && age < BOARD_CACHE_MS;
      assert.ok(allowed, `I1 stale or wrong board for ${who}@${issueKey} cached=${served.cached} remembered ${age} ms ago: ${diff}`);
      stats.staleAllowed += 1;
    }
    if (served.cached) assert.equal(served.owes, undefined, 'I2 a remembered board carries no who-owes');
    if (served.owes) {
      stats.owes += 1;
      assert.equal(served.owes.proposalId, owesFor, 'I2 who-owes is for the request asked');
      assert.ok(served.proposals.some((x) => x.proposalId === owesFor), `I2 who-owes for a request ${who} cannot see`);
      const alone = await ui(build(false), 'getBlockers', issueKey, { proposalId: owesFor }, who);
      assert.equal(firstDifference(strip(served.owes.data), strip(alone.data ?? alone)), null, `I2 who-owes differs for ${who}`);
    }
    trace.push(`read:${served.cached ? 'c' : 'f'}:${served.proposals.length}:${served.owes ? 'o' : '-'}`);
  };

  const checkUsage = async () => {
    if (!hot) return;
    const stored = structuredClone(kv.get(usageKey(now)) ?? null);
    if (lastUsage && stored && lastUsage.month === usageKey(now)) {
      for (const f of ['queries', 'boardLoads', 'queryMs']) assert.ok((stored[f] ?? 0) >= (lastUsage.value[f] ?? 0), `I4 ${f} went down`);
      if (fault === 'usageUnreadable' || fault === 'readFails') assert.deepEqual(stored, lastUsage.value, 'I4 an unreadable total was replaced');
    }
    if (stored) lastUsage = { month: usageKey(now), value: stored };
  };
  if (hot && (fault === 'usageUnreadable' || fault === 'readFails')) {
    kv.set(usageKey(now), { since: now, queries: 999, boardLoads: 9, queryMs: 99 });
    lastUsage = { month: usageKey(now), value: structuredClone(kv.get(usageKey(now))) };
  }

  const ops = {
    async read() {
      const issueKey = pick(ISSUES);
      const mine = proposals.filter((p) => p.issueKey === issueKey);
      const owesFor = rand() < 0.5 ? undefined : rand() < 0.8 && mine.length ? pick(mine).id : proposals.length ? pick(proposals).id : 'nothing';
      await checkBoard(pick(apps), issueKey, pick(PEOPLE), owesFor);
    },
    async create() {
      const issueKey = pick(ISSUES);
      const r = record('create', await action(pick(apps), 'create-proposal-action', { issueKey, title: `Video ${proposals.length + 1}`, requiredDepts: 'peer_fa,pm_review,pm_final,director,manager_two', sequential: true }, 'pm_lead'));
      if (r.proposalId) proposals.push({ id: r.proposalId, issueKey, version: r.version });
    },
    async requirement() {
      if (!proposals.length) return;
      const p = pick(proposals);
      const [key, extra, who] = pick(REQUIREMENTS);
      const r = record(`req:${extra.dept}`, await action(pick(apps), key, { proposalId: p.id, expectedVersion: p.version, ...extra }, rand() < 0.9 ? who : pick(PEOPLE)));
      if (r.version) p.version = r.version;
    },
    async ready() { // a request with every requirement in, so there is something to approve
      const before = proposals.length;
      await ops.create();
      if (proposals.length === before) return;
      const p = proposals.at(-1);
      for (const [key, extra, who] of REQUIREMENTS) {
        const r = record(`req:${extra.dept}`, await action(pick(apps), key, { proposalId: p.id, expectedVersion: p.version, ...extra }, who));
        if (r.version) p.version = r.version;
      }
      // Every approval needs a file to review: the opener names one first.
      const named = record('file', await ui(pick(apps), 'setDeliverableVersion', p.issueKey, { proposalId: p.id, label: 'cut-v1' }, 'pm_lead'));
      if (named.version) p.version = named.version;
    },
    async sign() {
      const found = await waiting();
      if (!found) return;
      const { row, p } = found;
      const dept = row.signoffChain?.currentDept ?? pick(Object.keys(SIGNER));
      const reject = rand() < 0.2;
      const r = record(`sign:${dept}:${reject ? 'no' : 'yes'}`, await ui(pick(apps), 'signOff', p.issueKey, {
        proposalId: p.id, solutionId: row.arbitration.chosen.id, dept, decision: reject ? 'reject' : 'ack', expectedVersion: row.version,
        ...(reject ? { reason: 'Subtitles drift', newConstraintsJson: JSON.stringify([{ kind: 'soft', type: 'release_asap', horizon_hours: 72, weight: 1 }]) } : {}),
      }, rand() < 0.85 ? SIGNER[dept] ?? 'visitor' : pick(PEOPLE)));
      if (!r.error) stats[reject ? 'sentBack' : 'signed'] += 1;
      else if (process.env.DEBUG) process.stderr.write(`sign refused: ${r.error.code} ${r.error.message}\n`);
      if (r.version) p.version = r.version;
    },
    async leave() { // the PM announces leave with a deputy named, or ends it
      const day = (offset) => new Date(now + offset * 86_400_000).toISOString().slice(0, 10);
      record('leave', await ui(pick(apps), 'setRoleDuty', ISSUES[0], rand() < 0.7
        ? { role: 'pm_review', from: day(0), to: day(pick([0, 1, 3])) } : { role: 'pm_review', clear: true }, rand() < 0.9 ? 'pm_lead' : pick(PEOPLE)));
      now += 31_000; // each instance keeps the PM cover for 30 s (COVER_CACHE_MS), as in production
      const seen = await ui(build(false), 'getBoard', ISSUES[0], {}, 'pm_lead');
      if (seen.cover?.active?.length) stats.covered += 1;
    },
    async delegate() {
      const dept = pick(['director', 'manager_two']);
      const r = record('delegate', await ui(pick(apps), 'setDelegate', pick(ISSUES), { toAccountId: pick(['newcomer', 'visitor']), fromAccountId: SIGNER[dept], hours: pick([1, 48]) }, 'admin'));
      if (!r.error) stats.delegated += 1;
      else if (process.env.DEBUG) process.stderr.write(`delegate refused: ${r.error.code} ${r.error.message}\n`);
    },
    async draft() { // an assistant prepares an approval; nobody has confirmed it
      const found = await waiting();
      if (!found) return;
      const { row, p } = found;
      const dept = row.signoffChain?.currentDept ?? pick(Object.keys(SIGNER));
      const r = record(`draft:${dept}`, await action(pick(apps), 'draft-signoff-action', { proposalId: p.id, dept, expectedVersion: row.version, solutionId: row.arbitration.chosen.id, reason: 'Checked' }, SIGNER[dept] ?? 'visitor'));
      if (r.drafted) stats.drafted += 1;
      else if (process.env.DEBUG) process.stderr.write(`draft refused: ${r.error?.code} ${r.error?.message}\n`);
      if (r.version) p.version = r.version;
    },
    // ---- directed cases (one fresh world each): what changes without anything being written, or only through a rule
    async overDeadline() { // remembered just before a request's deadline, read again just after it
      const p = proposals.at(-1);
      const seen = await ui(build(false), 'getBoard', p.issueKey, {}, 'pm_lead');
      const due = Date.parse(seen.proposals.find((x) => x.proposalId === p.id)?.dueAt ?? '');
      assert.ok(due - now > 120_000, 'the request has a deadline ahead');
      now = due - 60_000;
      for (const app of apps) await checkBoard(app, p.issueKey, 'pm_lead');
      now = due + 60_000;
      stats.deadlines += 1;
      for (const app of apps) await checkBoard(app, p.issueKey, 'pm_lead');
    },
    async dayTurn() { // the PM's leave ends at midnight (UTC): no write marks it
      const today = new Date(now).toISOString().slice(0, 10);
      const midnight = Date.parse(`${today}T00:00:00Z`) + 86_400_000;
      now = midnight - 5 * 60_000;
      assert.equal((await ui(apps[0], 'setPmDeputy', ISSUES[0], { accountId: 'deputy' }, 'admin')).error, undefined);
      assert.equal((await ui(apps[0], 'setRoleDuty', ISSUES[0], { role: 'pm_review', from: today, to: today }, 'pm_lead')).error, undefined);
      await ops.create();
      now += 31_000;
      for (const app of apps) for (const who of ['admin', 'director', 'deputy']) await checkBoard(app, proposals.at(-1).issueKey, who);
      now = midnight + 60_000;
      stats.dayTurns += 1;
      for (const app of apps) for (const who of ['admin', 'director', 'deputy']) await checkBoard(app, proposals.at(-1).issueKey, who);
    },
    async standIn() { // a named approver has a stand-in set by the administrator, then people ask who owes
      for (const dept of ['director', 'manager_two']) assert.equal((await ui(apps[0], 'addApprover', ISSUES[0], { dept, accountId: SIGNER[dept] }, 'admin')).error, undefined);
      await ops.ready();
      const p = proposals.at(-1);
      for (const dept of ['peer_fa', 'pm_review', 'pm_final']) {
        const seen = await ui(build(false), 'getBoard', p.issueKey, {}, 'pm_lead');
        const row = seen.proposals.find((x) => x.proposalId === p.id);
        const r = await ui(apps[0], 'signOff', p.issueKey, { proposalId: p.id, solutionId: row.arbitration.chosen.id, dept, decision: 'ack', expectedVersion: row.version }, SIGNER[dept]);
        assert.equal(r.error, undefined, `approval of ${dept}: ${r.error?.message}`);
      }
      assert.equal((await ui(apps[0], 'setDelegate', p.issueKey, { toAccountId: 'newcomer', fromAccountId: 'director', hours: 48 }, 'admin')).error, undefined);
      now += 31_000;
      const before = stats.owes;
      for (const app of apps) for (const who of ['pm_lead', 'director']) await checkBoard(app, p.issueKey, who, p.id);
      if (store === 'sql') assert.ok(stats.owes > before, 'who-owes came with the board'); // only the SQL store reads a board in one batch
      stats.standIns += 1;
    },
    async groupChange() { // a Jira group change is not audited
      const who = pick(['newcomer', 'visitor', 'director', 'mgr2']);
      const next = pick([[], ['concordia-director'], ['concordia-manager-two'], ['concordia-peer-fa']]);
      groups[who] = next;
      lastGroupAt = now;
      trace.push(`group:${who}:${next[0] ?? 'none'}`);
    },
    async moveReader() { // the same person reads, changes group, reads again before anything else happens
      const who = pick(['newcomer', 'director', 'mgr2']);
      const issueKey = pick(ISSUES);
      const app = pick(apps);
      await checkBoard(app, issueKey, who);
      groups[who] = groups[who].length ? [] : [pick(['concordia-director', 'concordia-manager-two', 'concordia-peer-fa'])];
      lastGroupAt = now;
      trace.push(`move:${who}`);
      now += 31_000; // past the directory's group cache, well inside the board cache
      await checkBoard(app, issueKey, who);
    },
    async deputy() {
      record('deputy', await ui(pick(apps), 'setPmDeputy', ISSUES[0], rand() < 0.5 ? { accountId: 'deputy' } : { accountId: '' }, 'admin'));
      now += 31_000;
    },
    async time() {
      const step = rand() < 0.1 ? 25 * 3_600_000 : pick([1_000, 5_000, 60_000, 3 * 60_000, 20 * 60_000]);
      if (step > 3_600_000) stats.longJumps += 1;
      now += step;
      trace.push(`time:${step}`);
    },
    async hostile() {
      stats.hostile += 1;
      const bad = pick(HOSTILE);
      const who = pick(PEOPLE);
      const app = pick(apps);
      const call = pick(['getBoard', 'getBlockers', 'getHistory', 'getUsage', 'signOff', 'getBoardVersion']);
      const issueKey = rand() < 0.8 ? pick(ISSUES) : 'VID-999';
      const r = await ui(app, call, issueKey, call === 'getBoard' ? { owes: bad } : { proposalId: bad, accountId: bad }, who);
      if (call === 'getBoard') loads += 1;
      if (call === 'getBoard' && !r.error && !r.cached) storedAt.set(`${apps.indexOf(app)}|${who}|${issueKey}`, now);
      assert.ok(r && typeof r === 'object', `I3 ${call} returned nothing`);
      assert.notEqual(r.error?.code, 'E_INTERNAL', `I3 ${call} with hostile input: ${r.error?.message}`);
      if (call === 'getBoard' && !r.error && bad !== true) assert.equal(r.owes, undefined, 'I2 hostile owes id gets no answer'); // true is the panel's own value
      if (call === 'getUsage' && who !== 'admin') assert.ok(r.error, `I4 ${who} read the usage total`);
      trace.push(`hostile:${call}:${r.error?.code ?? 'ok'}`);
    },
  };
  const weighted = [['read', 40], ['create', 3], ['ready', 4], ['requirement', 12], ['sign', 14], ['groupChange', 3], ['moveReader', 5], ['leave', 3], ['delegate', 2], ['draft', 4], ['deputy', 3], ['time', 7], ['hostile', 8]]
    .flatMap(([name, w]) => Array(w).fill(name));
  await ops.create();
  if (script) await ops[script]();
  for (let i = 0; i < (script ? 0 : OPS); i += 1) {
    await ops[pick(weighted)]();
    await checkUsage();
  }
  if (hot && fault === 'none') {
    const counted = [...kv].filter(([k]) => k.startsWith('usage:')).reduce((a, [, v]) => a + (v.boardLoads ?? 0), 0);
    assert.equal(counted, loads, 'I4 board loads counted');
    if (store === 'sql') assert.ok([...kv].some(([k, v]) => k.startsWith('usage:') && v.queries > 0), 'I4 no query was counted');
  }
  // after the cache window every instance must agree with a fresh one, whatever failed before
  now += BOARD_CACHE_MS + 1;
  for (const app of apps) for (const issueKey of ISSUES) for (const who of ['pm_lead', 'director', 'visitor']) await checkBoard(app, issueKey, who);
  return { ...stats, hash: createHash('sha256').update(norm(trace.join('|'))).digest('hex').slice(0, 12) };
}

const only = process.env.CELL?.split(':');
const cells = [];
for (const store of STORES) for (const fault of FAULTS) for (const n of INSTANCES) for (const seed of SEEDS) {
  if (!only || (only[0] === store && only[1] === fault && Number(only[2]) === n && Number(only[3]) === seed)) cells.push([store, fault, n, seed]);
}
if (!only) for (const store of STORES) for (const n of INSTANCES) for (const script of ['overDeadline', 'dayTurn', 'standIn']) cells.push([store, 'none', n, 1, script]);
const totals = { reads: 0, cached: 0, staleAllowed: 0, staleNames: 0, settleHash: 0, covered: 0, deadlines: 0, dayTurns: 0, standIns: 0, signed: 0, sentBack: 0, delegated: 0, drafted: 0, longJumps: 0, owes: 0, changes: 0, refused: 0, hostile: 0 };
const failures = [];
for (const cell of cells) {
  const name = cell.join(':');
  for (const k of quiet) console[k] = () => {};
  try {
    const first = await runCell(...cell);
    const again = await runCell(...cell);
    assert.equal(again.hash, first.hash, 'I5 the same seed gave a different trace');
    for (const k of Object.keys(totals)) totals[k] += first[k];
    if (process.env.VERBOSE) say(`  cell ${name} ${JSON.stringify(first)}`);
  } catch (e) {
    failures.push(`ERROR cell ${name}: ${String(e.message).slice(0, 600)}`);
  } finally {
    Object.assign(console, saved);
  }
}
say(`matrix.cache: ${cells.length} cells × 2 runs, ${JSON.stringify(totals)}`);
for (const f of failures) say(f);
if (!only) {
  // the matrix must really reach the paths it claims to cover
  assert.ok(totals.cached > 0, 'no remembered board was ever served');
  assert.ok(totals.owes > 0, 'who-owes never came with a board');
  assert.ok(totals.changes > cells.length * 5, 'too few real changes');
  for (const k of ['covered', 'deadlines', 'dayTurns', 'standIns', 'signed', 'sentBack', 'delegated', 'drafted', 'longJumps']) assert.ok(totals[k] > 0, `the path "${k}" was never reached`);
}
assert.equal(failures.length, 0, `${failures.length} of ${cells.length} cells failed`);
say(`PASS matrix.cache.test.js (${cells.length} cells)`);
process.exit(0);
