/**
 * Random decision training run, round 2 (local only, in memory; no Jira, no Forge, no network, no Forge SQL quota).
 * Same idea as fuzz-portfolio.mjs, with the situations added after a role-play run: any whole number of review hours (1-96 h),
 * Legal's in-panel confirmation arriving late or never, a reject with a revised window mid sign-off, and a person
 * deciding escalations at random (re-open and change a condition, approve, or reject). The same seed always gives the
 * same run. fuzz-portfolio.mjs is left as it is because its seeds are pinned in test/fuzz.regression.test.js.
 *
 *   node scripts/fuzz-decisions.mjs [seeds=200] [firstSeed=1001] [planned]
 *
 * With `planned`, departments also plan toward the deadline (urgency planned, random buffer) and marketing states its
 * preparation after the release (prepHours, no earlier latest date); a committed release must then leave that preparation
 * before the Jira due date. Without it, every seed runs exactly as before (the pinned regression seeds rely on that).
 *
 * Exit code 1 when any rule is broken; each broken rule is printed with its seed so it can be replayed
 * (FUZZ_TRACE=1 prints the audit trail of a broken seed).
 */
import { createApp } from '../src/app.js';
import { createGroupDirectory } from '../src/adapters/groupDirectory.js';
import { MemoryRepo } from '../src/adapters/memoryRepo.js';
import { JsArbiter } from '../src/adapters/jsArbiter.js';

for (const level of ['log', 'info', 'warn', 'error']) console[level] = () => {}; // the app's own logs are not the point here
const say = (s) => process.stdout.write(`${s}\n`);

/** Small deterministic PRNG (mulberry32). */
function rng(seed) {
  let a = seed >>> 0;
  const next = () => { a |= 0; a = (a + 0x6d2b79f5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
  return { next, int: (lo, hi) => lo + Math.floor(next() * (hi - lo + 1)), pick: (xs) => xs[Math.floor(next() * xs.length)], chance: (p) => next() < p };
}

const DEPTS = { engineering: 'eng', security: 'sec', legal: 'legal', marketing: 'mkt', support: 'sup' };
const GROUPS = { eng: ['concordia-eng'], sec: ['concordia-sec'], legal: ['concordia-legal'], mkt: ['concordia-marketing'], sup: ['concordia-support'] };
const H = 3600_000;

const PLANNED = process.argv[4] === 'planned';

async function runSeed(seed) {
  const r = rng(seed);
  const START = Date.parse('2026-11-04T05:00:00Z');
  let now = START;
  const capacity = {};
  for (const d of Object.keys(DEPTS)) if (r.chance(0.7)) capacity[d] = r.int(1, 2);
  const dueOf = {};
  const comments = [];
  const context = { forIssue: async (k) => ({ source: 'jira', nodes: [], edges: [], suggestedDepts: [], deadlineHint: dueOf[k] ? { date: dueOf[k], from: 'due date' } : null }) };
  const app = createApp({
    repo: new MemoryRepo(), arbiter: new JsArbiter(), context, clock: () => now,
    directory: createGroupDirectory({ lookupGroups: async (id) => GROUPS[id] ?? [], lookupMembers: async (g) => Object.entries(GROUPS).filter(([, gs]) => gs.includes(g)).map(([id]) => id) }),
    jira: { comment: async (k, body) => { comments.push({ k, body }); }, notify: async () => {}, onCommitted: async () => {}, onEscalated: async () => {} },
    config: { collectMinutes: 48 * 60, signoffMinutes: 24 * 60, departmentCapacity: capacity },
  });
  const act = (k, i, w) => app.handleAction({ action: k, inputs: i, context: { accountId: w } });
  const ui = (call, payload, as) => app.handleUiResolver({ call: { functionKey: call, payload }, context: { accountId: as } });
  const iso = (ms) => new Date(ms).toISOString();

  // 1. a random portfolio; review hours are any whole number now
  const n = r.int(2, 9);
  const items = [];
  for (let i = 0; i < n; i++) {
    const key = `DEC${seed}-${i + 1}`;
    const due = START + r.int(2, 40) * 24 * H;
    dueOf[key] = iso(due).slice(0, 10);
    const depts = Object.keys(DEPTS).filter((d) => d === 'engineering' || d === 'legal' || r.chance(0.5));
    const review = r.int(1, 96);
    const c = await act('create-proposal-action', { issueKey: key, title: `Release ${i + 1}`, requiredDepts: depts.join(',') }, 'eng');
    if (!c.proposalId) continue;
    items.push({ id: c.proposalId, key, due, depts, review, preferred: review + r.int(0, 48), creator: 'eng' });
  }

  const status = (id) => act('get-status-action', { proposalId: id }, 'eng').then((x) => (x.error ? ui('getStatus', { proposalId: id }, 'legal') : x));
  const submit = async (it, d, { relax = false } = {}) => {
    const who = DEPTS[d];
    const v = (await act('get-status-action', { proposalId: it.id }, who)).version;
    if (v == null) return null;
    if (relax && (d === 'engineering' || d === 'support')) it.pastDue = true; // a department itself accepts a date past the Jira due date (a soft condition)
    if (PLANNED && (d === 'engineering' || d === 'support')) {
      const u = r.pick(['planned', 'planned', 'normal', 'hotfix']);
      return act('submit-release-window-action', { proposalId: it.id, expectedVersion: v, urgency: u, ...(u === 'planned' ? { bufferHours: r.int(0, 96) } : {}), earliestIso: iso(now + H), latestIso: iso(relax ? it.due + r.int(1, 10) * 24 * H : it.due) }, who);
    }
    if (PLANNED && d === 'marketing') {
      it.prep = relax ? Math.max(1, Math.floor((it.prep ?? 48) / 2)) : r.int(12, 96);
      return act('submit-release-window-action', { proposalId: it.id, expectedVersion: v, urgency: r.pick(['planned', 'normal']), bufferHours: 0, prepHours: it.prep }, who);
    }
    if (d === 'engineering' || d === 'support') return act('submit-release-window-action', { proposalId: it.id, expectedVersion: v, urgency: r.pick(['hotfix', 'normal', 'low']), earliestIso: iso(now + H), latestIso: iso(relax ? it.due + r.int(1, 10) * 24 * H : it.due) }, who);
    if (d === 'marketing') return act('submit-release-window-action', { proposalId: it.id, expectedVersion: v, urgency: 'normal', earliestIso: iso(now + H), latestIso: iso(relax ? it.due : Math.max(now + 72 * H, it.due - r.int(0, 72) * H)) }, who);
    if (d === 'security') return act('submit-required-checks-action', { proposalId: it.id, expectedVersion: v, checks: relax ? 'key_rotation' : r.pick(['key_rotation', 'key_rotation,gdpr_impact_review', 'pen_test']) }, who);
    if (relax) it.review = Math.max(1, Math.floor(it.review / 2));
    return act('submit-review-requirement-action', { proposalId: it.id, expectedVersion: v, minReviewHours: it.review, preferredReviewHours: Math.max(it.review, relax ? it.review : it.preferred), gdprImpact: r.chance(0.3), dpia: false }, who);
  };

  // 2. departments submit in a random order
  const submits = items.flatMap((it) => it.depts.map((d) => ({ it, d })));
  for (let i = submits.length - 1; i > 0; i--) { const j = r.int(0, i); [submits[i], submits[j]] = [submits[j], submits[i]]; }
  for (const { it, d } of submits) await submit(it, d);

  // 3. rounds: sign-offs (Legal's person may be late), a reject now and then, time passes, the sweeper runs,
  //    and a person decides some escalations
  const committedAt = new Map();
  const commitSeenAt = new Map();
  const decided = [];
  for (let round = 0; round < 6; round++) {
    for (const it of items) {
      const st = await status(it.id);
      if (st.state !== 'PENDING_SIGNOFF') continue;
      const sol = st.arbitration?.chosen?.id;
      for (const d of it.depts) {
        if (st.depts?.[d] === 'ACK') continue;
        const who = DEPTS[d];
        const v = (await status(it.id)).version;
        if (d === 'legal') {
          if (r.chance(0.7)) await act('draft-signoff-action', { proposalId: it.id, solutionId: sol, expectedVersion: v }, who);
          if (r.chance(0.55)) await ui('signOff', { proposalId: it.id, solutionId: sol, dept: d, decision: 'ack', expectedVersion: (await status(it.id)).version }, who);
        } else if (r.chance(0.07)) {
          await act('sign-off-action', { proposalId: it.id, solutionId: sol, dept: d, decision: 'reject', reason: 'needs more time', newConstraintsJson: JSON.stringify([{ type: 'release_window', kind: 'hard', earliest: Math.floor((now + r.int(6, 48) * H) / 60000), latest: Math.floor(it.due / 60000) }]), expectedVersion: v }, who);
        } else if (r.chance(0.9)) {
          await act('sign-off-action', { proposalId: it.id, solutionId: sol, dept: d, decision: 'ack', expectedVersion: v }, who);
        }
      }
    }
    for (const it of items) {
      const st = await status(it.id);
      if (st.state === 'COMMITTED' && !committedAt.has(it.id)) { committedAt.set(it.id, st.outcome?.plan?.release_at); commitSeenAt.set(it.id, now); }
    }
    if (round >= 2) {
      for (const it of items) {
        const st = await status(it.id);
        if (st.state !== 'ESCALATED' || !r.chance(0.6)) continue;
        const decision = r.pick(['reopen', 'reopen', 'approve', 'reject']);
        const res = await ui('resolveEscalation', { proposalId: it.id, decision, reason: `fuzz ${decision}` }, it.creator);
        decided.push({ it, decision, ok: !res.error, code: res.error?.code ?? res.code });
        if (decision === 'reopen' && !res.error) {
          for (const d of it.depts) if (r.chance(0.5)) await submit(it, d, { relax: true });
        }
        const after = await status(it.id);
        if (after.state === 'COMMITTED' && !committedAt.has(it.id)) { committedAt.set(it.id, after.outcome?.plan?.release_at); commitSeenAt.set(it.id, now); }
      }
    }
    now += r.int(2, 30) * H;
    await app.handleSweeper();
  }

  // 4. the rules the product promises
  const broken = [];
  const finals = [];
  for (const it of items) {
    const st = await status(it.id);
    const chosen = st.arbitration?.chosen;
    const plan = st.outcome?.plan;
    finals.push({ key: it.key, state: st.state, release: st.state === 'COMMITTED' ? plan?.release_at : chosen?.release_at, lead: plan?.lead_hours ?? chosen?.lead_hours, it });
    if (!st.state) broken.push(`${it.key}: no readable state`);
    const trail = await act('get-audit-action', { proposalId: it.id }, 'eng').then((x) => (x.error ? ui('getAuditTrail', { proposalId: it.id }, 'legal') : x));
    if (trail.chain && !trail.chain.valid) broken.push(`${it.key}: audit chain broken (${trail.chain.reason ?? trail.chain.brokenAt})`);
    if (st.state === 'COMMITTED') {
      const rel = plan?.release_at;
      if (committedAt.has(it.id) && committedAt.get(it.id) !== rel) broken.push(`${it.key}: a committed plan moved (${committedAt.get(it.id)} -> ${rel})`);
      if (!it.pastDue && rel * 60000 > Date.parse(`${dueOf[it.key]}T23:59:59Z`)) broken.push(`${it.key}: committed after its Jira due date`);
      // preparation after the release: marketing's hours fit before the Jira due date (Jira 23:59 of that day)
      if (it.prep && !it.pastDue && rel > Date.parse(`${dueOf[it.key]}T23:59:00Z`) / 60000 - it.prep * 60) broken.push(`${it.key}: release ${iso(rel * 60000).slice(5, 16)} leaves marketing less than its ${it.prep} h before ${dueOf[it.key]}`);
      // review hours as asked: a committed plan never reviews for less than the minimum Legal asked for
      if (plan?.review_hours != null && plan.review_hours < it.review) broken.push(`${it.key}: review ${plan.review_hours} h < Legal's minimum ${it.review} h`);
      // feasibility: the commit happened no later than the plan's start (release - lead)
      const ev = (trail.events ?? []).find((e) => /→COMMITTED/.test(String(e.result)));
      const at = ev ? Date.parse(ev.at) : commitSeenAt.get(it.id);
      if (at != null && plan?.lead_hours != null && at > (rel - plan.lead_hours * 60) * 60000 + 60000) broken.push(`${it.key}: committed at ${iso(at).slice(5, 16)} after its start ${iso((rel - plan.lead_hours * 60) * 60000).slice(5, 16)}`);
    }
    if (st.state === 'ESCALATED' && !st.outcome?.reason) broken.push(`${it.key}: escalated without a reason`);
  }
  // no stale sign-off requests on decided or escalated proposals
  const closed = new Set(finals.filter((f) => ['ESCALATED', 'REJECTED', 'COMMITTED'].includes(f.state)).map((f) => f.it.id));
  for (const [dept, who] of Object.entries(DEPTS)) {
    const lp = await act('list-pending-action', { dept }, who);
    for (const x of lp.items ?? []) if (closed.has(x.proposalId) && x.action === 'SIGN_OFF') broken.push(`${dept}: stale SIGN_OFF on ${x.issueKey ?? x.proposalId}`);
  }
  // a rejected escalation leaves a Jira comment
  for (const d of decided) if (d.decision === 'reject' && d.ok && !comments.some((c) => c.k === d.it.key && /rejected/.test(c.body))) broken.push(`${d.it.key}: escalation rejected without a Jira comment`);
  // capacity: committed plans never hold a capped department beyond its capacity
  const live = finals.filter((f) => f.state === 'COMMITTED' && f.release != null && f.lead != null);
  for (const [d, cap] of Object.entries(capacity)) {
    const wins = live.filter((f) => f.it.depts.includes(d)).map((f) => ({ key: f.key, from: f.release - f.lead * 60, to: f.release }));
    const ev = wins.flatMap((w) => [{ t: w.from, k: 1, w }, { t: w.to, k: -1, w }]).sort((x, y) => x.t - y.t || x.k - y.k);
    let open = [];
    for (const e of ev) {
      open = e.k === 1 ? [...open, e.w] : open.filter((x) => x !== e.w);
      if (open.length > cap) { broken.push(`${d} (capacity ${cap}) holds ${open.map((x) => `${x.key}[${iso(x.from * 60000).slice(5, 16)}..${iso(x.to * 60000).slice(5, 16)}]`).join(', ')} at once`); break; }
    }
  }
  if (process.env.FUZZ_TRACE && broken.length) {
    for (const f of finals) {
      const t = await act('get-audit-action', { proposalId: f.it.id }, 'eng').then((x) => (x.error ? ui('getAuditTrail', { proposalId: f.it.id }, 'legal') : x));
      say(`--- ${f.key} ${f.state} release=${f.release && iso(f.release * 60000).slice(5, 16)} due=${dueOf[f.key]} review>=${f.it.review}`);
      for (const e of t.events ?? []) if (!/^(get_|list_|who_)/.test(e.tool)) say(`   ${String(e.at).slice(5, 16)} ${e.actor} ${e.tool}: ${String(e.result).slice(0, 110)}`);
    }
  }
  const decisions = {};
  for (const d of decided) { const k = `${d.decision}:${d.ok ? 'ok' : d.code ?? 'refused'}`; decisions[k] = (decisions[k] ?? 0) + 1; }
  return { seed, n: items.length, capacity, states: finals.map((f) => f.state), decisions, broken: [...new Set(broken)] };
}

const seeds = Number(process.argv[2] ?? 200);
const first = Number(process.argv[3] ?? 1001);
const tally = {};
const decTally = {};
let bad = 0;
for (let s = first; s < first + seeds; s++) {
  const a = await runSeed(s);
  const b = await runSeed(s); // determinism: the same seed must give the same run
  if (JSON.stringify(a.states) !== JSON.stringify(b.states)) a.broken.push('same seed, different outcome (not deterministic)');
  for (const st of a.states) tally[st] = (tally[st] ?? 0) + 1;
  for (const [k, v] of Object.entries(a.decisions)) decTally[k] = (decTally[k] ?? 0) + v;
  if (a.broken.length) { bad += 1; say(`seed ${s} (n=${a.n}, capacity ${JSON.stringify(a.capacity)}): ${a.broken.join(' | ')}`); }
}
say(`\n${seeds} seeds, ${Object.values(tally).reduce((x, y) => x + y, 0)} releases: ${JSON.stringify(tally)}`);
say(`escalation decisions: ${JSON.stringify(decTally)}`);
// Rules that nothing was held against prove nothing (2026-12-16: a nine-digit seed made issue keys the app refuses, and the run passed with no release).
const empty = Object.keys(tally).length === 0;
say(empty ? 'ERROR no release was opened: nothing was tested' : bad ? `ERROR ${bad} seed(s) broke a rule` : 'all rules held');
process.exitCode = bad || empty ? 1 : 0;
