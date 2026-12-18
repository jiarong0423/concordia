/**
 * Random runs of the course team's five sign-off steps (local only, in memory; no Jira, no Forge, no network). The other two
 * fuzz scripts play the seven general departments, whose approvals have no order and no one-person-one-role rule.
 *
 * walk:  each seed gives six people random roles and one request, then plays about 70 random presses: assign and remove
 *        roles, name the PM deputy, note and remove leave, let days pass, new deliverable, approve and send back (by anyone,
 *        for any role, also over MCP), ready for review, withdraw, record a result.
 * flood: each seed takes a request to a step and lets 60 calls arrive at once, with a random pause before every storage call,
 *        so reads and writes of different calls fall between each other in a different order for every seed.
 *
 * After each press the stored sign-offs are checked against rules kept HERE, from the presses that succeeded: the checks do
 * not call the app's own permission code.
 *
 *   node --no-warnings scripts/fuzz-course.mjs [walk|flood] [seeds=50] [firstSeed=1] [memory|sql]
 *
 * Exit code 1 when a rule is broken (the seed is printed and replays the same run) or when nothing was really tested.
 */
import { buildPreview } from './preview-server.mjs';

for (const level of ['log', 'info', 'warn']) console[level] = () => {}; // the app's own logs are not the point here
const internal = [];
console.error = (...a) => internal.push(a.map(String).join(' ').slice(0, 300));
const say = (s) => process.stdout.write(`${s}\n`);

/** Small deterministic PRNG (mulberry32), the one the other fuzz scripts use. */
function rng(seed) {
  let a = seed >>> 0;
  const next = () => { a |= 0; a = (a + 0x6d2b79f5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
  return { next, int: (lo, hi) => lo + Math.floor(next() * (hi - lo + 1)), pick: (xs) => xs[Math.floor(next() * xs.length)], chance: (p) => next() < p };
}

const CHAIN = ['peer_fa', 'pm_review', 'pm_final', 'director', 'manager_two'];
const PM = ['pm_review', 'pm_final'];
const party = (dept) => (PM.includes(dept) ? 'pm' : dept);
const PEOPLE = ['boss_acct', 'pat_acct', 'alex_acct', 'sam_acct', 'kim_acct', 'lee_acct'];
const OUTSIDER = 'nobody_acct';
const DAY = 86_400_000;
const day = (ms) => new Date(ms).toISOString().slice(0, 10);

function world(seed, storage) {
  let now = Date.parse('2026-12-17T02:00:00Z');
  const pv = buildPreview({ seed: false, courseTeam: true, likeSite: storage === 'sql', clock: () => now });
  for (const k of Object.keys(pv.users)) delete pv.users[k];
  for (const id of [...PEOPLE, OUTSIDER]) pv.users[id] = { groups: [], siteAdmin: id === 'boss_acct', label: id.split('_')[0] };
  const w = {
    r: rng(seed), repo: pv.repo, broken: [], tally: {}, holders: Object.fromEntries(CHAIN.map((d) => [d, new Set()])), deputy: null, leave: null, acks: new Map(), sample: false, opener: null, id: null,
    now: () => now, pass: (ms) => { now += ms; },
    ui: async (name, payload, who) => { const x = await pv.ui(name, payload, who); w.seen(name, x); return x; },
    mcp: async (key, payload, who) => { const x = await pv.app.handleAction({ action: key, inputs: payload, context: { accountId: who } }); w.seen(key, x); return x; },
    seen(name, x) {
      const code = x?.error?.code ?? 'ok';
      w.tally[`${name}:${code}`] = (w.tally[`${name}:${code}`] ?? 0) + 1;
      if (code === 'E_INTERNAL') w.broken.push(`${name} ended in an internal error: ${x.error.message}`);
    },
    /** What is really stored, read from the storage and not through the service. */
    async stored() {
      const p = await pv.repo.getProposal(w.id);
      const arb = await pv.repo.getLatestArbitration(w.id);
      const signed = (arb ? await pv.repo.listSignoffs(arb.id) : []).filter((s) => s.decision === 'ack' && s.status === 'final');
      const filed = Object.fromEntries((await pv.repo.listConstraints(w.id)).map((c) => [c.dept, typeof c.constraints === 'string' ? c.constraints : JSON.stringify(c.constraints)]));
      return { p, arb, signed, filed, sol: arb?.result?.chosen?.id };
    },
  };
  return w;
}

/** Why `who` may NOT approve `dept` now, by the rules the product promises; null when they may. */
function refusal(w, who, dept, before) {
  const covers = PM.includes(dept) && who === w.deputy && w.leave && w.leave.from <= day(w.now()) && day(w.now()) <= w.leave.to;
  if (!w.holders[dept].has(who) && !covers) return 'does not hold the role and does not cover it today';
  const next = CHAIN.find((d) => !before.signed.some((s) => s.dept === d));
  if (dept !== next) return `it is ${next}'s turn`;
  if (w.sample && who === w.opener) return null;
  if (dept === 'peer_fa' && who === w.opener) return 'opened the request and may not cross-review it';
  const other = before.signed.find((s) => s.accountId === who && party(s.dept) !== party(dept));
  return other ? `already approved as ${other.dept}` : null;
}

async function check(w, what, before) {
  const s = await w.stored();
  const kept = s.arb?.id === before.arb?.id;
  for (const x of s.signed) if (!w.acks.has(`${s.arb.id}/${x.dept}/${x.accountId}`)) w.broken.push(`${what}: an approval for ${x.dept} by ${x.accountId} is stored that no checked press gave`);
  const at = s.signed.map((x) => CHAIN.indexOf(x.dept)).sort();
  if (at.some((n, i) => n !== i) || new Set(at).size !== at.length) w.broken.push(`${what}: stored approvals are out of order or doubled: ${s.signed.map((x) => x.dept)}`);
  if (s.p.state === 'COMMITTED' && s.signed.length !== CHAIN.length) w.broken.push(`${what}: decided with ${s.signed.length} of 5 approvals`);
  if (before.p.state === 'COMMITTED' && (s.p.state !== 'COMMITTED' || !kept)) w.broken.push(`${what}: a decided request changed to ${s.p.state}`);
  return s;
}

async function open(w) {
  const { r } = w;
  const held = () => PEOPLE.filter((x) => CHAIN.some((d) => w.holders[d].has(x)));
  w.sample = r.chance(0.35);
  if (w.sample) {
    w.opener = 'boss_acct';
    await w.ui('assignMeAll', {}, 'boss_acct');
    for (const d of CHAIN) w.holders[d].add('boss_acct');
  }
  for (const d of CHAIN) for (const who of w.sample ? (r.chance(0.5) ? [r.pick(PEOPLE)] : []) : [r.pick(PEOPLE), ...(r.chance(0.3) ? [r.pick(PEOPLE)] : [])]) {
    if (w.holders[d].has(who)) continue;
    const x = await w.ui('addMember', { accountId: who, dept: d }, 'boss_acct');
    if (!x.error) w.holders[d].add(who);
  }
  const pool = held();
  w.opener ??= r.pick(pool);
  const c = await w.ui('createProposal', { title: w.sample ? 'Sample: Weekly Market Video #1' : 'Weekly Market Video #2', summary: 'One course video.', requiredDepts: CHAIN.join(',') }, w.opener);
  if (c.error) throw new Error(`not opened: ${c.error.code} ${c.error.message}`);
  w.id = c.proposalId;
  if (w.sample) { const x = await w.ui('seedSampleSuggestions', { proposalId: w.id }, w.opener); if (x.error) throw new Error(`not a sample: ${x.error.message}`); }
  for (const [fn, extra, dept] of [['submitRequiredChecks', { checks: 'content_review' }, 'peer_fa'], ['submitReleaseWindow', { urgency: 'normal' }, 'pm_review'], ['submitRequiredChecks', { checks: 'final_cut_review,subtitle_proofread' }, 'pm_final'], ['submitReviewRequirement', { minReviewHours: r.int(1, 6), preferredReviewHours: 8 }, 'director'], ['submitReviewRequirement', { minReviewHours: 2, preferredReviewHours: 4 }, 'manager_two']]) {
    const { p } = await w.stored();
    const x = await w.ui(fn, { proposalId: w.id, expectedVersion: p.version, dept, ...extra }, [...w.holders[dept]][0]);
    if (x.error) throw new Error(`${dept} not sent: ${x.error.code} ${x.error.message}`);
  }
  // Every approval needs a file to review (the administrator's own marked sample is the one exception): the opener names one first.
  if (!w.sample) {
    const { p } = await w.stored();
    const x = await w.ui('setDeliverableVersion', { proposalId: w.id, expectedVersion: p.version, label: 'cut-v0' }, w.opener);
    if (x.error) throw new Error(`file not named: ${x.error.code} ${x.error.message}`);
  }
}

/** One approval press, held against the rules above in both directions: a wrong one refused, a right one accepted. */
async function approve(w, who, dept, before, over = 'ui') {
  const payload = { proposalId: w.id, solutionId: before.sol, dept, decision: 'ack', expectedVersion: before.p.version };
  const waiting = before.p.state === 'PENDING_SIGNOFF' && !w.rework;
  const why = waiting ? refusal(w, who, dept, before) : 'nothing is waiting for approval';
  const x = over === 'ui' ? await w.ui('signOff', payload, who) : await w.mcp('sign-off-action', payload, who);
  const after = await w.stored();
  const stored = after.signed.some((s) => s.dept === dept && s.accountId === who) && !before.signed.some((s) => s.dept === dept);
  if (stored && over !== 'ui') w.broken.push(`an approval for ${dept} by ${who} was stored over MCP`);
  if (stored && why) w.broken.push(`${who} approved ${dept} although this person ${why}`);
  // The app is stricter than these rules about people tied together by a leave cover (signed as, or for, the PM's holder).
  const tied = w.covered && /one person signs one role's steps/.test(x.error?.message ?? '');
  if (tied && !why) w.tied = (w.tied ?? 0) + 1;
  // The time to sign ran out and this press is the one that found out: a person decides from here.
  const late = after.p.state === 'ESCALATED' && w.now() > before.p.signoffDueAt;
  if (!stored && !why && !tied && !late && over === 'ui') w.broken.push(`${who} may approve ${dept} but was refused: ${x.error?.code} ${x.error?.message}`);
  if (stored) { w.acks.set(`${after.arb.id}/${dept}/${who}`, true); w.good = (w.good ?? 0) + 1; } else w.refused = (w.refused ?? 0) + 1;
  return x;
}

async function walk(seed, storage) {
  const w = world(seed, storage);
  const { r } = w;
  await open(w);
  const any = () => (r.chance(0.08) ? OUTSIDER : r.pick(PEOPLE));
  for (let i = 0; i < 70; i++) {
    w.pass(60_000);
    const before = await w.stored();
    const next = CHAIN.find((d) => !before.signed.some((s) => s.dept === d)) ?? 'manager_two';
    const act = r.next();
    let what = '';
    if (act < 0.42) {
      const dept = r.chance(0.7) ? next : r.pick(CHAIN);
      const who = PM.includes(dept) && w.deputy && r.chance(0.35) ? w.deputy : r.chance(0.6) && w.holders[dept].size ? r.pick([...w.holders[dept]]) : any();
      const over = r.chance(0.15) ? 'mcp' : 'ui';
      what = `${who} approves ${dept} (${over})`;
      await approve(w, who, dept, before, over);
    } else if (act < 0.5) {
      const dept = r.chance(0.8) ? next : r.pick(CHAIN); const who = r.chance(0.8) && w.holders[dept].size ? r.pick([...w.holders[dept]]) : any();
      what = `${who} sends back as ${dept}`;
      const x = await w.ui('signOff', { proposalId: w.id, solutionId: before.sol, dept, decision: 'reject', reason: 'Please fix the subtitles.', newConstraintsJson: before.filed[dept], expectedVersion: before.p.version }, who);
      if (!x.error) { w.rework = true; w.sentBack = (w.sentBack ?? 0) + 1; if ((await w.stored()).signed.length) w.broken.push(`${what}: approvals were kept`); }
    } else if (act < 0.6) {
      const who = any(); what = `${who} says ready for review`;
      const x = await w.ui('readyForReview', { proposalId: w.id }, who);
      if (!x.error) w.rework = false;
    } else if (act < 0.66) {
      const who = any(); what = `${who} sets a new deliverable`;
      const x = await w.ui('setDeliverableVersion', { proposalId: w.id, expectedVersion: before.p.version, label: `cut-v${i}` }, who);
      if (!x.error) { w.rework = false; if ((await w.stored()).signed.length) w.broken.push(`${what}: approvals of the old version were kept`); }
    } else if (act < 0.74) {
      const who = any(); const from = day(w.now() + r.int(-1, 1) * DAY); const to = day(Date.parse(from) + r.int(0, 2) * DAY);
      const allowed = who === 'boss_acct' || PM.some((d) => w.holders[d].has(who)); what = `${who} notes leave ${from}..${to}`;
      const x = await w.ui('setRoleDuty', { role: 'pm_review', from, to }, who);
      if (!x.error) { if (!allowed) w.broken.push(`${what} without a PM role`); w.leave = { from, to }; }
    } else if (act < 0.78) {
      const who = any(); what = `${who} removes leave`;
      const x = await w.ui('setRoleDuty', { role: 'pm_review', clear: true }, who);
      if (!x.error) { if (who !== 'boss_acct' && !PM.some((d) => w.holders[d].has(who))) w.broken.push(`${what} without a PM role`); w.leave = null; }
    } else if (act < 0.83) {
      const who = r.chance(0.7) ? 'boss_acct' : any(); const id = r.pick(PEOPLE); what = `${who} names ${id} deputy`;
      const x = await w.ui('setPmDeputy', { accountId: id }, who);
      if (!x.error) { if (who !== 'boss_acct') w.broken.push(`${what} without being an administrator`); w.deputy = id; w.covered = true; }
    } else if (act < 0.89) {
      const who = r.chance(0.8) ? 'boss_acct' : any(); const d = r.pick(CHAIN); const id = r.pick(PEOPLE); what = `${who} gives ${id} ${d}`;
      const x = await w.ui('addMember', { accountId: id, dept: d }, who);
      if (!x.error) { if (who !== 'boss_acct') w.broken.push(`${what} without being an administrator`); w.holders[d].add(id); }
    } else if (act < 0.93) {
      const who = r.chance(0.8) ? 'boss_acct' : any(); const d = r.pick(CHAIN); if (w.holders[d].size < 2) continue;
      const id = r.pick([...w.holders[d]]); what = `${who} takes ${d} from ${id}`;
      const x = await w.ui('removeMember', { accountId: id, dept: d }, who);
      if (!x.error) { if (who !== 'boss_acct' && who !== id) w.broken.push(`${what} without being an administrator`); w.holders[d].delete(id); }
    } else if (act < 0.97) { what = 'a day passes'; w.pass(DAY / 2); } else if (act < 0.985) {
      const who = any(); what = `${who} records a result`;
      const x = await w.ui('recordResult', { proposalId: w.id, result: 'as_planned' }, who);
      if (!x.error && before.p.state !== 'COMMITTED') w.broken.push(`${what} of a request that is not decided`);
    } else { what = 'the sweep'; await w.ui('getBoard', {}, any()); }
    const s = await check(w, `${i} ${what}`, before);
    if (process.env.FUZZ_TRACE) say(`   ${i} ${what} -> ${s.p.state} ${s.signed.map((x) => x.dept)}`);
    if (w.broken.length) break;
  }
  return finish(w, seed);
}

async function finish(w, seed) {
  const rep = await w.ui('getAuditReport', { proposalId: w.id }, 'boss_acct');
  if (!rep.error && rep.chain?.valid !== true) w.broken.push('the record does not check out');
  const s = await w.stored();
  return { seed, state: s.p.state, broken: w.broken, tally: w.tally, good: w.good ?? 0, refused: w.refused ?? 0, sentBack: w.sentBack ?? 0, shape: `${s.p.state}/${s.p.version}/${s.signed.map((x) => `${x.dept}:${x.accountId}`)}/${rep.entries?.length}` };
}

async function flood(seed, storage) {
  const w = world(seed, storage);
  const { r } = w;
  await open(w);
  // Everyone may press for every step, so only the order and the storage decide who wins.
  for (const d of CHAIN) for (const who of PEOPLE) if (!w.holders[d].has(who)) { const x = await w.ui('addMember', { accountId: who, dept: d }, 'boss_acct'); if (!x.error) w.holders[d].add(who); }
  const methods = Object.getOwnPropertyNames(Object.getPrototypeOf(w.repo)).filter((k) => k !== 'constructor' && typeof w.repo[k] === 'function' && w.repo[k].constructor.name === 'AsyncFunction');
  const plain = new Map(methods.map((k) => [k, w.repo[k].bind(w.repo)]));
  let storm = false;
  for (const k of methods) w.repo[k] = async (...a) => { for (let n = storm ? r.int(0, 6) : 0; n > 0; n--) await new Promise((res) => { setImmediate(res); }); return plain.get(k)(...a); };
  const all = async (calls) => { storm = true; const out = await Promise.all(calls.map((f) => f().catch((e) => { w.broken.push(`a call threw: ${e.message}`); return { error: { code: 'THREW' } }; }))); storm = false; return out; };
  for (let round = 0; round < 24; round++) {
    w.pass(60_000);
    const before = await w.stored();
    if (before.p.state === 'COMMITTED') break;
    const next = CHAIN.find((d) => !before.signed.some((s) => s.dept === d));
    const mix = round < 12 && r.chance(0.35);
    const press = (dept, decision, who, over) => () => { const pay = { proposalId: w.id, solutionId: before.sol, dept, decision, ...(decision === 'reject' ? { reason: 'Please fix the subtitles.', newConstraintsJson: before.filed[dept] } : {}), expectedVersion: before.p.version }; return over ? w.mcp('sign-off-action', pay, who) : w.ui('signOff', pay, who); };
    const calls = Array.from({ length: 60 }, () => {
      const who = r.pick([...PEOPLE, OUTSIDER]); const roll = r.next();
      if (mix && roll < 0.12) return press(next, 'reject', who);
      if (mix && roll < 0.2) return () => w.ui('setDeliverableVersion', { proposalId: w.id, expectedVersion: before.p.version, label: `cut-v${r.int(1, 9)}` }, who);
      if (roll < 0.3) return press(r.pick(CHAIN), 'ack', who);
      if (roll < 0.4) return press(next, 'ack', who, true);
      if (roll < 0.45) return () => w.ui('getBoard', {}, who);
      return press(next, 'ack', who);
    });
    await all(calls);
    const s = await w.stored();
    const fresh = s.signed.filter((x) => !before.signed.some((b) => b.dept === x.dept && b.accountId === x.accountId && s.arb.id === before.arb.id));
    // One plan version allows one approval: 60 presses at once may add one, never two, and never a person who may not.
    if (fresh.length > 1) w.broken.push(`round ${round}: ${fresh.length} approvals were added at once (${fresh.map((x) => `${x.dept}:${x.accountId}`)})`);
    for (const x of fresh) { const why = refusal(w, x.accountId, x.dept, before); if (why) w.broken.push(`round ${round}: ${x.accountId} approved ${x.dept} although this person ${why}`); w.acks.set(`${s.arb.id}/${x.dept}/${x.accountId}`, true); w.good = (w.good ?? 0) + 1; }
    w.refused = (w.refused ?? 0) + 60 - fresh.length;
    const free = PEOPLE.some((who) => !refusal(w, who, next, before));
    const changed = s.p.version !== before.p.version;
    if (!mix && free && before.p.state === 'PENDING_SIGNOFF' && fresh.length !== 1) w.broken.push(`round ${round}: ${next} was open, 60 presses came, and no approval was stored`);
    if (!changed && fresh.length) w.broken.push(`round ${round}: an approval was stored without a new version`);
    await check(w, `round ${round}`, before);
    const ready = await w.ui('readyForReview', { proposalId: w.id }, 'boss_acct');
    if (!ready.error) w.sentBack = (w.sentBack ?? 0) + 1; // it was sent back during the round
    if (w.broken.length) break;
  }
  const s = await w.stored();
  const trail = await plain.get('listAudit')(w.id);
  const decided = trail.filter((e) => /-> ?COMMITTED|→ ?COMMITTED/.test(String(e.result))).length;
  if (s.p.state === 'COMMITTED' && decided !== 1) w.broken.push(`the record says ${decided} times that the request was decided`);
  return finish(w, seed);
}

const [mode = 'walk', count = '50', first = '1', storage = 'memory'] = process.argv.slice(2);
const run = { walk, flood }[mode];
if (!run || !['memory', 'sql'].includes(storage)) { say('ERROR usage: fuzz-course.mjs [walk|flood] [seeds] [firstSeed] [memory|sql]'); process.exit(2); }
const states = {}; const codes = {}; let bad = 0; let good = 0; let refused = 0; let back = 0;
for (let s = Number(first); s < Number(first) + Number(count); s++) {
  internal.length = 0;
  const a = await run(s, storage);
  if (s % 10 === 0 && mode === 'walk') { const b = await run(s, storage); if (a.shape !== b.shape) a.broken.push(`same seed, different run: ${a.shape} and ${b.shape}`); }
  if (internal.some((x) => /E_INTERNAL|TypeError|ReferenceError/.test(x))) a.broken.push(`the app logged: ${internal.find((x) => /E_INTERNAL|TypeError|ReferenceError/.test(x))}`);
  states[a.state] = (states[a.state] ?? 0) + 1; good += a.good; refused += a.refused; back += a.sentBack;
  for (const [k, v] of Object.entries(a.tally)) codes[k] = (codes[k] ?? 0) + v;
  if (a.broken.length) { bad += 1; say(`seed ${s} (${storage}): ${a.broken.join(' | ')}`); }
}
say(`${mode} ${storage}: seeds ${first}..${Number(first) + Number(count) - 1} · final ${JSON.stringify(states)} · approvals stored ${good} · ${mode === 'walk' ? 'approval presses refused' : 'calls that stored no approval'} ${refused} · sent back ${back}`);
if (process.env.FUZZ_CODES) for (const [k, v] of Object.entries(codes).sort()) say(`   ${k} ${v}`);
const empty = !states.COMMITTED || !good || !refused || (!back && Number(count) >= 10);
say(bad ? `ERROR ${bad} seed(s) broke a rule` : empty ? 'ERROR no request reached its decision, nothing was refused or nothing was sent back: nothing was really tested' : 'all rules held');
process.exitCode = bad || empty ? 1 : 0;
