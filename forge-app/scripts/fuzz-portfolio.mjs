/**
 * Random portfolio training run (local only, in memory; no Jira, no Forge, no network, no Forge SQL quota).
 * Each seed builds a random set of releases that share departments, plays the departments in a random order (submit,
 * sign off, Legal draft + the person's confirmation, a reject with a revised condition, time passing, the sweeper), and
 * then checks the rules the product promises. The same seed always gives the same run.
 *
 *   node scripts/fuzz-portfolio.mjs [seeds=200] [firstSeed=1]
 *
 * Exit code 1 when any rule is broken; each broken rule is printed with its seed so it can be replayed.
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

async function runSeed(seed) {
  const r = rng(seed);
  const START = Date.parse('2026-11-04T05:00:00Z');
  let now = START;
  const capacity = {};
  for (const d of Object.keys(DEPTS)) if (r.chance(0.7)) capacity[d] = r.int(1, 2);
  const dueOf = {};
  const context = { forIssue: async (k) => ({ source: 'jira', nodes: [], edges: [], suggestedDepts: [], deadlineHint: dueOf[k] ? { date: dueOf[k], from: 'due date' } : null }) };
  const app = createApp({
    repo: new MemoryRepo(), arbiter: new JsArbiter(), context, clock: () => now,
    directory: createGroupDirectory({ lookupGroups: async (id) => GROUPS[id] ?? [], lookupMembers: async (g) => Object.entries(GROUPS).filter(([, gs]) => gs.includes(g)).map(([id]) => id) }),
    jira: { comment: async () => {}, notify: async () => {}, onCommitted: async () => {}, onEscalated: async () => {} },
    config: { collectMinutes: 48 * 60, signoffMinutes: 24 * 60, departmentCapacity: capacity },
  });
  const act = (k, i, w) => app.handleAction({ action: k, inputs: i, context: { accountId: w } });
  const ui = (call, payload, as) => app.handleUiResolver({ call: { functionKey: call, payload }, context: { accountId: as } });
  const iso = (ms) => new Date(ms).toISOString();

  // 1. a random portfolio
  const n = r.int(2, 9);
  const items = [];
  for (let i = 0; i < n; i++) {
    const key = `RND${seed}-${i + 1}`;
    const due = START + r.int(2, 40) * 24 * 3600_000;
    dueOf[key] = iso(due).slice(0, 10);
    const depts = Object.keys(DEPTS).filter((d) => d === 'engineering' || d === 'legal' || r.chance(0.5));
    const c = await act('create-proposal-action', { issueKey: key, title: `Release ${i + 1}`, requiredDepts: depts.join(',') }, 'eng');
    if (!c.proposalId) { const c2 = await act('create-proposal-action', { issueKey: key, title: `Release ${i + 1}`, requiredDepts: depts.join(',') }, DEPTS[depts.find((d) => d !== 'engineering')]); if (!c2.proposalId) continue; items.push({ id: c2.proposalId, key, due, depts }); continue; }
    items.push({ id: c.proposalId, key, due, depts });
  }

  // 2. departments act in a random order
  const status = (id) => act('get-status-action', { proposalId: id }, 'eng').then((x) => (x.error ? ui('getStatus', { proposalId: id }, 'legal') : x));
  const ver = async (it, who) => (await act('get-status-action', { proposalId: it.id }, who)).version;
  const submits = items.flatMap((it) => it.depts.map((d) => ({ it, d })));
  for (let i = submits.length - 1; i > 0; i--) { const j = r.int(0, i); [submits[i], submits[j]] = [submits[j], submits[i]]; }
  for (const { it, d } of submits) {
    const who = DEPTS[d];
    const v = await ver(it, who);
    if (v == null) continue;
    if (d === 'engineering' || d === 'support') await act('submit-release-window-action', { proposalId: it.id, expectedVersion: v, urgency: r.pick(['hotfix', 'normal', 'low']), earliestIso: iso(now + 3600_000), latestIso: iso(it.due) }, who);
    else if (d === 'marketing') await act('submit-release-window-action', { proposalId: it.id, expectedVersion: v, urgency: 'normal', earliestIso: iso(now + 3600_000), latestIso: iso(Math.max(now + 72 * 3600_000, it.due - r.int(0, 72) * 3600_000)) }, who);
    else if (d === 'security') await act('submit-required-checks-action', { proposalId: it.id, expectedVersion: v, checks: r.pick(['key_rotation', 'key_rotation,gdpr_impact_review', 'pen_test']) }, who);
    else if (d === 'legal') { const min = r.pick([4, 24, 72]); await act('submit-review-requirement-action', { proposalId: it.id, expectedVersion: v, minReviewHours: min, preferredReviewHours: min, gdprImpact: r.chance(0.3), dpia: false }, who); }
  }

  // 3. sign-offs (Legal: an agent drafts, the person confirms in the panel), sometimes a reject, time passes
  const committedAt = new Map();
  for (let round = 0; round < 4; round++) {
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
          if (r.chance(0.8)) await ui('signOff', { proposalId: it.id, solutionId: sol, dept: d, decision: 'ack', expectedVersion: (await status(it.id)).version }, who);
        } else if (r.chance(0.08)) {
          await act('sign-off-action', { proposalId: it.id, solutionId: sol, dept: d, decision: 'reject', reason: 'needs another day', newConstraintsJson: JSON.stringify([{ type: 'release_window', kind: 'hard', earliest: Math.floor((now + 24 * 3600_000) / 60000), latest: Math.floor(it.due / 60000) }]), expectedVersion: v }, who);
        } else if (r.chance(0.9)) {
          await act('sign-off-action', { proposalId: it.id, solutionId: sol, dept: d, decision: 'ack', expectedVersion: v }, who);
        }
      }
    }
    for (const it of items) { const st = await status(it.id); if (st.state === 'COMMITTED' && !committedAt.has(it.id)) committedAt.set(it.id, st.outcome?.plan?.release_at ?? st.arbitration?.chosen?.release_at); }
    now += r.int(2, 30) * 3600_000;
    await app.handleSweeper();
  }

  // 4. the rules the product promises
  const broken = [];
  const finals = [];
  for (const it of items) {
    const st = await status(it.id);
    finals.push({ key: it.key, state: st.state, release: st.state === 'COMMITTED' ? st.outcome?.plan?.release_at : st.arbitration?.chosen?.release_at, lead: st.arbitration?.chosen?.lead_hours, it });
    if (!st.state) broken.push(`${it.key}: no readable state`);
    if (st.state === 'COMMITTED') {
      const rel = st.outcome?.plan?.release_at;
      if (committedAt.has(it.id) && committedAt.get(it.id) !== rel) broken.push(`${it.key}: a committed plan moved (${committedAt.get(it.id)} -> ${rel})`);
      if (rel * 60000 > Date.parse(`${dueOf[it.key]}T23:59:59Z`)) broken.push(`${it.key}: committed after its Jira due date`);
    }
    if (st.state === 'ESCALATED' && !st.outcome?.reason) broken.push(`${it.key}: escalated without a reason`);
    const trail = await act('get-audit-action', { proposalId: it.id }, 'eng').then((x) => (x.error ? ui('getAuditTrail', { proposalId: it.id }, 'legal') : x));
    if (trail.chain && !trail.chain.valid) broken.push(`${it.key}: audit chain broken (${trail.chain.reason ?? trail.chain.brokenAt})`);
  }
  // capacity: committed plans (and plans waiting for sign-off) never hold a capped department beyond its capacity
  const live = finals.filter((f) => f.state === 'COMMITTED' && f.release != null && f.lead != null);
  for (const [d, cap] of Object.entries(capacity)) {
    const wins = live.filter((f) => f.it.depts.includes(d)).map((f) => ({ key: f.key, from: f.release - f.lead * 60, to: f.release }));
    // the most windows open at one moment (a window ends before the next one that starts at the same minute)
    const ev = wins.flatMap((w) => [{ t: w.from, k: 1, w }, { t: w.to, k: -1, w }]).sort((x, y) => x.t - y.t || x.k - y.k);
    let open = [];
    for (const e of ev) {
      open = e.k === 1 ? [...open, e.w] : open.filter((x) => x !== e.w);
      if (open.length > cap) { broken.push(`${d} (capacity ${cap}) holds ${open.map((x) => `${x.key}[${new Date(x.from * 60000).toISOString().slice(5, 16)}..${new Date(x.to * 60000).toISOString().slice(5, 16)}]`).join(', ')} at once`); break; }
    }
  }
  if (process.env.FUZZ_TRACE && broken.length) {
    for (const f of finals) {
      const t = await act('get-audit-action', { proposalId: f.it.id }, 'eng').then((x) => (x.error ? ui('getAuditTrail', { proposalId: f.it.id }, 'legal') : x));
      say(`--- ${f.key} ${f.state} release=${f.release && new Date(f.release * 60000).toISOString().slice(5, 16)} due=${dueOf[f.key]}`);
      for (const e of t.events ?? []) if (!/^(get_|list_|who_)/.test(e.tool)) say(`   ${String(e.at).slice(5, 16)} ${e.actor} ${e.tool}: ${String(e.result).slice(0, 110)}`);
    }
  }
  return { seed, n: items.length, capacity, states: finals.map((f) => f.state), broken: [...new Set(broken)] };
}

const seeds = Number(process.argv[2] ?? 200);
const first = Number(process.argv[3] ?? 1);
const tally = {};
let bad = 0;
for (let s = first; s < first + seeds; s++) {
  const a = await runSeed(s);
  const b = await runSeed(s); // determinism: the same seed must give the same run
  if (JSON.stringify(a.states) !== JSON.stringify(b.states)) a.broken.push('same seed, different outcome (not deterministic)');
  for (const st of a.states) tally[st] = (tally[st] ?? 0) + 1;
  if (a.broken.length) { bad += 1; say(`seed ${s} (n=${a.n}, capacity ${JSON.stringify(a.capacity)}): ${a.broken.join(' | ')}`); }
}
say(`\n${seeds} seeds, ${Object.values(tally).reduce((x, y) => x + y, 0)} releases: ${JSON.stringify(tally)}`);
// Rules that nothing was held against prove nothing (2026-12-16: a nine-digit seed made issue keys the app refuses, and the run passed with no release).
const empty = Object.keys(tally).length === 0;
say(empty ? 'ERROR no release was opened: nothing was tested' : bad ? `ERROR ${bad} seed(s) broke a rule` : 'all rules held');
process.exitCode = bad || empty ? 1 : 0;
