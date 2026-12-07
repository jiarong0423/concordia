/**
 * Red-team matrix (2026-12-04): the release list must say what each issue's own page says, whatever is done to it.
 *
 * Seen on the development site: a release waiting for a person showed four ticks in All releases while its page said
 * "0 of 5 signed", and no date while its page said Dec 5. This matrix tries to make the list and the page disagree again,
 * on purpose, across six dimensions, in several rounds of seeds:
 *
 *   D1 state path    collecting, sign-off, sent to a person before or after some sign-offs, sign-off time running out,
 *                    decided by everyone signing or by a person, sent back with a new condition, re-opened
 *   D2 chain         sign-offs in a fixed order (sequential) or all at once
 *   D3 store         memory and SQL (node:sqlite, the same repository code as Forge SQL)
 *   D4 viewer        the person who opened it, each department's member, a watcher (a decision-maker with no
 *                    department decides but has no list, by design)
 *   D5 destructive   stale versions, a sign-off by someone outside the department, out of turn, twice, for a plan that
 *                    does not exist, a decision by someone who may not decide: refused, and nothing changes
 *   D6 time          random jumps of 1 to 40 hours with the sweeper run after each
 *
 * After every step, for every viewer and every row the list shows them:
 *   I1 the row's state is the page's state
 *   I2 a planned or decided release has the page's time in the list
 *   I3 the steps the list draws as signed (with the panel's own rule) are exactly the steps the page counts as signed
 *   I4 a refused action leaves the version and the list row as they were
 *   I7 a release still open always waits on somebody (the sweeper moving it on must ask the next people too); the one
 *      exception is a re-opened request nobody has answered yet, shown as stalled on purpose (review 2026-12-01, P0-4)
 * At the end of each seed: I5 the audit chain of every release is intact. Each seed runs twice and must give the same
 * trace hash (I6 reproducible); every failure prints its seed, round and step so it can be replayed.
 *
 *   node test/redteam.list.matrix.test.js [seedsPerRound=6] [rounds=3] [firstSeed=12040]
 */
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createApp } from '../src/app.js';
import { createAccessDirectory } from '../src/adapters/accessDirectory.js';
import { MemoryRepo } from '../src/adapters/memoryRepo.js';
import { ForgeSqlRepo } from '../src/adapters/forgeSqlRepo.js';
import { JsArbiter } from '../src/adapters/jsArbiter.js';
import { sqliteClient } from './helpers/sqliteClient.js';
import { relayMark, routeModel } from '../static/ui/src/panel.js';

for (const l of ['log', 'info', 'warn', 'error']) console[l] = () => {};
const say = (s) => process.stdout.write(`${s}\n`);

const SEEDS = Number(process.argv[2] ?? 6);
const ROUNDS = Number(process.argv[3] ?? 3);
const FIRST = Number(process.argv[4] ?? 12040);
const H = 3_600_000;

/** mulberry32: the same seed always gives the same run. */
function rng(seed) {
  let a = seed >>> 0;
  const next = () => { a = (a + 0x6d2b79f5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
  return { next, int: (lo, hi) => lo + Math.floor(next() * (hi - lo + 1)), pick: (xs) => xs[Math.floor(next() * xs.length)], chance: (p) => next() < p };
}

const GROUPS = { eli: ['concordia-eng'], raj: ['concordia-sec'], lee: ['concordia-legal'], sam: ['concordia-support'], boss: ['concordia-deciders'], wat: ['concordia-observers'] };
const MEMBER = { engineering: 'eli', security: 'raj', legal: 'lee', support: 'sam' };
const VIEWERS = ['eli', 'raj', 'lee', 'sam', 'boss', 'wat'];
const releaseIso = (a) => (a?.chosen?.release_at != null ? new Date(a.chosen.release_at * 60000).toISOString() : null);

/** What the issue's own page counts as signed: the relay's steps on a fixed-order chain, else the approved departments. */
function pageSigned(p) {
  if (p.signoffChain) return p.signoffChain.steps.filter((s) => s.dept !== 'publish' && s.status === 'signed').map((s) => s.dept).sort();
  if (p.state === 'COMMITTED') return [...p.requiredDepts].sort();
  return p.requiredDepts.filter((d) => p.depts?.[d] === 'ACK').sort();
}

async function runSeed(seed, kind, sequential) {
  const r = rng(seed * 4 + (kind === 'sql' ? 2 : 0) + (sequential ? 1 : 0));
  let t = Date.parse('2026-12-04T08:00:00Z');
  const repo = kind === 'sql' ? new ForgeSqlRepo(sqliteClient()) : new MemoryRepo();
  const directory = createAccessDirectory({ repo, lookupGroups: async (id) => GROUPS[id] ?? [], siteAdmin: async () => false, lookupMembers: async (g) => Object.keys(GROUPS).filter((id) => GROUPS[id].includes(g)), lookupNames: async () => ({}), ttlMs: 0, clock: () => t });
  directory.isWatcher = async (id) => id === 'wat'; // D4: a watcher sees every release and is waited for by none
  const app = createApp({ repo, directory, arbiter: new JsArbiter(), clock: () => t, config: { collectMinutes: r.int(6, 48) * 60, signoffMinutes: r.int(4, 36) * 60, scopeMinutes: 60 },
    jira: { comment: async () => {}, notify: async () => {}, onCommitted: async () => ({}), onEscalated: async () => {} } });
  const ui = (call, payload, as, issue) => app.handleUiResolver({ call: { functionKey: call, payload }, context: { accountId: as, extension: issue ? { issue: { key: issue } } : {} } });
  const refused = (res) => res?.ok === false || Boolean(res?.error);

  const rels = [];
  const n = r.int(2, 5);
  for (let i = 0; i < n; i++) {
    const issue = `MX${seed}-${i + 1}`;
    const depts = ['engineering', ...['security', 'legal', 'support'].filter(() => r.chance(0.6))];
    if (depts.length === 1) depts.push('security');
    const c = await ui('createProposal', { title: `Release ${i + 1}`, requiredDepts: depts.join(','), ...(sequential ? { sequential: true } : {}) }, 'eli', issue);
    assert.ok(!refused(c), `seed ${seed}: create ${JSON.stringify(c.error ?? c)}`);
    rels.push({ id: c.proposalId, issue, depts });
  }
  const board = async (rel, as = 'eli') => (await ui('getBoard', {}, as, rel.issue)).proposals?.find((x) => x.proposalId === rel.id) ?? null;
  const submit = (rel, d, v) => {
    const who = MEMBER[d];
    if (d === 'security') return ui('submitRequiredChecks', { proposalId: rel.id, expectedVersion: v, checks: r.pick(['key_rotation', 'pen_test', 'key_rotation,gdpr_impact_review']) }, who, rel.issue);
    if (d === 'legal') { const m = r.int(1, 24); return ui('submitReviewRequirement', { proposalId: rel.id, expectedVersion: v, minReviewHours: m, preferredReviewHours: m + r.int(0, 12), gdprImpact: false, dpia: false }, who, rel.issue); }
    return ui('submitReleaseWindow', { proposalId: rel.id, expectedVersion: v, urgency: r.pick(['normal', 'hotfix', 'low']) }, who, rel.issue);
  };

  // A sent-back sign-off carries the department's revised condition.
  const revised = (d) => (d === 'security' ? { kind: 'hard', type: 'required_check', key: 'pen_test' }
    : d === 'legal' ? { kind: 'hard', type: 'review_duration', min_hours: r.int(2, 12), preferred_hours: 12 }
      : { kind: 'hard', type: 'release_window', earliest: new Date(t + r.int(6, 48) * H).toISOString(), latest: new Date(t + 60 * 24 * H).toISOString() });
  const trace = [];
  const broken = [];
  const rowsFor = async (as) => { const res = await ui('listUpcoming', {}, as); return refused(res) ? null : new Map(res.items.map((x) => [x.proposalId, x])); };
  // The rows as the panel draws them (its own mapping of the server's rows), so the ticks checked are the ones people see.
  const drawnFor = async (as) => { const res = await ui('listUpcoming', {}, as); return refused(res) ? null : new Map(routeModel(res, t, { limit: 1000 }).rows.map((x) => [x.proposalId, x])); };

  async function check(step) {
    for (const as of VIEWERS) {
      const rows = await rowsFor(as);
      const drawn = await drawnFor(as);
      if (!rows) continue;
      for (const rel of rels) {
        const row = rows.get(rel.id);
        if (!row) continue;
        viewersSeen.add(as);
        const p = await board(rel, as) ?? await board(rel, 'eli');
        if (!p) { broken.push(`${step} ${as} ${rel.issue}: listed but no page`); continue; }
        const where = `seed ${seed} ${kind} ${sequential ? 'chain' : 'parallel'} ${step} as ${as} ${rel.issue} ${p.state}`;
        if (row.state !== p.state) broken.push(`${where}: I1 list state ${row.state}`);
        if (['PENDING_SIGNOFF', 'ESCALATED', 'COMMITTED'].includes(p.state) && (row.releaseAt ?? null) !== releaseIso(p.arbitration)) broken.push(`${where}: I2 list time ${row.releaseAt} page ${releaseIso(p.arbitration)}`);
        const shown = drawn.get(rel.id);
        const ticks = shown ? shown.dots.filter((x) => relayMark(shown, x.dept, x.state)[0] === 'done').map((x) => x.dept).sort() : [];
        const signed = pageSigned(p);
        if (ticks.join() !== signed.join()) broken.push(`${where}: I3 list ticks [${ticks}] page signed [${signed}]`);
        // A re-opened request whose departments have not kept or changed their part yet is shown as stalled on purpose
        // (review 2026-12-01, P0-4); anything else open must wait on somebody.
        const reopenedUnanswered = p.state === 'COLLECTING' && p.outcome?.reopened && !p.requiredDepts.every((d) => (p.outcome.answered ?? []).includes(d));
        if (row.stuckWhy === 'stalled' && !reopenedUnanswered) broken.push(`${where}: I7 open with nobody asked for anything`);
      }
    }
  }

  const steps = r.int(24, 40);
  for (let s = 0; s < steps; s++) {
    const rel = r.pick(rels);
    const p = await board(rel);
    const v = p?.version;
    const sol = p?.arbitration?.chosen?.id;
    // Only moves that fit the release's state, so every path is walked, not skipped into a time jump.
    const fits = {
      COLLECTING: ['submit', 'submit', 'submit', 'submit', 'submit', 'submit', 'escalate'],
      PENDING_SIGNOFF: ['sign', 'sign', 'sign', 'sign', 'sign', 'sign', 'sign', 'reject', 'reject', 'escalate'],
      ESCALATED: ['decide', 'decide'],
    }[p?.state] ?? [];
    const move = r.pick([...fits, ...fits, 'time', 'attack', 'attack']);
    let res = null;
    let label = move;
    if (move === 'submit' && p?.state === 'COLLECTING') {
      const d = r.pick(rel.depts.filter((x) => p.depts?.[x] === 'WAITING').concat(rel.depts));
      label = `submit ${d}`; res = await submit(rel, d, v);
    } else if ((move === 'sign' || move === 'reject') && p?.state === 'PENDING_SIGNOFF') {
      const d = p.signoffChain?.currentDept && r.chance(0.8) ? p.signoffChain.currentDept : r.pick(rel.depts);
      label = `${move} ${d}`;
      res = await ui('signOff', { proposalId: rel.id, solutionId: sol, dept: d, decision: move === 'sign' ? 'ack' : 'reject', expectedVersion: v, ...(move === 'reject' ? { reason: 'Needs another day.', newConstraintsJson: JSON.stringify([revised(d)]) } : {}) }, MEMBER[d], rel.issue);
    } else if (move === 'escalate' && ['COLLECTING', 'PENDING_SIGNOFF'].includes(p?.state)) {
      const d = r.pick(rel.depts);
      label = `escalate by ${d}`; res = await ui('requestEscalation', { proposalId: rel.id, reason: 'A person should look.' }, MEMBER[d], rel.issue);
    } else if (move === 'decide' && p?.state === 'ESCALATED') {
      const decision = r.pick(['approve', 'reopen', 'reject']);
      const who = decision === 'approve' ? r.pick(['boss', 'eli']) : r.pick(['eli', 'boss']);
      label = `decide ${decision} by ${who}`; res = await ui('resolveEscalation', { proposalId: rel.id, decision, reason: `matrix ${decision}` }, who, rel.issue);
    } else if (move === 'attack' && p) {
      // D5: each of these must be refused and must change nothing
      const before = { v, row: JSON.stringify((await rowsFor('eli'))?.get(rel.id) ?? null) };
      const d = r.pick(rel.depts);
      const outsider = r.pick(VIEWERS.filter((x) => x !== MEMBER[d] && x !== 'boss'));
      const attacks = [
        ['stale version', () => ui('signOff', { proposalId: rel.id, solutionId: sol ?? 'none', dept: d, decision: 'ack', expectedVersion: (v ?? 1) - 1 }, MEMBER[d], rel.issue)],
        ['sign for another department', () => ui('signOff', { proposalId: rel.id, solutionId: sol ?? 'none', dept: d, decision: 'ack', expectedVersion: v }, outsider, rel.issue)],
        ['sign a plan that does not exist', () => ui('signOff', { proposalId: rel.id, solutionId: 'sol-forged', dept: d, decision: 'ack', expectedVersion: v }, MEMBER[d], rel.issue)],
        ['decide without the right', () => ui('resolveEscalation', { proposalId: rel.id, decision: 'approve', reason: 'forged' }, outsider === 'eli' ? 'wat' : outsider, rel.issue)],
        ['submit with a stale version', () => submit(rel, d, (v ?? 1) - 1)],
      ];
      if (p.state === 'PENDING_SIGNOFF' && p.signoffChain?.currentDept) {
        const later = rel.depts.filter((x) => x !== p.signoffChain.currentDept && p.depts?.[x] !== 'ACK');
        if (later.length) { const x = r.pick(later); attacks.push(['sign out of turn', () => ui('signOff', { proposalId: rel.id, solutionId: sol, dept: x, decision: 'ack', expectedVersion: v }, MEMBER[x], rel.issue)]); }
      }
      const [name, run] = r.pick(attacks);
      label = `attack ${name} ${d}`;
      res = await run();
      const after = await board(rel);
      const row = JSON.stringify((await rowsFor('eli'))?.get(rel.id) ?? null);
      if (!refused(res)) broken.push(`seed ${seed} ${kind} step ${s} ${rel.issue}: D5 "${name}" was accepted`);
      else if (after?.version !== before.v || row !== before.row) {
        const a = JSON.parse(before.row ?? 'null') ?? {}, b = JSON.parse(row ?? 'null') ?? {};
        const diff = [...new Set([...Object.keys(a), ...Object.keys(b)])].filter((k) => JSON.stringify(a[k]) !== JSON.stringify(b[k]));
        broken.push(`seed ${seed} ${kind} ${sequential ? 'chain' : 'parallel'} step ${s} ${rel.issue}: I4 "${name}" was refused but changed the release (v${before.v}->v${after?.version}; ${diff.map((k) => `${k}: ${JSON.stringify(a[k])} -> ${JSON.stringify(b[k])}`).join('; ').slice(0, 400)})`);
      }
    } else {
      label = 'time';
      t += r.int(1, r.chance(0.2) ? 40 : 8) * H;
      await app.handleSweeper();
    }
    trace.push(`${s} ${rel.issue} ${label} ${res ? (refused(res) ? `refused:${res.error?.code ?? '?'}` : 'ok') : '-'}`);
    await check(`step ${s} ${label}`);
  }
  for (const rel of rels) {
    const a = await ui('getAuditReport', { proposalId: rel.id }, 'eli', rel.issue);
    // The trail must come back and say intact: a refused read or a missing chain is a failure, not a pass (outside review 2026-12-05, G10).
    if (refused(a) || !a.chain?.valid) broken.push(`seed ${seed} ${kind} ${rel.issue}: I5 audit chain ${refused(a) ? `not read (${a.error?.code ?? '?'})` : a.chain ? 'broken' : 'missing'}`);
    const p = await board(rel);
    trace.push(`end ${rel.issue} ${p?.state} v${p?.version} ${releaseIso(p?.arbitration)} [${p ? pageSigned(p) : ''}]`);
  }
  return { hash: createHash('sha256').update(trace.join('\n')).digest('hex').slice(0, 16), broken, trace, states: rels.length };
}

const all = [];
const viewersSeen = new Set();
let runs = 0;
const kinds = new Map();
for (let round = 1; round <= ROUNDS; round++) {
  const base = FIRST + (round - 1) * 1000;
  for (let i = 0; i < SEEDS; i++) {
    const seed = base + i;
    for (const kind of ['memory', 'sql']) {
      for (const sequential of [false, true]) {
        const one = await runSeed(seed, kind, sequential);
        if (process.env.MX_TRACE && one.broken.length) for (const line of one.trace) say(`   ${kind} ${sequential ? 'chain' : 'parallel'} ${line}`);
        const two = await runSeed(seed, kind, sequential);
        runs += 2;
        if (one.hash !== two.hash) all.push(`R${round} seed ${seed} ${kind} ${sequential ? 'chain' : 'parallel'}: I6 not reproducible (${one.hash} vs ${two.hash})`);
        for (const b of one.broken) all.push(`R${round} ${b}`);
        for (const line of one.trace) { const m = line.match(/^\d+ \S+ (\S+(?: \S+)?)/); if (m) kinds.set(m[1].split(' ')[0], (kinds.get(m[1].split(' ')[0]) ?? 0) + 1); }
      }
    }
  }
  say(`  round ${round}: seeds ${base}-${base + SEEDS - 1} x memory/sql x chain/parallel, run twice each`);
}
const uniq = [...new Set(all)];
say(`INFO viewers with rows: ${[...viewersSeen].sort().join(', ')}`);
say(`INFO ${runs} runs; moves: ${[...kinds].map(([k, c]) => `${k} ${c}`).join(', ')}`);
if (uniq.length) {
  for (const b of uniq.slice(0, 40)) say(`ERROR ${b}`);
  say(`FAIL redteam.list.matrix.test.js: ${uniq.length} broken`);
  process.exit(1);
}
say('PASS redteam.list.matrix.test.js');
