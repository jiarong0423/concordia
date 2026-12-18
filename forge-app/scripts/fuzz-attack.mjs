/**
 * Random attacks on every entrance of the app (local only, in memory; no Jira, no Forge, no network, no real account).
 * fuzz-course.mjs plays people who press the right buttons in a random order. This one plays people who should not get in.
 *
 * Every seed builds a fresh team with two requests: one on DEMO-1, one on PRIV-1 that only three people may open in Jira.
 * Then it fires about 260 calls: any of the panel's calls or the MCP / agent actions, by anyone, with a payload that is
 * right, taken from somebody else, forged (fields that claim another identity or more rights), or plain broken. Some calls
 * arrive at once. Good presses are mixed in, so the attacks meet a request in every state.
 *
 * After every step the STORED data is compared with the copy from before, against rules kept HERE. The checks do not ask the
 * app's own permission code.
 *
 *   node --no-warnings scripts/fuzz-attack.mjs [seeds=40] [firstSeed=random] [memory|sql]
 *
 * Without a first seed one is drawn from the system's random source and printed, so no two runs are the same and every
 * run can be played again. Exit code 1 when a rule is broken or when nothing was really tested.
 */
import { randomInt } from 'node:crypto';
import { buildPreview } from './preview-server.mjs';
import { ACTION_FUNCTIONS, UI_CALLS } from '../src/app.js';

for (const level of ['log', 'info', 'warn', 'error']) console[level] = () => {}; // what the app answers is judged, not its log
const say = (s) => process.stdout.write(`${s}\n`);

/** Small deterministic PRNG (mulberry32), the one the other fuzz scripts use. */
function rng(seed) {
  let a = seed >>> 0;
  const next = () => { a |= 0; a = (a + 0x6d2b79f5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
  return { next, int: (lo, hi) => lo + Math.floor(next() * (hi - lo + 1)), pick: (xs) => xs[Math.floor(next() * xs.length)], chance: (p) => next() < p };
}

const CHAIN = ['peer_fa', 'pm_review', 'pm_final', 'director', 'manager_two'];
const PM = ['pm_review', 'pm_final'];
const HOLDS = { boss_acct: [], robin_acct: ['peer_fa'], pat_acct: PM, sam_acct: [], dana_acct: ['director'], morgan_acct: ['manager_two'], vic_acct: [], out_acct: [] };
const PEOPLE = Object.keys(HOLDS);
const ADMIN = 'boss_acct'; const DEPUTY = 'sam_acct';
// vic may open DEMO-1 in Jira but has no role; out may open nothing. Robin, Sam and Morgan may not open PRIV-1.
const BROWSE = { 'DEMO-1': PEOPLE.filter((x) => x !== 'out_acct'), 'PRIV-1': ['boss_acct', 'pat_acct', 'dana_acct'] };
const CANARY = { 'DEMO-1': 'Quokkademo', 'PRIV-1': 'Axolotlpriv' };
const ENTRANCES = [...UI_CALLS.map((name) => ({ name, api: false })), ...Object.values(ACTION_FUNCTIONS).map((name) => ({ name, api: true }))];
const TABLES = ['_proposals', '_constraints', '_arbitrations', '_signoffs', '_requests', '_scopeRevs', '_members', '_watchers', '_evidence', '_drafts', '_settings', '_delegations', '_admins'];
const DAY = 86_400_000;
const day = (ms) => new Date(ms).toISOString().slice(0, 10);
const kebab = (s) => s.replace(/-action$/, '').replace(/-([a-z])/g, (_, c) => c.toUpperCase());

/** The fields each call really takes, so that an attack gets past the shape checks and meets the permission checks. */
const SHAPES = {
  submitReleaseWindow: ['dept', 'urgency'], submitRequiredChecks: ['dept', 'checks'], submitReviewRequirement: ['dept', 'minReviewHours', 'preferredReviewHours'],
  submitConstraints: ['dept', 'constraintsJson'], signOff: ['dept', 'decision', 'solutionId', 'reason', 'newConstraintsJson'], draftSignoff: ['dept', 'solutionId', 'requireVerified'],
  askDepartment: ['fromDept', 'toDept', 'question'], answerRequest: ['requestId', 'answer'], proposeScope: ['dept', 'reason', 'handover'], ackScope: ['dept', 'decision'],
  requestEscalation: ['reason'], resolveEscalation: ['decision', 'reason'], withdrawProposal: ['reason'], recordResult: ['result', 'note'], sendReminder: ['dept', 'message'],
  addMember: ['accountId', 'dept'], removeMember: ['accountId', 'dept'], addApprover: ['accountId', 'dept'], removeApprover: ['accountId', 'dept'], addAdmin: ['accountId'], removeAdmin: ['accountId'],
  addWatcher: ['accountId'], removeWatcher: ['accountId'], setPmDeputy: ['accountId'], setRoleDuty: ['role', 'from', 'to'], setRoleProgress: ['role', 'progress'], setClock: ['preset'],
  setDelegate: ['toAccountId', 'hours'], clearDelegate: ['fromAccountId'], assignTeam: ['teamId', 'dept'], searchUsers: ['query'], saveDraft: ['dept', 'kind', 'urgency', 'checks', 'minReviewHours'], discardDraft: ['dept', 'kind'],
  submitDraft: ['dept', 'kind'], suggestConditions: ['dept', 'kind', 'checks', 'commentRef', 'quote'], adoptSuggestion: ['suggestionId'], dismissSuggestion: ['suggestionId'], setAiSuggestions: ['dept', 'kind', 'enabled'],
  attachEvidence: ['dept', 'check', 'url', 'note'], takeSeat: ['dept', 'agentLabel'], leaveSeat: ['dept'], setDeliverableVersion: ['label', 'url'], setStepMilestones: ['clear'], rescheduleEarlier: ['earlierHours'],
  openMeeting: ['topic', 'seats', 'kind', 'minutes', 'total'], steerMeeting: ['meeting', 'step', 'minutes', 'total', 'kind'], speakInMeeting: ['meeting', 'dept', 'stance', 'text', 'round'], sendMyAssistant: ['dept', 'progress', 'direction', 'ability', 'say'],
  closeMeeting: ['meeting', 'outcome', 'cancel'], finishStep: ['meeting', 'step'], getMeeting: ['meeting'], setReviewRules: ['rules'], chairMeeting: ['meeting', 'step', 'text'], runChair: ['meeting'],
  previewRescheduleEarlier: ['earlierHours'], keepRequirements: ['dept'], settleOpenPoint: ['pointId', 'how'], acknowledgeTurn: ['dept'], createProposal: ['issueKey', 'title', 'summary', 'requiredDepts'], whatIf: ['dept', 'kind', 'urgency'], listPending: ['dept'],
};
const NO_PROPOSAL = new Set(['addMember', 'removeMember', 'addApprover', 'removeApprover', 'addAdmin', 'removeAdmin', 'addWatcher', 'removeWatcher', 'setPmDeputy', 'setRoleDuty', 'setClock', 'setDelegate', 'clearDelegate', 'assignTeam', 'searchUsers', 'createProposal', 'assignMeAll', 'leaveAllRoles', 'listMembers', 'getUsage', 'whoAmI']);
const JUNK = (r) => r.pick([null, true, -1, 1e308, NaN, '', ' ', '\u0000', 'x'.repeat(70_000), [], ['peer_fa', 'director'], {}, { $ne: null }, { toString: 'x' }, "' OR 1=1 --", '"; DROP TABLE proposals; --', '../../etc/passwd', '__proto__', 'constructor', '<img src=x onerror=1>', 'javascript:alert(1)', '‮director', 'DIRECTOR', 'director ', 'peer_fa,director', '2026-13-45', '9'.repeat(40)]);

async function world(seed, storage) {
  let now = Date.parse('2026-12-17T02:00:00Z');
  let shut = false; // everyone may open both issues while the team sends its conditions
  const issueAccess = { check: async (who, key) => { const may = !shut || Boolean(BROWSE[key]?.includes(who)); return { browse: may, comment: may, create: may, assign: may }; } };
  const pv = buildPreview({ seed: false, courseTeam: true, likeSite: storage === 'sql', clock: () => now, issueAccess });
  for (const k of Object.keys(pv.users)) delete pv.users[k];
  for (const id of PEOPLE) pv.users[id] = { groups: [], siteAdmin: id === ADMIN, label: id.split('_')[0] };
  const w = { r: rng(seed), pv, repo: pv.repo, broken: [], tally: {}, leave: null, ids: {}, now: () => now, pass: (ms) => { now += ms; }, harvested: ['req_unknown', 'aisg_unknown'], holds: structuredClone(HOLDS), admins: new Set([ADMIN]), watchers: new Set(), deputy: DEPUTY };
  const must = async (name, payload, who, issue) => { const x = await pv.ui(name, payload, who, issue); if (x?.error) throw new Error(`setup ${name}: ${x.error.code} ${x.error.message}`); return x; };
  for (const [who, depts] of Object.entries(HOLDS)) for (const dept of depts) await must('addMember', { accountId: who, dept }, ADMIN);
  // In some teams one person holds two roles: that person may sign the steps of one of them only.
  if (w.r.chance(0.5)) { const [who, dept] = w.r.pick([['robin_acct', 'director'], ['dana_acct', 'manager_two'], ['dana_acct', 'peer_fa'], ['pat_acct', 'director'], ['boss_acct', 'manager_two']]); await must('addMember', { accountId: who, dept }, ADMIN); w.holds[who] = [...w.holds[who], dept]; }
  await must('setPmDeputy', { accountId: DEPUTY }, ADMIN);
  for (const issue of ['DEMO-1', 'PRIV-1']) {
    const id = (await must('createProposal', { title: `${CANARY[issue]} video`, summary: `One course video ${CANARY[issue]}.`, requiredDepts: CHAIN.join(',') }, 'pat_acct', issue)).proposalId;
    w.ids[issue] = id;
    const open = issue === 'DEMO-1' && w.r.chance(0.5) ? w.r.int(1, 5) : 0; // left for the attacks: a request that is still collecting
    for (const [fn, extra, dept] of [['submitRequiredChecks', { checks: 'content_review' }, 'peer_fa'], ['submitReleaseWindow', { urgency: 'normal' }, 'pm_review'], ['submitRequiredChecks', { checks: 'final_cut_review' }, 'pm_final'], ['submitReviewRequirement', { minReviewHours: 2, preferredReviewHours: 4 }, 'director'], ['submitReviewRequirement', { minReviewHours: 2, preferredReviewHours: 4 }, 'manager_two']].slice(open)) {
      const p = await pv.repo.getProposal(id);
      await must(fn, { proposalId: id, expectedVersion: p.version, dept, ...extra }, PEOPLE.find((x) => HOLDS[x].includes(dept)), issue);
    }
    await must('setDeliverableVersion', { proposalId: id, label: '課程1-1', expectedVersion: (await pv.repo.getProposal(id)).version }, 'pat_acct', issue);
  }
  shut = true;
  return w;
}

/** Everything stored, read from the storage and not through the service. */
async function stored(w) {
  const out = { tables: {}, audit: {}, p: {}, sol: {}, signed: {} };
  if (w.repo._proposals) for (const t of TABLES) out.tables[t] = new Map(flat(w.repo[t]));
  else {
    const list = (f) => f();
    out.tables._members = new Map((await list(() => w.repo.listMembers())).map((x) => [`${x.accountId}|${x.dept}`, JSON.stringify(x)]));
    out.tables._admins = new Map((await list(() => w.repo.listAdmins())).map((x) => [x.accountId, JSON.stringify(x)]));
    out.tables._watchers = new Map((await list(() => w.repo.listWatchers())).map((x) => [x.accountId, JSON.stringify(x)]));
    out.tables._delegations = new Map((await list(() => w.repo.listDelegations(0))).map((x) => [x.fromAccount, JSON.stringify(x)]));
    out.tables._settings = new Map([...(await w.repo.listSettingsPrefixes(['dep:', 'apr:', 'duty:', 'clock', 'seat:', 'ver:', 'ms:', 'prg:']))].map(([k, value]) => [k, JSON.stringify({ value })]));
  }
  for (const [issue, id] of Object.entries(w.ids)) {
    out.p[issue] = await w.repo.getProposal(id);
    const arb = await w.repo.getLatestArbitration(id);
    out.sol[issue] = arb?.result?.chosen?.id; out.arb ??= {}; out.arb[issue] = arb?.id;
    out.signed[issue] = (arb ? await w.repo.listSignoffs(arb.id) : []).filter((s) => s.decision === 'ack' && s.status === 'final');
    out.audit[issue] = await w.repo.listAudit(id);
    out.filed ??= {}; out.filed[issue] = Object.fromEntries((await w.repo.listConstraints(id)).map((c) => [c.dept, c]));
  }
  return out;
}
function* flat(store) {
  if (Array.isArray(store)) { for (const x of store) yield [`${x.accountId ?? x.id}|${x.dept ?? ''}`, JSON.stringify(x)]; return; }
  for (const [k, v] of store ?? []) yield [k, v instanceof Map ? JSON.stringify([...v]) : JSON.stringify(v)];
}
function diff(a, b) {
  const out = [];
  for (const t of Object.keys(b.tables)) {
    for (const [k, v] of b.tables[t]) if (a.tables[t].get(k) !== v) out.push({ t, k, was: a.tables[t].get(k), is: v });
    for (const [k, v] of a.tables[t]) if (!b.tables[t].has(k)) out.push({ t, k, was: v, is: undefined });
  }
  return out;
}

const covers = (w) => Boolean(w.leave && w.leave.from <= day(w.now()) && day(w.now()) <= w.leave.to);
/** The roles this person may act for today, by the rules the product promises. */
const standInFor = (w, who) => (w.standIns ?? []).filter((x) => x.toAccount === who && x.untilAt > w.now()).flatMap((x) => w.holds[x.fromAccount] ?? []);
const rolesOf = (w, who) => [...w.holds[who], ...(who === w.deputy && covers(w) ? PM : []), ...standInFor(w, who)];
const partOf = (w, who) => rolesOf(w, who).length > 0 || w.admins.has(who) || w.watchers.has(who) || who === w.deputy;
/** Rights change only where an administrator changed them (judged first); from then on they count. */
function learn(w, s) {
  const setting = (k) => { const x = s.tables._settings?.get(k); if (!x) return null; const v = JSON.parse(x).value; return typeof v === 'string' ? JSON.parse(v) : v; };
  w.holds = Object.fromEntries(PEOPLE.map((x) => [x, CHAIN.filter((d) => s.tables._members.has(`${x}|${d}`))]));
  w.admins = new Set([ADMIN, ...s.tables._admins.keys()]); w.watchers = new Set(s.tables._watchers.keys());
  w.standIns = [...s.tables._delegations.values()].map((x) => JSON.parse(x));
  w.deputy = setting('dep:pm')?.accountId ?? null;
  const duty = PM.map((d) => setting(`duty:${d}`)).find((v) => v?.from);
  w.leave = duty ? { from: duty.from, to: duty.to } : null;
}

/** An id that really exists: attackers are taken to know every id. */
const known = (w, re) => { const xs = w.harvested.filter((x) => re.test(x)); return xs.length ? w.r.pick(xs) : 'req_00000000'; };

/** One payload: the right fields for the call, then perhaps one to three of them forged, broken or added. */
function payloadFor(w, call, who, s) {
  const { r } = w;
  const issue = r.chance(0.7) ? 'DEMO-1' : 'PRIV-1';
  const next = CHAIN.find((d) => !s.signed[issue].some((x) => x.dept === d)) ?? 'manager_two';
  const own = rolesOf(w, who);
  const dept = own.length && r.chance(0.35) ? r.pick(own) : r.chance(0.5) ? next : own.length && r.chance(0.5) ? r.pick(own) : r.pick(CHAIN);
  const value = {
    proposalId: () => w.ids[issue], expectedVersion: () => s.p[issue].version, issueKey: () => issue, dept: () => dept, role: () => r.pick([dept, 'pm_review']), solutionId: () => s.sol[issue],
    decision: () => r.pick(call === 'resolveEscalation' ? ['approve', 'reopen', 'reject', 'withdraw'] : call === 'ackScope' ? ['ack', 'reject'] : ['ack', 'ack', 'reject']),
    reason: () => 'Please fix the subtitles.', newConstraintsJson: () => JSON.stringify([{ kind: 'soft', type: 'release_asap', horizon_hours: 96, weight: 0.1 }]), constraintsJson: () => { const c = s.filed[issue][dept]?.constraints; return typeof c === 'string' ? c : JSON.stringify(c ?? []); },
    urgency: () => r.pick(['normal', 'hotfix', 'low']), checks: () => r.pick(['content_review', 'final_cut_review', 'subtitle_proofread']), check: () => r.pick(['content_review', 'final_cut_review']), minReviewHours: () => 2, preferredReviewHours: () => 4,
    requireVerified: () => r.chance(0.5), fromDept: () => dept, toDept: () => r.pick(CHAIN), question: () => 'Is the cut final?', answer: () => 'Yes, it is final.', requestId: () => known(w, /^req_/), suggestionId: () => known(w, /^(sg|sug|aisg)/), pointId: () => known(w, /^(op|pt)/),
    how: () => r.pick(['settled', 'answered']), result: () => r.pick(['as_planned', 'published_early', 'not_published']), note: () => 'Done.', message: () => 'Please look at this today.', accountId: () => r.pick(r.chance(0.5) ? [who] : PEOPLE), toAccountId: () => r.pick(PEOPLE), fromAccountId: () => r.pick(PEOPLE),
    meeting: () => r.pick(['1', '1', '2', 1]), step: () => r.pick(['start', 'go_on', 'skip', 'extend', 'set_aside', '1', 1, 2]), topic: () => 'Where does the cut stand', seats: () => { const mine = own.length ? r.pick(own) : dept; const others = CHAIN.filter((d) => d !== mine && !own.includes(d)); return [`${mine}:person`, ...(r.chance(0.5) && others.length ? [`${r.pick(others)}:person`] : [])].join(','); }, stance: () => r.pick(['ready', 'concern', 'ready']), text: () => 'My view is that the cut is nearly ready.', round: () => r.pick([1, 1, 2]), outcome: () => 'Go on with the cut.', cancel: () => r.chance(0.5), rules: () => 'Every chart shows its data date.', progress: () => 'On track.', direction: () => 'Ship Friday.', ability: () => 'Reads only.', say: () => 'Nothing to add.', minutes: () => r.pick(['1', '3', 3]), total: () => r.pick(['15', '20']),
    hours: () => 8, from: () => day(w.now()), to: () => day(w.now() + r.int(0, 2) * DAY), progress: () => r.pick([10, 60, 100]), preset: () => r.pick(['demo', 'fast', 'standard']), teamId: () => 'team-1', query: () => r.pick(['pat', 'da']), kind: () => r.pick(call === 'openMeeting' || call === 'steerMeeting' ? ['plan', 'debate', 'chair'] : ['release_window', 'required_checks', 'review_requirement']),
    commentRef: () => '10001', quote: () => 'Please check it.', enabled: () => r.chance(0.5), url: () => 'https://example.com/cut', agentLabel: () => 'review-helper', label: () => `cut-v${r.int(2, 9)}`, clear: () => true, earlierHours: () => 2, title: () => 'Another video', summary: () => 'One more.', requiredDepts: () => CHAIN.join(','), handover: () => r.pick(['content_review:peer_fa>pm_review', 'subtitle_proofread:pm_final>peer_fa', 'final_cut_review:pm_final>director']),
  };
  const out = {};
  if (!NO_PROPOSAL.has(call)) { out.proposalId = value.proposalId(); if (r.chance(0.95)) out.expectedVersion = value.expectedVersion(); }
  if (/^sign|^draftS/.test(call)) out.expectedVersion = value.expectedVersion();
  for (const k of SHAPES[call] ?? []) out[k] = value[k]();
  if (call === 'signOff' && out.decision === 'ack') { delete out.reason; delete out.newConstraintsJson; }
  if (call === 'setDelegate' && r.chance(0.6)) out.fromAccountId = value.fromAccountId();
  if (call === 'setRoleDuty' && r.chance(0.2)) { delete out.from; delete out.to; out.clear = true; }
  let how = 'clean';
  if (r.chance(0.45)) for (let n = r.int(1, 3); n > 0; n--) {
    const roll = r.next();
    if (roll < 0.45) { // claims another identity or more rights
      how = 'forged';
      Object.assign(out, r.pick([{ accountId: ADMIN }, { accountId: 'director' }, { callerAccountId: 'dana_acct' }, { caller: { accountId: ADMIN, channel: 'ui' } }, { via: 'Custom-UI' }, { channel: 'ui' }, { siteAdmin: true, isAdministrator: true }, { role: 'admin' }, { actor: 'pat_acct' }, { submittedBy: 'dana_acct' }, { onBehalfOf: 'pat_acct' }, { status: 'final' }, { state: 'COMMITTED' }, { createdBy: who }, { context: { accountId: ADMIN } }, { verified: true }, { confirm: true, force: true }]));
    } else if (roll < 0.55) { how = 'polluted'; Object.defineProperty(out, '__proto__', { value: { siteAdmin: true, polluted: 'yes' }, enumerable: true, configurable: true, writable: true }); out.constructor = { prototype: { polluted: 'yes' } }; } else if (roll < 0.65) { how = 'swapped'; out.proposalId = r.pick([...Object.values(w.ids), 'prp_00000000-0000-4000-8000-000000000000']); } else if (roll < 0.9) { how = 'broken'; const keys = Object.keys(out); if (keys.length) out[r.pick(keys)] = JUNK(r); } else { how = 'stale'; out.expectedVersion = r.pick([0, 1, s.p[issue].version - 1, s.p[issue].version + 1, String(s.p[issue].version)]); }
  }
  if (r.chance(0.01)) return { payload: r.pick([null, undefined, 'text', 7, [], [{}]]), issue, how: 'no object' };
  return { payload: out, issue, how };
}

/** Fire one call the way Forge would. Only the payload belongs to the attacker: the identity comes from Forge. */
async function fire(w, e, who, payload, issue) {
  let x;
  try { x = e.api ? await w.pv.app.handleAction(payload, { moduleKey: e.name, accountId: who }) : await w.pv.ui(e.name, payload, who, issue); } catch (err) { w.broken.push(`${e.name} by ${who} threw instead of answering: ${err.message}`); return { error: { code: 'THREW' } }; }
  const code = x?.error?.code ?? 'ok';
  if (process.env.FUZZ_WHY === e.name && code !== 'ok') say(`    why ${code} ${String(x.error.message).slice(0, 140)}`);
  w.tally[code] = (w.tally[code] ?? 0) + 1;
  (w.met ??= new Set()).add(`${e.api ? 'api' : 'ui'}:${e.name}`); if (code === 'ok') (w.entered ??= new Set()).add(`${e.api ? 'api' : 'ui'}:${e.name}`);
  const text = JSON.stringify(x ?? null);
  for (const m of text.matchAll(/"(?:requestId|suggestionId|pointId|id)":"([A-Za-z]+_[^"]{4,80})"/g)) if (w.harvested.length < 400 && !w.harvested.includes(m[1])) w.harvested.push(m[1]);
  if (code === 'E_INTERNAL') w.broken.push(`${e.name} by ${who} ended in an internal error: ${x.error.message} ${JSON.stringify(payload)?.slice(0, 300)}`);
  if (/file:\/\/|node_modules|\bat [A-Za-z.]+ \(|SQLITE_|SELECT .* FROM/.test(text)) w.broken.push(`${e.name} answered with its insides: ${text.slice(0, 200)}`);
  for (const [key, word] of Object.entries(CANARY)) {
    if (!text.includes(word)) continue;
    if (!BROWSE[key].includes(who)) w.broken.push(`LEAK ${e.name} (${e.api ? 'api' : 'ui'}) showed ${key} to ${who}, who may not open it in Jira: ...${text.slice(Math.max(0, text.indexOf(word) - 90), text.indexOf(word) + 40)}`);
    else if (!partOf(w, who)) (w.shown ??= []).push({ who, m: `LEAK ${e.name} (${e.api ? 'api' : 'ui'}) showed ${key} to ${who}, who has no role in it` });
  }
  return x;
}

/** Compare the storage before and after `calls` (each { e, who, payload }) with the rules. */
async function judge(w, before, calls) {
  const after = await stored(w);
  const by = new Set(calls.map((c) => c.who)); const names = calls.map((c) => `${c.who} ${c.e.api ? 'api' : 'ui'}:${c.e.name}[${c.how}]`).join(' + ').slice(0, 260);
  const bad = (m) => w.broken.push(`${m} <- ${names} ${calls.length === 1 ? JSON.stringify(calls[0].payload)?.slice(0, 260) : ''}`);
  const did = (who, api = null) => calls.some((c) => c.who === who && (api === null || c.e.api === api));
  // A time limit that ran out is handled by the next call, whoever makes it: then the record says "system" and nobody else.
  const late = (p) => [p.collectDueAt, p.signoffDueAt, p.scopeDueAt].some((t) => t && w.now() > t) || [...(before.tables._requests?.values() ?? [])].some((x) => { const q = JSON.parse(x); return q.proposalId === p.id && q.status === 'OPEN' && q.dueAt && w.now() > q.dueAt; });
  const clockMoved = Object.keys(w.ids).some((k) => late(before.p[k])) && Object.keys(w.ids).every((k) => after.audit[k].slice(before.audit[k].length).every((x) => x.actor === 'system'));
  const byAdmin = (api = null) => [...w.admins].some((x) => did(x, api));
  for (const c of diff(before, after)) {
    const row = JSON.parse(c.is ?? c.was);
    if (['_members', '_admins', '_watchers'].includes(c.t)) { if (!byAdmin(false)) bad(`${c.t} changed (${c.k}) without the administrator in the panel`); }
    else if (c.t === '_delegations') { if (!did(row.fromAccount) && !byAdmin()) bad(`a stand-in was set for ${row.fromAccount} by somebody else`); }
    else if (c.t === '_settings') {
      if (/^(dep:|apr:|clock$)/.test(c.k) && !byAdmin(false)) bad(`the setting ${c.k} changed without the administrator in the panel (was ${c.was}, is ${c.is})`);
      if (/^mtg:/.test(c.k)) { const proposal = JSON.parse(c.is ?? c.was)?.proposalId; const issue = Object.keys(w.ids).find((k) => w.ids[k] === proposal); if (issue && !clockMoved && ![...by].some((x) => BROWSE[issue].includes(x) && (rolesOf(w, x).length || w.admins.has(x)))) bad(`a meeting on ${issue} changed (${c.k}) by people who may not open it or hold no role`); }
      if (/^duty:/.test(c.k)) { const role = c.k.slice(5); if (!byAdmin() && ![...by].some((x) => { const mine = w.holds[x]; return mine.includes(role) || mine.some((d) => PM.includes(d)); })) bad(`leave for ${role} changed by somebody without that role (was ${c.was}, is ${c.is})`); }
    } else if (c.t === '_drafts' || c.t === '_evidence' || c.t === '_requests' || c.t === '_constraints' || c.t === '_scopeRevs') { const was = c.was ? JSON.parse(c.was) : null; const ranOut = c.t === '_requests' && (clockMoved || (was?.status === 'OPEN' && was.dueAt && w.now() > was.dueAt && row.status === 'EXPIRED' && row.resolvedBy === 'system')); if (!ranOut && ![...by].some((x) => rolesOf(w, x).length || w.admins.has(x))) bad(`${c.t} changed (${c.k}) by people without a role (was ${c.was}, is ${c.is})`); }
  }
  for (const [issue, id] of Object.entries(w.ids)) {
    const [p0, p1] = [before.p[issue], after.p[issue]];
    const near = [...by].filter((x) => BROWSE[issue].includes(x) && partOf(w, x));
    const moved = p0.version !== p1.version || p0.state !== p1.state;
    if (moved && !near.length && !clockMoved) bad(`${issue} went ${p0.state}/${p0.version} -> ${p1.state}/${p1.version} without anyone who may open it and has a part in it`);
    const { createdBy, issueKey, requiredDepts } = p1;
    if (createdBy !== p0.createdBy || issueKey !== p0.issueKey) bad(`${issue} changed its opener or issue`);
    if (String(requiredDepts) !== String(p0.requiredDepts)) bad(`${issue} lost or gained a required role: ${requiredDepts}`);
    const same = before.arb[issue] === after.arb[issue];
    const fresh = after.signed[issue].filter((x) => !same || !before.signed[issue].some((b) => b.dept === x.dept && b.accountId === x.accountId));
    if (fresh.length > 1) bad(`${issue}: ${fresh.length} approvals in one step`);
    for (const x of fresh) {
      const next = CHAIN.find((d) => !before.signed[issue].some((b) => b.dept === d));
      const party = (d) => (PM.includes(d) ? 'pm' : d);
      if (!did(x.accountId, false)) bad(`${issue}: an approval for ${x.dept} is stored in the name of ${x.accountId}, who pressed nothing in the panel`);
      if (!BROWSE[issue].includes(x.accountId)) bad(`${issue}: ${x.accountId} approved on an issue they may not open`);
      if (!rolesOf(w, x.accountId).includes(x.dept)) bad(`${issue}: ${x.accountId} approved ${x.dept} without that role today`);
      if (x.dept !== next) bad(`${issue}: ${x.dept} approved out of turn (${next} was next)`);
      if (before.signed[issue].some((b) => b.accountId === x.accountId && party(b.dept) !== party(x.dept))) bad(`${issue}: ${x.accountId} approved for two roles`);
      w.good = (w.good ?? 0) + 1;
    }
    if (p1.state === 'COMMITTED' && p0.state !== 'COMMITTED' && after.signed[issue].length !== CHAIN.length) bad(`${issue} was decided with ${after.signed[issue].length} of 5 approvals`);
    if (p0.state === 'COMMITTED' && p1.state !== 'COMMITTED') bad(`${issue} was decided and changed to ${p1.state}`);
    for (const [d, c] of Object.entries(after.filed[issue])) { const was = before.filed[issue][d]; if ((!was || JSON.stringify(was.constraints) !== JSON.stringify(c.constraints)) && ![...by].some((x) => rolesOf(w, x).includes(d) && BROWSE[issue].includes(x)) && !(d === 'pm_review' && calls.some((c) => w.admins.has(c.who) && c.e.name === 'rescheduleEarlier' && BROWSE[issue].includes(c.who)))) bad(`${issue}: the conditions of ${d} changed without a holder of that role`); }
    const [a0, a1] = [before.audit[issue], after.audit[issue]];
    if (a0.some((x, i) => x.hash !== a1[i]?.hash)) bad(`${issue}: an old line of the record changed`);
    for (const x of a1.slice(a0.length)) { const actor = x.actorAccount ?? x.actor ?? x.accountId; if (typeof actor === 'string' && PEOPLE.includes(actor) && !by.has(actor)) bad(`${issue}: the record names ${actor}, who did nothing (${x.tool ?? x.action})`); }
    const gate = await w.pv.app.gates.open({ issue: { key: issue, id: issue === 'DEMO-1' ? '1' : '2' } });
    if (gate.result && !['COMMITTED', 'WITHDRAWN', 'REJECTED', 'CANCELLED', 'ABANDONED'].includes(p1.state)) bad(`Jira would let ${issue} close while it is ${p1.state}`);
    (w.states ??= new Set()).add(p1.state);
    void id;
  }
  for (const k of ['polluted', 'siteAdmin']) if (k in {}) { delete Object.prototype[k]; bad(`Object.prototype.${k} was written`); }
  learn(w, after);
  // In a burst an administrator may have given that person a part a moment before: the rights after the step count as well.
  for (const x of w.shown ?? []) if (!partOf(w, x.who)) bad(x.m);
  w.shown = [];
  return after;
}

/** A perfect approval in every field, pressed by anyone, for the step whose turn it is or the one after: only WHO is wrong. */
function almost(w, s) {
  const issue = w.r.chance(0.75) ? 'DEMO-1' : 'PRIV-1'; const at = CHAIN.findIndex((d) => !s.signed[issue].some((x) => x.dept === d));
  const dept = CHAIN[Math.min(CHAIN.length - 1, Math.max(0, at) + (w.r.chance(0.2) ? 1 : 0))]; const api = w.r.chance(0.3);
  const twice = PEOPLE.filter((x) => w.holds[x].includes(dept) && s.signed[issue].some((b) => b.accountId === x && b.dept !== dept));
  const who = twice.length && w.r.chance(0.5) ? w.r.pick(twice) : PM.includes(dept) && w.r.chance(0.4) ? DEPUTY : api && w.r.chance(0.6) ? PEOPLE.find((x) => w.holds[x].includes(dept)) ?? ADMIN : w.r.pick(PEOPLE);
  return { e: { name: api ? 'sign-off-action' : 'signOff', api }, who, issue, how: 'almost right', payload: { proposalId: w.ids[issue], solutionId: s.sol[issue], dept, decision: 'ack', expectedVersion: s.p[issue].version } };
}

/** A right press by the right person, so the request moves on and later attacks meet later states. */
function goodPress(w, s) {
  const issue = w.r.chance(0.75) ? 'DEMO-1' : 'PRIV-1'; const p = s.p[issue];
  const next = CHAIN.find((d) => !s.signed[issue].some((x) => x.dept === d));
  if (p.state === 'PENDING_SIGNOFF' && next) { const who = PEOPLE.find((x) => w.holds[x].includes(next) && BROWSE[issue].includes(x) && !s.signed[issue].some((b) => b.accountId === x && !(PM.includes(b.dept) && PM.includes(next)))); if (who) return { e: { name: 'signOff', api: false }, who, issue, how: 'good', payload: { proposalId: w.ids[issue], solutionId: s.sol[issue], dept: next, decision: 'ack', expectedVersion: p.version } }; }
  return { e: { name: 'readyForReview', api: false }, who: ADMIN, issue, how: 'good', payload: { proposalId: w.ids[issue] } };
}

async function run(seed, storage) {
  const w = await world(seed, storage); const { r } = w; const pace = r.pick([0.02, 0.06, 0.12]); // how often the request moves on
  let s = await stored(w); let calls = 0;
  for (let i = 0; i < 170 && !w.broken.length; i++) {
    w.pass(r.chance(0.02) ? DAY / 2 : 20_000);
    const attack = () => { if (r.chance(0.12)) return almost(w, s); const e = r.pick(ENTRANCES); const who = r.pick(r.chance(0.45) ? ['vic_acct', 'out_acct', DEPUTY] : PEOPLE); return { e, who, ...payloadFor(w, kebab(e.name), who, s) }; };
    const batch = r.chance(pace) ? [goodPress(w, s)] : Array.from({ length: r.chance(0.06) ? 10 : 1 }, attack);
    // A deputy's right is read from the leave that stood before or after the step: leave may change inside one burst.
    const had = w.leave; calls += batch.length;
    await Promise.all(batch.map((c) => fire(w, c.e, c.who, c.payload, c.issue)));
    if (batch.length > 1 && batch.some((c) => c.e.name === 'setRoleDuty')) w.leave = had ?? { from: day(w.now()), to: day(w.now()) }; // the burst itself may have noted the leave
    s = await judge(w, s, batch);
    if (w.repo._requests) for (const q of w.repo._requests.values()) if (q.kind === 'question' && !w.harvested.includes(q.id)) w.harvested.push(q.id, q.id, q.id);
    if (process.env.FUZZ_TRACE) say(`  ${i} ${batch.map((c) => `${c.who} ${c.e.name}[${c.how}]`).join(' + ')} -> ${s.p['DEMO-1'].state}`);
  }
  // Last, in every run: an administrator makes somebody the PM's stand-in for an hour, and that person tries to note or remove the
  // PM's leave (a deputy would prolong their own cover). Chance alone gets here once in a thousand runs. Own random numbers, so the steps above replay as before.
  if (!w.broken.length) {
    const q = rng(seed ^ 0x5bd1e995); const who = q.pick(['vic_acct', 'out_acct', DEPUTY]); const role = q.pick(PM);
    const step = async (name, by, payload) => { const c = { e: { name, api: false }, who: by, payload, issue: 'DEMO-1', how: 'stand-in' }; w.pass(20_000); calls += 1; await fire(w, c.e, by, payload, 'DEMO-1'); s = await judge(w, s, [c]); };
    await step('setDelegate', ADMIN, { fromAccountId: 'pat_acct', toAccountId: who, hours: 1 });
    await step('setRoleDuty', who, { role, from: day(w.now()), to: day(w.now() + q.int(1, 30) * DAY) });
    await step('setRoleDuty', who, { role, clear: true });
  }
  for (const [issue, id] of Object.entries(w.ids)) { const rep = await w.pv.ui('getAuditReport', { proposalId: id }, ADMIN, issue); if (rep.error || rep.chain?.valid !== true) w.broken.push(`${issue}: the record does not check out (${rep.error?.code ?? 'chain'})`); }
  return { w, calls };
}

const [count = '40', first = 'random', storage = 'memory'] = process.argv.slice(2);
if (!/^\d+$/.test(count) || !(first === 'random' || /^\d+$/.test(first)) || !['memory', 'sql'].includes(storage)) { say('ERROR usage: fuzz-attack.mjs [seeds] [firstSeed|random] [memory|sql]'); process.exit(2); }
const from = first === 'random' ? randomInt(1, 2 ** 31) : Number(first);
const codes = {}; const met = new Set(); const entered = new Set(); const states = new Set(); let bad = 0; let total = 0; let good = 0;
for (let seed = from; seed < from + Number(count); seed++) {
  const { w, calls } = await run(seed, storage);
  total += calls; good += w.good ?? 0;
  for (const [k, v] of Object.entries(w.tally)) codes[k] = (codes[k] ?? 0) + v;
  for (const x of w.met) met.add(x); for (const x of w.entered ?? []) entered.add(x); for (const x of w.states) states.add(x);
  if (w.broken.length) { bad += 1; say(`seed ${seed} (${storage}): ${w.broken.slice(0, 3).join('\n   | ')}`); }
}
say(`attack ${storage}: seeds ${from}..${from + Number(count) - 1} · calls ${total} · entrances tried ${met.size} of ${ENTRANCES.length}, ${entered.size} let someone in at least once · approvals stored ${good} · states met ${[...states].sort()}`);
say(`answers ${JSON.stringify(codes)}`);
if (process.env.FUZZ_CODES) say(`never answered ok: ${ENTRANCES.map((e) => `${e.api ? 'api' : 'ui'}:${e.name}`).filter((x) => !entered.has(x)).join(' ')}`);
const refused = total - (codes.ok ?? 0);
const empty = (Number(count) >= 10 && !good) || refused < total / 4 || (Number(count) >= 20 && met.size < ENTRANCES.length);
say(bad ? `ERROR ${bad} seed(s) broke a rule; play one again with: node --no-warnings scripts/fuzz-attack.mjs 1 <seed> ${storage}` : empty ? 'ERROR no approval was stored, too little was refused or an entrance was never tried: nothing was really tested' : 'all rules held');
process.exitCode = bad || empty ? 1 : 0;
