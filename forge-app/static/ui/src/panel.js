/**
 * Concordia panel: all page logic. Plain DOM, no framework.
 *
 * start({ invoke, preview }):
 *   invoke(functionKey, payload) -> Promise  the backend call (@forge/bridge in Jira, see main.js)
 *   preview                                  optional, for offline preview only:
 *                                            { users, get(), set(id), frozen, defaultTab }
 */
/**
 * When to ask the server again (Forge SQL quota: the free tier is one hour of query time a month, and every version
 * check is two queries). Pure, so it can be tested without a browser.
 *   - nobody has touched the panel for IDLE_MS: pause until they do (or the tab comes back)
 *   - the tab is hidden: look again later without calling the server
 *   - otherwise quick while things change, slower the longer nothing does
 */
export const IDLE_MS = 3 * 60 * 1000;
/**
 * A full board read while nothing changed happens at most every 15 minutes (only to keep "who is here" roughly fresh; the
 * server answers it from its cache when the change marker has not moved). It was every 90 s; each full read is ~17-20
 * Forge SQL statements and the free SQL quota ran to 75 % on 2026-11-22. service.js PRESENCE_WINDOW_MS must stay longer.
 */
export const FULL_REFRESH_MS = 15 * 60 * 1000;
/** Who owes and the history are read again after this long, also when a panel is re-created in the same tab. */
const READS_MS = 5 * 60 * 1000;

/** A release row's sign-offs as small marks, the same shapes as the relay on the issue's own page. */
export const RELAY_DOT = { in: ['done', 'Signed'], owed: ['turn', 'Current turn'], draft: ['draft', 'Draft'], rejected: ['back', 'Sent back'], nobody: ['stop', 'Nobody listed'], queued: ['wait', 'Not yet'], none: ['wait', 'Not yet'], unknown: ['wait', 'Not read'] };
export const NOT_SIGNED = ['wait', 'Not signed'];
/**
 * The mark for one step of a release row. A tick only for a step the issue's own page counts as signed: the server names
 * those (`signed`); "in" alone only says the step sent what was asked, so it is drawn as not signed. Seen on the development
 * site 2026-12-04: a release waiting for a person showed four ticks in the list while its page said "0 of 5 signed".
 * Without the server's list (an older server) "in" counts as signed only in sign-off or once decided.
 */
export function relayMark(row, dept, state) {
  if (Array.isArray(row.signed)) return row.signed.includes(dept) ? RELAY_DOT.in : state === 'in' ? NOT_SIGNED : RELAY_DOT[state] ?? RELAY_DOT.unknown;
  return state === 'in' && row.state !== 'PENDING_SIGNOFF' && row.state !== 'COMMITTED' ? NOT_SIGNED : RELAY_DOT[state] ?? RELAY_DOT.unknown;
}
export function pollPlan({ now, lastInput, quiet, hidden, pushed = false }) {
  if (now - lastInput >= IDLE_MS) return { pause: true, ask: false, delay: null };
  if (hidden) return { pause: false, ask: false, delay: 15000 };
  // With Forge Realtime connected, changes made from panels arrive as pushes; polling catches what Rovo agents, MCP
  // clients and the sweeper change. Each poll is answered from the key-value change marker (no SQL) unless something
  // changed; an agent's change shows within about a minute while someone is active.
  // 2026-11-22 (owner, SQL quota): with realtime pushes the poll is only a safety net, once a minute; without them it backs
  // off from 15 s to a minute. A changed board is still loaded at once when a push arrives.
  if (pushed) return { pause: false, ask: true, delay: 60000 };
  return { pause: false, ask: true, delay: quiet < 8 ? 15000 : quiet < 30 ? 30000 : 60000 };
}

/**
 * How long the panel leaves the AI chair alone after the server's answer to runChair. Each call that writes nothing still costs
 * about fourteen Forge SQL requests, so a panel asks again only when the answer can have changed: after the Rovo window, after
 * the lock (a minute), after a failed try (the server keeps its own count), not before. A clock that is off is capped.
 */
export function chairWait(r, now) {
  switch (r?.why) {
    case 'rovo_first': return Math.min(Math.max(Number(r.retryAt) - now + 1500, 5_000), 130_000);
    case 'running': return 60_000;
    case 'nothing is due': return 60_000;
    case 'budget': return 10 * 60_000;
    case 'off': return 30 * 60_000;
    default: return 30_000; // failed, or anything new
  }
}

/**
 * Pure Chain view model for sequential sign-off proposals.
 * Returns null for non-sequential proposals so existing parallel proposals stay unchanged.
 */
/** In a sign-off chain, a role whose turn has not come owes nothing yet. */
export function queuedInChain(p, dept) {
  // Sent back and not yet ready again: nobody owes a step.
  if (p?.signoffChain?.rework) return p?.state === 'PENDING_SIGNOFF' && p.depts?.[dept] !== 'ACK';
  const turn = p?.signoffChain?.currentDept;
  return p?.state === 'PENDING_SIGNOFF' && Boolean(turn) && turn !== dept && p.depts?.[dept] !== 'ACK';
}

/**
 * The one ahead / on track / behind this panel shows: the PM's step target dates against who has signed (computed on the
 * server, `milestonePace`). Entered progress is shown as entered and is never turned into a verdict.
 */
export function milestonePill(mp) {
  if (!mp) return null;
  if (mp.status === 'done') return mp.late ? ['Done late', 'amber'] : ['Done', 'gray'];
  return { ahead: ['Ahead', 'green'], on_track: ['On track', 'gray'], behind: ['Behind', 'red'] }[mp.status] ?? null;
}

/**
 * What is stuck on one request and how to fix it, laid out like a PM's issue log: problem, cause, steps, who, by when and
 * when it counts as fixed. Pure, from facts already on the board: the list of who owes what, the send-back on record, the
 * PM's target dates, announced leave and buffer time. A cause nobody recorded is said to be unrecorded, never guessed.
 * `level` is 'fix' (act now), 'soon' (more than half of the answering time is gone) or 'ok' (waiting, still in time).
 */
export function fixPlan({ blockers = [], hold = null, rework = null, pace = null, away = [], buffers = [], outcomeReason = '', nowMs = Date.now(), nameOf = (d) => d } = {}) {
  const ms = (v) => { const t = typeof v === 'number' ? v : Date.parse(v ?? ''); return Number.isFinite(t) ? t : null; };
  const JOB = {
    conditions: ['has not sent its requirements', 'Send the requirements for this role.', 'the requirements are sent'],
    signoff: ['has not signed', 'Open the current version, then approve it or send it back with a reason.', 'the step is signed or sent back'],
    confirm: ['has a draft approval nobody confirmed', 'Open the panel, read the draft and confirm it.', 'a person has confirmed the draft'],
    answer: ['has not answered a question', 'Answer the question.', 'the answer is recorded'],
    scope: ['has not answered a team change', 'Accept or refuse the team change.', 'the answer is recorded'],
  };
  const rank = { fix: 0, soon: 1, ok: 2 };
  const rows = blockers.map((b) => {
    const where = b.dept ? nameOf(b.dept) : 'Decision';
    const owner = (b.people ?? []).map((x) => x.accountId);
    const base = { id: b.id, dept: b.dept ?? null, where, owner, waited: b.waited ?? null };
    if (b.kind === 'rework') {
      const reason = String(rework?.reason ?? '').trim();
      return { ...base, level: 'fix', problem: `${rework?.by ? nameOf(rework.by) : 'A role'} sent the video back`, cause: reason ? { quote: reason.slice(0, 240) } : { text: 'No reason is recorded. Ask the person who sent it back.' },
        steps: ['Fix what the reason names.', 'Add the new version, or press Ready for review.', 'Approvals start again from the first step.'], by: null, done: 'the new version is recorded' };
    }
    if (b.kind === 'decision') {
      const reason = String(outcomeReason ?? '').trim();
      return { ...base, level: 'fix', problem: 'The request stopped and needs a decision', cause: reason ? { quote: reason.slice(0, 240) } : { text: 'The steps above could not finish it.' },
        steps: ['Approve it, reopen it so a role can change its requirements, or reject it.'], by: null, done: 'a person has decided' };
    }
    const [what, job, done] = JOB[b.kind] ?? ['owes an answer', 'Give the answer.', 'the answer is recorded'];
    if (b.noOne) return { ...base, level: 'fix', owner: null, problem: `${where} has nobody who can act`, cause: { text: 'Nobody is listed for this role.' }, steps: ['Name a person or a stand-in under People & access.', job], by: null, done };
    const due = ms(b.dueAt), target = pace?.status === 'behind' && pace.currentDept === b.dept ? ms(pace.dueAt) : null;
    const dueLate = due !== null && due < nowMs, holdLate = (hold?.lateHours ?? 0) > 0;
    const off = away.includes(b.dept);
    const late = dueLate || holdLate || target !== null;
    const level = late || off ? 'fix' : b.help?.type === 'standin' ? 'soon' : 'ok';
    const cause = off ? { text: `${where} is on leave today and nobody covers.` }
      : target !== null ? { text: 'The PM’s target date has passed. No reason is recorded.', at: target }
        : dueLate ? { text: 'The time to answer has passed. No reason is recorded.', at: due }
          : holdLate ? { text: 'The time that keeps the release date has passed. No reason is recorded.', at: ms(hold.actBy) }
            : level === 'soon' ? { text: 'More than half of the answering time is gone.' } : { text: 'It is this role’s turn. Nothing is wrong yet.' };
    const steps = [];
    if (off) steps.push('Name a stand-in under People & access.', job);
    else if (late) steps.push('Send a reminder and ask for the reason.', job, 'If nobody can do it today, name a stand-in.');
    else steps.push(job, ...(level === 'soon' ? ['If nobody is available, name a stand-in.'] : []));
    if (late && buffers.length) steps.push(`Use the buffer time kept by ${buffers.map(nameOf).join(', ')}.`);
    if (late) steps.push('If the date still cannot be kept, the PM moves the target date. The missed date stays on record.');
    const next = [due, ms(hold?.actBy)].filter((t) => t !== null && t > nowMs);
    return { ...base, level, problem: `${where} ${what}`, cause, steps, by: next.length ? Math.min(...next) : null, done };
  });
  return rows.map((r, i) => [r, i]).sort(([a, i], [b, j]) => rank[a.level] - rank[b.level] || i - j).map(([r]) => r);
}

/**
 * Announced leave against today and the release date (dates compared in UTC): off today, planned, or neither; and
 * whether the person is away at any point before the release.
 */
export function leaveOf(leave, releaseAt, nowMs) {
  if (!leave?.from || !leave?.to) return null;
  const today = new Date(nowMs).toISOString().slice(0, 10);
  if (leave.to < today) return null;
  const until = Number.isFinite(Date.parse(releaseAt ?? '')) ? new Date(Date.parse(releaseAt)).toISOString().slice(0, 10) : null;
  return { offToday: leave.from <= today, from: leave.from, to: leave.to, beforeRelease: Boolean(until) && leave.from <= until && until >= today };
}

const sameWords = (a, b) => String(a ?? '').toLowerCase() === String(b ?? '').toLowerCase();

/** `result` is the release result a person recorded (the history view); without it the publish step stays unrecorded. */
export function chainViewModel(p, result = null) {
  const sc = p?.signoffChain;
  if (!sc?.sequential || !Array.isArray(sc.steps)) return null;
  const labels = { signed: 'Signed', your_turn: 'Current turn', draft: 'Draft', waiting: 'Not yet', sent_back: 'Sent back', unsigned: 'Not signed', to_record: 'Not recorded', recorded: 'Recorded', rolled_back: 'Rolled back', rework: 'Waiting for rework' };
  const tones = { signed: 'green', your_turn: 'blue', draft: 'purple', waiting: 'gray', sent_back: 'red', unsigned: 'amber', to_record: 'gray', recorded: 'green', rolled_back: 'red', rework: 'amber' };
  const recorded = (s) => (s.dept === 'publish' && s.status === 'to_record' && result?.result
    ? { ...s, status: result.result === 'rolled_back' ? 'rolled_back' : 'recorded', signedAt: result.at ?? null, recordedBy: result.byName ?? null, recordedAs: result.label ?? null }
    : s);
  return {
    currentStep: sc.currentStep ?? null,
    currentDept: sc.currentDept ?? null,
    steps: sc.steps.map(recorded).map((s) => ({
      ...s,
      badge: labels[s.status] ?? 'Not yet',
      tone: tones[s.status] ?? 'gray',
    })),
    voided: Array.isArray(sc.voided) ? sc.voided : [],
    restart: sc.restart ?? null,
    rework: sc.rework ?? null,
  };
}

/**
 * The path to one release time (2026-12-01): each department and where it stands, the rules that pick one time, the
 * time itself and how long is left to keep it. Pure, from the board's facts and the blocker list, so the picture never
 * says more than the cards below it. `releaseAt` is the plan's time (ISO) when there is a plan.
 */
export function pipelineModel({ state, requiredDepts = [], depts = {}, releaseAt = null, dueAt = null, signoffChain = null } = {}, stuck = null, nowMs = Date.now()) {
  if (state === 'REJECTED') return null;
  const decided = state === 'COMMITTED';
  const owed = new Map();
  for (const b of stuck?.blockers ?? []) if (b.dept && !owed.has(b.dept)) owed.set(b.dept, b);
  const nodes = requiredDepts.map((dept) => {
    const st = depts[dept], b = decided ? null : owed.get(dept);
    if (b) return b.noOne ? { dept, tone: 'red', note: `nobody listed · owes ${b.what}` } : { dept, tone: 'amber', note: `owes ${b.what} · ${b.waited}` };
    if (st === 'REJECT') return { dept, tone: 'red', note: 'said no' };
    if (st === 'ACK') return { dept, tone: 'green', note: 'approved' };
    if (decided) return { dept, tone: 'green', note: 'in the decision' };
    if (st === 'DRAFT') return { dept, tone: 'purple', note: 'draft waits for a person' };
    if (queuedInChain({ state, depts, signoffChain }, dept)) return { dept, tone: 'gray', queued: true, note: 'waits for its turn' };
    if (st === 'SUBMITTED') return { dept, tone: state === 'PENDING_SIGNOFF' ? 'amber' : 'green', note: state === 'PENDING_SIGNOFF' ? 'owes approval' : 'conditions in' };
    return { dept, tone: 'amber', note: 'owes conditions' };
  });
  const hold = decided ? null : stuck?.hold ?? null;
  let release;
  if (decided) release = { tone: 'green', label: 'Release decided', at: releaseAt };
  else if (state === 'ESCALATED') release = { tone: 'red', label: 'A person must decide', at: null };
  else if (hold?.conflict) release = { tone: 'red', label: 'No time fits the conditions yet', at: null };
  else if (state === 'PENDING_SIGNOFF' && releaseAt) release = { tone: 'blue', label: 'Proposed release', at: releaseAt };
  else if (hold?.releaseAt) release = { tone: 'blue', label: hold.provisional ? 'Earliest release if nothing is added' : 'Planned release', at: hold.releaseAt };
  else release = { tone: 'gray', label: 'No release time yet', at: null };
  // The time left: from now to the release, with the moment by which the owed answers must be in.
  let runway = null;
  // The time to answer by is never later than the moment the current step closes (an older blocker list may say so).
  const end = Date.parse(release.at ?? ''), held = Date.parse(hold?.actBy ?? ''), closes = Date.parse(dueAt ?? '');
  const actBy = closes < held ? closes : held;
  if (!decided && Number.isFinite(end) && Number.isFinite(actBy) && end > nowMs) {
    const late = actBy <= nowMs;
    runway = { actBy: actBy === held ? hold.actBy : dueAt, releaseAt: release.at, late, pct: late ? 0 : Math.max(2, Math.min(98, Math.round(((actBy - nowMs) / (end - nowMs)) * 100))) };
  }
  return { nodes, release, runway, waiting: nodes.filter((x) => x.tone !== 'green' && !x.queued).length };
}

/** A span of time in the shortest words that still say enough: "2d 5h", "5h 20m", "40m". */
export function spanWords(ms) {
  const m = Math.max(0, Math.round(Math.abs(ms) / 60000));
  if (m < 60) return `${m}m`;
  const hTotal = Math.floor(m / 60);
  if (hTotal < 48) return m % 60 ? `${hTotal}h ${m % 60}m` : `${hTotal}h`;
  const d = Math.floor(hTotal / 24), hr = hTotal % 24;
  return hr ? `${d}d ${hr}h` : `${d}d`;
}

/**
 * Time left (design 2026-12-04): one axis that ends at the release, with only recorded moments on it (signatures,
 * the moment the current step was notified, when approvals close, now). Nothing is estimated. The left end is the
 * earliest of those moments, named for what it is, because the board does not carry the time sign-off started.
 * Pure: `signs` are `{ label, at }` (ISO) of steps already signed.
 */
export function runwayModel({ state, dueAt = null, releaseAt = null, notifiedAt = null, signs = [], total = 0 } = {}, nowMs = Date.now()) {
  if (!['PENDING_SIGNOFF', 'ESCALATED', 'COMMITTED'].includes(state)) return null;
  const rel = Date.parse(releaseAt ?? ''), due = Date.parse(dueAt ?? ''), told = Date.parse(notifiedAt ?? '');
  if (!Number.isFinite(rel)) return null;
  const signed = signs.map((s) => ({ ...s, ms: Date.parse(s.at ?? '') })).filter((s) => Number.isFinite(s.ms)).sort((a, b) => a.ms - b.ms);
  const starts = [[nowMs, 'Now'], ...(Number.isFinite(told) ? [[told, 'Step notified']] : []), ...(signed.length ? [[signed[0].ms, 'First signature']] : [])];
  const [start, startLabel] = starts.reduce((a, b) => (b[0] < a[0] ? b : a));
  if (rel <= start) return null;
  const pct = (t) => Math.round(Math.max(0, Math.min(100, ((t - start) / (rel - start)) * 100)) * 10) / 10;
  const allSigned = total > 0 && signed.length >= total;
  const last = signed.at(-1)?.ms;
  let big;
  if (state === 'COMMITTED' || allSigned) big = Number.isFinite(due) && Number.isFinite(last) && last <= due ? ['Signed in time', `${spanWords(due - last)} to spare`] : ['All signed', ''];
  else if (Number.isFinite(due)) big = due >= nowMs ? [spanWords(due - nowMs), 'left to approve'] : [spanWords(nowMs - due), 'past the approval time'];
  else if (rel > nowMs) big = [spanWords(rel - nowMs), 'to the release'];
  else big = ['Release time passed', ''];
  const late = state === 'ESCALATED' || (Number.isFinite(due) && due < nowMs && !allSigned && state !== 'COMMITTED');
  const nowPct = pct(nowMs);
  return {
    big, late, startLabel, startAt: new Date(start).toISOString(), releaseAt: new Date(rel).toISOString(),
    dueAt: Number.isFinite(due) ? new Date(due).toISOString() : null, duePct: Number.isFinite(due) ? pct(due) : null,
    nowPct, fillPct: Number.isFinite(due) ? Math.min(nowPct, pct(due)) : nowPct,
    over: Number.isFinite(due) && due < nowMs && !allSigned && state !== 'COMMITTED' ? { left: pct(due), width: Math.max(0, nowPct - pct(due)) } : null,
    signs: signed.map((s) => ({ label: s.label, at: s.at, pct: pct(s.ms) })), signedCount: signed.length, total,
  };
}

/**
 * The first lines a judge or a busy person reads: the decision (or that there is none yet), one sentence of why, and
 * who it is waiting for. Pure, built only from the board's own facts, so it never says more than the cards below.
 */
export function glanceFacts({ state, arbitration, depts = {}, signoffChain = null } = {}) {
  const closed = state === 'REJECTED';
  const chosen = arbitration?.chosen ?? null;
  const decision = closed ? 'closed' : state === 'COMMITTED' ? 'decided' : state === 'ESCALATED' ? 'escalated' : chosen ? 'proposed' : 'open';
  const text = typeof arbitration?.explanation === 'string' ? arbitration.explanation.trim() : '';
  const first = text ? (text.match(/^.*?[.!?](?=\s|$)/)?.[0] ?? text) : '';
  // The arbiter's own reason for this time; plans stored before it existed fall back to the first sentence.
  const reason = typeof arbitration?.why === 'string' && arbitration.why.trim() ? arbitration.why.trim() : first;
  const why = decision === 'proposed' || decision === 'decided' ? reason.slice(0, 320) : '';
  const entries = Object.entries(depts || {});
  const waitingFor = closed || decision === 'decided' ? []
    : entries.filter(([d, v]) => (state === 'PENDING_SIGNOFF' ? v !== 'ACK' && !queuedInChain({ state, depts, signoffChain }, d) : v === 'WAITING')).map(([d]) => d);
  return { decision, releaseAt: chosen?.release_at ?? null, why, waitingFor };
}

/**
 * The relationship map: the company goal(s) this launch supports (Teamwork Graph), the launch itself, every team that
 * must agree and how far each has got, and teams that a comment mentioned but nobody added (Teamwork Graph comments).
 * Pure, so it can be tested without a browser. The colours are the graph's: green = agreed, or requirements in while
 * they are being collected; amber = something is still owed (an answer, or an approval once a plan waits); red = said no;
 * gray dashed = mentioned in a comment, not part of this decision.
 */
export const RELATION_GOAL_STATE = Object.freeze({ ON_TRACK: 'on track', AT_RISK: 'at risk', OFF_TRACK: 'off track', PENDING: 'pending', DONE: 'done', PAUSED: 'paused' });
export function relationLayout({ goals = [], team = [], hints = [], state = null } = {}) {
  // A withdrawn or rejected proposal waits for nobody: unfinished teams turn gray instead of red.
  const closed = state === 'REJECTED';
  const status = (t) => (t.signoff === 'rejected' ? ['said no', 'red']
    : closed && t.signoff !== 'done' ? ['closed', 'gray']
    : t.signoff === 'done' ? ['agreed', 'green']
      : t.conditions === 'done' || t.signoff === 'draft' ? ['requirements in', state === 'PENDING_SIGNOFF' || t.signoff === 'draft' ? 'amber' : 'green']
        : ['waiting', 'amber']);
  const teams = (Array.isArray(team) ? team : []).filter((t) => t?.dept).map((t) => {
    const [label, color] = status(t);
    return { kind: 'team', key: t.dept, name: t.name || t.dept, label, color };
  });
  const inDecision = new Set(teams.map((t) => t.key));
  const mentioned = [];
  for (const x of Array.isArray(hints) ? hints : []) {
    if (!x?.dept || inDecision.has(x.dept) || mentioned.some((m) => m.key === x.dept)) continue;
    mentioned.push({ kind: 'mentioned', key: x.dept, name: x.name || x.dept, label: 'mentioned in a comment', color: 'gray' });
  }
  const goalNodes = (Array.isArray(goals) ? goals : []).filter((g) => g?.name).slice(0, 2).map((g) => ({
    name: g.name,
    state: RELATION_GOAL_STATE[g.state] ?? null,
    due: /^\d{4}-\d\d-\d\d$/.test(g.dueDate ?? '') ? g.dueDate : null,
    viaParent: g.via === 'parent',
  }));
  return {
    goals: goalNodes,
    teams: [...teams, ...mentioned],
    waitingFor: closed ? [] : teams.filter((t) => t.label !== 'agreed').map((t) => t.name),
    allAgreed: teams.length > 0 && teams.every((t) => t.label === 'agreed'),
    closed,
  };
}

/**
 * Deadlines that have passed and that the server settles when the board is read (service._overdue: a COLLECTING
 * proposal's collection deadline, a PENDING_SIGNOFF proposal's sign-off deadline, and the open requests of a
 * collecting proposal). Each key names one deadline of one state and round, so a panel asks for a full read once per
 * deadline: an ESCALATED proposal keeps its old sign-off time but nothing is left to settle, and asking again every few
 * seconds would read the whole board for as long as the panel stays open. Pure, so it can be tested without a browser.
 */
export const SETTLED_BY_SERVER = Object.freeze(['COLLECTING', 'PENDING_SIGNOFF']);
export function overdueKeys(proposals, nowMs) {
  const at = (iso) => (iso ? new Date(iso).getTime() : null);
  const keys = [];
  for (const p of proposals || []) {
    if (!SETTLED_BY_SERVER.includes(p.state)) continue;
    const d = at(p.dueAt || p.collectDueAt || p.signoffDueAt);
    if (d != null && nowMs >= d) keys.push(`${p.proposalId}:${p.state}:${p.round}:${d}`);
    if (p.state !== 'COLLECTING') continue;
    for (const r of p.requests || []) {
      const rd = r.status === 'OPEN' ? at(r.dueAt) : null;
      if (rd != null && nowMs >= rd) keys.push(`${p.proposalId}:req:${r.requestId}:${rd}`);
    }
  }
  return keys;
}

/**
 * Dates and times are written in English whatever the browser's language (the app's text is English; a zh-TW
 * browser would otherwise mix Chinese month names into the panel). The time zone is still the viewer's own.
 */
export const UI_LOCALE = 'en-US';

/**
 * Plain names for the built-in checks (same table as src/core/checkLabels.js; this file has no imports so it can be
 * loaded on its own, and test/check.labels.test.js keeps the two equal).
 */
export const CHECK_LABELS = Object.freeze({
  key_rotation: 'Key rotation',
  gdpr_impact_review: 'GDPR impact review',
  dpia: 'Data protection impact assessment (DPIA)',
  pen_test: 'Penetration test',
  backup_verification: 'Backup verification',
  dependency_scan: 'Dependency scan',
  secret_leak_check: 'Secret leak check',
  brand_review: 'Brand and copy review',
  pricing_approval: 'Pricing approval',
  launch_announcement: 'Launch announcement ready',
  support_readiness: 'Support readiness (help articles and team briefing)',
  content_review: 'Content cross-review',
  final_cut_review: 'Final cut review',
  subtitle_proofread: 'Subtitle proofreading by a person',
  review_note: 'Review evidence',
});
/** The kinds of condition the panel has a form for, in the order shown. */
const FORM_KINDS = ['release_window', 'required_checks', 'review_requirement'];
export const RSTAT = Object.freeze({ as_planned: ['Released as planned', 'green'], late: ['Released late', 'amber'], rolled_back: ['Rolled back', 'red'] });
// a video recorded before its planned time is "Published early" everywhere the result is named.
const resultWords = (r) => (r.early && r.result === 'as_planned' ? ['Published early', 'green'] : RSTAT[r.result] || [r.label, 'gray']);

export function checkName(key) {
  if (typeof key !== 'string' || !key) return String(key ?? '');
  if (Object.prototype.hasOwnProperty.call(CHECK_LABELS, key)) return CHECK_LABELS[key];
  const words = key.replace(/_/g, ' ');
  return words.charAt(0).toUpperCase() + words.slice(1);
}

/** Only web links are shown as links (evidence URLs come from people). */
export const isWebUrl = (u) => typeof u === 'string' && /^https?:\/\/[^\s]+$/i.test(u);

// ---- words people read (2026-12-01, layout v3) ----------------------------------------------------------------------
/** Engineering words in sentences the backend wrote, in the words an office reader uses. */
const PLAIN_WORDS = [
  [/\bdeterministic arbitration\b/gi, 'fixed rules'], [/\barbitration record\b/gi, 'plan record'], [/\barbitrat(?:ion|ed|es|e|or)\b/gi, 'rules'], [/\barbiter\b/gi, 'rules'], [/\bdeterministic\b/gi, 'fixed'],
  [/\bproposals\b/gi, 'requests'], [/\bproposal\b/gi, 'request'],
  [/\bhard (?:conditions|constraints)\b/gi, 'must-have requirements'], [/\bhard (?:condition|constraint)\b/gi, 'must-have requirement'],
  [/\b(?:conditions|constraints)\b/gi, 'requirements'], [/\b(?:condition|constraint)\b/gi, 'requirement'],
  [/\brelease[ _-]window\b/gi, 'timing'],
  [/\bsigned off\b/gi, 'approved'], [/\bsign[- ]?offs\b/gi, 'approvals'], [/\bsign[- ]?off\b/gi, 'approval'],
  [/\bescalated to\b/gi, 'sent to'], [/\bescalated\b/gi, 'sent to a person'], [/\bescalations?\b/gi, 'decision'], [/\bescalate\b/gi, 'send to a person'],
  [/\bscope changes\b/gi, 'team changes'], [/\bscope change\b/gi, 'team change'], [/\bscope answer\b/gi, 'team-change answer'],
  [/\baudit chain\b/gi, 'record'],
  [/\brejected the plan\b/gi, 'sent the plan back'], [/\ba rejection\b/gi, 'a send-back'],
  // Server refusals a person can meet on screen.
  [/\bcaller is not a member of any Concordia department\b/gi, 'You do not have a Concordia role yet'],
  [/\bcaller is not a Concordia administrator\b/gi, 'Only a Concordia administrator can do this'],
  [/\bcaller is not a participant of this (?:proposal|request)\b/gi, 'You are not part of this request'],
];
const keepCase = (found, word) => (/^[A-Z]/.test(found) ? word.charAt(0).toUpperCase() + word.slice(1) : word);
// ...or typed by a person and set at the end of the app's own sentence ("…; last reject by director: <their words>",
// "… proposed a scope change affecting Director: remove director — <their words>").
// The panel cuts a sentence again after it has made it plain, so the plain form ("team change") is known too.
// No lookbehind: a browser that cannot read one would not load the panel at all.
const TYPED = /(“[^”]*”|"[^"]*")|last reject by [\w-]{1,40}: |(?:(?:scope|team) change affecting|Scope changed:)[^—]{0,300} — /g;
/** The sentence cut into parts: even ones are the app's own words, odd ones a person's words, never to be changed. */
export function splitTyped(text) {
  const s = String(text ?? '');
  const parts = [];
  let from = 0;
  for (const m of s.matchAll(TYPED)) {
    const end = m.index + m[0].length;
    if (m[1]) { parts.push(s.slice(from, m.index), m[1]); from = end; continue; }
    if (end < s.length) { parts.push(s.slice(from, end), s.slice(end)); from = s.length; }
    break;
  }
  parts.push(s.slice(from));
  return parts;
}
/**
 * Plain words for a sentence the backend composed. What stands in quotation marks was written by a person (a title, a
 * quote, a question, a reason) and is never changed. Record ids are never shown. With `names` ({ key: name }), department
 * keys become names too (error messages and escalation reasons name departments by key).
 */
export function plainText(text, names = null) {
  return splitTyped(text).map((part, i) => {
    if (i % 2) return part;
    let out = part.replace(/\b(?:prp|arb|req|sig|sug|evt|scp)_[A-Za-z0-9-]{4,}\b/g, 'this item');
    for (const [re, word] of PLAIN_WORDS) out = out.replace(re, (m) => keepCase(m, word));
    if (names) for (const [key, name] of Object.entries(names)) out = out.replace(new RegExp(`(?<![\\w-])${key}(?![\\w-])`, 'g'), name);
    return out;
  }).join('');
}

/** A UTC moment written inside a backend sentence, either "2026-12-01T08:00:00Z" or "2026-12-01 08:00 UTC". */
export const UTC_IN_TEXT = /(\d{4}-\d\d-\d\d(?:T\d\d:\d\d(?::\d\d(?:\.\d+)?)?Z| \d\d:\d\d UTC))/;
export const utcToIso = (found) => (found.endsWith('UTC') ? `${found.slice(0, 10)}T${found.slice(11, 16)}:00Z` : found);
/** The sentence cut at every UTC moment the app wrote (odd parts); a time a person typed stays as they typed it. */
export const splitTimes = (text) => splitTyped(text).reduce((out, part, i) => {
  const [first, ...rest] = i % 2 ? [part] : part.split(UTC_IN_TEXT);
  out[out.length - 1] += first;
  out.push(...rest);
  return out;
}, ['']);
/** The sentence with every UTC moment of the app's own rewritten by `format` (the viewer's own clock). */
export const localizeUtc = (text, format) => splitTimes(text).map((part, i) => (i % 2 ? format(utcToIso(part)) : part)).join('');

/** The first sentence of a text, cut to `words` words: the summary line of something longer. */
export function firstSentence(text, words = 12) {
  const t = String(text ?? '').trim();
  const first = t.match(/^.*?[.!?](?=\s|$)/)?.[0] ?? t;
  const list = first.split(/\s+/);
  return list.length > words ? `${list.slice(0, words).join(' ')}…` : first;
}

// ---- the picture of one request: pure models ------------------------------------------------------------------------
/**
 * The five steps of a release and where it stands. Each note is a list of parts: text, or { at } for a moment the panel
 * writes on the viewer's clock. A rejected or withdrawn request has no steps.
 *   names: { dept: name }; opener: how to call the person who opened it; releaseAt; result: the recorded release result;
 *   handoffs: { dept: { to, since } } for drafted approvals sent to a named approver
 */
export function stepsModel(p = {}, { names = {}, opener = '', releaseAt = null, result = null, humanDepts = [], handoffs = {}, now = Date.now(), partyWords = (t) => t } = {}) {
  if (p.state === 'REJECTED') return [];
  const depts = p.requiredDepts ?? [];
  const status = p.depts ?? {};
  const total = depts.length;
  const nm = (d) => names[d] ?? d;
  const list = (ds) => `${ds.slice(0, 2).map(nm).join(', ')}${ds.length > 2 ? ` +${ds.length - 2}` : ''}`;
  const missing = depts.filter((d) => status[d] === 'WAITING');
  const inCount = total - missing.length;
  const unapproved = depts.filter((d) => status[d] !== 'ACK');
  const acks = total - unapproved.length;
  // In a sign-off chain only the current role is waited for.
  const waitingNow = unapproved.filter((d) => !queuedInChain(p, d));
  const decided = p.state === 'COMMITTED';
  const current = { COLLECTING: 1, SCOPE_PENDING: 1, ESCALATED: 2, ARBITRATED: 2, PENDING_SIGNOFF: 3, COMMITTED: result ? 5 : 4 }[p.state] ?? 0;
  const checks = (p.outcome?.plan?.tasks ?? []).filter((t) => t.kind === 'check');
  const proven = checks.filter((t) => (p.evidence ?? []).some((e) => e.check === String(t.id).split(':').at(-1))).length;
  const legal = humanDepts.filter((d) => depts.includes(d));
  // Sent to a named approver: who holds it, and what comes after them (a decision-maker once the time has passed).
  const held = unapproved.filter((d) => handoffs[d]);
  const rest = unapproved.filter((d) => d !== held[0]);
  const holding = held.length ? [` · Sent to ${handoffs[held[0]].to}`, ` · then ${Date.parse(p.dueAt ?? '') < now ? 'decision-maker' : rest.length ? list(rest) : 'release'}`] : null;
  const notes = [
    [opener, opener && p.createdAt ? ' · ' : '', p.createdAt ? { at: p.createdAt, day: true } : ''],
    missing.length ? [`${inCount} of ${total} in`, current === 1 ? ` · waiting: ${list(missing)}` : ''] : [`all ${total} in`],
    [p.state === 'ESCALATED' ? 'needs a person' : p.state === 'SCOPE_PENDING' ? 'team change open' : current > 2 ? 'time picked' : 'rules pick'],
    current >= 3 ? [`${acks} of ${total} approved`, ...(current === 3 && holding ? holding : [current === 3 && waitingNow.length ? ` · waiting: ${list(waitingNow)}` : ''])]
      : [legal.length ? (legal.length === total ? 'each in person' : `${list(legal)} in person`) : partyWords('every department')],
    decided
      ? [result ? result : releaseAt ? { at: releaseAt } : 'decided', checks.length ? ` · ${proven} of ${checks.length} checks have a link` : '']
      : ['then the result'],
  ];
  // "Released" is said only once the release time has passed (or somebody recorded how it went); until then "Release".
  const released = Boolean(result) || (decided && Date.parse(releaseAt ?? '') <= now);
  return ['Opened', 'Requirements', 'Plan', 'Approval', released ? 'Released' : 'Release'].map((name, i) => {
    // A step that was passed over (sent to a person before everyone answered) is not ticked.
    const skipped = (i === 1 && missing.length > 0) || (i === 3 && !decided);
    const state = i === current ? 'now' : i < current && !skipped ? 'done' : 'next';
    return { key: ['opened', 'requirements', 'plan', 'approval', 'release'][i], name, state, word: state === 'done' ? 'done' : state === 'now' ? 'current step' : 'not yet', note: notes[i].filter((x) => x !== '') };
  });
}

/** Compact step summary for narrow panels (< 560px): one line with active step and done count, full list when opened. */
export function stepsCompactModel(steps = []) {
  const list = Array.isArray(steps) ? steps : [];
  const total = list.length;
  const done = list.filter((s) => s.state === 'done').length;
  const nowIdx = list.findIndex((s) => s.state === 'now');
  const activeIdx = nowIdx >= 0 ? nowIdx : Math.max(0, total - 1);
  const active = list[activeIdx] ?? null;
  const stepNum = total ? activeIdx + 1 : 0;
  const summary = active ? `Stage ${stepNum} of ${total}: ${active.name} · ${done} done` : '';
  const srFull = list.map((s, i) => `${i + 1}. ${s.name} (${s.word})`).join(', ');
  return { stepNum, total, done, active, summary, srFull, steps: list };
}

/**
 * The confluence picture: every department, what has arrived from it, and the one release time they flow into.
 * Pure, from the board's facts and the blocker list (pipelineModel decides the release and its label), so the picture
 * never says more than the cards below it. Null for a rejected or withdrawn request.
 */
export function confluenceModel(p = {}, stuck = null, nowMs = Date.now(), { names = {}, releaseAt = p.releaseAt ?? null, hot = null, letters = {}, handoffs = {}, partyWords = (t) => t } = {}) {
  const base = pipelineModel({ ...p, releaseAt }, stuck, nowMs);
  if (!base) return null;
  const decided = p.state === 'COMMITTED';
  const owed = new Map();
  for (const b of decided ? [] : stuck?.blockers ?? []) if (b.dept && !owed.has(b.dept)) owed.set(b.dept, b);
  const SINCE = { conditions: 'owes', signoff: 'owes approval', confirm: 'confirm draft', answer: 'owes answer', scope: 'owes answer' };
  const nodes = (p.requiredDepts ?? []).map((dept) => {
    const st = p.depts?.[dept];
    const b = owed.get(dept);
    let kind, status;
    if (decided) [kind, status] = ['in', 'approved'];
    else if (b) [kind, status] = b.noOne ? ['nobody', 'nobody listed'] : b.kind === 'confirm' ? ['draft', 'confirm draft'] : ['owed', SINCE[b.kind] ?? 'owes'];
    else if (st === 'REJECT') [kind, status] = ['rejected', 'said no'];
    else if (st === 'ACK') [kind, status] = ['in', 'approved'];
    else if (st === 'DRAFT') [kind, status] = ['draft', 'confirm draft'];
    else if (queuedInChain(p, dept)) [kind, status] = ['none', 'waits for its turn'];
    else if (st === 'SUBMITTED') [kind, status] = p.state === 'PENDING_SIGNOFF' ? ['owed', 'owes approval'] : ['in', 'sent'];
    else if (p.state === 'ESCALATED') [kind, status] = ['none', 'sent nothing'];
    else [kind, status] = ['owed', 'owes'];
    const person = b?.people?.[0];
    // A drafted approval sent to a named approver: the node says who holds it and for how long.
    const handed = !decided && handoffs[dept] && kind !== 'in' && kind !== 'rejected' && kind !== 'nobody' ? handoffs[dept] : null;
    if (handed) [kind, status] = ['draft', `Sent to ${handed.to}`];
    const hours = handed ? Math.max(0, (nowMs - Date.parse(handed.since ?? '')) / 3_600_000) : NaN;
    const held = !Number.isFinite(hours) ? null : hours < 1 ? 'less than an hour' : hours < 48 ? `${Math.floor(hours)} h` : `${Math.floor(hours / 24)} days`;
    return {
      dept, name: names[dept] ?? dept, kind, status, ...(handed ? { sentTo: handed.to } : {}),
      mark: { in: '✓', owed: '…', nobody: '!', draft: '✎', rejected: '×', none: '–' }[kind],
      tone: { in: 'green', owed: 'amber', nobody: 'red', draft: 'purple', rejected: 'red', none: 'gray' }[kind],
      waited: handed ? held : b?.waited ?? null,
      actor: person && !handed ? { name: person.name ?? null, you: Boolean(person.you), more: Math.max(0, (b.peopleCount ?? 1) - 1) } : null,
      hot: hot === dept,
      letters: letters[dept] ?? [],
    };
  });
  const hold = decided ? null : stuck?.hold ?? null;
  const at = base.release.at;
  const label = decided ? 'Decided' : p.state === 'ESCALATED' ? 'Needs a person' : hold?.conflict ? 'No time fits'
    : !at ? 'No time yet' : p.state === 'PENDING_SIGNOFF' && releaseAt ? 'Proposed' : hold?.provisional ? 'Earliest' : 'Planned';
  const center = { tone: base.release.tone, label, at };
  const done = nodes.filter((x) => x.kind === 'in').length;
  // What the ring counts: approvals once a plan waits for them, otherwise the departments that have answered.
  const unit = decided || p.state === 'PENDING_SIGNOFF' ? 'approved' : 'in';
  const summary = `${partyWords(`${done} of ${nodes.length} departments ${unit}.`)} ${nodes.map((x) => `${x.name}: ${x.status}`).join('; ')}. Release: ${label.toLowerCase()}.`;
  return { nodes, center, done, unit, total: nodes.length, runway: base.runway, waiting: nodes.filter((x) => x.kind !== 'in').map((x) => x.name), summary };
}

/** Where the graph is drawn two-sided (departments left and right of the release); narrower panels stack it. */
export const TWO_SIDED_FROM = 700;
const mid = (a, b, t) => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
/** The two halves of a cubic curve cut at t (de Casteljau). */
export function splitCurve([p0, p1, p2, p3], t) {
  const a = mid(p0, p1, t), b = mid(p1, p2, t), c = mid(p2, p3, t);
  const d = mid(a, b, t), e = mid(b, c, t), f = mid(d, e, t);
  return [[p0, a, d, f], [f, e, c, p3]];
}
const num1 = (n) => Math.round(n * 10) / 10;
const pathOf = ([a, b, c, d]) => `M${num1(a[0])} ${num1(a[1])} C${num1(b[0])} ${num1(b[1])} ${num1(c[0])} ${num1(c[1])} ${num1(d[0])} ${num1(d[1])}`;
/**
 * The lines of one department, by what has arrived: a full line reaches the release; an owed line stops half way at an
 * open circle and goes on faint and dotted; nobody to ask stops short; a refusal stops at a cross.
 */
function lineOf(kind, curve) {
  if (kind === 'in') return { segments: [{ d: pathOf(curve), style: 'in' }], stop: null };
  if (kind === 'none') return { segments: [{ d: pathOf(curve), style: 'rest' }], stop: null };
  const [head, tail] = splitCurve(curve, kind === 'nobody' ? 0.35 : 0.5);
  const end = head[3];
  const segments = [{ d: pathOf(head), style: kind }];
  if (kind === 'owed' || kind === 'draft') segments.push({ d: pathOf(tail), style: 'rest' });
  return { segments, stop: { x: num1(end[0]), y: num1(end[1]), style: kind, mark: { owed: '', draft: '✎', nobody: '!', rejected: '×' }[kind] } };
}
/** Coordinates for a panel `width` pixels wide. */
export function confluenceLayout(model, width) {
  const nodes = model?.nodes ?? [];
  if (!(width >= TWO_SIDED_FROM)) {
    return { mode: 'one', width: 44, height: 20, nodes: nodes.map((x) => ({ ...x, ...lineOf(x.kind, [[2, 10], [15, 10], [29, 10], [42, 10]]) })) };
  }
  const W = Math.round(width), cardW = Math.round(Math.min(250, Math.max(190, W * 0.27))), coreW = 190, rowH = 98;
  const leftCount = Math.ceil(nodes.length / 2);
  const H = Math.max(216, Math.max(leftCount, nodes.length - leftCount) * rowH + 12);
  const placed = nodes.map((x, i) => {
    const left = i < leftCount;
    const k = left ? i : i - leftCount, count = left ? leftCount : nodes.length - leftCount;
    const y = Math.round((H * (k + 0.5)) / count);
    const from = left ? cardW + 8 : W - cardW - 8;
    const to = left ? (W - coreW) / 2 : (W + coreW) / 2;
    const m = (from + to) / 2;
    return { ...x, side: left ? 'left' : 'right', x: left ? 8 : W - cardW - 8, y, ...lineOf(x.kind, [[from, y], [m, y], [m, H / 2], [to, H / 2]]) };
  });
  return { mode: 'two', width: W, height: H, cardWidth: cardW, core: { x: (W - coreW) / 2, width: coreW, y: H / 2 }, nodes: placed };
}

// ---- all releases: the route chart -----------------------------------------------------------------------------------
const DAY = 86_400_000;
export const ROUTE_LIMIT = 15;
/** One row's few words: where it stands, or why it is stuck. */
function routeStatus(x, nowMs) {
  if (x.infeasible) return 'No time fits';
  if (x.rework) return 'Waiting for a new version';
  if (x.stuck) {
    if (x.stuckWhy === 'nobody') return 'Stuck: nobody listed';
    if (x.stuckWhy === 'overdue') return 'Stuck: overdue';
    if (x.stuckWhy === 'person') return 'Needs a person';
    if (x.stuckWhy === 'stalled') return x.reopened ? 'Stalled: re-opened' : 'Stalled: nobody owes';
    const since = Date.parse(x.oldestOwed?.since ?? '');
    return Number.isFinite(since) ? `Stuck: ${Math.max(1, Math.floor((nowMs - since) / DAY))}d` : 'Stuck';
  }
  if (x.followUp) return 'No result yet';
  return { COMMITTED: 'Decided', ESCALATED: 'Needs a person', SCOPE_PENDING: 'Team change', PENDING_SIGNOFF: 'Waiting for approval', COLLECTING: 'Collecting' }[x.state] ?? 'In progress';
}
/**
 * The overview of every release from listUpcoming's rows: the counts, one lane per release on a shared time axis that
 * starts now, and what waits for this person. `filter` is 'all', 'stuck', 'mine' or 'soon' (releasing within 7 days).
 */
export function routeModel(data, nowMs, { filter = 'all', limit = ROUTE_LIMIT } = {}) {
  const items = Array.isArray(data?.items) ? data.items : [];
  const at = (iso) => { const t = Date.parse(iso ?? ''); return Number.isFinite(t) ? t : null; };
  const latest = Math.max(nowMs + 7 * DAY, ...items.flatMap((x) => [at(x.releaseAt), at(x.deadline)]).filter((t) => t != null));
  const end = Math.min(latest + DAY / 2, nowMs + 60 * DAY);
  const place = (t) => Math.max(0, Math.min(1, (t - nowMs) / (end - nowMs)));
  const rows = items.map((x) => {
    const release = at(x.releaseAt);
    const diamond = release == null ? null : place(release);
    const stuck = Boolean(x.stuck), infeasible = Boolean(x.infeasible);
    let line;
    // Without a date there is no place on the time axis to draw to: the lane says so in words instead.
    if (infeasible) line = { kind: 'infeasible', to: 1 };
    else if (diamond == null) line = { kind: 'nodate', to: 0 };
    else if (stuck) line = { kind: 'stuck', to: diamond / 2 };
    else line = { kind: x.decided ? 'decided' : 'proposed', to: diamond };
    return {
      proposalId: x.proposalId, issueKey: x.issueKey, title: x.title, state: x.state, decided: Boolean(x.decided),
      releaseAt: x.releaseAt ?? null, dueAt: x.dueAt ?? null, reason: x.reason ?? null, reasonByPerson: Boolean(x.reasonByPerson),
      status: routeStatus(x, nowMs), stuck, infeasible, mine: Boolean(x.waitingOnYou), followUp: Boolean(x.followUp),
      dots: Array.isArray(x.deptStates) ? x.deptStates : (x.departments ?? []).map((dept) => ({ dept, state: 'unknown' })),
      ...(Array.isArray(x.signedDepts) ? { signed: x.signedDepts } : {}),
      diamond, line,
    };
  });
  const soon = (r) => { const t = at(r.releaseAt); return t != null && t >= nowMs - DAY && t <= nowMs + 7 * DAY; };
  const counts = {
    moving: rows.filter((r) => !r.decided).length,
    stuck: rows.filter((r) => r.stuck || r.infeasible).length,
    mine: rows.filter((r) => r.mine).length,
    soon: rows.filter(soon).length,
    total: rows.length,
    decided: rows.filter((r) => r.decided).length,
  };
  // The worst first: no time fits, nobody to ask, overdue, needs a person, otherwise stuck, then what waits for this person
  // and the releases still without a result; else as sent.
  const rank = (r) => (r.infeasible ? 0 : r.status === 'Stuck: nobody listed' ? 1 : r.status === 'Stuck: overdue' ? 2 : r.status === 'Needs a person' ? 2.5 : r.stuck ? 3 : r.mine ? 4 : r.followUp ? 4.5 : 5);
  const wanted = rows.filter((r) => (filter === 'stuck' ? r.stuck || r.infeasible : filter === 'mine' ? r.mine : filter === 'soon' ? soon(r) : true)).sort((a, b) => rank(a) - rank(b));
  const needs = items.filter((x) => x.waitingOnYou).map((x) => {
    const mineItems = Array.isArray(x.yourTurn) ? x.yourTurn : [];
    const due = mineItems.map((y) => at(y.dueAt)).filter((t) => t != null).sort((a, b) => a - b)[0] ?? at(x.dueAt);
    const since = mineItems.map((y) => at(y.since)).filter((t) => t != null).sort((a, b) => a - b)[0] ?? at(x.oldestOwed?.since);
    const what = mineItems[0]?.what ?? null;
    return {
      proposalId: x.proposalId, issueKey: x.issueKey, title: x.title, dueAt: due == null ? null : new Date(due).toISOString(),
      // How much of the time to answer has gone (1 = all of it).
      used: due != null && since != null && due > since ? Math.max(0, Math.min(1, (nowMs - since) / (due - since))) : null,
      late: due != null && due < nowMs,
      action: what === 'rework' ? 'New version' : what === 'signoff' || what === 'confirm' ? 'Approve' : what === 'decision' ? 'Decide' : what === 'review' ? 'Review' : 'Answer',
    };
  }).sort((a, b) => (a.dueAt && b.dueAt ? a.dueAt.localeCompare(b.dueAt) : Number(!a.dueAt) - Number(!b.dueAt)));
  const departments = [...new Set(rows.flatMap((r) => r.dots.map((d) => d.dept)))];
  // One tick a day along the axis (one a week on a long one).
  const every = (end - nowMs) / DAY > 21 ? 7 : 1;
  const ticks = [];
  for (let d = every; nowMs + d * DAY < end; d += every) ticks.push(place(nowMs + d * DAY));
  return { now: nowMs, end, ticks, counts, rows: wanted.slice(0, limit), more: Math.max(0, wanted.length - limit), needs, departments, filter };
}

/** The address an outside assistant connects to: this app's own id, read from the panel's context (never typed or
 *  hard-coded). The id format is not documented, so anything else gives no link rather than a wrong one. */
export function connectLink(localId) {
  const m = /^ari:cloud:ecosystem::extension\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\//i.exec(String(localId ?? ''));
  return m ? `https://mcp.atlassian.com/forge/${m[1].toLowerCase()}` : null;
}

/**
 * What the connect card says to this person: which of their roles the assistant is for (the one whose turn it is, else
 * their next unsigned one), whether it may draft now, and only their own seat. An administrator with no signing role
 * gets the site switch alone; everyone else without an unsigned role gets no card.
 */
export function connectPlan({ proposalId, issueKey = null, steps = [], mine = new Set(), seats = {}, me = null, admin = false, nameOf = (d) => d }) {
  const open = steps.filter((st) => mine.has(st.dept) && st.status !== 'signed');
  if (!open.length) return admin && !steps.some((st) => mine.has(st.dept)) ? { adminOnly: true } : null;
  const target = open.find((st) => st.active) ?? open[0];
  const waitingFor = steps.find((st) => st.active);
  const myTurn = Boolean(target.active);
  const roleName = nameOf(target.dept);
  const where = `Concordia request ${proposalId}${issueKey ? ` (${issueKey})` : ''} for the role ${target.dept} (${roleName})`;
  const seat = seats[target.dept] ?? null;
  const mySeat = seat && seat.accountId === me ? seat : null;
  return {
    adminOnly: false, dept: target.dept, roleName, myTurn, mySeat, taken: Boolean(seat && !mySeat),
    say: myTurn
      ? `Join as my assistant on ${where} and draft my sign-off. Do not approve: I will confirm it in Jira.`
      : `Join as my assistant on ${where}. Do not draft or approve a sign-off yet: it is not my turn.`,
    after: myTurn
      ? 'It prepares a draft. You approve it here.'
      : `${waitingFor ? `Waiting for ${nameOf(waitingFor.dept)} first.` : 'Sign-off has not started.'} Ask for the draft when it is your turn.`,
  };
}

export function start({ invoke, preview = null, subscribe = null, currentIssue = null, currentAccount = null, openLink = null, notify = null, openIssue = null, appRef = null }) {

  const params = new URLSearchParams(location.search);
  const PREVIEW = Boolean(preview);
  const theme = params.get('theme') || preview?.theme; // 'dark' | 'light' (Jira sets this itself, see main.js)
  if (theme === 'dark' || theme === 'light') document.documentElement?.setAttribute('data-color-mode', theme);
  // The viewer's own light/dark choice (design 2026-12-04): Auto follows Jira; Light or Dark is kept in this browser only.
  const MODE_KEY = 'concordia:colorMode';
  const MODES = { auto: ['Auto', 'contrast', 'Follows Jira'], light: ['Light', 'sun', 'Always light'], dark: ['Dark', 'moon', 'Always dark'] };
  let uiMode = (() => { try { const v = localStorage.getItem(MODE_KEY); return v === 'light' || v === 'dark' ? v : 'auto'; } catch { return 'auto'; } })();
  const applyMode = () => { const r = document.documentElement; if (!r) return; if (uiMode === 'auto') r.removeAttribute?.('data-ui-mode'); else r.setAttribute?.('data-ui-mode', uiMode); };
  applyMode();

  // An outside link: through Forge's router in Jira (external-link prompt), a new tab when previewing offline.
  function extLink(url, text, cls) {
    if (!isWebUrl(url)) return h('span', {}, text);
    return h('a', { href: url, class: cls, target: '_blank', rel: 'noopener noreferrer', onclick: (e) => { if (openLink) { e.preventDefault(); Promise.resolve(openLink(url)).catch(() => {}); } } }, text);
  }

  // ---- backend: `invoke(functionKey, payload)` is @forge/bridge's invoke in Jira (see main.js),
  // or a stand-in when previewing offline. Never throws: errors come back in the same shape as the backend's.
  async function call(name, payload = {}) {
    try {
      return await invoke(name, payload);
    } catch (e) {
      // Inside Jira a thrown call means the connection or Jira did not answer: say that, not "open it from Jira".
      return { ok: false, error: { code: 'E_BRIDGE', message: String(e?.message ?? e).slice(0, 200), hint: 'Check your connection, then press Retry.' } };
    }
  }

  // ---- tiny DOM helper (text nodes only, never HTML strings, so user text cannot inject markup) -----
  function h(tag, attrs, ...kids) {
    const el = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs || {})) {
      if (k.startsWith('aria-') && typeof v === 'boolean') { el.setAttribute(k, String(v)); continue; } // aria-selected="false" must be written; "" means nothing
      if (v === false || v == null) continue;
      if (k === 'class') el.className = v;
      else if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
      else if (k === 'style') el.style.cssText = v;
      else if (k === 'value') el.value = v;
      else el.setAttribute(k, v === true ? '' : v);
    }
    // Any depth: a list of lists of nodes was written to the page as "[object HTMLSpanElement]" (2026-12-04).
    for (const kid of kids.flat(Infinity)) if (kid != null && kid !== false) el.append(kid.nodeType ? kid : document.createTextNode(String(kid)));
    return el;
  }
  const svgEl = (tag, attrs, ...kids) => {
    const el = document.createElementNS('http://www.w3.org/2000/svg', tag);
    for (const [k, v] of Object.entries(attrs || {})) { if (k === 'style') el.style.cssText = v; else el.setAttribute(k, v); }
    for (const kid of kids.flat()) if (kid != null) el.append(kid.nodeType ? kid : document.createTextNode(String(kid)));
    return el;
  };

  // ---- state ----------------------------------------------------------------------------------
  const S = { lastInput: Date.now(), paused: false, looping: false, quiet: 0, zoom: 1, openOnly: false, w: 1000, view: 'auto', skew: 0, net: 'ok', lastOk: 0, loaded: false, seenAct: new Set(), fresh: new Set(), sig: '', pending: false, section: 'now', dept: new Map(), shown: new Map(), changed: new Map(), moved: null, filter: 'all', allRows: false, picked: new Map(), tab: ['access', 'upcoming'].includes(params.get('tab') || preview?.defaultTab) ? (params.get('tab') || preview?.defaultTab) : 'board', board: null, members: null, selected: null, busy: false, toast: null, search: [] };
  const app = document.getElementById('app');
  const time = (iso) => (iso ? new Date(iso).getTime() : null);
  const now = () => Date.now() + (S.skew || 0); // server clock, so every viewer agrees on “now”
  const fmt = (iso) => (iso ? new Date(iso).toLocaleString(UI_LOCALE, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' }) : 'no date');
  // Words said in more than one place (the button and the relay head; the seat card and the chain card) live here once.
  const APPROVE_LABEL = { plan: 'Approve plan', draft: 'Confirm approval' };
  // Small "?" that shows a short explanation on hover, keyboard focus or tap (Esc closes). The text stays in the page so readers and tests find it.
  let tipN = 0;
  const tip = (text) => {
    const id = `tip${++tipN}`;
    const bubble = h('span', { class: 'bubble', role: 'tooltip', id, 'data-wc': 'skip' }, text);
    const wrap = h('span', { class: 'tip' });
    // The bubble opens to the left when its right edge would leave the window (the "?" at the right end of a card).
    const place = () => { const r = wrap.getBoundingClientRect?.(); const w = typeof window !== 'undefined' ? window.innerWidth : 0; if (r && w) wrap.classList.toggle('end', r.left + Math.min(260, w * 0.8) > w - 8); };
    const q = h('button', { class: 'q', type: 'button', 'aria-describedby': id, 'aria-label': 'Help', onclick: () => { place(); wrap.classList?.toggle?.('open'); wrap.classList?.remove?.('shut'); } }, '?');
    wrap.addEventListener?.('mouseenter', place);
    wrap.addEventListener?.('focusin', place);
    // After Esc the bubble stays shut until the pointer or the focus leaves: the button keeps focus, and focus alone would show it again.
    wrap.addEventListener?.('mouseleave', () => wrap.classList.remove('shut'));
    wrap.addEventListener?.('focusout', () => wrap.classList.remove('shut'));
    wrap.append(q, bubble);
    return wrap;
  };
  document.addEventListener?.('keydown', (e) => {
    if (e.key !== 'Escape') return;
    for (const t of document.querySelectorAll?.('.tip') ?? []) { if (t.classList.contains('open') || t.matches?.(':hover, :focus-within')) t.classList.add('shut'); t.classList.remove('open'); }
  });
  const SEAT_EXPLAIN = 'Assistant: it gathers progress and checks this step’s evidence. Only the person in this role approves.';
  const RELAY_DOT = { you: 'Waiting for you', waiting: 'Waiting', back: 'Sent back', stuck: 'Needs a decision', done: 'Done', taken: 'Taken back' };
  const STEP_WORD = { signed: 'Signed', waiting: 'Waiting' };
  // A seated assistant whose fixed checks passed and whose approval draft waits for the person (2026-12-06: shown in the
  // relay head, the seat map and the approval card with the same words).
  const SEAT_READY = 'Verified · ready';
  const VERIFIED_BY = 'Verified by ';
  const seatReady = (seat) => Boolean(seat && seat.state === 'draft_ready' && seat.verified);
  const agentName = (seat) => seat?.agentLabel || 'Agent';
  // Hours and minutes only, for the short grey word under a relay step ("Signed 11:34").
  const hm = (iso) => new Date(iso).toLocaleTimeString(UI_LOCALE, { hour: '2-digit', minute: '2-digit' });
  const fmtDay = (iso) => (iso ? new Date(iso).toLocaleDateString(UI_LOCALE, { month: 'short', day: 'numeric' }) : 'no date');
  // Every time in the panel is the viewer's own clock; the same moment in UTC is only in the tooltip.
  const utc = (iso) => { const t = new Date(iso); if (Number.isNaN(t.getTime())) return ''; const u = t.toISOString(); return `${u.slice(0, 10)} ${u.slice(11, 16)} UTC`; };
  const tm = (iso, text) => (iso ? h('time', { datetime: iso, title: utc(iso) }, text ?? fmt(iso)) : h('span', { class: 'muted' }, 'no date'));
  // Backend sentences carry UTC moments ("…Z" or "… UTC"): people read them on their own clock.
  const withLocalTimes = (text) => splitTimes(text).map((part, i) => (i % 2 ? tm(utcToIso(part)) : part)).filter(Boolean);
  const localSentence = (text) => localizeUtc(text, fmt);
  /** A time inside a comment other people will read: the writer's clock, with the zone said, so nobody reads it as theirs. */
  const fmtZone = (iso) => new Date(iso).toLocaleString(UI_LOCALE, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit', timeZoneName: 'short' });
  const keyNames = () => Object.fromEntries((S.board?.config?.departments ?? []).map((d) => [d.key, d.name]));
  /** A sentence the backend composed, for the screen: plain words, local times; quoted text stays as written. */
  const said = (text, names = null) => withLocalTimes(plainText(text, names));
  /** What went wrong, for people (error.hint is written for AI agents, src/core/errors.js). */
  /** Field-level validation messages are written for developers; say the same thing for people. */
  // Any field name left in a message (written between back-ticks for developers and AI agents) is said in words.
  const FIELD_WORDS = { label: 'file name', url: 'link', title: 'title', minReviewHours: 'minimum review hours', preferredReviewHours: 'preferred review hours', earliestIso: 'earliest time', latestIso: 'latest time', prepHours: 'preparation hours', horizonHours: 'planning window', bufferHours: 'buffer hours', question: 'question', reason: 'reason', message: 'message' };
  const fieldWords = (m) => String(m).replace(/`(\w+)`/g, (_, k, at) => { const w = FIELD_WORDS[k] ?? k.replace(/([a-z])([A-Z])/g, '$1 $2').toLowerCase(); return at === 0 ? `The ${w}` : `the ${w}`; });
  const plainError = (m) => (/^`query` is required/.test(m) ? 'Type a name to search.'
    : /^`to` must not be before `from`/.test(m) ? 'The last day cannot be before the first day.'
      : /^`\w+` is required$/.test(m) ? 'Fill in the required field first.'
        : /^`progress` must be/.test(m) ? 'Progress must be a whole number from 0 to 100.'
          : /^`url` must start with https/.test(m) ? 'The link must start with https://'
            : /^solutionId is stale/.test(m) ? 'The plan changed while you were reading. Reload and try again.'
              : /^`\w+` must be an integer in \[(-?\d+), (-?\d+)\]/.test(m) ? m.replace(/^`\w+` must be an integer in \[(-?\d+), (-?\d+)\].*$/, 'Enter a whole number from $1 to $2.')
                : /^`\w+` must be between (\d+) and (\d+) characters/.test(m) ? m.replace(/^`\w+` must be between (\d+) and (\d+) characters.*$/, 'Use $1 to $2 characters.')
                  : /must be an integer number of hours/.test(m) ? 'Enter a whole number of hours.' : fieldWords(m));
  const say = (e) => (e?.code === 'E_VERSION_CONFLICT' ? 'Someone else changed this just now. Try again.'
    : e?.code === 'E_BRIDGE' ? 'Could not reach Concordia'
    : e?.code === 'E_INTERNAL' ? 'Not saved. Try again.'
      : plainText(localSentence(plainError(e?.message || 'Not saved. Try again.')), keyNames()));
  function rel(iso) {
    const t = time(iso); if (t == null) return '';
    const m = Math.round((t - now()) / 60000), a = Math.abs(m);
    const s = a < 60 ? `${a}m` : a < 1440 ? `${Math.round(a / 60)}h` : `${Math.round(a / 1440)}d`;
    return m >= 0 ? `due in ${s}` : `overdue ${s}`;
  }
  // A person is shown by name; an account id is never put on screen.
  const who = (id) => {
    if (!id) return 'Not assigned';
    if (id === 'erased-account') return 'Former user'; // the account was closed and erased: never looked up, never shown as an id
    const name = S.board?.names?.[id] ?? S.members?.names?.[id];
    return name ?? (id === S.board?.me?.accountId ? 'You' : NO_NAME);
  };
  const NO_NAME = 'No Jira name';
  /** The record writes an account id where Jira gave no name: the screen says that instead of showing the id. */
  const shownName = (text) => (/^(?:\d+:[0-9a-fA-F-]{20,}|[0-9a-fA-F]{24}|u_[0-9a-f]{20})$/.test(String(text ?? '')) ? NO_NAME : text);
  /** A person's name or a title: marked so it is not counted as interface words. */
  const named = (text, tag = 'span', attrs = {}) => h(tag, { ...attrs, 'data-wc': 'skip' }, text);
  const deptName = (d) => S.board?.config.departments.find((x) => x.key === d)?.name ?? S.board?.config.formerRoles?.[d] ?? d;
  // Named approvers (config.departments[].approver, present only where one is named).
  const approverOf = (d) => S.board?.config.departments.find((x) => x.key === d)?.approver ?? null;
  const inPerson = (d) => Boolean(approverOf(d) || (S.board?.config.departments.find((x) => x.key === d)?.humanConfirm && courseTeam()));
  const notApprover = (d) => { const a = approverOf(d); return Boolean(a && !a.you); };
  /** Who an approval is sent to, in a few words: "you", a name, or a name and how many more. */
  const approverText = (d) => {
    const ids = approverOf(d)?.ids ?? [];
    if (!ids.length) return 'no approver';
    if (ids.includes(S.board.me.accountId)) return 'you';
    return `${who(ids[0])}${ids.length > 1 ? ` +${ids.length - 1}` : ''}`;
  };
  const handoffsOf = (p) => Object.fromEntries(Object.entries(p.handoff ?? {}).filter(([, x]) => x.sent).map(([d, x]) => [d, { to: approverText(d), since: x.since }]));
  const STATE = { COLLECTING: ['Collecting requirements', 'blue'], PENDING_SIGNOFF: ['Waiting for approval', 'amber'], SCOPE_PENDING: ['Team change pending', 'purple'], COMMITTED: ['Decided', 'green'], REJECTED: ['Rejected', 'red'], ESCALATED: ['Needs a person', 'red'], ARBITRATED: ['Plan calculated', 'blue'] };
  const DSTAT = { WAITING: ['Waiting', 'amber'], SUBMITTED: ['Sent', 'blue'], ACK: ['Approved', 'green'], DRAFT: ['Draft: needs a person', 'purple'], REJECT: ['Rejected', 'red'] };
  const OPEN_NOW = ['COLLECTING', 'PENDING_SIGNOFF', 'SCOPE_PENDING', 'ESCALATED', 'ARBITRATED'];
  /** With no choice made yet, the newest request still moving; else the newest of all. */
  const defaultProposal = (list) => [...(list ?? [])].reverse().find((p) => OPEN_NOW.includes(p.state)) ?? list?.at(-1) ?? null;
  const pill = (text, color, title) => h('span', { class: `pill p-${color}`, ...(title ? { title } : {}) }, text);

  // Shown as given: a server sentence is made plain where it is received (say, said), never here, where it could be a name.
  function toast(msg, err, info) {
    const text = String(msg ?? '');
    // Inside Jira the message is Jira's own flag: it stays in view even when the panel is taller than the screen, where a
    // box fixed to the bottom of the panel could sit out of sight (2026-12-01). Without it, or if it fails, our own box.
    if (notify) {
      try { return notify(text, Boolean(err), Boolean(info)); } catch { /* fall back to the panel's own message */ }
    }
    // Lives outside #app so showing it never rebuilds the page (and never wipes what someone is typing).
    let el = document.getElementById('toast');
    if (!el) { el = h('div', { id: 'toast', role: 'status', 'aria-live': 'polite', 'aria-atomic': 'true' }); document.body?.append(el); }
    el.className = `toast${err ? ' err' : ''}`;
    el.setAttribute('role', err ? 'alert' : 'status'); // an error interrupts a screen reader, a confirmation waits its turn
    el.textContent = text;
    el.hidden = false;
    clearTimeout(toast.t);
    toast.t = setTimeout(() => { el.hidden = true; }, err ? 7000 : 3500);
  }
  // Two clicks instead of window.confirm(): dialogs can be blocked inside a sandboxed iframe, which would make the button do nothing.
  function twice(key, question, fn) {
    if (S.armed === key) { S.armed = null; return fn(); }
    S.armed = key; render();
    toast(`${question} Click the same button again to confirm.`);
    setTimeout(() => { if (S.armed === key) { S.armed = null; render(); } }, 6000);
    return undefined;
  }
  // A drawer someone opened, and what they typed into it, survive the panel redrawing itself (it redraws on every change
  // from the server; found on a live site: the withdraw drawer closed while its reason was being typed).
  const drawer = (key, attrs, ...kids) => {
    S.open = S.open || new Set();
    const d = h('details', { ...attrs, 'data-drawer': key, open: S.open.has(key) }, ...kids);
    d.addEventListener('toggle', () => { if (d.open) S.open.add(key); else S.open.delete(key); });
    return d;
  };
  const openDrawer = (key, d) => { (S.open = S.open || new Set()).add(key); if (d) d.open = true; };
  const kept = (key, el) => {
    S.typed = S.typed || {};
    if (S.typed[key] !== undefined) el.value = S.typed[key];
    el.addEventListener('input', () => { S.typed[key] = el.value; });
    return el;
  };
  /** A choice in a list stays as the person left it across redraws, while it is still offered. */
  const keptPick = (key, el) => {
    S.typed = S.typed || {};
    const was = S.typed[key];
    if (was !== undefined && [...el.options].some((o) => o.value === was)) el.value = was;
    el.addEventListener('change', () => { S.typed[key] = el.value; });
    return el;
  };
  /** A box a person ticked stays ticked across redraws; nobody else ticks it for them. */
  const keptTick = (key, el) => {
    S.ticked = S.ticked || {};
    if (S.ticked[key] !== undefined) el.checked = S.ticked[key];
    el.addEventListener('change', () => { S.ticked[key] = Boolean(el.checked); });
    return el;
  };
  const forget = (...keys) => (r) => { if (r) for (const k of keys) { delete S.typed?.[k]; delete S.ticked?.[k]; S.open?.delete(k); } return r; };
  /** A field with a length limit says how much of it is used, once someone types. */
  const counted = (el, max) => {
    el.setAttribute('maxlength', String(max));
    const count = h('span', { class: 'count small muted' });
    count.hidden = true;
    el.addEventListener('input', () => { count.textContent = `${String(el.value).length} / ${max}`; count.hidden = false; });
    const star = el.getAttribute('aria-required') ? h('span', { class: 'req', 'aria-hidden': 'true' }, '*') : null;
    return h('div', { class: 'field' }, star, el, count);
  };
  const required = (el) => { el.setAttribute('aria-required', 'true'); return el; };
  /**
   * Grey guard: a button that needs a written reason looks off (aria-disabled, still focusable and still answering with its
   * toast) until the reason box has text, and a grey line beside it says why. The rule is the same as before; only the
   * button now shows it. Returns the grey line to place next to the button.
   */
  const needsReason = (input, button, why) => {
    const line = h('span', { class: 'small muted guard-note', role: 'note' }, why);
    const sync = () => {
      const empty = !String(input.value ?? '').trim();
      if (empty) button.setAttribute('aria-disabled', 'true'); else button.removeAttribute('aria-disabled');
      line.textContent = empty ? why : '';
    };
    input.addEventListener('input', sync);
    sync();
    return line;
  };

  /**
   * What the screen shows the moment a button is pressed, before the server has answered (each server round trip costs seconds).
   * Only changes that cannot be refused for a reason the person could not see coming: approving a plan, submitting conditions.
   * Everything else waits for the server. If the server refuses, the real board is loaded again and the reason is shown.
   */
  const OPTIMISTIC = {
    signOff: (p, pl) => { if (pl.decision === 'ack' && p.depts?.[pl.dept] !== undefined) p.depts[pl.dept] = notApprover(pl.dept) ? 'DRAFT' : 'ACK'; },
    submitReleaseWindow: (p, pl) => sentNow(p, pl.dept, 'release_window'),
    submitRequiredChecks: (p, pl) => sentNow(p, pl.dept, 'required_checks'),
    submitReviewRequirement: (p, pl) => sentNow(p, pl.dept, 'review_requirement'),
  };
  function sentNow(p, dept, kind) {
    if (p.depts?.[dept] === 'WAITING') p.depts[dept] = 'SUBMITTED';
    delete p.drafts?.[dept]?.[kind];
  }
  const WORKING = 'Working… this can take a few seconds';
  /** A press that waits for the server says so after a moment, and the notice goes when the answer is in. */
  async function working(task) {
    let waiting = null, shown = false;
    const slow = setTimeout(() => { shown = true; waiting = toast(WORKING, false, true); }, 700);
    try { return await task(); } finally {
      clearTimeout(slow);
      Promise.resolve(waiting?.close?.()).catch(() => {}); // Jira's flag does not go away by itself
      const box = shown ? document.getElementById('toast') : null;
      if (box && box.textContent === WORKING) box.hidden = true; // our own box, when no result message replaced it
    }
  }
  // After a finished step the view returns to the status line, so the person sees who is next without hunting for it.
  const guideToStatus = () => {
    try { setTimeout(() => { const el = document.querySelector?.('[role="status"]'); if (el) { el.tabIndex = -1; el.focus?.(); el.scrollIntoView?.({ block: 'center' }); } }, 400); } catch { /* the jump is a convenience only */ }
  };
  async function act(name, payload, okMsg) {
    S.busy = true;
    dropReads();
    S.lastLocalAct = Date.now(); // this panel reloads after its own action: the push it causes is not needed
    // The release time shown before the press, so the panel can say afterwards how it moved.
    const pid = payload?.proposalId;
    if (pid) { S.changed.delete(pid); S.moved = S.shown.get(pid) ? { pid, from: S.shown.get(pid), dept: payload.dept ?? payload.fromDept ?? null, loaded: false } : null; }
    // A send-back changes nothing on screen until the server answers.
    const patch = name === 'signOff' && payload.decision !== 'ack' ? null : OPTIMISTIC[name];
    const target = patch && S.board?.proposals.find((p) => p.proposalId === payload.proposalId);
    if (target) { patch(target, payload); S.sig = ''; }
    render();
    // The server can take several seconds, also when the screen already shows the expected result.
    const res = await working(() => call(name, payload));
    S.busy = false;
    if (res && res.ok === false) {
      S.moved = null;
      // An approval refused because the request moved on (another screen approved first) says so; other refusals keep the server's words.
      const noFile = name === 'signOff' && res.error?.code === 'E_STATE_INVALID' && /^choose the file to review first/.test(res.error.message ?? '');
      toast(noFile ? 'Not approved yet: choose the file to review first (Choose the file to review, under Who signs off), then approve.' : name === 'signOff' && res.error?.code === 'E_STATE_INVALID' ? 'Not done: this request changed on another screen. The panel now shows where it stands.' : say(res.error), true);
      // The reload is silent: news from the other screen ("… approved the plan") must not replace the refusal, or it reads as
      // if this press worked.
      if (target) { S.quiet = 0; refresh(true, true); } else render(); // the screen showed a result the server did not accept: load the real board
      return null;
    }
    const server = res?.notice || res?.message;
    if (okMsg || server) toast(server ? plainText(server) : okMsg);
    S.quiet = 0;
    if (['signOff', 'submitDraft', 'setDeliverableVersion', 'readyForReview', 'acknowledgeTurn'].includes(name)) guideToStatus();
    if (name === 'createProposal' && res?.proposalId) S.selected = res.proposalId; // show the proposal that was just opened
    if (target && Number.isInteger(res?.version)) { const p = S.board?.proposals.find((x) => x.proposalId === payload.proposalId); if (p) p.version = res.version; } // the next press must not carry the old version
    // Your own action was just announced above: the reload does not announce it a second time.
    if (target) { render(); refresh(true, true); return res; } // the screen is already right: reload in the background, buttons are free again
    await refresh(true, true);
    return res;
  }

  const liveText = () => (S.paused ? 'Updates paused. Click to refresh.' : S.net === 'off' ? 'Reconnecting…' : S.lastOk ? `Live · updated ${Math.max(0, Math.round((Date.now() - S.lastOk) / 1000))}s ago` : 'Connecting…');
  // A menu that only chooses what the page shows (which request, which preview person) holds a redraw while it may be
  // open; once the choice is made nothing is being typed, so a later answer is drawn at once although the keyboard is
  // still on the menu (2026-12-01: a decided request chosen from the menu stayed on "… Sub-tasks" until a click).
  const chosenMenu = (a) => a.getAttribute?.('data-nav') != null && !S.menuOpen;
  const typing = () => { const a = document.activeElement; return Boolean(a && app.contains?.(a) && /^(INPUT|TEXTAREA|SELECT)$/.test(a.tagName || '') && !chosenMenu(a)); };
  const navMenu = (el) => {
    el.setAttribute('data-nav', '');
    el.addEventListener('pointerdown', () => { S.menuOpen = true; });
    el.addEventListener('keydown', (e) => { S.menuOpen = !['Tab', 'Shift', 'Escape'].includes(e.key); });
    for (const type of ['change', 'blur']) el.addEventListener(type, () => { S.menuOpen = false; });
    return el;
  };

  const activityKey = (a) => `${a.at}|${a.text}`;
  const markSeen = (b) => { for (const p of b?.proposals ?? []) for (const a of p.activity ?? []) S.seenAct.add(activityKey(a)); };

  async function refresh(force, silent = false) {
    const mine = (S.reqSeq = (S.reqSeq || 0) + 1); // a slower, older response must never overwrite a newer one
    let b;
    try { b = await call('getBoard', { owes: S.selected || true }); } catch (e) { S.net = 'off'; return paintLive(); }
    if (mine < S.reqSeq) return;
    if (S.busy) { S.net = 'ok'; S.lastOk = Date.now(); return paintLive(); } // a press is in flight: the screen is ahead of this answer
    S.net = 'ok'; S.lastOk = Date.now(); if (b?.serverTime) S.skew = time(b.serverTime) - Date.now();
    if (b?.ok === false) { S.board = null; S.error = b.error; render(); return; }
    takeOwes(b);
    // what is new since the last look (not on the very first load)
    const fresh = [];
    for (const p of b.proposals) for (const a of p.activity || []) {
      const key = `${a.at}|${a.text}`;
      if (!S.seenAct.has(key)) { S.seenAct.add(key); if (S.loaded) fresh.push({ key, text: a.text }); }
    }
    if (fresh.length) {
      S.fresh = new Set(fresh.map((f) => f.key)); S.quiet = 0;
      if (!silent) toast(fresh.length === 1 ? plainText(fresh[0].text) : `${fresh.length} updates. Latest: ${plainText(fresh[0].text)}`);
      setTimeout(() => { S.fresh = new Set(); }, 6000);
    }
    S.loaded = true;
    loadIssueContext(b);
    if (S.tab === 'upcoming') { const u = await call('listUpcoming', {}); S.upcoming = u?.ok === false ? { error: say(u.error) } : u; }
    if (S.tab === 'access' && b.me.isAdministrator) { const m = await call('listMembers', {}); S.members = m?.ok === false ? null : m; }
    const sig = JSON.stringify([b.me, b.hidden, b.proposals, b.config, b.dutyRoster, b.cover, (b.online || []).map((o) => [o.you, o.depts]), S.members, S.upcoming?.items ?? S.upcoming]);
    const changed = sig !== S.sig;
    S.sig = sig; S.board = b; S.error = null;
    if (S.moved) S.moved.loaded = true;
    // The board carries its own version: no second call after a load, and no gap between the two reads.
    if (b.version) { S.version = b.version; S.change = b.change ?? null; S.lastFull = Date.now(); }
    remember(b);
    if (!S.board.proposals.some((p) => p.proposalId === S.selected)) S.selected = defaultProposal(S.board.proposals)?.proposalId ?? null;
    if (changed || force) { if ((typing() || S.draftDirty) && !force) S.pending = true; else { S.pending = false; render(); } }
    paintLive();
  }
  // The words of the live mark are shown only when something is wrong; otherwise the dot says it (and a screen reader).
  function paintLive() { const t = document.getElementById('live-text'); if (t) { t.textContent = liveText(); t.className = S.paused || S.net === 'off' ? '' : 'sr-only'; } }

  // ---- views ----------------------------------------------------------------------------------
  /** The top line: the product, who is looking and who is here, and the two other views. */
  function header() {
    const b = S.board, me = b?.me;
    const sel = PREVIEW && !preview.frozen ? navMenu(h('select', { 'aria-label': 'Acting as (preview only)', onchange: async (e) => { S.menuOpen = false; preview.set(e.target.value); S.selected = null; await refresh(true); } },
      ...Object.entries(S.users || {}).map(([id, label]) => h('option', { value: id, selected: id === preview.get() }, label)))) : null;
    return h('div', { class: 'bar' },
      h('h1', { class: 'sr-only', 'data-wc': 'skip' }, 'Concordia'),
      h('div', { class: 'me' },
        h('span', { class: 'live', id: 'live', title: liveText(), role: S.paused ? 'button' : null, tabindex: S.paused ? '0' : null, onclick: () => wake() }, h('i', { class: `pulse${S.paused ? ' paused' : S.net === 'off' ? ' off' : ''}` }), h('span', { id: 'live-text', class: S.paused || S.net === 'off' ? '' : 'sr-only' }, liveText())),
        hereNow(), me ? identity(me) : null,
        sel && h('span', { class: 'small', 'data-wc': 'skip' }, 'Preview as'), sel),
      viewNav());
  }

  /** With more than one proposal on the issue, a small menu beside the title switches between them. */
  function proposalPicker(p) {
    const b = S.board;
    return navMenu(h('select', { class: 'picker', 'aria-label': 'Request', onchange: (e) => { S.menuOpen = false; if (!e.target.value) return; S.selected = e.target.value; S.section = 'now'; render(); } },
      h('option', { value: '', selected: true }, `${b.proposals.length} requests`),
      ...b.proposals.map((x) => h('option', { value: x.proposalId, 'data-wc': 'skip' }, `${x.proposalId === p.proposalId ? '✓ ' : ''}${x.title} · ${(STATE[x.state] || [x.state])[0]}`))));
  }

  /** Who the viewer is here: one short line; extra roles, admin/decider or teams when opened. */
  function identity(me) {
    const mine = me.departments, n = mine.length, teams = teamNames(me);
    const myName = S.board?.names?.[me.accountId] ?? S.members?.names?.[me.accountId] ?? null;
    const roleSummary = !n ? `No ${unit()}` : n === 1 ? deptName(mine[0]) : `${deptName(mine[0])} +${n - 1}`;
    const labelNodes = myName ? [named(myName), ` · ${roleSummary}`] : [roleSummary];
    const extraDepts = n > 1 ? mine.slice(1) : [];
    const details = [
      ...extraDepts.map((d) => pill(deptName(d), 'blue')),
      me.isAdministrator ? pill('Administrator', 'purple') : null,
      me.isDecider && !me.isAdministrator ? pill('Decision-maker', 'purple') : null,
      // Teamwork Graph: the Atlassian teams this person is in (first three; the rest in the tooltip).
      teams.length ? pill(`Teams: ${teams.slice(0, 3).join(', ')}${teams.length > 3 ? ` +${teams.length - 3}` : ''}`, 'gray', teams.join(', ')) : null,
    ].filter(Boolean);
    if (!details.length) return h('span', { class: 'chipfold' }, ...labelNodes);
    return drawer('identity', { class: 'chipfold' }, h('summary', {}, ...labelNodes),
      h('div', { class: 'foldbody' }, ...details));
  }

  /** Who has this issue open now. */
  function hereNow() {
    const o = S.board?.online || [];
    if (!o.length) return null;
    return drawer('online', { class: 'chipfold' }, h('summary', {}, `${o.length} here now`),
      h('div', { class: 'foldbody' }, ...o.map((x) => pill(`${x.depts.map(deptName).join(' + ')}${x.you ? ' (you)' : ''}`, x.you ? 'gray' : 'green'))));
  }

  // Upcoming releases are for people with a department, watchers and administrators (the backend refuses everyone else).
  const canSeeUpcoming = () => { const me = S.board?.me; return !me || me.departments.length > 0 || Boolean(me.observer) || Boolean(me.isAdministrator); };

  /** The other views are header buttons, so the only tab list on the page is the proposal's own sections. */
  function viewNav() {
    const mk = (id, label) => h('button', {
      class: `navbtn${S.tab === id ? ' on' : ''}`, id: `nav-${id}`, 'aria-current': S.tab === id ? 'page' : null,
      onclick: async () => { S.tab = id; await refresh(true); },
    }, label);
    return h('nav', { class: 'nav', 'aria-label': 'Concordia views' }, mk('board', 'Board'), canSeeUpcoming() ? mk('upcoming', 'All releases') : null, mk('access', 'People & access'), themeButton());
  }

  /** Auto → Light → Dark → Auto. The button says the mode now in force; the tooltip says what it means. */
  function themeButton() {
    const NEXT = { auto: 'light', light: 'dark', dark: 'auto' };
    const next = () => {
      uiMode = NEXT[uiMode];
      try { if (uiMode === 'auto') localStorage.removeItem(MODE_KEY); else localStorage.setItem(MODE_KEY, uiMode); } catch { /* no storage: this page only */ }
      applyMode();
      paint();
    };
    const btn = h('button', { class: 'navbtn themebtn', id: 'theme-mode', type: 'button', onclick: next });
    function paint() {
      const [word, ico, hint] = MODES[uiMode];
      // A setting's current value, not reading text: left out of the page's word budget like the icons.
      btn.replaceChildren(icon(ico), h('span', { class: 'sr-only', 'data-wc': 'skip' }, word));
      btn.setAttribute('title', `${hint} · click to change`);
      btn.setAttribute('aria-label', `Colour theme: ${word} (${hint}). Change`);
    }
    paint();
    return btn;
  }


  // -------- Board
  /** The course video team: five roles that sign one after another. */
  const courseTeam = () => (S.board?.config.departments ?? []).some((d) => d.key === 'peer_fa');
  // The checks this team can pick from; the course team picks from its own three.
  const offeredChecks = () => { const c = S.board?.config; return (c?.checks ?? []).filter((x) => !c.offeredChecks || c.offeredChecks.includes(x.key)); };
  // The course team calls them roles; the general setup calls them departments.
  const unit = () => (courseTeam() ? 'role' : 'department');
  // The app's own fixed words only: whatever stands in quotation marks stays as written.
  const asRoles = (text) => text.replace(/\bdepartment(s?)\b/g, 'role$1').replace(/\bDepartment(s?)\b/g, 'Role$1');
  const partyWords = (text) => (courseTeam() ? splitTyped(text).map((part, i) => (i % 2 ? part : asRoles(part))).join('') : text);
  const listWords = (xs) => (xs.length < 2 ? xs.join('') : `${xs.slice(0, -1).join(', ')} and ${xs.at(-1)}`);
  const inPersonNames = () => (S.board?.config.departments ?? []).filter((d) => d.humanConfirm).map((d) => d.name);
  /** What the app does, said once per page and only when opened. Honesty notes about samples and previews live here too. */
  function howItWorks(p = null) {
    const ctx = S.issueCtx;
    const goals = Array.isArray(ctx?.goals) ? ctx.goals.filter((g) => g?.name) : [];
    const passed = ctx?.source === 'jira-issue' && ctx.deadlineHint && Date.parse(`${ctx.deadlineHint.date}T23:59:00Z`) < now();
    const goalDue = goals.map((g) => g.dueDate).filter((d) => /^\d{4}-\d\d-\d\d$/.test(d ?? '') && Date.parse(`${d}T23:59:00Z`) > now()).sort()[0];
    const line = (t) => h('li', {}, t);
    return drawer('how', { class: 'how' }, h('summary', {}, 'How this works'), h('ul', { class: 'small' },
      line(`Each ${unit()} says what it needs; Concordia picks one release time that fits everyone.`),
      line(courseTeam() ? 'Only the named person approves, in person. Every step is recorded.' : 'Each department approves; Legal always in person. Every step is recorded.'),
      courseTeam() ? line('Concordia does not publish: a person records the result afterwards.') : null,
      courseTeam() ? null : line('Approving automatically counts only when the plan meets what you sent.'),
      p && p.round ? line(`Re-planned ${p.round === 1 ? 'once' : `${p.round} times`}.`) : null,
      p && p.scopeRev ? line(`${courseTeam() ? 'Roles' : 'Departments'} changed ${p.scopeRev === 1 ? 'once' : `${p.scopeRev} times`}.`) : null,
      passed ? line(goalDue ? `The Jira ${ctx.deadlineHint.from} (${ctx.deadlineHint.date}) has passed: plans aim at the goal's target date (${goalDue}).` : `The Jira ${ctx.deadlineHint.from} (${ctx.deadlineHint.date}) has passed: plans aim as early as the requirements allow. Update it in Jira if there is a new deadline.`) : null,
      ctx?.source === 'jira-issue' ? line(goals.length ? 'Company goals shown here are the ones linked to this work item.' : 'No company goal is linked to this work item.') : null,
      PREVIEW && p?.state === 'COMMITTED' ? line('Preview data, when shown, is made up; nothing is read from Jira.') : null,
      line('* marks a required field. Times use your own clock; hover for UTC. Leave days are UTC dates.')));
  }

  /** First run: say what this is in one line, and (for an administrator) offer a working example in one press. */
  /** Opens a marked sample: the one request a single administrator may sign from start to end. */
  function trySampleButton(cls) {
    // Each sample call is a server round trip of several seconds: the waiting card names the one that is running
    // (2026-12-09: the course sample took about 40 seconds on production 2.4.0 under one unchanging sentence).
    const stage = (n, text) => { S.sampleStep = `Step ${n} of ${courseTeam() ? 6 : 4}: ${text}`; render(); };
    // The course sample: one video, two requirements already sent, three sample suggestions (peer_fa, pm_final,
    // director) so a site admin walking the sample sees several roles' conditions move the release time before the sign-off chain.
    const courseSample = async () => {
      stage(2, 'opening the request');
      const made = await call('createProposal', { title: 'Sample: Weekly Market Video #1', summary: 'One course video, five sign-offs in order: cross-review, PM draft review, final cut and subtitles, release sign-off, double review. The PM then publishes and records the result.', requiredDepts: 'peer_fa,pm_review,pm_final,director,manager_two', sequential: true });
      if (made.ok === false) return toast(say(made.error), true);
      const proposalId = made.proposalId;
      S.selected = proposalId;
      let failed = null;
      stage(3, 'adding the sample drafts');
      const suggested = await call('seedSampleSuggestions', { proposalId });
      if (suggested?.ok === false) failed = suggested;
      let version = made.version;
      for (const [n, text, name, extra] of [
        [4, "sending PM Review's timing", 'submitReleaseWindow', { dept: 'pm_review', urgency: 'normal' }],
        [5, "sending Second Manager's review time", 'submitReviewRequirement', { dept: 'manager_two', minReviewHours: 2, preferredReviewHours: 4 }],
      ]) {
        stage(n, text);
        const r = await call(name, { proposalId, expectedVersion: version, ...extra });
        if (r.ok === false) { failed = r; break; }
        version = r.version;
      }
      stage(6, 'loading the board');
      await refresh(true, true);
      if (failed) toast(`Sample opened, but part of it could not be filled in: ${say(failed.error)}`, true);
      else toast('Sample opened: use and send the three sample drafts to see the release time move');
      return null;
    };
    const openSample = async () => {
      stage(1, 'giving you every role');
      const r1 = await call('assignMeAll', {});
      if (r1.ok === false) return toast(say(r1.error), true);
      if (courseTeam()) return courseSample();
      stage(2, 'opening the request');
      const r2 = await call('createProposal', { title: 'Sample: Enterprise GenAI & Pricing Launch', summary: 'Cross-department launch coordinating AI governance (DPIA), SOC 2 compliance, and GTM window.', requiredDepts: 'engineering,security,legal' });
      if (r2.ok === false) return toast(say(r2.error), true);
      S.selected = r2.proposalId;
      // Example suggestions from sample comments, so a site without Rovo still shows what assistants draft.
      stage(3, 'adding the sample drafts');
      const r3 = await call('seedSampleSuggestions', { proposalId: r2.proposalId });
      // One message: the reload's own "what is new" notice would replace it at once.
      stage(4, 'loading the board');
      await refresh(true, true);
      if (r3 && r3.ok === false) toast(`Sample ready, but its example suggestions could not be added: ${say(r3.error)}`, true);
      else toast('Sample ready: you hold every department, so you can answer for each one');
      return null;
    };
    // The first button a new site presses: several calls, so it says it is working and takes one press only.
    const sample = async () => {
      if (S.sampling) return null;
      S.sampling = true;
      S.sampleStep = null;
      render();
      try { return await working(openSample); } finally { S.sampling = false; render(); }
    };
    return h('button', { class: cls, disabled: S.busy, onclick: sample }, 'Try sample');
  }

  function onboardingCard(b) {
    if (b.me.isAdministrator) {
      return h('div', { class: 'card' }, h('h2', {}, 'Welcome to Concordia'),
        h('p', {}, courseTeam() ? 'Five sign-offs in order for each course video, with a name on every step.' : 'One release time every department approves.'),
        h('div', { class: 'row' }, trySampleButton('primary'), h('span', { class: 'small muted' }, 'You act as everyone.')));
    }
    const helpers = (b.helpers || []).map((x) => x.displayName || who(x.accountId));
    const isDeputy = Boolean(S.board?.cover?.deputy) && S.board.cover.deputy === S.board?.me?.accountId;
    if (isDeputy) return h('div', { class: 'card' }, h('h2', {}, 'You are the PM deputy'), h('p', { class: 'small' }, 'You can act for the PM only during announced leave.'));
    return h('div', { class: 'card' }, h('h2', {}, courseTeam() ? 'You do not have a role yet' : 'You are not part of a department yet'),
      h('p', { class: 'small' }, helpers.length ? ['Ask a Concordia administrator to add you: ', named(helpers.join(', '))] : 'Ask a Concordia administrator to add you.'));
  }

  function boardView() {
    const b = S.board;
    const out = [];
    // Someone with a role sees what they can act on from the cards; only a reader without one needs the sentence.
    if (b.me.observer && !b.me.departments.length) out.push(h('div', { class: 'banner info' }, 'Read-only: you follow every release.'));
    // the issue's reporter and assignee read its requests without a role.
    if (b.me.follows) out.push(h('div', { class: 'banner info' }, 'Read-only: you are the reporter or assignee of this work item, so you can follow its requests.'));
    // The welcome card (and its sample data) only on an empty board; someone without a department still learns how to get one.
    const welcome = b.me.departments.length === 0 && !b.me.observer && !b.me.follows && (!b.me.isAdministrator || (!b.proposals.length && !b.hidden));
    if (welcome) out.push(onboardingCard(b));
    if (b.hidden) out.push(h('p', { class: 'muted small' }, courseTeam() ? (b.hidden === 1 ? 'A release on this work item belongs to other roles, so you cannot see it.' : `${b.hidden} releases on this work item belong to other roles, so you cannot see them.`) : b.hidden === 1 ? 'Another release on this work item is handled by other departments.' : `${b.hidden} other releases are already in progress on this work item (for other departments).`));
    const p = b.proposals.find((x) => x.proposalId === S.selected) ?? defaultProposal(b.proposals);
    // Only someone who could open a proposal is offered the form (a department, or an administrator): a visitor would only be refused.
    const canOpen = Boolean(b.me.departments.length || b.me.isAdministrator);
    if (p) out.push(...proposalView(p, canOpen));
    else {
      out.push(metaLine(null));
      // No proposal here yet: what was decided on this issue's parent and linked issues is shown before one is opened.
      if (canOpen) {
        const before = decidedBeforeCard(loadHistory({ issueKey: b.issueKey }, 'issue'), b.issueKey);
        if (before) out.push(before);
        // One solid button on a page: on the welcome page it is the sample's.
        const button = welcome && b.me.isAdministrator ? null : h('button', { class: 'primary jump', onclick: () => jump('newprop') }, 'New request');
        // One way in: with the button, the form's own line shows only once the form is open.
        const form = drawer('newprop', { class: button ? 'card newprop behindbutton' : 'card newprop' }, h('summary', {}, 'New release request'), createForm({ folded: true }));
        S.targets = { newprop: { el: form, folds: [['newprop', form]] } };
        if (button) out.push(h('div', { class: 'card empty' }, h('h2', {}, 'No release request yet'), h('div', { class: 'row' }, button,
          // Demo mode: an ordinary request needs a different person per role, so the request one person can finish is offered here too.
          courseTeam() && b.me.isAdministrator && S.board.config.departments.every((d) => b.me.departments.includes(d.key)) ? [trySampleButton('quiet'), h('span', { class: 'small muted' }, 'On a sample you may sign every step yourself.')] : null)));
        out.push(form);
      } else if (!welcome && !b.hidden) out.push(h('div', { class: 'card empty' }, h('h2', {}, 'No release request yet'), h('p', { class: 'small' }, partyWords('Ask a department member to open one.'))));
      out.push(howItWorks());
    }
    return out;
  }

  // The one thing holding the proposal up right now: the most overdue open request, else the earliest due, else the oldest.
  function blockingNow(p) {
    const t = now();
    const open = p.requests.filter((r) => r.status === 'OPEN' && r.kind !== 'clarify');
    if (p.state === 'COMMITTED') return { kind: 'ok', text: 'Nothing is blocking: everyone approved and the plan is decided.' };
    // REJECTED means withdrawn, or rejected by a decision-maker (a plan that cannot fit now goes to a person instead).
    // A reason that already ends a sentence gets no second full stop ("real release.." on the live site, 2026-11-09).
    const end = (t) => (/[.!?]$/.test(t) ? t : `${t}.`);
    if (p.state === 'REJECTED') return { kind: p.outcome?.withdrawn ? 'plain' : 'bad', text: p.outcome?.withdrawn ? end(`Withdrawn${p.outcome.reason ? `: ${p.outcome.reason}` : ''}`) : p.outcome?.decidedBy ? end(`Rejected by a decision-maker${p.outcome.decision ? `: ${p.outcome.decision}` : ''}`) : 'Rejected. See the activity list.' };
    if (p.state === 'ESCALATED') return { kind: 'bad', text: 'Waiting for a decision-maker.' };
    if (!open.length) return { kind: 'ok', text: 'Nothing is outstanding right now.' };
    const score = (r) => { const due = time(r.dueAt); return due && due < t ? -1e12 - (t - due) : due ? due : time(r.createdAt) + 1e11; };
    const worst = [...open].sort((x, y) => score(x) - score(y))[0];
    const due = time(worst.dueAt), late = due && due < t;
    return { kind: late ? 'bad' : 'warn', req: worst, text: `${deptName(worst.to)} · ${kindLabel(worst)} · ${worst.dueAt ? (late ? `overdue ${fmtDur(t - due)}` : `due in ${fmtDur(due - t)}`) : `waiting ${fmtDur(t - time(worst.createdAt))}`}`, others: open.length - 1 };
  }

  /** Issue key, what Jira says about the issue, and the goal it supports, in one line. */
  function metaLine(p) {
    const b = S.board, c = S.issueCtx?.source === 'jira-issue' ? S.issueCtx : null;
    const m = c?.nodes?.[0]?.metadata || {};
    // A due date that has already passed is marked, not shown as a deadline (2026-11-09).
    const passed = c?.deadlineHint && Date.parse(`${c.deadlineHint.date}T23:59:00Z`) < now();
    const goals = Array.isArray(c?.goals) ? c.goals.filter((g) => g?.name).slice(0, 2) : [];
    const GOAL_STATE = { ON_TRACK: 'on track', AT_RISK: 'at risk', OFF_TRACK: 'off track', PENDING: 'pending', DONE: 'done', PAUSED: 'paused' };
    const bits = [
      named(b.issueKey),
      p ? h('span', { class: 'sr-only' }, (STATE[p.state] || [p.state])[0]) : null,
      m.status ? h('span', {}, m.status) : null,
      m.priority ? h('span', {}, m.priority) : null,
      c?.deadlineHint && !passed ? h('span', {}, 'Due ', h('time', { datetime: c.deadlineHint.date }, c.deadlineHint.date)) : null,
      passed ? h('span', { class: 'warn', role: 'note' }, '! Jira date passed') : null,
      // Teamwork Graph: the company goal(s) this work supports, read as the viewer (an issue without one inherits its parent's).
      ...goals.map((g) => h('span', {}, 'Goal: ', named(extLink(g.url, g.name)), GOAL_STATE[g.state] ? ` (${GOAL_STATE[g.state]})` : '', g.via === 'parent' ? h('span', { class: 'sr-only' }, ' via the parent work item') : null)),
    ].filter(Boolean);
    return h('div', { class: 'meta small muted' }, ...bits);
  }

  /** The case head: the title (the chooser when there are several), one line of context, and the one thing to do. */
  function caseHead(p, action) {
    const many = S.board.proposals.length > 1;
    return h('div', { class: 'casehead' },
      h('div', { class: 'headline', role: 'region', 'aria-label': 'At a glance' },
        h('h2', { class: 'title', 'data-wc': 'skip' }, p.title),
        many ? proposalPicker(p) : null,
        metaLine(p)),
      action);
  }

  /** A re-opened request that every department has kept or sent again: only the planning time is still to come. */
  const allAnswered = (p) => p.state === 'COLLECTING' && Boolean(p.outcome?.reopened) && p.requiredDepts.every((d) => (p.outcome.answered ?? []).includes(d));

  /**
   * The time left, said once on the page. "Due" is always the moment the current step closes (the same moment "All
   * releases" shows). When the work must start sooner to keep the release, that is a second line of its own. A request
   * waiting for a person has no deadline: it says how long it has waited, and the latest release date when one is known.
   */
  function dueBox(p, model, stuck) {
    const first = (label, iso, late) => h('div', {}, h('span', {}, late ? `! ${label}` : label), ' ', h('b', { 'data-due': iso, title: utc(iso) }, rel(iso)), ' ', h('span', { class: 'small muted' }, tm(iso)));
    const box = (late, ...lines) => h('div', { class: `duebox${late ? ' late' : ''}` }, ...lines);
    if (p.state === 'ESCALATED') {
      const wait = (stuck?.blockers ?? []).find((b) => !b.dept);
      return box(false, h('div', {}, wait ? `Waiting ${wait.waited === 'less than an hour' ? '<1 h' : wait.waited}` : 'Waiting'), stuck?.deadline ? h('div', { class: 'small muted' }, 'Release due ', tm(stuck.deadline, fmtDay(stuck.deadline))) : null);
    }
    if (p.state === 'SCOPE_PENDING') {
      const due = (p.scope ?? []).find((r) => r.status === 'PROPOSED')?.dueAt;
      return due ? box(time(due) < now(), first('Team change', due, time(due) < now())) : null;
    }
    if (p.state !== 'COLLECTING' && p.state !== 'PENDING_SIGNOFF') return null;
    const run = model?.runway;
    const step = p.dueAt ?? run?.actBy;
    if (!step) return null;
    const over = time(step) < now();
    const meDepts = new Set(S.board?.me?.departments ?? []);
    // In a sign-off, "Approve due in …" is for the person who owes it; everyone else is told who is waited for in the line below.
    const owes = p.state !== 'PENDING_SIGNOFF' || Object.entries(p.depts ?? {}).some(([d, v]) => v !== 'ACK' && !queuedInChain(p, d) && (approverOf(d) ? approverOf(d).you : meDepts.has(d)));
    const sooner = run && !run.late && time(step) - time(run.actBy) >= 60000;
    // Re-opened: Concordia plans when the window ends, not when the answers are in, so answering earlier keeps nothing.
    const waitsForWindow = p.state === 'COLLECTING' && Boolean(p.outcome?.reopened);
    const moves = Boolean(run?.late) || over || Boolean(waitsForWindow && sooner);
    const second = moves ? h('div', { class: 'small keep bad' }, run?.late && !over ? '! ' : '', 'Release may move')
      : sooner ? h('div', { class: 'small keep' }, 'Keep ', tm(run.releaseAt, fmtDay(run.releaseAt)), ' release: by ', tm(run.actBy)) : null;
    // Every department has kept or sent: nobody is asked for anything, the head says when the plan is made.
    if (allAnswered(p)) {
      return box(false, h('div', {}, h('span', {}, 'All answered · planned again'), ' ', h('b', {}, tm(step))),
        moves ? h('div', { class: 'small keep bad' }, 'Release may move') : null);
    }
    if (!owes) return over ? box(true, first('Approval', step, true), second) : second ? box(Boolean(run?.late), second) : null;
    return box(over || Boolean(run?.late), first(p.state === 'COLLECTING' ? 'Answer' : 'Approve', step, over), p.state === 'COLLECTING' || sooner ? second : null);
  }

  const SECTIONS = [['now', 'Now'], ['context', 'Context'], ['record', 'Record']];
  /** The course team also has one tab for who is here (Status) and one for how far along (Progress). */
  const TEAM_SECTIONS = [['now', 'Now'], ['status', 'Status'], ['progress', 'Progress & meetings'], ['context', 'Context'], ['record', 'Record']];
  /** The parts of Now, each its own inner tab when more than one is there; the same words head the cards themselves. */
  const NOW_TAB = { turn: 'Your turn', signoff: 'Who signs off', why: 'Why this time', more: 'More actions' };

  /**
   * A tab list over panels that are all drawn and only hidden, so switching never redraws the panel and nothing anyone
   * typed is lost. Arrow keys, Home and End move between tabs. Used for the proposal sections and for the parts of Now.
   * `items` is [id, label, nodes]; `ids(id)` names the tab and panel elements; `onShow(id)` runs after every switch.
   */
  function makeTabs({ items, current, ids, label, listClass = 'tabs', tabClass = 'tab', panelClass = 'section', onShow = () => {} }) {
    const order = items.map(([id]) => id);
    let at = order.includes(current) ? current : order[0];
    const tabEls = {}, panels = {};
    const show = (id, focus) => {
      at = id;
      for (const k of order) {
        const on = k === id;
        tabEls[k].setAttribute('aria-selected', String(on));
        tabEls[k].setAttribute('tabindex', on ? '0' : '-1');
        panels[k].hidden = !on;
      }
      onShow(id);
      if (focus) tabEls[id].focus?.();
    };
    for (const [id, text, nodes] of items) {
      const on = at === id, n = ids(id);
      tabEls[id] = h('button', { class: tabClass, role: 'tab', id: n.tab, 'aria-selected': on, 'aria-controls': n.panel, tabindex: on ? '0' : '-1', onclick: () => show(id) }, text);
      panels[id] = h('div', { class: panelClass, role: 'tabpanel', id: n.panel, 'aria-labelledby': n.tab, tabindex: '-1' }, ...(nodes || []).filter(Boolean));
      panels[id].hidden = !on;
    }
    const list = h('div', { class: listClass, role: 'tablist', 'aria-label': label }, ...order.map((id) => tabEls[id]));
    list.addEventListener('keydown', (e) => {
      const seen = order.filter((k) => !tabEls[k].hidden || k === at); // a tab folded under “More” is not on the arrow path
      const i = seen.indexOf(at);
      const to = { ArrowRight: seen[(i + 1) % seen.length], ArrowLeft: seen[(i + seen.length - 1) % seen.length], Home: seen[0], End: seen.at(-1) }[e.key];
      if (!to) return;
      e.preventDefault?.();
      show(to, true);
    });
    const contains = (root, el) => root === el || kidsOf(root).some((k) => k && k.nodeType === 1 && contains(k, el));
    /** Shows the tab whose panel holds `el` (a jump target inside a hidden tab). */
    const reveal = (el) => { const id = el && order.find((k) => contains(panels[k], el)); if (id && id !== at) show(id); return id ?? null; };
    return { list, panels, order, show, reveal, current: () => at, tabEls };
  }

  /**
   * Office-form rule: a tab list shows only the tabs in `keep`; the rest wait behind one “More” button.
   * A tab that is selected (or jumped to) always shows, so a jump never lands in a hidden panel. Returns the node to draw
   * and `sync()` for the tab list's onShow.
   */
  function foldExtraTabs(tabs, keep, key, { button = true, onSync = null } = {}) {
    const extra = tabs.order.filter((id) => !keep.includes(id));
    if (!extra.length) return { node: tabs.list, sync: () => {} };
    const isOpen = () => Boolean(S[key]) || extra.includes(tabs.current());
    const btn = h('button', { class: 'moretab', type: 'button', onclick: () => {
      if (isOpen()) { S[key] = false; if (extra.includes(tabs.current())) tabs.show(keep[0]); } else S[key] = true;
      sync();
    } });
    function sync() {
      const open = isOpen();
      for (const id of extra) tabs.tabEls[id].hidden = !open;
      btn.setAttribute('aria-expanded', String(open));
      btn.textContent = open ? 'Fewer' : 'More';
      onSync?.();
    }
    sync();
    return { node: button ? h('div', { class: 'tabrow' }, tabs.list, btn) : tabs.list, sync };
  }

  /**
   * One tab, one job. `overview` is the large part of the head (steps, graph): it shows on Now only. Inside Now, the parts
   * (your turn, who signs off, why this time, more actions) are inner tabs when more than one is there.
   */
  function sectionTabs(parts, overview = [], nowItems = null) {
    const sections = courseTeam() ? TEAM_SECTIONS : SECTIONS;
    const fold = () => { for (const el of overview.filter(Boolean)) el.hidden = S.section !== 'now'; };
    const present = (nowItems ?? []).filter(([, , nodes]) => nodes.some(Boolean));
    // Course team only: its Now is the long one (seat map, connect card, plan reasons, more actions); a general request
    // keeps its short list. A part that is a fold opens when its tab is chosen, so one press shows it.
    const openFolds = (panel) => { for (const k of kidsOf(panel)) { const key = k?.nodeType === 1 && tagOf(k) === 'details' ? k.getAttribute('data-drawer') : null; if (key) openDrawer(key, k); } };
    let innerFold = null, outerFold = null;
    const inner = courseTeam() && present.length > 1 ? makeTabs({
      items: present, current: S.nowTab, label: 'Parts of Now', listClass: 'tabs subtabs', tabClass: 'tab subtab', panelClass: 'subsection',
      ids: (id) => ({ tab: `now-tab-${id}`, panel: `now-panel-${id}` }), onShow: (id) => { S.nowTab = id; openFolds(inner.panels[id]); innerFold?.sync(); },
    }) : null;
    if (inner) { innerFold = foldExtraTabs(inner, [present[0][0]], 'moreTabs', { button: false }); openFolds(inner.panels[inner.current()]); }
    const nowNodes = inner ? [innerFold.node, ...inner.order.map((id) => inner.panels[id]), ...(parts.now || []).filter((n) => !present.some(([, , nodes]) => nodes.includes(n)))] : parts.now;
    const outer = makeTabs({
      items: sections.map(([id, text]) => [id, text, id === 'now' ? nowNodes : parts[id]]), current: S.section, label: 'Request sections',
      ids: (id) => ({ tab: `tab-${id}`, panel: `panel-${id}` }), onShow: (id) => { S.section = id; fold(); outerFold?.sync(); },
    });
    outerFold = foldExtraTabs(outer, ['now', 'record'], 'moreTabs', { onSync: () => innerFold?.sync() });
    S.section = outer.current();
    fold();
    /** Section first, then the inner tab of Now that holds the target, so a jump never lands in a hidden panel. */
    const show = (id, focus) => outer.show(id, focus);
    const reveal = (el) => { inner?.reveal(el); };
    return { nodes: [outerFold.node, ...outer.order.map((id) => outer.panels[id])], show, reveal };
  }

  /** Five steps: shape and words say what is done, what is current and what comes after. */
  function stepsView(p, releaseAt) {
    const history = S.history?.get(p.proposalId)?.data;
    const result = history?.outcome?.result ? resultWords(history.outcome.result)[0] : null;
    const humanDepts = (S.board.config.departments ?? []).filter((d) => d.humanConfirm).map((d) => d.key);
    const opener = p.createdBy ? who(p.createdBy) : '';
    const steps = stepsModel(p, { names: keyNames(), opener: opener === NO_NAME ? '' : opener, releaseAt, result, humanDepts, handoffs: handoffsOf(p), now: now(), partyWords });
    const renderNote = (step) => step.note.map((part) => (typeof part === 'string' ? part : tm(part.at, part.day ? fmtDay(part.at) : undefined)));
    if (S.w < 560 && steps.length) {
      const compact = stepsCompactModel(steps);
      return h('div', { class: 'guide guide-compact', role: 'region', 'aria-label': 'Where this decision is' },
        h('div', { class: 'guidecap small muted' }, 'Request progress'),
        h('span', { class: 'sr-only' }, compact.srFull),
        drawer(`steps-${p.proposalId}`, { class: 'stepsfold' },
          h('summary', { class: 'small' }, compact.summary),
          compact.active?.note?.length ? h('div', { class: 'small muted steps-active-note', 'data-wc': compact.active.key === 'opened' ? 'skip' : null }, renderNote(compact.active)) : null,
          h('ol', { class: 'steps-vertical' }, steps.map((step) => h('li', { class: `g-${step.state}`, 'aria-current': step.state === 'now' ? 'step' : null },
            h('i', { class: 'dotmark', 'aria-hidden': 'true' }, step.state === 'done' ? '✓' : ''),
            h('div', { class: 'stepbody' },
              h('strong', {}, step.name),
              h('span', { class: 'stepnote', 'data-wc': step.key === 'opened' ? 'skip' : null }, renderNote(step)),
              h('span', { class: 'sr-only' }, ` ${step.word}`)))))));
    }
    return h('div', { class: 'guide', role: 'region', 'aria-label': 'Where this decision is' },
      h('div', { class: 'guidecap small muted' }, 'Request progress'),
      h('ol', {}, steps.map((step) => h('li', { class: `g-${step.state}`, 'aria-current': step.state === 'now' ? 'step' : null },
        h('i', { class: 'dotmark', 'aria-hidden': 'true' }, step.state === 'done' ? '✓' : ''),
        h('strong', {}, step.name),
        h('span', { class: 'stepnote', 'data-wc': step.key === 'opened' ? 'skip' : null }, renderNote(step)),
        h('span', { class: 'sr-only' }, ` ${step.word}`)))));
  }

  /** The ring at the release: how many departments are in. */
  function ring(model) {
    const R = 30, C = 2 * Math.PI * R, share = model.total ? model.done / model.total : 0;
    return svgEl('svg', { class: 'ring', viewBox: '0 0 76 76', width: 76, height: 76, role: 'img', 'aria-label': partyWords(`${model.done} of ${model.total} departments ${model.unit}`) },
      svgEl('circle', { cx: 38, cy: 38, r: R, class: 'ring-rest' }),
      share ? svgEl('circle', { cx: 38, cy: 38, r: R, class: 'ring-in', 'stroke-dasharray': `${(share * C).toFixed(1)} ${C.toFixed(1)}`, transform: 'rotate(-90 38 38)' }) : null,
      svgEl('text', { x: 38, y: 43, 'text-anchor': 'middle', class: 'ring-n' }, `${model.done}/${model.total}`));
  }

  /**
   * The confluence graph: departments on both sides (or stacked on a narrow panel), each with a line into the release.
   * A department with something to open is a button (keyboard and screen reader); the lines are one picture with a summary.
   */
  function graphView(p, model, { panels, mine, choose, buttons, hotFor }) {
    const two = S.w >= TWO_SIDED_FROM;
    const layout = confluenceLayout(model, two ? Math.max(TWO_SIDED_FROM, Math.min(1080, S.w) - 34) : S.w - 34);
    const withPanel = new Map(panels.map((x) => [x.dept, x]));
    const blockers = layout.nodes.some((x) => x.kind !== 'in' && x.kind !== 'none');
    // A department that is in says nothing more (its line and tick do); one that owes says what, how long and who can act.
    // The time left to answer is written once, in the head.
    const status = (n) => {
      if (n.kind === 'in') return h('span', { class: 'sr-only' }, n.status);
      return h('span', { class: 'note' }, n.sentTo ? ['Sent to ', named(n.sentTo)] : n.status,
        n.waited ? ` · waited ${n.waited === 'less than an hour' ? '<1 h' : n.waited}` : null,
        n.actor && (n.actor.you || n.actor.name) ? [' · ', n.actor.you ? 'you' : named(n.actor.name), n.actor.more ? `\u00a0+${n.actor.more}` : null] : null);
    };
    const node = (n) => {
      const open = withPanel.get(n.dept);
      const late = p.requests.some((r) => r.status === 'OPEN' && r.to === n.dept && r.dueAt && time(r.dueAt) < now());
      let name;
      if (open) {
        name = h('button', { class: 'deptpick', 'aria-pressed': choose.current() === n.dept, 'aria-controls': `turn-${n.dept}`, 'data-owes': open.mine && open.owes ? 'yes' : null, 'data-draft': open.mine && open.draft ? 'yes' : null, onclick: () => choose.set(n.dept) }, n.name);
        buttons.set(n.dept, name);
      } else name = h('strong', {}, n.name);
      // The mark can move when another department is opened, so a card that may carry it holds the words, hidden.
      const mayWait = n.hot || Boolean(open?.mine && (open.owes || open.draft));
      const words = mayWait ? h('span', { class: 'waiting small' }, 'Waiting on:') : null;
      if (words) words.hidden = !n.hot;
      const classes = (hot) => `node t-${n.tone} k-${n.kind}${hot ? ' hot' : ''}${late ? ' late' : ''}`;
      const card = h('li', { class: classes(n.hot), 'data-dept': n.dept, style: two ? `left:${(n.x / layout.width) * 100}%;width:${(layout.cardWidth / layout.width) * 100}%;top:${n.y}px` : null },
        two ? null : svgEl('svg', { class: 'stub', viewBox: '0 0 44 20', width: 44, height: 20, 'aria-hidden': 'true' }, ...lines(n)),
        h('span', { class: 'mark', 'aria-hidden': 'true' }, n.mark),
        words,
        name,
        mine.has(n.dept) ? h('span', { class: 'muted small you' }, 'you') : null,
        status(n),
        n.letters.length ? h('span', { class: 'letters', role: 'img', 'aria-label': `Comment quotes ${n.letters.join(', ')}`, title: `Comment quotes ${n.letters.join(', ')}` }, n.letters.map((l) => h('span', { class: 'letter' }, l))) : null);
      choose.onChange((dept) => { const hot = hotFor(dept) === n.dept; card.className = classes(hot); if (words) words.hidden = !hot; });
      return card;
    };
    function lines(n) {
      return [
        ...n.segments.map((s) => svgEl('path', { d: s.d, class: `line line-${s.style}` })),
        n.stop ? svgEl('circle', { cx: n.stop.x, cy: n.stop.y, r: 7, class: `stop stop-${n.stop.style}` }) : null,
        n.stop && n.stop.mark ? svgEl('text', { x: n.stop.x, y: n.stop.y + 4, 'text-anchor': 'middle', class: `stopmark stop-${n.stop.style}` }, n.stop.mark) : null,
      ].filter(Boolean);
    }
    const core = h('div', { class: `core t-${model.center.tone}`, style: two ? `left:${(layout.core.x / layout.width) * 100}%;width:${(layout.core.width / layout.width) * 100}%;top:${layout.core.y}px` : null },
      ring(model),
      h('span', { class: 'ringunit small muted', 'aria-hidden': 'true' }, model.unit),
      h('div', { class: 'corepill' }, model.center.label === 'Earliest' ? 'Earliest release' : model.center.label),
      model.center.at ? h('div', { class: 'when' }, tm(model.center.at)) : null);
    const list = h('ul', { class: 'nodes', 'aria-label': partyWords('Departments') }, ...layout.nodes.map(node));
    const heading = h('h3', { class: 'sr-only' }, partyWords(blockers ? 'Departments · Where it is stuck' : 'Departments'));
    // Stacked: the release first, so the answer is on the first screen however many departments follow.
    if (!two) return h('div', { class: 'confluence one', role: 'region', 'aria-label': partyWords('Departments and release') }, heading, h('p', { class: 'sr-only' }, model.summary), core, list);
    const wires = svgEl('svg', { class: 'wires', viewBox: `0 0 ${layout.width} ${layout.height}`, preserveAspectRatio: 'none', width: '100%', height: layout.height, role: 'img', 'aria-label': model.summary }, ...layout.nodes.flatMap(lines));
    const kinds = new Set(layout.nodes.map((n) => n.kind));
    const legend = [['in', 'In'], ['owed', 'Owed'], ['nobody', 'Nobody'], ['draft', 'Draft'], ['rejected', 'Refused']].filter(([k]) => kinds.has(k) && p.state !== 'COMMITTED');
    return h('div', { class: 'confluence two', role: 'region', 'aria-label': partyWords('Departments and release') }, heading,
      h('div', { class: 'canvas', style: `height:${layout.height}px` }, wires, list, core),
      legend.length ? h('div', { class: 'graphkey small muted' }, ...legend.map(([k, t]) => h('span', {}, h('i', { class: `key key-${k}`, 'aria-hidden': 'true' }), t)), panels.length ? h('span', { class: 'hint' }, partyWords('Select a department')) : null) : null);
  }

  /** One department's block under the graph: what it can do (if it is yours) and what it owes, with the way to act on it. */
  function deptPanels(p, myPanels, stuck, mine) {
    const blockers = stuck?.blockers ?? [];
    const byMine = new Map(myPanels.map((x) => [x.dept, x]));
    const myDepts = p.requiredDepts.filter((d) => mine.has(d));
    const open = ['COLLECTING', 'PENDING_SIGNOFF'].includes(p.state);
    return p.requiredDepts.map((dept) => {
      const own = byMine.get(dept);
      const owed = blockers.filter((b) => b.dept === dept);
      // Before the blocker list arrives (or when it cannot be read) the board's own open requests say what is due.
      const waiting = p.state === 'COMMITTED' || p.state === 'REJECTED' ? [] : p.requests.filter((r) => r.status === 'OPEN' && r.to === dept);
      const facts = owed.length ? owed.map((b, i) => blockerLine(p, b, i === 0))
        : waiting.map((r) => h('div', { class: 'small muted due' }, `${kindLabel(r)}${r.dueAt ? ` · ${rel(r.dueAt)}` : ''}`));
      const ask = !own && open && myDepts.length && !mine.has(dept) ? h('div', { class: 'row' }, h('button', { disabled: S.busy, onclick: () => jump('ask', dept) }, 'Ask question')) : null;
      const nodes = [...(own?.nodes ?? []), ...facts, ask].filter(Boolean);
      if (!nodes.length) return null;
      const el = h('div', { class: 'deptpanel', id: `turn-${dept}`, 'data-dept': dept }, own ? null : h('h4', {}, deptName(dept)), ...nodes);
      return { dept, mine: Boolean(own), owes: Boolean(own?.owes), draft: Boolean(own?.draft), review: Boolean(own?.review), approve: own?.approve ?? null, title: own?.title ?? null, el };
    }).filter(Boolean);
  }

  /**
   * One department at a time. The first choice is yours, the one whose suggestion earned the highest AI level, else the one
   * holding things up; it stays until that department has nothing left. Switching only hides and shows, so nothing typed is lost.
   */
  function chooser(p, panels, blk) {
    const keys = panels.map((x) => x.dept);
    const own = panels.filter((x) => x.mine);
    S.manual = S.manual || new Set();
    let chosen = S.dept.get(p.proposalId);
    const idle = own.some((x) => x.owes || x.draft) && !own.some((x) => x.dept === chosen && (x.owes || x.draft));
    if (!keys.includes(chosen) || (own.length && !S.manual.has(p.proposalId) && (!own.some((x) => x.dept === chosen) || idle))) {
      const weight = new Map();
      for (const x of suggestionsOf(p)) weight.set(x.dept, Math.max(weight.get(x.dept) ?? 0, 1 + x.level));
      const due = (x) => Number(Boolean(x.owes || x.draft));
      chosen = own.length ? [...own].sort((a, b) => due(b) - due(a) || (weight.get(b.dept) ?? 0) - (weight.get(a.dept) ?? 0))[0].dept
        : keys.includes(blk?.req?.to) ? blk.req.to : keys[0];
      S.dept.set(p.proposalId, chosen);
    }
    for (const x of panels) x.el.hidden = x.dept !== chosen;
    const buttons = new Map();
    const watchers = [];
    return {
      buttons,
      current: () => S.dept.get(p.proposalId),
      onChange: (f) => watchers.push(f),
      set(dept) {
        S.dept.set(p.proposalId, dept);
        S.manual.add(p.proposalId);
        for (const x of panels) x.el.hidden = x.dept !== dept;
        for (const [d, b] of buttons) b.setAttribute('aria-pressed', String(d === dept));
        for (const f of watchers) f(dept);
      },
    };
  }

  /** The first thing a person can type into or press inside a block. */
  function focusIn(el) {
    const find = (n, pred) => { if (!n || n.nodeType !== 1 || n.hidden === true) return null; if (pred(n)) return n; for (const k of kidsOf(n)) { const f = find(k, pred); if (f) return f; } return null; };
    const target = find(el, (n) => n.getAttribute('data-focus') != null) ?? find(el, isControl) ?? find(el, (n) => tagOf(n) === 'button');
    if (target) target.focus?.(); else { el.setAttribute('tabindex', '-1'); el.focus?.(); }
  }
  /** Scroll to where the work is and put the keyboard there, opening whatever folds it. */
  function jump(to, dept = null) {
    const t = S.targets?.[to];
    if (!t) return;
    t.section?.show('now');
    const el = to === 'turn' ? t.panels.find((x) => x.dept === t.choose.current())?.el : t.el;
    if (!el) return;
    t.section?.reveal?.(el);
    for (const [key, d] of t.folds ?? []) openDrawer(key, d);
    const openMarked = (n) => { if (!n || n.nodeType !== 1 || n.hidden === true) return; const key = n.getAttribute('data-jump-open'); if (key) openDrawer(key, n); for (const k of kidsOf(n)) openMarked(k); };
    openMarked(el);
    if (to === 'ask' && dept && t.select) { t.select.value = dept; for (const o of t.select.kids ?? t.select.options ?? []) o.selected = o.value === dept; }
    el.scrollIntoView?.({ block: 'start' });
    focusIn(to === 'ask' && t.focus ? t.focus : el);
  }

  /** The one solid button of the page: what this person has to do now. None: who the request waits for. */
  function actionBox(p, model, next, waiting, stuck, { due = true } = {}) {
    const button = next ? h('button', { class: 'primary jump', disabled: S.busy && next.go === 'result', onclick: () => jump(next.go) }, next.label) : null;
    const line = !next && waiting.length && !p.signoffChain?.sequential ? h('div', { class: 'waitline small' }, `Waiting: ${waiting.slice(0, 2).join(', ')}${waiting.length > 2 ? ` +${waiting.length - 2}` : ''}`) : null;
    return { el: h('div', { class: 'actionbox' }, due ? dueBox(p, model, stuck) : null, button, line), button };
  }

  /** The release time moved after this person's action: say from what to what, and after whose answer. */
  function releaseChange(p, model) {
    const settled = !S.busy && (p.state === 'COMMITTED' || p.state === 'PENDING_SIGNOFF' ? Boolean(model.center.at) : Boolean(S.blockers?.get(p.proposalId)?.fresh));
    if (settled) {
      const to = model.center.at;
      if (S.moved?.pid === p.proposalId && S.moved.loaded) {
        if (to && S.moved.from !== to) {
          const change = { from: S.moved.from, to, dept: S.moved.dept };
          S.changed.set(p.proposalId, change);
          toast(`Release moved: ${fmt(change.from)} → ${fmt(change.to)}${change.dept ? ` after ${deptName(change.dept)}` : ''}`);
        }
        S.moved = null;
      }
      if (to) S.shown.set(p.proposalId, to);
    }
    const c = S.changed.get(p.proposalId);
    // While requirements are still coming in, the line's place is kept empty, so the banner appearing never pushes the
    // next suggestion down under a click (live check 2026-12-05).
    if (!c) return p.state === 'COLLECTING' ? h('div', { class: 'changed small slot', 'aria-hidden': 'true' }, '\u00a0') : null;
    return h('div', { class: 'changed small', role: 'status' }, 'Release moved: ', tm(c.from), ' → ', tm(c.to), c.dept ? ` · after ${deptName(c.dept)}` : null);
  }

  /** A re-opened request: why it was re-opened, why a person was needed, and when the plan is made again. */
  function reopenedBlock(p) {
    if (p.state !== 'COLLECTING' || !p.outcome?.reopened) return null;
    const o = p.outcome;
    const was = typeof o.escalation === 'string' ? o.escalation.trim() : '';
    return h('div', { class: 'reopened', role: 'note' },
      h('div', {}, h('strong', {}, 'Re-opened: '), o.reopenReason ? h('span', { 'data-wc': 'skip' }, `“${o.reopenReason}”`) : 'no reason recorded'),
      was ? h('div', { class: 'small' }, 'Needed a person: ', h('span', { 'data-wc': 'skip' }, o.escalationByPerson ? was : said(was, keyNames()))) : null,
      // Once every department has answered, the head says when the plan is made: not a second time here.
      p.dueAt && !allAnswered(p) ? h('div', { class: 'small muted' }, 'Planned again ', tm(p.dueAt)) : null);
  }

  /** A request that needs a person: why, and who can decide. */
  function escalationBlock(p, stuck) {
    if (p.state !== 'ESCALATED') return null;
    const names = keyNames();
    const reason = typeof p.outcome?.reason === 'string' ? p.outcome.reason.trim() : '';
    const shown = !reason ? 'No reason was recorded.' : p.outcome.reasonByPerson ? reason : plainText(reason, names);
    const first = firstSentence(shown);
    // A reason a person typed is shown as typed: a time inside it is not moved to the reader's clock.
    const asShown = (t) => (p.outcome?.reasonByPerson ? t : withLocalTimes(t));
    const decision = (stuck?.blockers ?? []).filter((b) => !b.dept);
    const clash = (p.arbitration?.conflicts ?? []).flatMap((c) => c.depts ?? []);
    return h('div', { class: 'escalation', role: 'note' },
      h('div', {}, h('strong', {}, 'Why a person: '), asShown(first)),
      first !== shown ? drawer(`why-esc-${p.proposalId}`, {}, h('summary', { class: 'small' }, 'Full reason'), h('p', { class: 'small' }, asShown(shown))) : null,
      clash.length ? h('div', { class: 'small' }, `Conflict: ${[...new Set(clash)].map(deptName).join(', ')}`) : null,
      ...decision.map((b) => blockerLine(p, b, true)));
  }

  // Line icons (Lucide, ISC licence): path data only, drawn in the current text colour.
  const ICON_PATHS = {
    flag: ['M4 22V4a1 1 0 0 1 .4-.8A6 6 0 0 1 8 2c3 0 5 2 7.333 2q2 0 3.067-.8A1 1 0 0 1 20 4v10a1 1 0 0 1-.4.8A6 6 0 0 1 16 16c-3 0-5-2-8-2a6 6 0 0 0-4 1.528'],
    check: ['M20 6 9 17l-5-5'],
    back: ['M20 20v-7a4 4 0 0 0-4-4H4', 'M9 14 4 9l5-5'],
    clock: ['M12 6v6l4 2', 'M22 12a10 10 0 1 1-20 0 10 10 0 0 1 20 0'],
    wait: ['M12 6v6l4 2', 'M22 12a10 10 0 1 1-20 0 10 10 0 0 1 20 0'],
    swap: ['m16 3 4 4-4 4', 'M20 7H4', 'm8 21-4-4 4-4', 'M4 17h16'],
    pencil: ['M21.174 6.812a1 1 0 0 0-3.986-3.987L3.842 16.174a2 2 0 0 0-.5.83l-1.321 4.352a.5.5 0 0 0 .623.622l4.353-1.32a2 2 0 0 0 .83-.497z'],
    cancel: ['M22 12a10 10 0 1 1-20 0 10 10 0 0 1 20 0', 'm4.9 4.9 14.2 14.2'],
    sun: ['M16 12a4 4 0 1 1-8 0 4 4 0 0 1 8 0', 'M12 2v2', 'M12 20v2', 'm4.93 4.93 1.41 1.41', 'm17.66 17.66 1.41 1.41', 'M2 12h2', 'M20 12h2', 'm6.34 17.66-1.41 1.41', 'm19.07 4.93-1.41 1.41'],
    moon: ['M12 3a6 6 0 0 0 9 9 9 9 0 1 1-9-9Z'],
    contrast: ['M22 12a10 10 0 1 1-20 0 10 10 0 0 1 20 0', 'M12 18a6 6 0 0 0 0-12v12z'],
  };
  const icon = (name) => svgEl('svg', { class: 'rl-svg', viewBox: '0 0 24 24', 'aria-hidden': 'true', focusable: 'false' }, ...(ICON_PATHS[name] ?? []).map((d) => svgEl('path', { d })));
  const initials = (name) => {
    if (!name || name === NO_NAME || name === 'Not assigned') return '?';
    const words = String(name).replace(/\(.*?\)/g, '').trim().split(/\s+/).filter(Boolean);
    return (words.length > 1 ? words[0][0] + words.at(-1)[0] : words[0]?.slice(0, 1) ?? '?').toUpperCase();
  };

  /**
   * The relay (course team, design 2026-12-04): one status sentence a person reads in three seconds, the release time,
   * then the five sign-offs as people in order with the PM's two steps in one capsule, and the publish record last.
   * Built only from the chain the board already sends; null where the old head says more (requirements not in yet).
   */
  function relayTrack(p, cm, m, mine) {
    if (!['PENDING_SIGNOFF', 'ESCALATED', 'COMMITTED'].includes(p.state)) return null;
    const sign = cm.steps.filter((s) => s.dept && s.dept !== 'publish');
    if (!sign.length) return null;
    const pub = cm.steps.find((s) => s.dept === 'publish') ?? null;
    const cover = S.board.cover ?? { deputy: null, active: [] };
    const covered = (d) => Boolean(cover.deputy && (cover.active ?? []).includes(d));
    const rework = p.state === 'PENDING_SIGNOFF' ? cm.rework : null;
    const voided = new Set(rework ? cm.voided.map((v) => v.dept) : []);
    const holder = (st) => st.signedBy || st.covering || (covered(st.dept) ? cover.deputy : null) || (m.people[st.dept] || [])[0] || null;
    const yoursAt = (d) => p.notYou?.dept !== d && (approverOf(d) ? approverOf(d).you : mine.has(d));
    const active = sign.find((s) => s.active) ?? null;
    const firstOpen = sign.find((s) => s.status !== 'signed') ?? null;
    const signed = sign.filter((s) => s.status === 'signed').length;
    const total = sign.length;

    // One kind per step, the same words and marks wherever the step is shown.
    const kindOf = (st) => {
      if (st.status === 'signed') return ['signed', st.signedAt ? `${STEP_WORD.signed} ${hm(st.signedAt)}` : STEP_WORD.signed, 'check'];
      if (st.status === 'draft') return ['draft', 'Draft', 'pencil'];
      if (st.status === 'sent_back' || (rework && rework.by === st.dept)) return ['back', 'Sent back', 'back'];
      if (voided.has(st.dept)) return ['void', 'Cancelled', 'cancel'];
      if (st.status === 'unsigned' || (p.state === 'ESCALATED' && st === firstOpen)) return ['stop', 'Not signed', 'clock'];
      if (st.status === 'your_turn') return covered(st.dept) ? ['cover', yoursAt(st.dept) ? 'Your turn' : 'Deputy’s turn', null] : ['turn', yoursAt(st.dept) ? 'Your turn' : 'Current turn', null];
      return ['wait', STEP_WORD.waiting, null];
    };

    // The one status of the page.
    // the head is one conclusion sentence plus one status dot; the step is the grey line.
    // the Next line under the relay says only what is still missing.
    let tone = 'plain', ico = 'wait', say, sub, dot = RELAY_DOT.waiting, dotTone = null, nextSay = null;
    const pmName = (() => { const id = m.PM.map((r) => (m.people[r] || [])[0]).find(Boolean); return id ? who(id) : 'PM'; })();
    if (p.rolesMissing?.length) { tone = 'warn'; ico = 'clock'; say = 'Withdraw this and open a new request'; dot = RELAY_DOT.stuck; sub = `Opened without ${p.rolesMissing.map(deptName).join(', ')}: every role signs now`; nextSay = 'its opener, a PM or an administrator withdraws it'; }
    else if (p.state === 'ESCALATED') { tone = 'warn'; ico = 'clock'; say = 'Stuck: needs a decision'; dot = RELAY_DOT.stuck; sub = `Waiting for a decision · ${signed} of ${total} signed`; nextSay = 'a decision-maker decides how this goes on'; }
    else if (rework) { tone = 'bad'; ico = 'back'; say = rework.by ? `Sent back by ${deptName(rework.by)}` : 'Sent back'; dot = RELAY_DOT.back; sub = 'Waiting for a new version or Ready for review'; nextSay = 'a new version, then Ready for review'; }
    else if (active) {
      // On leave the PM can still sign: only the deputy is called the deputy (12-16: the PM read "Your turn as the PM's deputy").
      const yours = yoursAt(active.dept), dep = covered(active.dept) && (!yoursAt(active.dept) || cover.deputy === S.board.me?.accountId);
      const person = holder(active);
      // The same verb as the button the person presses (a seated assistant's draft is confirmed, a plan is approved).
      const verb = (active.status === 'draft' ? APPROVE_LABEL.draft : APPROVE_LABEL.plan).replace(/^(\w+) /, (w) => `${w.toLowerCase()}the `);
      if (yours) { tone = dep ? 'dep' : 'accent'; ico = dep ? 'swap' : 'flag'; say = dep ? `Your turn as the PM’s deputy: ${verb}` : `Your turn: ${verb}`; dot = RELAY_DOT.you; }
      else if (p.notYou) { say = `Waiting on another person as ${deptName(active.dept)}`; }
      else { say = person ? `Waiting on ${who(person)} to approve` : `Waiting on ${deptName(active.dept)} to approve`; }
      sub = `Step ${active.step} of ${total} · ${active.stepLabel}`;
      const seat = (p.agentSeats || {})[active.dept] || null;
      const needs = [];
      if (!p.deliverableVersion) needs.push(signed ? 'choose the file to review (approvals start again at step 1)' : 'choose the file to review');
      if (p.notYou) needs.push(`another person with the ${deptName(p.notYou.dept)} role approves ${active.stepLabel}`); // the reason ("you opened this request") stays in the card below, said once
      else needs.push(`${yours ? 'you approve' : `${person ? who(person) : deptName(active.dept)} approves`} ${active.stepLabel}`);
      nextSay = needs.join(', then ') + (seat?.verified ? ' (the assistant has verified it)' : '');
      // the assistant's verified state is the first thing seen, not only inside Who signs off.
      if (seatReady(seat)) { dot = `${VERIFIED_BY}${agentName(seat)}`; dotTone = 'ok'; }
    } else if (p.state === 'COMMITTED') {
      const st = pub?.status ?? 'to_record';
      if (st === 'recorded') { tone = 'ok'; ico = 'check'; say = 'Published and recorded'; dot = RELAY_DOT.done; }
      else if (st === 'rolled_back') { tone = 'bad'; ico = 'back'; say = 'Published, then taken back'; dot = RELAY_DOT.taken; }
      else if (yoursAt('pm_review')) { tone = 'accent'; ico = 'flag'; say = 'Your turn: record the result'; dot = RELAY_DOT.you; nextSay = 'you record the publish result'; }
      else { say = 'All signed · waiting for the publish record'; nextSay = `${pmName} records the publish result`; }
      sub = `All ${total} signed · Concordia does not publish`;
    } else { say = `${signed} of ${total} signed`; }

    const rel = releaseIso(p.arbitration);
    const head = h('div', { class: 'rl-head' },
      h('div', { class: `rl-status rl-${tone}`, role: 'status' },
        h('span', { class: 'rl-ico' }, icon(ico)),
        h('div', { class: 'rl-text' },
          h('p', { class: 'rl-sayline' }, h('span', { class: 'rl-say' }, say), h('span', { class: `rl-dot d-${dotTone ?? tone}` }, h('i', { 'aria-hidden': 'true' }), dot)),
          sub ? h('p', { class: 'rl-sub' }, sub) : null)),
      rel ? h('div', { class: 'rl-rel' }, h('span', {}, rework ? 'Release · may move' : 'Release'), h('b', {}, tm(rel))) : null);

    // The PM's two steps sit in one capsule: the hub is one person, and the deputy takes both while the PM is away.
    const pmPair = sign.some((s) => s.dept === 'pm_review') && sign.some((s) => s.dept === 'pm_final');
    const pmCovered = pmPair && (covered('pm_review') || covered('pm_final'));
    const nodes = sign.map((st, i) => {
      const [kind, word, badge] = kindOf(st);
      const prev = sign[i - 1];
      const loop = rework && i > 0 && sign.slice(0, i + 1).some((x) => voided.has(x.dept) || x.dept === rework.by) && (voided.has(st.dept) || st.dept === rework.by);
      const person = holder(st);
      const label = person ? (covered(st.dept) && st.status !== 'signed' && cover.deputy === person && pmName !== 'PM' ? `${who(person)} for ${pmName}` : who(person)) : 'Not assigned';
      const capsule = pmPair && st.dept === 'pm_review';
      return h('li', { class: `rl-node k-${kind}${prev && prev.status === 'signed' ? ' reached' : ''}${loop ? ' loop' : ''}${capsule ? ' rl-pm' : ''}`, 'aria-current': kind === 'turn' || kind === 'cover' ? 'step' : null },
        capsule ? h('span', { class: 'rl-pmcap' }, pmCovered ? [icon('swap'), named(`${who(cover.deputy)} covers ${pmName}`)] : named(`PM · ${pmName}`)) : null,
        h('span', { class: 'rl-tok', 'aria-hidden': 'true' }, named(initials(person ? who(person) : '')), badge ? h('span', { class: 'rl-bdg' }, icon(badge)) : null),
        h('span', { class: 'rl-cap' },
          h('b', {}, `${st.step} ${st.stepLabel}`),
          named(label),
          word ? h('em', {}, word) : h('span', { class: 'sr-only' }, 'Not yet')));
    });
    if (pub) {
      const [kind, word] = pub.status === 'recorded' ? ['rec', 'Recorded'] : pub.status === 'rolled_back' ? ['back', 'Rolled back'] : pub.status === 'to_record' ? ['torec', 'Not recorded'] : ['wait', ''];
      nodes.push(h('li', { class: `rl-node k-${kind}${sign.at(-1).status === 'signed' ? ' reached' : ''}` },
        h('span', { class: 'rl-tok sq', 'aria-hidden': 'true' }, icon('flag'), kind === 'rec' ? h('span', { class: 'rl-bdg' }, icon('check')) : null),
        h('span', { class: 'rl-cap' }, h('b', {}, pub.stepLabel || 'Publish record'), named(pmCovered ? `${who(cover.deputy)} for ${pmName}` : pmName), word ? h('em', {}, word) : h('span', { class: 'sr-only' }, 'Not yet'))));
    }
    const track = h('ol', { class: `rl-track${pmCovered ? ' cover' : ''}`, style: `--n:${nodes.length}`, 'aria-label': 'Sign-offs in order, then the publish record' }, ...nodes);
    const nextLine = nextSay ? h('p', { class: 'rl-next' }, h('b', {}, 'Next'), ' ', nextSay) : null;
    return h('div', { class: 'relay', role: 'region', 'aria-label': 'Where this video is' }, head, track, nextLine);
  }

  /** One request: the head, the steps, the graph; then Now / Context / Record. */
  /** Time left (design 2026-12-04): the deadline as a line to the release, with the signatures already on it. */
  function timeLeft(p, cm, moved = null) {
    const sign = cm.steps.filter((s) => s.dept && s.dept !== 'publish');
    const act = sign.find((s) => s.active);
    const r = runwayModel({ state: p.state, dueAt: p.dueAt, releaseAt: releaseIso(p.arbitration), notifiedAt: act?.notifiedAt ?? null,
      signs: sign.filter((s) => s.status === 'signed' && s.signedAt).map((s) => ({ label: s.stepLabel || deptName(s.dept), at: s.signedAt })), total: sign.length }, now());
    if (!r) return null;
    const at = (pc) => `left:${pc}%`;
    const showNow = r.startLabel !== 'Now' && r.nowPct < 100;
    const label = `Time line from ${fmt(r.startAt)} to the release ${fmt(r.releaseAt)}.${r.dueAt ? ` Approvals close ${fmt(r.dueAt)}.` : ''} ${r.signedCount} of ${r.total} signed.`;
    return h('div', { class: `timeleft${r.late ? ' late' : ''}`, role: 'region', 'aria-label': 'Time left' },
      h('div', { class: 'tl-kick' }, 'Time left'),
      h('div', { class: 'tl-head' }, h('span', { class: 'tl-big' }, r.big[0]), r.big[1] ? h('span', { class: 'small muted' }, r.big[1]) : null),
      h('div', { class: 'tl-plot', role: 'img', 'aria-label': label },
        showNow ? h('span', { class: 'tl-nowl', style: `left:clamp(14px, ${r.nowPct}%, calc(100% - 14px))` }, 'Now') : null,
        h('div', { class: 'tl-bar' },
          h('i', { class: 'tl-fill', style: `width:${r.fillPct}%` }),
          r.over ? h('i', { class: 'tl-over', style: `left:${r.over.left}%;width:${r.over.width}%` }) : null,
          ...r.signs.map((s) => h('span', { class: 'tl-m tl-sig', style: at(s.pct), title: `${s.label} signed ${fmt(s.at)}` }, icon('check'))),
          r.duePct != null ? h('span', { class: 'tl-m tl-due', style: at(r.duePct), title: `Approvals close ${fmt(r.dueAt)}` }) : null,
          showNow ? h('span', { class: 'tl-m tl-needle', style: at(r.nowPct) }) : null,
          h('span', { class: 'tl-flag' }, icon('flag'))),
        h('div', { class: 'tl-ends small muted' }, h('span', {}, r.startLabel, h('br', {}), tm(r.startAt)), h('span', {}, 'Release'))),
      r.dueAt || r.signedCount ? h('ul', { class: 'tl-key small muted' },
        r.dueAt ? h('li', {}, h('i', { class: 'k-due' }), 'Approvals close ', h('b', {}, tm(r.dueAt))) : null,
        r.signedCount ? h('li', {}, h('i', { class: 'k-sig' }), `${r.signedCount} of ${r.total} signed`) : null) : null,
      // "Release moved" always has this one line, so it never pushes a button down.
      moved ? h('p', { class: 'changed tl-moved small', role: 'status' }, 'Release moved ', tm(moved.from), ' → ', tm(moved.to), moved.dept ? ` · after ${deptName(moved.dept)}` : null)
        : h('p', { class: 'changed tl-moved small slot', 'aria-hidden': 'true' }, '\u00a0'));
  }

  /**
   * Course team (design 2026-12-04): the viewer's whole turn in one card beside Time left. Your turn: when the
   * role was told, Got it, the version, then Approve plan (the one solid button) with Send back beside it. Sent back: the
   * reason, what was cancelled, Ready for review. All signed: Record result. Others see when the step was told and received.
   * `holds` is true when the card carries this person's action, so the head adds no button of its own.
   */
  function actionCard(p, cm, mine, { panel = null, after = null, note = null, toVersion = null } = {}) {
    const sign = cm.steps.filter((s) => s.dept && s.dept !== 'publish');
    const st = sign.find((s) => s.active) ?? null;
    const dv = p.deliverableVersion || null;
    const verLine = () => h('div', { class: `ac-ver${dv ? '' : ' none'}` }, h('span', { class: 'ac-verk' }, 'File to review'),
      dv ? [h('b', {}, dv.label), dv.url ? extLink(dv.url, 'Open link ↗', 'tap') : null] : [h('span', {}, 'No file chosen yet'), tip(courseTeam() ? 'Choose the file first: an approval is for one file. Changing the file later cancels earlier approvals.' : 'Approval still works, but the record will not name a file. Changing the file later cancels earlier approvals.')]);
    const beat = (done, ...kids) => h('li', { class: done ? 'done' : 'open' }, h('span', { class: 'ac-dot', 'aria-hidden': 'true' }, done ? icon('check') : null), h('span', {}, ...kids));
    const card = (tone, label, holds, ...kids) => ({ el: h('div', { class: `card actcard${tone ? ` ac-${tone}` : ''}${panel && holds ? ' approve' : ''}`, role: 'region', 'aria-label': label }, ...kids), holds });
    const yours = (d) => p.notYou?.dept !== d && (approverOf(d) ? approverOf(d).you : mine.has(d));
    const rework = p.state === 'PENDING_SIGNOFF' ? cm.rework : null;
    if (rework) {
      const n = cm.voided.length;
      return card('bad', 'Sent back', Boolean(rework.may),
        h('blockquote', { class: 'ac-quote' }, h('span', { 'data-wc': 'skip' }, rework.reason ? `“${rework.reason}”` : 'No reason recorded')),
        h('p', { class: 'small muted ac-line' }, `${n ? `${n} approval${n > 1 ? 's' : ''} cancelled · ` : ''}starts again at step 1`),
        verLine(),
        rework.may ? h('div', { class: 'row ac-btns' },
          h('button', { class: 'primary', disabled: S.busy, onclick: () => act('readyForReview', { proposalId: p.proposalId }, 'Ready: step 1 has been told') }, 'Ready for review'),
          toVersion ? h('button', { class: 'quiet', onclick: toVersion }, 'Add the new version') : null) : null);
    }
    if (p.state === 'PENDING_SIGNOFF' && st) {
      const told = st.notifiedAt ? (st.notified ? beat(true, 'Notified ', tm(st.notifiedAt)) : beat(false, `Not notified: ${st.notifyNote ?? 'not sent'}`)) : beat(false, 'Not notified yet');
      const got = st.seenAt ? beat(true, 'Received by ', st.seenBy ? who(st.seenBy) : 'someone', ' · ', tm(st.seenAt))
        : yours(st.dept) ? h('li', { class: 'open' }, h('span', { class: 'sr-only' }, 'Not marked received. '), h('button', { class: 'ac-got', disabled: S.busy, onclick: () => act('acknowledgeTurn', { proposalId: p.proposalId }, 'Marked as received') }, 'Got it'))
          : beat(false, 'Not marked received');
      const beats = h('ol', { class: 'ac-beats', 'aria-label': 'This turn' }, told, got,
        st.covering ? beat(true, 'Sent to the deputy ', named(who(st.covering))) : null,
        panel ? null : beat(false, 'Not signed', st.notifiedAt ? ` · ${spanWords(now() - time(st.notifiedAt))}` : ''));
      if (panel) {
        if (panel.approve) panel.approve.className = 'primary';
        panel.el.hidden = false;        const dep = Boolean(S.board.cover?.deputy && S.board.cover.deputy === S.board.me.accountId && (S.board.cover.active ?? []).includes(st.dept));
        return card(dep ? 'dep' : 'accent', 'Your turn', true, panel.title ? h('h3', { class: 'ac-kick' }, panel.title) : null, beats, note, panel.el);
      }
      return card('', 'This step', false, p.notYou ? h('p', { class: 'small warnnote', role: 'note' }, `${notYouText(p).replace(/^./, (c) => c.toUpperCase())}.`) : null, beats, verLine());
    }
    if (p.state === 'COMMITTED' && after?.lifted) {
      return card('accent', 'Record the result', true, h('h3', { class: 'ac-kick' }, 'Record the result'), verLine(),
        after.releasePassed ? null : h('p', { class: 'small muted ac-line' }, 'Publish at the release time, then record how it went.'),
        after.resultFold);
    }
    return null;
  }

  /** Why the viewer cannot sign the step whose turn it is, and who can (the server's rule). */
  function notYouText(p) {
    const role = deptName(p.notYou.dept);
    const other = `another person with the ${role} role signs this step${S.board.me.isAdministrator ? ' (add one under People & access)' : ''}`;
    return p.notYou.why === 'opener' ? `you opened this request, so ${other}` : `you already signed as ${deptName(p.notYou.signedAs)}, so ${other}`;
  }

  function proposalView(p, canOpen = false) {
    if (p.state === 'REJECTED') return closedView(p, canOpen);
    const mine = new Set(S.board.me.departments);
    const blk = blockingNow(p);
    const open = ['COLLECTING', 'PENDING_SIGNOFF', 'ESCALATED', 'SCOPE_PENDING'].includes(p.state);
    const stuck = open ? loadBlockers(p) : null;
    const known = stuck && !stuck.error ? stuck : null;
    const history = historyOf(p);
    const points = stuck?.openPoints || [];
    const earlier = history?.decisions?.length || 0;

    const letters = suggestionLetters(p); // before the forms: each suggestion shows its letter there too
    const { answers, panels: myPanels, decide, more, ask } = actionsFor(p, mine, inbox(p, mine));
    const panels = deptPanels(p, myPanels, known, mine);
    const choose = chooser(p, panels, blk);
    // "Waiting on" is the department whose block is open when this person still owes for it; else the one holding things up.
    const hotFor = (dept) => (panels.some((x) => x.dept === dept && x.mine && (x.owes || x.draft)) ? dept : blk.req?.to ?? null);
    const model = confluenceModel(p, known, now(), { names: keyNames(), releaseAt: releaseIso(p.arbitration), hot: hotFor(choose.current()), letters, handoffs: handoffsOf(p), partyWords });

    const result = history && !history.error ? history.outcome : null;
    const turnLabel = (dept) => { const x = panels.find((y) => y.dept === dept && y.mine) ?? panels.find((y) => y.mine); return p.state === 'COLLECTING' ? (x?.review && !x.draft ? 'Review requirements' : 'Add requirements') : x?.draft ? 'Confirm draft' : 'Review plan'; };
    // A department that has answered a re-opened request may still change it, but nothing is waiting for it.
    const turnNow = myPanels.filter((x) => !x.optional);
    const next = answers.length ? { label: p.requests.some((r) => r.status === 'OPEN' && r.kind === 'clarify' && mine.has(r.to)) ? 'Answer question' : 'Answer change', go: 'inbox' }
      : decide ? { label: 'Decide now', go: 'decide' }
        : turnNow.length ? { label: turnLabel(choose.current()), go: 'turn' }
          : p.state === 'COMMITTED' && result?.canRecord && result.releasePassed && !result.result ? { label: 'Add result', go: 'result' } : null;
    // A request waiting for a person says how long in the head and who can act in the block below: not a third time.
    const waiting = p.state === 'COMMITTED' ? [] : p.state === 'ESCALATED' ? (known ? [] : ['decision-maker']) : model.waiting;
    const team = teamModel(p);
    // Chain: sequential handoff steps when this proposal uses a sequential sign-off chain.
    const cm = chainViewModel(p, history?.outcome?.result ?? null);
    // Course team: the Time left chart says the deadline, so the head does not say it a second time.
    const change = releaseChange(p, model);
    const left = team && cm ? timeLeft(p, cm, S.changed.get(p.proposalId) ?? null) : null;
    // the PM on announced leave is told that the deputy has taken over, rather than only "Your turn".
    const covered = S.board.cover?.deputy && S.board.cover.deputy !== S.board.me.accountId
      && (S.board.cover.active ?? []).some((d) => mine.has(d) && turnNow.some((x) => x.dept === d));
    const coveredNote = covered ? h('p', { class: 'small warn', role: 'note' }, 'You are noted as on leave today: ', named(who(S.board.cover.deputy)), ' is covering this step.') : null;
    let section = null; // the section tabs, made after the cards that link into them
    const after = afterCard(p, history, { lift: Boolean(team && cm) });
    // Course team: the turn (approve, send back, ready for review, record result) is one card under the relay.
    const activeDept = cm?.steps.find((s) => s.active)?.dept ?? null;
    const cardPanel = team && cm && p.state === 'PENDING_SIGNOFF' && activeDept ? panels.find((x) => x.mine && x.dept === activeDept) ?? null : null;
    const toVersion = () => {
      section?.show('now');
      const fold = document.getElementById?.(`verfold-${p.proposalId}`);
      section?.reveal?.(fold);
      openDrawer(`verfold-${p.proposalId}`, fold);
      if (fold) { fold.scrollIntoView?.({ block: 'center' }); focusIn(fold); }
    };
    S.openVersion = toVersion; // the approval card's "Choose the file to review" (actionsFor runs before this view is put together)
    const ac = team && cm ? actionCard(p, cm, mine, { panel: cardPanel, after, note: coveredNote, toVersion }) : null;
    const headNext = ac?.holds ? null : next;
    const action = actionBox(p, model, headNext, waiting, known, { due: !left });
    if (headNext?.go === 'turn') choose.onChange((dept) => { if (panels.find((x) => x.dept === dept)?.mine && action.button) action.button.textContent = turnLabel(dept); });
    // One solid button on the page, and it is the one that does the work: while an approval of yours is on screen, that is
    // "Approve", and the head's button only leads to it. Another department chosen: the head's button is the solid one.
    if (headNext?.go === 'turn') {
      const solidAt = (dept) => {
        const here = panels.find((x) => x.dept === dept && x.approve);
        for (const x of panels) if (x.approve) x.approve.className = x === here ? 'primary' : 'lead';
        if (action.button) action.button.className = here ? 'quiet jump' : 'primary jump';
      };
      solidAt(choose.current());
      choose.onChange(solidAt);
    }
    const graph = graphView(p, model, { panels, mine, choose, buttons: choose.buttons, hotFor });

    const goContext = (key) => () => {
      const found = key === 'points' ? section.points : section.before;
      if (found) openDrawer(`${key}-${p.proposalId}`, found);
      section.show('context', true);
    };
    const toStatus = () => section.show('status', true);
    const links = [
      team?.away ? h('button', { class: 'linkbtn', 'data-count': team.away, onclick: toStatus }, 'Away before release') : null,
      points.length ? h('button', { class: 'linkbtn', 'data-count': points.length, onclick: goContext('points') }, 'Open points') : null,
      earlier ? h('button', { class: 'linkbtn', 'data-count': earlier, onclick: goContext('before') }, 'Earlier decisions') : null,
    ].filter(Boolean);
    const extra = (known?.blockers ?? []).filter((b) => b.dept && !p.requiredDepts.includes(b.dept)).map((b) => h('div', { class: 'extra' }, h('strong', {}, b.deptName), blockerLine(p, b, false)));
    const steps = stepsView(p, releaseIso(p.arbitration));
    const linkRow = links.length ? h('div', { class: 'row links' }, ...links) : null;
    // One sentence first: whose step it is, how many are left, when it releases (dark first half, grey second half).
    const verdict = (() => {
      if (!cm) return null;
      const sign = cm.steps.filter((s) => s.dept && s.dept !== 'publish');
      const act = sign.find((s) => s.active);
      if (!act) return null;
      const rel = releaseIso(p.arbitration);
      const yours = approverOf(act.dept) ? approverOf(act.dept).you : mine.has(act.dept);
      const role = deptName(act.dept), what = act.stepLabel && act.stepLabel !== role ? ` (${act.stepLabel})` : '';
      // Who is waited for, which sign-off it is, then the two dates that matter: when the answer is due, when it releases.
      return h('p', { class: 'nowline', role: 'status' },
        h('b', {}, yours ? 'Waiting for your approval' : `Waiting for ${role}`),
        h('span', { class: 'muted' }, ` Approval ${act.step} of ${sign.length}${yours ? ` · ${role}${what}` : what}`),
        h('span', { class: 'nowdates muted' }, p.dueAt ? ['Approval due ', tm(p.dueAt)] : 'No approval deadline', rel ? [' · Release ', tm(rel)] : null));
    })();
    // Course team with a sign-off under way: the relay replaces the stage strip and the status sentence.
    const relay = team && cm ? relayTrack(p, cm, team, mine) : null;
    const hero = h('div', { class: `card hero${relay ? ' has-relay' : ''}` },
      caseHead(p, action.el), relay ? null : verdict, relay ?? steps, ac ? h('div', { class: 'work' }, ac.el, left) : left,
      cm?.restart ? h('p', { class: 'small sentback' },
        h('strong', {}, cm.restart.by ? `Sent back by ${deptName(cm.restart.by)}: ` : 'Approval started again: '),
        h('span', { 'data-wc': 'skip' }, cm.restart.reason || 'no reason recorded')) : null,
      ac ? null : reworkBlock(p, cm),
      team && cm ? null : graph,
      left ? null : change,
      reopenedBlock(p),
      stuck?.error ? drawer(`stuckerr-${p.proposalId}`, {}, h('summary', { class: 'small' }, 'Couldn’t load who owes'), h('p', { class: 'small' }, said(stuck.error))) : null,
      escalationBlock(p, known),
      ...extra,
      after,
      linkRow);

    const chainEl = cm ? h('div', { class: 'card chain-card', role: 'region', 'aria-label': 'Sign-off order' },
      h('h3', {}, 'Chain'),
      cm.currentStep ? h('p', { class: 'small', style: 'margin:0 0 4px' }, `Step ${cm.currentStep} of ${(p.requiredDepts ?? []).length}`) : null,
      (p.requiredDepts ?? []).every((d) => (S.board?.config.departments ?? []).find((x) => x.key === d)?.humanConfirm) ? h('p', { class: 'small muted', style: 'margin:0 0 4px' }, 'About assistants', tip(SEAT_EXPLAIN)) : null,
      h('ol', { class: 'chain-list' }, ...cm.steps.map((st) => h('li', { class: `chain-step${st.active ? ' active' : ''}` },
        h('div', { class: 'row' },
          h('strong', {}, `${st.step}. ${st.stepLabel}`),
          h('span', { class: 'small muted' }, st.name),
          pill(st.badge, st.tone),
          st.viaStandIn ? pill('Stand-in', 'purple') : null),
        st.signedBy || st.signedAt || st.receiptHash
          ? h('div', { class: 'small muted' },
              st.recordedAs ? [sameWords(st.recordedAs, st.badge) ? null : [st.recordedAs, st.recordedBy ? ' · ' : null], st.recordedBy ? named(st.recordedBy) : null] : null,
              st.signedBy ? who(st.signedBy) : null,
              st.signedAt ? [' · ', tm(st.signedAt)] : null,
              st.receiptHash ? [' · ', h('code', { 'data-wc': 'skip' }, String(st.receiptHash).slice(0, 12))] : null)
          : null,
        // The current step: was its role told, and has someone marked it received.
        st.active ? h('div', { class: 'small muted turnline' },
          st.notifiedAt ? (st.notified ? ['Notified ', tm(st.notifiedAt)] : `Not notified: ${st.notifyNote ?? 'not sent'}`) : 'Not notified yet',
          st.seenAt ? [' · received by ', st.seenBy ? who(st.seenBy) : 'someone', ' · ', tm(st.seenAt)] : ' · not marked received',
          st.covering ? [' · sent to the deputy ', named(who(st.covering))] : null) : null,
        st.active && !st.seenAt && (approverOf(st.dept) ? approverOf(st.dept).you : mine.has(st.dept)) ? h('div', { class: 'row' }, h('button', { disabled: S.busy, onclick: () => act('acknowledgeTurn', { proposalId: p.proposalId }, 'Marked as received') }, 'Got it')) : null))),
      cm.voided.length ? h('details', { class: 'small muted', style: 'margin-top:6px' },
        h('summary', {}, `Cancelled approvals (${cm.voided.length})`),
        h('div', { class: 'muted' }, 'Listed for reference: the Record check does not cover them.'),
        h('ul', {}, ...cm.voided.map((v) => h('li', {}, `${deptName(v.dept)} · ${who(v.accountId)} · voided${v.version ? ` · was ${v.version}` : ''}${v.voidedReason ? ` (${v.voidedReason})` : ''}`)))) : null) : null;

    // Now: what the viewer can do, one department at a time.
    // The panel lifted into the course action card is not drawn a second time here.
    const turn = [...answers, ...panels.filter((x) => x !== cardPanel).map((x) => x.el), decide].filter(Boolean);
    const mineNow = Boolean(answers.length || (turnNow.length && !cardPanel) || decide);
    const yours = turn.length ? h('div', { class: mineNow ? 'yours' : 'theirs' }, mineNow ? h('h3', {}, NOW_TAB.turn) : null, cardPanel ? null : coveredNote, ...turn, answers.length || decide ? h('div', { class: 'small muted' }, '* required') : null) : null;
    const moreFold = more.length ? drawer(`more-${p.proposalId}`, { class: 'card more' }, h('summary', {}, NOW_TAB.more), ...more) : null;
    const newFold = p.state === 'COMMITTED' && canOpen ? drawer('newprop', { class: 'card newprop' }, h('summary', {}, 'New release request'), createForm({ folded: true })) : null;
    // Now: your own step first, then the visual seat map (course team) or chain.
    const chainView = team && cm ? seatMapCard(p, team, cm, mine) : chainEl;
    const why = ledger(p);
    const meeting = meetingCard(p, mine, team);
    const onePage = Boolean(team); // the course team has progress and meetings on one page; other teams keep the meeting in Now
    const nowParts = [yours, chainView, onePage ? null : meeting, why, moreFold, newFold];
    // "Your turn" is a part only when it holds this person's own work; the other roles' hidden panels stay outside the tabs.
    const nowItems = [['turn', NOW_TAB.turn, mineNow ? [yours] : []], ['signoff', NOW_TAB.signoff, [chainView, onePage ? null : meeting]], ['why', NOW_TAB.why, [why]], ['more', NOW_TAB.more, [moreFold, newFold]]];

    // Context: what comments raise, what assistants suggest to others, earlier decisions and the map.
    const raised = stuck && !stuck.error ? openPointsSection(p, points, stuck.openPointsSource) : null;
    const before = decidedBeforeCard(history, p.proposalId);
    const context = [raised, suggestionsCard(p, mine), before, mapCard(p), describedCard(p)];

    // Record: who did what and when.
    const record = [auditCard(p), timelineCard(p, blk), scopeHistory(p), feed(p)];

    const parts = { now: nowParts, context, record };
    if (team) { parts.status = [statusTab(p, team)]; parts.progress = [h('div', { class: 'onepage' }, h('div', {}, fixCard(p, team, stuck), progressTab(p, team), stepsCard(p, mine, team)), h('div', {}, meeting))]; }
    // On the course team, the Seat Map replaces the duplicate confluence SVG on Now (keeps Steps + Link row).
    const overviewNodes = team && cm ? [relay ?? steps, linkRow] : [steps, ...(Array.isArray(graph) ? graph : [graph]), linkRow];
    section = sectionTabs(parts, overviewNodes, nowItems);
    section.before = before;
    section.points = raised;
    S.targets = {
      turn: { section, panels, choose },
      inbox: answers.length ? { section, el: answers[0] } : null,
      decide: decide ? { section, el: decide } : null,
      result: after?.resultFold ? { section, el: after.resultFold, folds: [[`result-${p.proposalId}`, after.resultFold]] } : null,
      ask: ask && moreFold ? { section, el: ask.el, select: ask.to, focus: ask.question, folds: [[`more-${p.proposalId}`, moreFold], [`ask-${p.proposalId}`, ask.el]] } : null,
    };
    return [hero, ...section.nodes, howItWorks(p)];
  }

  /** A withdrawn or rejected request: one line that opens its record, and the way to start again. */
  function closedView(p, canOpen) {
    const blk = blockingNow(p);
    const history = historyOf(p);
    const newFold = canOpen ? drawer('newprop', { class: 'card newprop behindbutton' }, h('summary', {}, 'New release request'), createForm({ folded: true })) : null;
    const button = canOpen ? h('button', { class: 'primary jump', onclick: () => jump('newprop') }, 'New request') : null;
    const closed = drawer(`closed-${p.proposalId}`, { class: 'closedline' }, h('summary', { class: `block ${blk.kind}` }, named(blk.text)),
      auditCard(p), timelineCard(p, blk), scopeHistory(p), feed(p), decidedBeforeCard(history, p.proposalId), describedCard(p),
      h('ul', { class: 'nodes compact', 'aria-label': partyWords('Departments') }, ...p.requiredDepts.map((dept) => { const [t, c] = DSTAT[p.depts[dept]] || [p.depts[dept], 'gray']; return h('li', { class: 'node' }, h('strong', {}, deptName(dept)), pill(t, c)); })));
    S.targets = { newprop: newFold ? { el: newFold, folds: [['newprop', newFold]] } : null };
    return [h('div', { class: 'card hero' }, caseHead(p, h('div', { class: 'actionbox' }, button)), closed), newFold, howItWorks(p)].filter(Boolean);
  }

  const describedCard = (p) => (p.summary ? drawer(`about-${p.proposalId}`, { class: 'card' }, h('summary', {}, 'Description'), h('p', { class: 'small', 'data-wc': 'skip' }, p.summary)) : null);

  const kindLabel = (r) => ({ submit_constraints: 'Send requirements', sign_off: 'Approve', clarify: `Answer ${deptName(r.from)}`, scope_ack: `Answer team change from ${deptName(r.from)}` }[r.kind] || r.kind);

  /** The decision record: who did what and when, in words, with an export a person can keep. Loaded when opened. */
  function auditCard(p) {
    const body = h('div', { class: 'small' }, h('span', { class: 'muted' }, 'Loading…'));
    const VIA = (v) => (/^(custom-ui|ui|seed)$/i.test(v ?? '') ? 'Panel' : /^(system|approved-in-advance|sweeper)?$/i.test(v ?? '') ? 'Auto' : 'AI');
    const fill = (r) => {
      const area = h('textarea', { readonly: true, style: 'width:100%;min-height:120px;font-family:ui-monospace,monospace', 'aria-label': 'Decision record as text' });
      area.value = r.export.markdown;
      const copy = (text, label) => async () => {
        try { if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) await navigator.clipboard.writeText(text); else { area.value = text; area.select?.(); document.execCommand?.('copy'); area.value = r.export.markdown; } toast(`${label} copied`); } catch { area.value = text; area.select?.(); toast('Copy is not available here: the text is selected in the box below, press Ctrl+C (Cmd+C on a Mac)', true); }
      };
      body.replaceChildren(
        r.chain.valid ? h('div', { class: 'muted' }, `No entry has been changed (${r.chain.length} ${r.chain.length === 1 ? 'entry' : 'entries'})`) : h('div', {}, pill(`Record altered: ${r.chain.reason || `at step ${r.chain.brokenAt + 1}`}`, 'red')),
        h('div', { class: 'scroll' }, h('table', { class: 'rectable', style: 'margin-top:6px' }, h('caption', { class: 'sr-only' }, 'Decision record'), h('thead', {}, h('tr', {}, h('th', { scope: 'col' }, 'When'), h('th', { scope: 'col' }, 'Who'), h('th', { scope: 'col' }, 'Via'), h('th', { scope: 'col' }, 'What'))),
          h('tbody', {}, r.entries.map((e) => h('tr', {}, h('td', { style: 'white-space:nowrap', title: new Date(e.at).toLocaleString(UI_LOCALE, { year: 'numeric', month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit', second: '2-digit' }) }, new Date(e.at).toLocaleString(UI_LOCALE, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })), h('td', {}, shownName(e.who)), h('td', {}, VIA(e.via)), h('td', {}, e.what)))))),
        // replaceChildren() prints null as the text "null" (seen on a live site), so an empty section is left out, not passed as null
        // Approval receipts (only where an approver is named): the record's own entry for each approval, to read and copy.
        ...(r.receipts?.length ? [h('div', { class: 'receipts' }, h('strong', {}, 'Approval receipts'), ...r.receipts.map((x, i) => h('div', { class: 'past' },
          h('div', {}, `${x.department} · plan version ${x.planVersion} · `, named(shownName(x.approver)), ' · ', tm(x.approvedAt)),
          h('div', { class: 'muted', 'data-wc': 'skip' }, `Receipt fingerprint ${x.recordHash}`),
          h('div', { class: 'row' }, h('button', { 'aria-label': `Copy receipt: ${x.department}, plan version ${x.planVersion}`, onclick: copy(r.export.receipts[i], 'Receipt') }, 'Copy receipt')))), h('div', { class: 'muted' }, 'A system record.'))] : []),
        ...(r.evidence.length ? [h('div', { style: 'margin-top:6px' }, h('strong', {}, 'Evidence'), ...r.evidence.map((e) => h('div', {}, `${checkName(e.check)} (${deptName(e.dept)}): `, extLink(e.url, e.url), h('span', { class: 'muted' }, ` · ${shownName(e.addedBy)} · `, tm(e.addedAt)))))] : []),
        h('div', { class: 'row', style: 'margin-top:8px' }, h('button', { onclick: copy(r.export.markdown, 'Record') }, 'Copy record'), h('button', { onclick: copy(r.export.csv, 'Table') }, 'Copy CSV'), h('span', { class: 'muted' }, 'Export uses UTC')),
        area,
        h('div', { class: 'muted' }, `Record fingerprint ${String(p.chain.head ?? '').slice(0, 16)}`));
    };
    S.openRecords = S.openRecords || new Set();
    const chain = p.chain.valid
      ? pill('Record ✓', 'green', `${p.chain.length} step${p.chain.length === 1 ? '' : 's'}`)
      : pill(p.chain.anchor ? `Record altered: ${p.chain.reason}` : `Record altered at step ${p.chain.brokenAt + 1}`, 'red');
    const d = h('details', { class: 'card', open: S.openRecords.has(p.proposalId) }, h('summary', {}, chain), body);
    let loaded = false;
    const load = async () => {
      if (loaded) return;
      loaded = true;
      const r = await call('getAuditReport', { proposalId: p.proposalId });
      if (r?.ok === false) { loaded = false; body.textContent = say(r.error); return; }
      fill(r);
    };
    d.addEventListener('toggle', () => { if (d.open) { S.openRecords.add(p.proposalId); load(); } else S.openRecords.delete(p.proposalId); }); // stays open across redraws
    if (S.openRecords.has(p.proposalId)) load();
    return d;
  }

  const releaseIso = (a) => { const m = Number(a?.chosen?.release_at); return a?.chosen?.release_at != null && Number.isFinite(m) ? new Date(m * 60000).toISOString() : null; };
  /**
   * Why this time: the items the rules had to fit, row by row, from the plan's own record, ending in the release time they
   * lead to. Nothing is added that the record does not hold.
   */
  function ledger(p) {
    const a = p.arbitration, c = a?.chosen;
    if (!c || (p.state !== 'PENDING_SIGNOFF' && p.state !== 'COMMITTED')) return null;
    const decided = p.state === 'COMMITTED';
    const hoursOf = (key) => S.board.config.checks.find((x) => x.key === key)?.durationHours ?? null;
    const basis = a.basis ?? { signoffMinutes: null, reviewBy: [], checks: (c.checks ?? []).map((key) => ({ key, hours: hoursOf(key), depts: [] })), dates: [], prepHours: c.prep_hours ?? null };
    const by = (depts) => (depts?.length ? ` · ${depts.map(deptName).join(', ')}` : '');
    const row = (term, ...value) => [h('dt', {}, term), h('dd', {}, ...value)];
    const WHEN = { not_before: 'Not before', not_after: 'Not after', due: 'Jira due date', goal: 'Goal target date' };
    const rows = [
      basis.signoffMinutes ? row('Approval window', mins(basis.signoffMinutes)) : null,
      ...basis.checks.map((x) => row(checkName(x.key), `${x.hours == null ? 'time not recorded' : `${x.hours} h`}${by(x.depts)}`)),
      c.review_hours > 0 ? row('Review time', `${c.review_hours} h${by(basis.reviewBy)}`) : null,
      ...basis.dates.map((x) => row(WHEN[x.kind] ?? x.kind, x.date ? h('time', { datetime: x.date }, x.date) : tm(x.at), x.dept ? ` · ${deptName(x.dept)}` : null)),
      basis.prepHours ? row('Prep after release', `${basis.prepHours} h`) : null,
      row('Release', releaseIso(a) ? tm(releaseIso(a)) : 'no date'),
    ].filter(Boolean);
    const g = glanceFacts(p);
    g.why = g.why && partyWords(g.why); // a plan saved earlier may say "department"; quoted names stay as written
    const full = typeof a.explanation === 'string' ? partyWords(a.explanation.trim()) : '';
    const whatIfResult = h('div', { class: 'small muted', role: 'status', style: 'margin-top:6px' }, '');
    const runWhatIf = async (dept, kind, extra, label) => {
      whatIfResult.textContent = `Checking ${label}…`;
      const r = await call('whatIf', { proposalId: p.proposalId, dept, kind, ...extra });
      if (!r || r.ok === false) { whatIfResult.textContent = say(r?.error) || 'Could not test this change.'; return; }
      if (r.status === 'conflict') { whatIfResult.textContent = `Not possible: a must-have requirement blocks it. ${said(r.explanation) || 'No earlier time fits.'}`; return; }
      const shift = Number(r.shiftHours ?? 0);
      const dir = shift < 0 ? `${Math.abs(shift)}h earlier` : shift > 0 ? `${shift}h later` : 'same time';
      whatIfResult.textContent = r.plan?.releaseAt ? `${label}: ${dir} (${fmt(r.plan.releaseAt)}). Nothing was saved.` : `${label}: ${dir}. Nothing was saved.`;
    };
    const reviewDept = p.requiredDepts.find((d) => cfg().departments.find((x) => x.key === d)?.can?.includes('review_requirement'));
    const windowDept = p.requiredDepts.find((d) => cfg().departments.find((x) => x.key === d)?.can?.includes('release_window'));
    const testEarlier = !decided && Boolean(a?.chosen) && (reviewDept || windowDept)
      ? h('div', { class: 'small', style: 'margin-top:8px;padding-top:6px;border-top:1px solid var(--rule)' },
          h('div', { class: 'muted', style: 'margin-bottom:4px' }, 'What-if preview (nothing is saved; 2h review tests a shorter review):'),
          h('div', { class: 'row' },
            reviewDept ? h('button', { class: 'quiet', disabled: S.busy, onclick: () => runWhatIf(reviewDept, 'review_requirement', { minReviewHours: 2, preferredReviewHours: 2 }, `${deptName(reviewDept)} 2h review`) }, 'Try 2h review') : null,
            windowDept ? h('button', { class: 'quiet', disabled: S.busy, onclick: () => runWhatIf(windowDept, 'release_window', { urgency: 'hotfix' }, `${deptName(windowDept)} urgent window`) }, 'Try urgent slot') : null),
          whatIfResult)
      : null;
    return drawer(`why-${p.proposalId}`, { class: 'card ledger' },
      h('summary', {}, `${NOW_TAB.why} `, h('span', { class: 'tag' }, decided ? 'Decided plan' : 'Proposed plan')),
      h('dl', { 'aria-label': NOW_TAB.why }, ...rows.flat()),
      g.why ? h('div', { class: 'small why' }, said(g.why)) : null,
      testEarlier,
      full && full !== g.why ? drawer(`full-${p.proposalId}`, {}, h('summary', { class: 'small' }, 'Full text'), h('p', { class: 'small' }, said(full))) : null);
  }

  // ---- team tabs (course team): who is here (Status) and how far along (Progress) -------------
  /** What both tabs read: the seven office roles of one video and what people entered about them. */
  /** The course team's office rows: the five signing roles and the two that sign nothing here. Leave is noted per row. */
  const OFFICE_ROLES = Object.freeze([
    { key: 'author_fa', label: 'Content instructor (drafts)' },
    { key: 'peer_fa', label: 'Peer Instructor', dept: 'peer_fa' },
    { key: 'pm_review', label: 'PM Review', dept: 'pm_review' },
    { key: 'video_editor', label: 'Video editor (external cut)' },
    { key: 'pm_final', label: 'PM Cut & Subtitles', dept: 'pm_final' },
    { key: 'director', label: 'Director', dept: 'director' },
    { key: 'manager_two', label: 'Second Manager', dept: 'manager_two' },
  ]);
  /** Rows a person may note leave for: their own, the row their role looks after, any row for the PM or an administrator. */
  const OFFICE_KEEPERS = Object.freeze({ author_fa: ['peer_fa'], video_editor: ['pm_review', 'pm_final'] });
  const PM_ROLES = Object.freeze(['pm_review', 'pm_final']);

  function teamModel(p) {
    if (!courseTeam()) return null;
    const roster = S.board?.dutyRoster || {};
    const me = S.board.me;
    const stepByDept = new Map((p.signoffChain?.steps || []).map((st) => [st.dept, st]));
    const roles = OFFICE_ROLES;
    const CHAIN_WORD = { signed: 'Signed', your_turn: 'Current turn', draft: 'Draft', sent_back: 'Sent back', unsigned: 'Not signed' };
    const factOf = (r) => {
      if (!r.dept) return 'Not tracked here';
      const st = stepByDept.get(r.dept);
      if (st && CHAIN_WORD[st.status]) return CHAIN_WORD[st.status];
      const sent = p.depts?.[r.dept];
      return sent === 'WAITING' ? 'Requirements not sent' : sent ? 'Requirements sent' : 'Not in this request';
    };
    const keepers = OFFICE_KEEPERS;
    const PM = PM_ROLES;
    const release = releaseIso(p.arbitration);
    const cover = S.board?.cover ?? { deputy: null, active: [] };
    const entered = p.officeProgress || {};
    const ownRow = (r) => me.isAdministrator || (keepers[r.key] ?? [r.key]).some((d) => me.departments.includes(d));
    const facts = roles.map((r) => {
      const leave = leaveOf(roster[r.key], release, now());
      return { r, leave, covered: cover.active.includes(r.key), e: entered[r.key] ?? null };
    });
    // Away before the release and nobody takes over by itself: the work has to be finished early or covered.
    const away = facts.filter((f) => f.leave?.beforeRelease && p.state !== 'COMMITTED' && !(PM.includes(f.r.key) && cover.deputy)).length;
    return {
      roles, facts, factOf, PM, release, cover, away, ownRow, people: S.board?.people ?? {},
      schedules: PM.some((d) => me.departments.includes(d)), admin: Boolean(me.isAdministrator), count: Object.keys(entered).length,
    };
  }

  /** On a narrow panel each row reads as a short list (name, then "Heading  value" lines); the cells carry their column heading for that. */
  const rosterTable = (label, heads, rows) => {
    for (const tr of rows) if (tr?.children) [...tr.children].forEach((c, i) => { if (c.tagName === 'TD' && heads[i]) c.setAttribute('data-label', heads[i]); });
    return h('div', { class: 'scroll' }, h('table', { class: 'roster rowstack', 'aria-label': label },
      h('thead', {}, h('tr', {}, ...heads.map((t) => h('th', { scope: 'col' }, t)))), h('tbody', {}, ...rows)));
  };
  const dash = () => h('span', { class: 'muted' }, '—');

  const SEAT_STATE = {
    seated: ['Checking', 'purple'],
    draft_ready: ['Draft ready', 'amber'],
    done: ['Done', 'green'],
  };

  async function copyText(text, label) {
    try { await navigator.clipboard.writeText(text); return toast(`${label} copied`); } catch { /* try the older way below */ }
    const area = h('textarea', { readonly: true, class: 'sr-only', 'aria-hidden': true });
    area.value = text;
    document.body.append(area);
    area.select?.();
    let done = false;
    try { done = Boolean(document.execCommand?.('copy')); } catch { /* reported below */ }
    area.remove();
    return done ? toast(`${label} copied`) : toast('Copy did not work: click the text to select it', true);
  }

  /** Connect an outside assistant: one link and a sign-in, no keys to type. Open until this person's assistant is seated. */
  function connectCard(p, seats, steps, mine, admin) {
    const plan = connectPlan({ proposalId: p.proposalId, issueKey: p.issueKey, steps, mine, seats, me: S.board.me.accountId, admin, nameOf: deptName });
    if (!plan) return null;
    const key = `connect-${p.proposalId}`;
    const switchNote = h('div', { class: 'connect-note muted' }, 'Cannot connect? An administrator turns on “Expose tools to MCP-compatible apps” once, in Atlassian Administration under Connected apps.');
    if (plan.adminOnly) return drawer(key, { class: 'connect small' }, h('summary', {}, h('strong', {}, 'Outside assistants')), switchNote);
    S.open = S.open || new Set();
    S.shut = S.shut || new Set();
    const step = (num, title, ...body) => h('li', { class: 'connect-step' },
      h('div', { class: 'connect-head' }, h('span', { class: 'connect-num', 'aria-hidden': true }, num), h('strong', {}, title)),
      ...body);
    const copy = (text, button, label) => [
      h('button', { class: 'connect-go', onclick: () => copyText(text, label) }, button),
      h('code', { 'data-wc': 'skip' }, text)];
    // closed until asked for, so the approval stays the biggest thing on the page.
    const d = h('details', { class: 'connect small', open: S.open.has(key) },
      h('summary', { onclick: () => { const [add, drop] = d.open ? [S.shut, S.open] : [S.open, S.shut]; add.add(key); drop.delete(key); } },
        h('strong', {}, 'Connect an assistant'), ' ',
        plan.mySeat ? pill(`Assistant joined: ${plan.mySeat.agentLabel || 'Agent'}`, 'purple') : pill('No keys to type', 'blue')),
      switchNote,
      h('ol', { class: 'connect-steps' },
        step('1', 'Add Concordia to your assistant',
          S.connectUrl ? copy(S.connectUrl, 'Copy link', 'Connection link') : h('div', { class: 'muted' }, 'The link could not be read in this view. Reload the page to try again.'),
          h('div', { class: 'muted' }, 'Paste it into your AI assistant as a remote tool server (MCP) and sign in once. Your assistant may remember the sign-in, like a key on a keyring.')),
        step('2', 'Give it the job',
          plan.taken ? h('div', { class: 'muted' }, `Another person’s assistant already acts as ${plan.roleName}. It has to leave first.`) : null,
          copy(plan.say, 'Copy message', 'Message'),
          h('div', { class: 'muted' }, plan.after))));
    return d;
  }

  /** Compact full-width Seat Map for the course team: supply strip + 5 sequential seats with grouped PM zone and 4-state agent seats. */
  function seatMapCard(p, m, cm, mine) {
    const seats = p.agentSeats || {};
    const stepByDept = new Map(cm.steps.map((st) => [st.dept, st]));
    const factByKey = new Map(m.facts.map((f) => [f.r.key, f]));
    const pmCovered = m.PM.some((r) => m.cover.active.includes(r)) && m.cover.deputy;
    const pmLeave = m.PM.map((r) => factByKey.get(r)?.leave).find(Boolean);
    const pmPeople = m.people.pm_review || m.people.pm_final || [];

    const canVacate = (role, seat) => Boolean(seat && (m.admin || seat.accountId === S.board.me.accountId || (role === 'author_fa' ? mine.has('peer_fa') : mine.has(role))));

    const agentHalf = (role) => {
      const seat = seats[role] || null;
      if (!seat) {
        return null;
      }
      const [word, tone] = seatReady(seat)
        ? [SEAT_READY, 'green']
        : (SEAT_STATE[seat.state] || ['Joined', 'purple']);
      return h('div', { class: 'seat-agent' },
        h('div', { class: 'seat-agent-head' },
          h('strong', { class: 'small' }, agentName(seat)),
          pill(word, tone)),
        h('div', { class: 'seat-agent-meta small muted' },
          seat.evidenceCount > 0 ? `${seat.evidenceCount} evidence link${seat.evidenceCount === 1 ? '' : 's'} · Cannot approve` : 'Cannot approve',
          seat.lastActivityAt ? [' · ', tm(seat.lastActivityAt)] : null,
          canVacate(role, seat) ? [' ', h('button', { class: 'quiet seat-leave', disabled: S.busy, onclick: () => act('leaveSeat', { proposalId: p.proposalId, dept: role }, 'Assistant left') }, 'Remove')] : null));
    };

    const renderSeat = (dept, compactPm = false) => {
      const st = stepByDept.get(dept);
      if (!st) return null;
      const people = m.people[dept] || [];
      const leave = factByKey.get(dept)?.leave;
      return h('div', { class: `seat-card${st.active ? ' is-turn' : ''}${st.status === 'signed' ? ' is-done' : ''}` },
        h('div', { class: 'seat-human' },
          h('div', { class: 'seat-head' },
            h('strong', {}, `${st.step}. ${deptName(dept)}`),
            st.stepLabel && st.stepLabel !== deptName(dept) ? h('span', { class: 'small muted' }, st.stepLabel) : null,
            pill(st.badge, st.tone),
            st.viaStandIn ? pill('Stand-in', 'purple') : null),
          !compactPm ? h('div', { class: 'small muted' },
            seats[dept] && people.length ? h('span', { class: 'seat-verb' }, 'Approves: ') : null,
            people.length ? people.slice(0, 2).map((id) => who(id)).join(', ') : 'Unassigned',
            leave?.offToday ? [' ', pill('Day Off', 'amber')] : leave?.beforeRelease ? [' ', pill('Leave planned', 'amber')] : null) : null,
          st.signedBy || st.signedAt || st.receiptHash
            ? h('div', { class: 'small muted' },
                st.signedBy ? who(st.signedBy) : null,
                st.signedVersion ? [' · ', pill(st.signedVersion, 'blue')] : null,
                st.signedAt ? [' · ', tm(st.signedAt)] : null,
                null)
            : null),
        // When the step was told and received, and Got it, are in the action card under the relay (design 2026-12-04).
        agentHalf(dept));
    };

    const supplyItems = ['author_fa', 'video_editor'].map((key) => {
      const f = factByKey.get(key);
      if (!f) return null;
      const seat = key === 'author_fa' ? seats.author_fa : null;
      const pct = f.e ? `${f.e.progress}%${f.e.hasBuffer ? ' · Spare time kept' : ''}` : 'Not entered';
      return h('div', { class: 'supply-item small' },
        h('div', { class: 'supply-main' },
          h('strong', {}, `${f.r.label}: `),
          pct,
          seat ? [' ', pill(`Agent: ${seat.agentLabel}`, 'purple'), canVacate('author_fa', seat) ? [' ', h('button', { class: 'quiet seat-leave', disabled: S.busy, onclick: () => act('leaveSeat', { proposalId: p.proposalId, dept: 'author_fa' }, 'Assistant left') }, 'Remove')] : null] : null),
        key === 'video_editor' ? h('div', { class: 'supply-note muted' }, 'Between steps 2 & 3 · no assistant') : null);
    }).filter(Boolean);

    const pmGroup = h('div', { class: `pm-group${pmCovered ? ' proxy-on' : ''}` },
      h('div', { class: 'pm-group-head small' },
        h('span', {},
          'PM: ',
          pmCovered
            ? [h('s', {}, pmPeople.length ? pmPeople.map((id) => who(id)).join(', ') : 'PM'), ' → ', h('strong', {}, who(m.cover.deputy))]
            : (pmPeople.length ? pmPeople.map((id) => who(id)).join(', ') : 'Unassigned')),
        pmCovered ? pill('Stand-in active', 'purple') : pmLeave?.beforeRelease ? pill('Leave planned', 'amber') : null),
      h('div', { class: 'pm-seats' }, renderSeat('pm_review', true), renderSeat('pm_final', true)),
      h('div', { class: 'pm-proxy-bar small muted' },
        m.cover.deputy
          ? `PM deputy: ${who(m.cover.deputy)} · ${pmCovered ? 'Covering steps 2 & 3' : 'Standby for steps 2 & 3'}`
          : 'PM deputy: not set (steps 2 & 3)'));

    const signingSteps = cm.steps.filter((s) => s.dept && s.dept !== 'publish');
    const trailingSteps = cm.steps.filter((s) => !s.dept || s.dept === 'publish');
    const order = signingSteps.map((s) => s.dept);
    const hasPmPair = order.includes('pm_review') && order.includes('pm_final');
    // The step whose turn it is stays in view; the other steps fold away ("Needs you" first, the rest one tap further).
    const activeDept = cm.steps.find((s) => s.active)?.dept ?? null;
    const gridNodes = [], restNodes = [];
    // The relay above already shows every step in order (design 2026-12-04): here they all fold away together, and the card
    // keeps what only it has: assistants, the deliverable, target dates, cancelled approvals.
    const relayShown = ['PENDING_SIGNOFF', 'ESCALATED', 'COMMITTED'].includes(p.state);
    const pmIsActive = hasPmPair && !relayShown && (activeDept === 'pm_review' || activeDept === 'pm_final');
    for (const dept of order) {
      if (hasPmPair && dept === 'pm_review') { (pmIsActive ? gridNodes : restNodes).push(pmGroup); continue; }
      if (hasPmPair && dept === 'pm_final') continue;
      (dept === activeDept && !relayShown ? gridNodes : restNodes).push(renderSeat(dept, false));
    }
    const seatedCount = Object.values(seats).filter(Boolean).length;
    const signedCount = signingSteps.filter((s) => s.status === 'signed').length;

    const ver = p.deliverableVersion || null;
    // While sent back a new version restarts step 1, so the form is offered to those who may say "Ready for review".
    const canBindVer = p.state !== 'COMMITTED' && p.state !== 'REJECTED' && p.state !== 'ESCALATED' && (m.admin || (p.requiredDepts || []).some((d) => mine.has(d))) && !(cm.rework && !cm.rework.may);
    let verFold = null;
    if (canBindVer) {
      const vKey = `ver-lbl-${p.proposalId}`, uKey = `ver-url-${p.proposalId}`;
      // Pre-filled with what is bound now, so changing only the label does not silently drop the link (and void approvals for it).
      const vIn = kept(vKey, h('input', { type: 'text', value: ver?.label ?? '', placeholder: 'e.g. script-v2', maxlength: 40, 'aria-label': 'Name of the file' }));
      const uIn = kept(uKey, h('input', { type: 'url', value: ver?.url ?? '', placeholder: 'https://… (optional)', 'aria-label': 'Link to the file' }));
      // Changing a bound version voids what was approved or drafted for it, and so does the first one when someone has approved already: both take a second press.
      const atRisk = p.state === 'PENDING_SIGNOFF' ? Object.values(p.depts || {}).filter((v) => v === 'ACK' || v === 'DRAFT').length : 0;
      const verKey = `ver-save-${p.proposalId}`;
      const again = p.signoffChain?.sequential ? 'restarts step 1' : 'asks for approvals again';
      const saveVer = () => {
        const label = String(vIn.value).trim(), url = String(uIn.value).trim();
        if (!label) return toast('Enter a name for the file', true);
        const run = () => act('setDeliverableVersion', { proposalId: p.proposalId, expectedVersion: p.version, label, ...(url ? { url } : {}) }, 'File updated').then(forget(vKey, uKey));
        // The same normalisation the server applies (new URL().toString()), so "changed" means the same on both sides.
        const norm = (u) => { if (!u) return ''; try { return new URL(u).toString(); } catch { return u; } };
        const labelChg = Boolean(ver) && ver.label !== label, linkChg = Boolean(ver) && norm(ver.url) !== norm(url);
        const changes = labelChg || linkChg;
        const detail = [labelChg ? `name ${ver.label} → ${label}` : null, linkChg ? (url ? (ver.url ? 'the link changes' : 'a link is added') : 'the link is removed') : null].filter(Boolean).join('; ');
        return (changes || !ver) && atRisk ? twice(verKey, `This cancels ${atRisk} approval(s) or draft(s) and ${again}. ${ver ? `Change: ${detail}` : 'They were given before any version was set'}.`, run) : run();
      };
      verFold = drawer(`verfold-${p.proposalId}`, { class: 'small', id: `verfold-${p.proposalId}`, style: 'margin-top:8px' },
        h('summary', {}, ver ? `Change file (${ver.label})` : 'Choose the file to review'),
        h('div', { class: 'row', style: 'margin-top:6px' }, vIn, uIn, h('button', { class: 'quiet', disabled: S.busy, onclick: saveVer }, S.armed === verKey ? 'Confirm' : 'Save file')),
        h('div', { class: 'muted', style: 'margin-top:4px' }, `Set it before anyone approves. Setting or changing it after that cancels earlier approvals and drafts and ${again}; you press twice to confirm.`));
    }

    const canSchedule = p.state !== 'COMMITTED' && p.state !== 'REJECTED' && (m.admin || m.schedules);
    let msFold = null;
    if (canSchedule && signingSteps.length) {
      const curMs = p.milestones || {};
      const inputs = new Map();
      const rows = signingSteps.map((st) => {
        const k = `ms-${p.proposalId}-${st.dept}`;
        const existingDate = curMs[st.dept] ? String(curMs[st.dept]).slice(0, 10) : '';
        const inp = kept(k, dateInput({ value: existingDate, 'aria-label': `Target date for ${st.stepLabel || deptName(st.dept)}` }));
        inputs.set(st.dept, inp);
        return h('label', { class: 'small row', style: 'gap:4px' }, `${st.step}. ${st.stepLabel || deptName(st.dept)} `, inp);
      });
      const saveMs = () => {
        const out = {};
        if (badDate(...inputs.values())) return null;
        for (const [d, inp] of inputs.entries()) {
          if (inp.value.trim()) out[d] = `${inp.value.trim()}T18:00:00Z`;
        }
        if (!Object.keys(out).length) return toast('Choose at least one target date', true);
        return act('setStepMilestones', { proposalId: p.proposalId, milestones: out }, 'Step target dates saved');
      };
      const msKeys = signingSteps.map((st) => `ms-${p.proposalId}-${st.dept}`);
      const msCount = Object.keys(curMs).length;
      msFold = drawer(`msfold-${p.proposalId}`, { class: 'small', style: 'margin-top:6px' },
        h('summary', {}, msCount ? `Step target dates (${msCount} set)` : 'Set step target dates (PM)'),
        h('div', { class: 'row', style: 'margin-top:6px;gap:8px' }, ...rows),
        h('div', { class: 'muted', style: 'margin-top:4px' }, 'Target dates set the team’s rhythm (ahead, on track, behind); each one counts until 18:00 UTC on its date. A date that was missed stays the one a step is measured against, even if you move it. They do not move the deadline: every approval has to be given before the release work has to start. After that, a person decides.'),
        h('div', { class: 'row', style: 'margin-top:6px' },
          h('button', { class: 'quiet', disabled: S.busy, onclick: saveMs }, 'Save target dates'),
          msCount ? h('button', { class: 'quiet', disabled: S.busy, onclick: () => act('setStepMilestones', { proposalId: p.proposalId, clear: true }, 'Target dates cleared').then(forget(...msKeys)) }, 'Clear dates') : null));
    }

    const trail = trailingSteps.length ? h('div', { class: 'supply-strip', style: 'margin-top:8px;margin-bottom:0' },
        ...trailingSteps.map((st) => h('span', { class: 'small' },
          h('strong', {}, `${st.step}. ${st.stepLabel}`), ' ',
          pill(st.badge, st.tone),
          // The pill already says "Rolled back": the words are not said twice.
          st.recordedAs ? [' ', h('span', { class: 'muted' }, sameWords(st.recordedAs, st.badge) ? null : [st.recordedAs, st.recordedBy ? ' · ' : null], st.recordedBy ? named(st.recordedBy) : null)] : null))) : null;
    return h('div', { class: 'card seatmap', role: 'region', 'aria-label': NOW_TAB.signoff },
      h('div', { class: 'row', style: 'justify-content:space-between;margin-bottom:6px' },
        h('h3', { style: 'margin:0' }, NOW_TAB.signoff),
        h('span', { class: 'row' },
          ver ? pill(`File: ${ver.label}`, 'blue') : null,
          ver?.url ? extLink(ver.url, 'Open link ↗', 'tap') : null,
          h('span', { class: 'small muted' }, 'About assistants', tip(SEAT_EXPLAIN)))),
      // nothing entered and no assistant seated: the row would only say "Not entered" twice (Progress keeps it)
      supplyItems.length && (factByKey.get('author_fa')?.e || factByKey.get('video_editor')?.e || seats.author_fa) ? h('div', { class: 'supply-strip' }, ...supplyItems) : null,
      gridNodes.length ? h('div', { class: `seat-grid${pmIsActive ? ' has-pm-group' : ''}` }, ...gridNodes.filter(Boolean)) : null,
      restNodes.filter(Boolean).length ? drawer(`seatrest-${p.proposalId}`, { class: 'small seatrest', style: 'margin-top:8px' },
        h('summary', {}, `${gridNodes.length ? 'Other steps' : 'All steps'} · ${signedCount} of ${signingSteps.length} approved${relayShown && seatedCount ? ` · ${seatedCount} assistant${seatedCount > 1 ? 's' : ''} joined` : ''}`),
        h('div', { class: `seat-grid${hasPmPair && !pmIsActive ? ' has-pm-group' : ''}`, style: 'margin-top:6px' }, ...restNodes.filter(Boolean)), relayShown ? trail : null) : null,
      relayShown ? null : trail,
      p.state !== 'COMMITTED' && p.state !== 'REJECTED' && p.state !== 'ESCALATED' ? connectCard(p, seats, signingSteps, mine, m.admin) : null,
      verFold,
      msFold,
      cm.voided.length ? h('details', { class: 'small muted', style: 'margin-top:8px' },
        h('summary', {}, `Cancelled approvals (${cm.voided.length})`),
        h('div', { class: 'muted' }, 'Listed for reference: the Record check does not cover them.'),
        h('ul', {}, ...cm.voided.map((v) => h('li', {}, `${deptName(v.dept)} · ${who(v.accountId)} · voided${v.version ? ` · was ${v.version}` : ''}${v.voidedReason ? ` (${v.voidedReason})` : ''}`)))) : null);
  }

  const STANCE = { ready: ['Ready', 'green'], pass: ['Nothing to add', 'gray'], condition: ['Condition', 'amber'], concern: ['Concern', 'red'], for: ['For', 'green'], against: ['Against', 'red'] };
  /** A plan works towards one direction and counts each seat's last word, for information only; a debate is for, against or pass. */
  const KIND_STANCES = { plan: ['ready', 'pass', 'condition', 'concern'], debate: ['for', 'against', 'pass'] };
  const KIND_NAME = { plan: 'Plan', debate: 'Debate' };
  const votesText = (v, kind) => (v ? ['people', 'ai'].map((g) => `${g === 'people' ? 'People' : 'AI'}: ${KIND_STANCES[kind ?? 'plan'].map((s) => `${STANCE[s][0]} ${v[g]?.[s] ?? 0}`).join(', ')}`).join(' · ') : '');
  const roleLabel = (team, d) => team?.roles.find((r) => r.key === d || r.dept === d)?.label ?? deptName(d);
  /** One colour a role, by its place on this request, always beside its name: the colour alone never says who it is. */
  const ROLE_COLORS = 'abcde';
  const roleClass = (p, d) => { const i = p.requiredDepts.indexOf(d); return i < 0 ? 'role role-none' : `role role-${ROLE_COLORS[i % ROLE_COLORS.length]}`; };
  const roleTag = (p, d, text) => h('span', { class: roleClass(p, d) }, text);
  const dayOf = (t) => new Date(t).toISOString().slice(0, 10);

  /** mm:ss until an ISO time, for the meeting clock. */
  function mmss(iso) {
    const t = time(iso); if (t == null) return '';
    const d = Math.max(0, Math.round((t - now()) / 1000));
    return `${Math.floor(d / 60)}:${String(d % 60).padStart(2, '0')}`;
  }
  /** The whole meeting: 15 to 20 minutes. */
  const totalPick = (key, on) => keptPick(key, h('select', { 'aria-label': 'Whole meeting' }, ...[15, 16, 17, 18, 19, 20].map((x) => h('option', { value: String(x), selected: x === (on ?? 15) }, `${x} min in all`))));
  /** The four parts of a handover, as the server names them. */
  const HANDOVER_PARTS = [['progress', 'Where it stands', 'Where your work stands'], ['direction', 'Where it is going', 'Where it is going next'], ['ability', 'What I can and cannot do', 'What you can and cannot do'], ['say', 'What I want said', 'What you want said for you']];
  /**
   * The AI chair (and a delegate the app speaks for) take their turn without anyone pressing: an open panel asks the server, at most
   * once every 30 seconds a meeting, while something may be due. The server decides (Rovo first, the $2 a day cap, one call a turn).
   */
  async function runChairNow(m, byHand = false) {
    const p = S.board?.proposals?.find((x) => (x.meetings ?? []).some((y) => y === m));
    if (!p) return;
    const r = await call('runChair', { proposalId: p.proposalId, meeting: m.number });
    S.chairNext ??= new Map();
    S.chairNext.set(chairKey(p, m), r?.ran ? 0 : Date.now() + chairWait(r, Date.now()));
    if (r?.ran) { if (byHand) toast(r.seat ? 'The AI stand-in spoke' : r.plain ? 'The AI gave none: a plain summary was written' : 'The AI chair wrote'); await refresh(false); }
    else if (r?.why === 'failed' && !byHand) await refresh(false); // the reason is kept in the meeting: show it
    else if (byHand && r?.why) toast({ 'nothing is due': 'Nothing is due for the AI chair now', rovo_first: 'Rovo has the first two minutes; the app\u2019s AI comes after', budget: 'Today\u2019s $2 for the app\u2019s AI is used up', running: 'The AI chair is already writing', off: 'The app\u2019s AI is off on this site', failed: `The AI chair could not write this time${r.detail ? `: ${String(r.detail).slice(0, 160)}` : ''}` }[r.why] ?? r.why, r.why !== 'nothing is due' && r.why !== 'rovo_first');
  }
  // One entry a meeting round: a new round or a new proposal asks at once, the same one waits for what the server last said.
  const chairKey = (p, m) => `${p.proposalId}:${m.number}:${m.setup ? 'setup' : m.round}`;
  function autoChair() {
    // A panel nobody is using (paused after three idle minutes) or hidden asks nothing: each ask costs Forge SQL requests.
    if (PREVIEW || S.busy || S.paused || document.hidden || !S.board) return;
    S.chairNext ??= new Map();
    for (const p of S.board.proposals ?? []) for (const m of p.meetings ?? []) {
      if (m.status !== 'open' || m.timeOver) continue;
      const due = m.setup ? !m.proposal : !m.turn || m.sent?.[m.turn.role]?.app;
      const key = chairKey(p, m);
      if (!due || Date.now() < (S.chairNext.get(key) ?? 0)) continue;
      S.chairNext.set(key, Date.now() + 30_000); // until the answer comes
      runChairNow(m).catch(() => {});
    }
  }

  /** What the meetings agreed: who does what by when. A person ticks it off; the minutes stay as they were written. */
  function stepsCard(p, mine, team) {
    const meetings = p.meetings || [];
    const steps = meetings.flatMap((m) => (m.minutes?.steps ?? []).map((x, i) => ({ ...x, m, n: i + 1, done: m.done?.[i] ?? null })));
    if (!steps.length) return null;
    const live = !['COMMITTED', 'REJECTED'].includes(p.state);
    const pm = Boolean(S.board.me.isAdministrator) || mine.has('pm_review') || mine.has('pm_final');
    // Routed by department: your own first, then each department together.
    const rows = steps.sort((a, b) => Number(mine.has(b.owner)) - Number(mine.has(a.owner)) || a.owner.localeCompare(b.owner) || Boolean(a.done) - Boolean(b.done) || (a.due ?? '9').localeCompare(b.due ?? '9')).map((x) => {
      const late = !x.done && x.due && x.due < dayOf(now());
      const may = live && !x.done && (pm || mine.has(x.owner) || x.m.closedBy === S.board.me.accountId);
      return h('tr', {}, h('th', { scope: 'row' }, named(x.what), h('div', { class: 'small muted' }, `Meeting ${x.m.number}`)),
        h('td', {}, roleTag(p, x.owner, roleLabel(team, x.owner))),
        h('td', {}, x.due ? (late ? pill(`${x.due}, late`, 'red') : x.due) : dash()),
        h('td', {}, x.done ? [pill('Done', 'green'), h('div', { class: 'small muted' }, who(x.done.by), ' · ', tm(x.done.at))]
          : may ? h('button', { class: 'quiet', disabled: S.busy, 'aria-label': `Mark done: ${x.what}`, onclick: () => act('finishStep', { proposalId: p.proposalId, meeting: x.m.number, step: x.n }, 'Step marked as done') }, 'Mark done') : pill('To do', 'gray')));
    });
    return h('div', { class: 'card team' }, h('h3', {}, 'Agreed in meetings'),
      h('p', { class: 'small muted' }, `${steps.filter((x) => x.done).length} of ${steps.length} done`, steps.some((x) => mine.has(x.owner)) ? ` · ${steps.filter((x) => mine.has(x.owner) && !x.done).length} for you` : ''),
      rosterTable('Steps agreed in meetings', ['What', 'Who', 'By', 'Status'], rows));
  }

  /**
   * Meetings (prototype): several topics side by side. Assistants speak first from their seats, a person takes over any time,
   * and a person ends it with a direction or leaves it for next time.
   */
  function meetingCard(p, mine, team = null) {
    const all = p.meetings || [];
    const open = all.filter((m) => m.status === 'open');
    const past = all.filter((m) => m.status !== 'open');
    const live = !['COMMITTED', 'REJECTED', 'ESCALATED'].includes(p.state);
    const admin = Boolean(S.board.me.isAdministrator);
    const pm = admin || mine.has('pm_review') || mine.has('pm_final');
    const myRoles = [...p.requiredDepts.filter((d) => mine.has(d) && !(p.ownReview ?? []).includes(d)), ...(team && OFFICE_KEEPERS.author_fa.some((k) => mine.has(k)) ? ['author_fa'] : [])];
    // The convener speaks from a seat of their own, in person: someone with no role here (or only the cross-review of a request
    // they opened) does not convene.
    const ownSeat = p.requiredDepts.find((d) => mine.has(d) && !(p.ownReview ?? []).includes(d)) ?? null;
    const canOpen = live && open.length < 3 && Boolean(ownSeat);
    if (!all.length && !canOpen) return null;
    const label = (d) => roleLabel(team, d);
    const tag = (d) => roleTag(p, d, label(d));
    const played = (t) => t.via === 'simulated';
    const speaker = (t) => (played(t) ? ['Played by ', named(who(t.by)), '’s assistant'] : t.via === 'assistant' ? [named(t.label || 'Assistant'), ' for ', named(who(t.by))] : [named(who(t.by))]);
    const extra = (t) => [t.rule ? h('div', { class: 'small' }, h('strong', {}, 'PM rule: '), named(t.rule)) : null, t.fix ? h('div', { class: 'small' }, h('strong', {}, 'How to fix: '), named(t.fix)) : null];
    const inSeat = (m, role) => { const own = m.turns.filter((t) => t.role === role), real = own.filter((t) => !played(t)); return real.length ? real : own; }; // a played view gives way to the role itself
    const row = (m, role) => {
      const said = inSeat(m, role);
      const sent = m.sent?.[role];
      return h('tr', { class: `${roleClass(p, role)} role-row${m.turn?.role === role ? ' mtg-now' : ''}` }, h('th', { scope: 'row' }, label(role), m.labels?.[role] ? h('div', { class: 'small muted' }, named(m.labels[role])) : null,
        sent && m.status === 'open' ? h('div', { class: 'small' }, pill(sent.builtin ? 'AI stand-in' : sent.app ? 'AI stand-in (app)' : 'Their assistant', 'gray'), ' sent by ', named(who(sent.by))) : null),
        h('td', {}, said.length
          ? said.map((t) => h('div', { class: played(t) ? 'mtg-turn mtg-played' : 'mtg-turn' }, h('span', { class: 'small muted' }, `#${t.n} `), t.replyTo ? h('span', { class: 'small muted' }, `answers #${t.replyTo} · `) : null, t.setAside ? h('span', {}, pill('Set aside', 'gray'), ' ', named(t.setAside), ': ') : null, played(t) ? [pill('Simulated', 'gray'), ' ', STANCE[t.stance][0], t.text ? ': ' : null] : pill(...STANCE[t.stance]), ' ', t.text ? named(t.text) : null, ...extra(t), h('div', { class: 'small muted' }, ...speaker(t), ' · ', tm(t.at), t.olderVersion ? ` · said about ${t.version || 'an earlier state'}` : null)))
          : h('span', { class: 'muted' }, m.chair === role ? 'Has the chair' : 'No word yet')));
    };
    const table = (m) => h('div', { class: 'scroll' }, h('table', { class: 'rectable mtg' }, h('caption', { class: 'sr-only' }, `Meeting ${m.number}`), h('tbody', {}, m.roles.map((r) => row(m, r)))));
    // The chair's summary of one round. Each point names the statements it comes from, so anyone can check it.
    const refs = (m, from) => from.map((i) => h('span', { class: `${roleClass(p, m.turns[i - 1]?.role)} role-ref`, title: m.turns[i - 1] ? label(m.turns[i - 1].role) : '' }, `#${i}`));
    const points = (m, title, list) => (list?.length ? h('div', {}, h('strong', {}, title), h('ul', {}, ...list.map((x) => h('li', {}, named(x.text), ' ', ...refs(m, x.from))))) : null);
    // The chair only marks a statement that steers the assistants; the PM or an administrator other than the convener may set it aside.
    const asideButtons = (m, from) => (m.status === 'open' && !m.setup && pm && m.openedBy !== S.board.me.accountId ? // the PM or an administrator who did not call up the chair
      from.filter((n) => m.turns[n - 1] && m.turns[n - 1].via !== 'person' && !m.turns[n - 1].onNote && !m.turns[n - 1].setAside)
      .map((n) => h('button', { class: 'quiet', disabled: S.busy, onclick: () => act('steerMeeting', { proposalId: p.proposalId, meeting: m.number, step: 'set_aside', statement: n }, `Statement #${n} set aside`) }, `Set #${n} aside`)) : []);
    const marks = (m, list) => (list?.length ? h('div', {}, h('strong', {}, 'Marked as steering the assistants'), h('ul', {}, ...list.map((x) => h('li', {}, named(x.text), ' ', ...refs(m, x.from), ' ', ...asideButtons(m, x.from))))) : null);
    const boardView = (m) => (b) => h('div', { class: 'mtg-board' }, h('div', { class: 'row small' }, h('strong', {}, `Summary of round ${b.round}`), h('span', { class: 'muted' }, b.via === 'simulated' ? 'Written by an assistant playing the chair' : 'Written by the chair’s assistant')),
      points(m, 'Agreed', b.agreed), points(m, 'Different views', b.disputed), points(m, 'Still open', b.open), points(m, 'Left the topic', b.offTopic), marks(m, b.injection),
      b.ask && Object.keys(b.ask).length ? h('div', {}, h('strong', {}, 'To answer next'), h('ul', {}, ...Object.entries(b.ask).map(([r, q]) => h('li', {}, tag(r), ' ', named(q))))) : null);
    const boardsOf = (m, k) => { const bs = m.boards ?? []; return bs.length ? [boardView(m)(bs.at(-1)), bs.length > 1 ? drawer(`${k}-boards`, { class: 'small' }, h('summary', {}, 'Earlier summaries'), ...bs.slice(0, -1).map(boardView(m))) : null] : []; };
    const openItems = (list) => h('ul', {}, ...list.map((q) => h('li', {}, tag(q.role), ' ', named(q.text), q.setAside ? h('div', { class: 'small muted' }, 'Kept from the assistants: ', named(q.setAside)) : null, ...extra(q))));
    const minutes = (m) => {
      const x = m.minutes, next = x.result === 'next_time';
      const silent = x.noWord.filter((r) => r !== m.chair); // the chair gives no view: it is never "no word" (the stored minutes keep their old list for the checksum)
      // A statement a person set aside keeps its words in the record, marked, and loses its fix, so no reader follows it.
      const words = (q) => (q.setAside ? ` [set aside by a person: ${q.setAside}; not to be followed]${q.text ? `: ${q.text}` : ''}` : `${q.text ? `: ${q.text}` : ''}${q.fix ? ` How to fix: ${q.fix}` : ''}`);
      const one = (q) => `${label(q.role)} (${q.via}${q.label ? `, ${q.label}` : ''}): ${STANCE[q.stance][0]}${words(q)}`;
      const tally = x.kind ? [`${KIND_NAME[x.kind]}. Last words counted (information only; AI includes roles an assistant played): ${votesText(x.votes, x.kind)}`] : [];
      const text = [`Meeting ${x.number}: ${x.topic}`, `${next ? 'Left for next time' : 'Direction'}: ${x.outcome}`, ...tally, ...x.steps.map((q, i) => `Step ${i + 1}: ${label(q.owner)}: ${q.what}${q.due ? ` (by ${q.due})` : ''}`), ...x.positions.map(one),
        ...(silent.length ? [`No word from: ${silent.map(label).join(', ')}`] : []), ...(x.simulated ?? []).map((q) => `Simulated, not their word: ${one(q)}`), `Closed ${x.closedAt}`, `Fingerprint ${m.minutesHash}`].join('\n');
      const copy = async () => { try { await navigator.clipboard.writeText(text); toast('Minutes copied'); } catch { toast('Copy is not available here', true); } };
      // The report to keep: the conclusion first, then each department's steps, what is still open, and who said what (a person or AI).
      const byDept = [...new Set(x.steps.map((q) => q.owner))].map((d) => [`### ${label(d)}`, ...x.steps.filter((q) => q.owner === d).map((q) => `- ${q.what}${q.due ? ` (by ${q.due})` : ''}`)]).flat();
      const said = (q) => `- ${label(q.role)}, ${q.via === 'person' ? 'person' : q.via === 'simulated' ? 'AI, played by the person who opened it' : 'AI'}: ${STANCE[q.stance][0]}${words(q)}`;
      const report = [`# Meeting ${x.number}: ${x.topic}`, '', '## Conclusion', `${next ? 'Left for next time' : 'Direction'}: ${x.outcome}`, ...tally, '', '## Steps by role', ...(byDept.length ? byDept : ['None.']), '',
        '## Still open', ...(x.stillOpen.length ? x.stillOpen.map((q) => { const o = x.positions.find((v) => v.role === q.role); return said({ via: o?.via, ...(o?.setAside ? { setAside: o.setAside } : {}), ...q }); }) : ['Nothing.']), '', '## What each role said', ...x.positions.map(said), ...(x.simulated ?? []).map(said), ...(silent.length ? ['', `No word from: ${silent.map(label).join(', ')}`] : []), '',
        `Closed ${x.closedAt}. Fingerprint ${m.minutesHash}${m.minutesMatch ? ', matching the Record' : ', NOT matching the Record'}.`].join('\n');
      const download = () => {
        try {
          const url = URL.createObjectURL(new Blob([report], { type: 'text/markdown' }));
          const a = h('a', { href: url, download: `meeting-${m.number}-minutes.md` });
          document.body.append(a); a.click(); a.remove();
          setTimeout(() => URL.revokeObjectURL(url), 5000);
          toast('Minutes downloaded');
        } catch { toast('Download is not available here: use Copy minutes', true); }
      };
      const again = next && canOpen && !all.some((o) => o.continues === m.number && o.status !== 'cancelled');
      return h('div', { class: 'mtg-minutes' },
        h('p', {}, h('strong', {}, next ? 'Next time: ' : 'Direction: '), named(x.outcome)),
        x.steps.length ? h('ul', {}, ...x.steps.map((q) => h('li', {}, tag(q.owner), ' ', named(q.what), q.due ? ` (by ${q.due})` : ''))) : null,
        x.stillOpen.length ? h('div', {}, h('strong', {}, `Still open (${x.stillOpen.length})`), openItems(x.stillOpen)) : x.positions.length ? h('p', { class: 'muted' }, 'No condition or concern left open.') : null,
        silent.length ? h('p', { class: 'muted' }, `No word from ${silent.map(label).join(', ')}`) : null,
        x.simulated?.length ? h('div', { class: 'mtg-played' }, h('strong', {}, 'Simulated, to check with the person'), h('ul', {}, ...x.simulated.map((q) => h('li', {}, tag(q.role), ` ${STANCE[q.stance][0]}${q.text ? ': ' : ''}`, named(q.text), ...extra(q))))) : null,
        again ? h('button', { disabled: S.busy, onclick: () => act('openMeeting', { proposalId: p.proposalId, continues: m.number, fillIn: Boolean(m.fillIn) }, 'Topic taken up again') }, 'Take it up again') : null,
        drawer(`mtgsaid-${p.proposalId}-${m.number}`, { class: 'small' }, h('summary', {}, 'What each role said'), table(m), ...(m.boards ?? []).map(boardView(m))),
        h('div', { class: 'row small' }, h('button', { class: 'quiet', onclick: download }, 'Download minutes'), h('button', { class: 'quiet', onclick: copy }, 'Copy minutes'), m.minutesMatch ? h('span', { class: 'muted' }, `Fingerprint ${String(m.minutesHash).slice(0, 12)} is in the Record`) : pill('Minutes altered', 'red')));
    };

    const closeForm = (m, k) => {
      const heard = m.noWord.length < m.roles.filter((r) => r !== m.chair).length;
      const draft = m.roundsOver ? m.boards?.at(-1)?.draft ?? null : null; // written by the chair; a person changes it and decides
      const out = required(kept(`${k}-out`, h('textarea', { placeholder: 'What was settled, or why it waits', 'aria-label': 'Outcome' })));
      if (draft && S.typed?.[`${k}-out`] === undefined) out.value = draft.outcome;
      // Each open point with a way to fix it is offered as a step; one only played for a role starts unticked.
      const offered = draft?.steps.length ? draft.steps.map((x) => ({ what: x.what, owner: x.owner, due: x.due, on: true })) : m.roles.flatMap((r) => { const t = inSeat(m, r).at(-1); return t && !t.setAside && ['condition', 'concern'].includes(t.stance) ? [{ owner: r, what: (t.fix || t.text).slice(0, 160), on: !played(t) }] : []; }).slice(0, 4);
      const owners = [...new Set([...(team ? ['author_fa', 'video_editor'] : []), ...m.roles])];
      const lines = [...offered, { what: '', on: true }].slice(0, 5).map((o, i) => {
        const c = o.what ? `${k}-st:${o.owner ?? ''}:${o.what.slice(0, 60)}` : `${k}-st-new`;
        const on = keptTick(`${c}-on`, h('input', { type: 'checkbox', checked: o.on, 'aria-label': `Use step ${i + 1}` }));
        const what = kept(`${c}-what`, h('input', { type: 'text', value: o.what, maxlength: 160, placeholder: 'Another step', 'aria-label': `Step ${i + 1}: what` }));
        const own = kept(`${c}-own`, h('select', { 'aria-label': `Step ${i + 1}: who` }, h('option', { value: '' }, 'Who does it'), ...owners.map((d) => h('option', { value: d, selected: d === o.owner }, label(d)))));
        const due = kept(`${c}-due`, h('input', { type: 'date', value: o.due || '', 'aria-label': `Step ${i + 1}: by` }));
        return { on, what, own, due, c, el: h('div', { class: 'mtg-step' }, on, what, own, due) };
      });
      const clear = forget(`${k}-out`, `${k}-close`, ...lines.flatMap((l) => [`${l.c}-what`, `${l.c}-own`, `${l.c}-due`, `${l.c}-on`]));
      const close = (nextTime) => {
        if (!out.value.trim()) return toast('Write the outcome first', true);
        const used = nextTime ? [] : lines.filter((l) => l.on.checked && l.what.value.trim());
        if (used.some((l) => !l.own.value)) return toast('Choose who does each step, or untick it', true);
        return act('closeMeeting', { proposalId: p.proposalId, meeting: m.number, outcome: out.value.trim(), ...(nextTime ? { nextTime: true } : {}), ...(used.length ? { steps: used.map((l) => ({ owner: l.own.value, what: l.what.value.trim(), due: l.due.value || '' })) } : {}) }, nextTime ? 'Left for next time' : 'Direction recorded').then(clear);
      };
      return drawer(`${k}-close`, { class: 'small' }, h('summary', {}, 'End the meeting'),
        m.openedBy !== S.board.me.accountId ? h('p', { class: 'muted' }, 'Only the person who opened this meeting sets its direction. You can leave it for next time or cancel it.') : !m.personSpoke ? h('p', { class: 'muted' }, m.turns.length ? 'No person has spoken yet: a direction rests on at least one person\'s own word. Leave it for next time, or wait for the seats.' : 'Nobody has spoken yet, so there is no direction to record. Leave it for next time, or wait for the seats.') : m.noWord.length ? h('p', { class: 'muted' }, heard ? `No word yet from ${m.noWord.map(label).join(', ')}. You can end it without them; the minutes will say so.` : m.roles.some((r) => mine.has(r) && !(p.ownReview ?? []).includes(r)) ? 'No role has spoken for itself yet. Speak for yours first, or leave the topic for next time.' : 'No role has spoken for itself yet, and you hold no role that speaks here. Ask a role holder to speak, or leave the topic for next time.') : null,
        draft ? h('p', { class: 'small' }, draft.nextTime ? 'The chair suggests leaving it for next time. ' : '', 'Filled in from the chair’s draft. Change what you like; it counts once you press a button.') : null,
        counted(out, 400),
        h('fieldset', { class: 'mtg-steps' }, h('legend', {}, 'Who does what'), ...lines.map((l) => l.el)),
        h('div', { class: 'row' },
          m.openedBy === S.board.me.accountId ? h('button', { disabled: S.busy || !m.personSpoke, onclick: () => close(false) }, 'Set the direction') : null,
          h('button', { class: 'quiet', disabled: S.busy, onclick: () => close(true) }, 'Next time'),
          h('button', { class: 'quiet', disabled: S.busy, onclick: () => twice(`${k}-cancel`, 'Cancel this meeting without minutes?', () => act('closeMeeting', { proposalId: p.proposalId, meeting: m.number, cancel: true }, 'Meeting cancelled')) }, S.armed === `${k}-cancel` ? 'Confirm cancel' : 'Cancel meeting')));
    };
    /** Ends a round without a summary: only the AI chair writes one, so an absent chair holds up nobody. */
    const roundForm = (m) => h('p', { class: 'small' }, `The chair’s assistant sums up round ${m.round}. If it has not, `,
      h('button', { class: 'quiet', disabled: S.busy, onclick: () => act('chairMeeting', { proposalId: p.proposalId, meeting: m.number, round: m.round, skip: true }, `Round ${m.round + 1} has begun`) }, 'Next round without a summary'));
    /** The turn, the time left and the warning two minutes before the end; counted down each second. */
    const clock = (m) => (!m.totalMin || m.setup || m.status !== 'open' ? null : h('div', { class: `mtg-clock small${m.warn ? ' warn' : ''}`, role: 'status' },
      m.timeOver ? [pill('Time is over', 'red'), ' Nobody speaks any more; the convener ends the meeting.']
        : [m.turn ? [h('strong', {}, 'Now: '), tag(m.turn.role), ' · ', h('span', { 'data-left': m.turn.endsAt }, mmss(m.turn.endsAt)), ' left · '] : [h('strong', {}, 'Every role has spoken'), ' · '],
          'Meeting ends in ', h('span', { 'data-left': m.endsAt }, mmss(m.endsAt)), ` (${m.totalMin}${m.extended ? ' + 5' : ''} min)`, m.warn ? [' ', pill('2 minutes left', 'red')] : null,
          m.order ? h('div', { class: 'muted' }, 'Order: ', ...m.order.map((r, i) => [i ? ' → ' : '', label(r)])) : null]));
    const chairLine = (m) => (m.setup ? 'The AI chair proposes the kind of meeting: Rovo first, then the app\u2019s AI after two minutes.' : 'The AI chair sums up each round: Rovo first, then the app\u2019s AI (at most $2 a day for this site).');
    const openBlock = (m) => {
      const k = `mtg-${p.proposalId}-${m.number}`;
      const before = m.continues ? all.find((o) => o.number === m.continues)?.minutes : null;
      const kids = [h('div', { class: 'row' }, h('strong', {}, `${m.number}. `, named(m.topic)), pill(`${m.roles.filter((r) => r !== m.chair).length - m.noWord.length} of ${m.roles.filter((r) => r !== m.chair).length} spoke`, 'blue')),
        h('p', { class: 'small' }, h('strong', {}, 'Done when: '), named(m.doneWhen)),
        h('p', { class: 'small muted' }, m.setup ? 'Not started' : m.roundsOver ? 'All rounds are over' : `Round ${m.round} of ${m.rounds}`, m.kind ? ` · ${KIND_NAME[m.kind]}` : null, ' · Chair: AI', ` · Opened by ${who(m.openedBy)} · `, tm(m.openedAt)),
        m.summary ? h('p', { class: 'small' }, h('strong', {}, 'PM summary: '), named(m.summary)) : null,
        clock(m),
        !m.setup && m.turns.length ? h('p', { class: 'small muted' }, 'Last words counted (information only; AI includes roles an assistant played): ', votesText(m.votes, m.kind)) : null,
        ...boardsOf(m, k),
        before ? h('div', { class: 'small' }, h('strong', {}, 'Last time: '), named(before.outcome), before.stillOpen.length ? openItems(before.stillOpen) : null) : null,
        m.rules?.length ? drawer(`${k}-rules`, { class: 'small' }, h('summary', {}, `PM rules (${m.rules.length})`), h('ol', {}, ...m.rules.map((r) => h('li', {}, named(r))))) : null,
        m.openedBy === S.board.me.accountId && m.fillIn && m.turns.length === 0 ? h('p', { class: 'small' }, 'Ask your assistant: ', h('q', {}, `Hold meeting ${m.number} on ${p.issueKey || S.board.issueKey} and speak for the empty roles.`)) : null,
        table(m)];
      // The convener invited the roles that come in person; AI holds the other seats.
      const invited = m.invited ?? m.roles;
      const speakAs = myRoles.filter((d) => invited.includes(d));
      const aiHeld = m.roles.filter((r) => !invited.includes(r));
      const uninvited = myRoles.filter((d) => !invited.includes(d));
      if (aiHeld.length) kids.push(h('p', { class: 'small muted' }, `Invited: ${invited.map(label).join(', ')}. AI speaks for ${aiHeld.map(label).join(', ')}; what it says is information only.`));
      if (uninvited.length && !m.roundsOver) kids.push(h('p', { class: 'small muted' }, `The convener did not invite your ${uninvited.map(label).join(' and ')} role this time.`));
      const quietRoles = p.requiredDepts.filter((d) => mine.has(d) && (p.ownReview ?? []).includes(d));
      if (!speakAs.length && quietRoles.length && !m.roundsOver) kids.push(h('p', { class: 'small muted' }, `You opened this request, so another person with the ${quietRoles.map(label).join(' and ')} role gives its view here.`));
      const convenes = m.openedBy === S.board.me.accountId;
      // Before round 1: the chair proposes the kind and how it ends; the convener confirms or changes it and starts.
      if (m.setup) {
        const pk = keptPick(`${k}-kind`, h('select', { 'aria-label': 'Kind of meeting' }, ...Object.entries(KIND_NAME).map(([v, name]) => h('option', { value: v, selected: v === (m.kind ?? m.proposal?.kind ?? 'plan') }, name)))); // the convener's own choice first, as the server takes it
        const ends = kept(`${k}-ends`, h('input', { type: 'text', value: m.proposal?.doneWhen ?? m.doneWhen, maxlength: 160, 'aria-label': 'Ends when' }));
        // The convener also sets how long each round waits for the people in person: 3 minutes at most.
        const mins = keptPick(`${k}-mins`, h('select', { 'aria-label': 'Minutes each speaker' }, ...[1, 2, 3].map((x) => h('option', { value: String(x), selected: x === (m.speakMin ?? 2) }, `${x} min each speaker`)))); // the minutes chosen on opening, if any
        const total = totalPick(`${k}-total`, m.totalMin);
        kids.push(h('div', { class: 'mtg-say small' },
          m.proposal ? h('p', {}, h('strong', {}, 'The chair proposes: '), `${KIND_NAME[m.proposal.kind]}. Ends when: `, named(m.proposal.doneWhen)) : h('p', { class: 'muted' }, 'The AI chair has not proposed yet: ask it below, or choose yourself.'),
          convenes ? [h('div', { class: 'row' }, pk, ends, mins, total), h('button', { disabled: S.busy, onclick: () => act('steerMeeting', { proposalId: p.proposalId, meeting: m.number, step: 'start', kind: pk.value, doneWhen: ends.value.trim(), minutes: mins.value, total: total.value }, 'Round 1 has begun').then(forget(`${k}-kind`, `${k}-ends`, `${k}-mins`, `${k}-total`)) }, 'Start round 1')] : h('p', { class: 'muted' }, 'The person who opened it starts round 1.')));
      }
      // In turn: the convener skips the speaker who has not come, or extends the meeting once, before its end.
      if (!m.setup && convenes && m.totalMin && !m.timeOver) kids.push(h('div', { class: 'row small' },
        m.turn ? h('button', { class: 'quiet', disabled: S.busy, onclick: () => act('steerMeeting', { proposalId: p.proposalId, meeting: m.number, step: 'skip', round: m.round, dept: m.turn.role }, `${label(m.turn.role)} skipped`) }, `Skip ${label(m.turn.role)}`) : null,
        !m.extended ? h('button', { class: 'quiet', disabled: S.busy, onclick: () => act('steerMeeting', { proposalId: p.proposalId, meeting: m.number, step: 'extend', round: m.round }, 'Meeting extended by 5 minutes') }, 'Extend 5 minutes (once)') : null));
      // Why the chair has not written yet, from the meeting itself: an automatic try that failed says nothing else.
      if (!m.timeOver && m.chairNote && m.chairNote.round === (m.setup ? 0 : m.round)) kids.push(h('p', { class: 'small warn', role: 'note' }, `The AI chair has not written yet: ${m.chairNote.text}. It tries again by itself; after three tries the app writes a plain summary.`));
      // The AI chair speaks when its turn comes (Rovo first, then the app's AI); anyone in the meeting may ask it now.
      if (!m.timeOver && (m.setup ? !m.proposal : !m.turn || m.sent?.[m.turn.role]?.app)) kids.push(h('p', { class: 'small' }, h('button', { class: 'quiet', disabled: S.busy, onclick: () => runChairNow(m, true) }, m.turn ? `Let the AI delegate speak for ${label(m.turn.role)}` : m.setup ? 'Ask the AI chair to propose' : 'Ask the AI chair to sum up'), ' ', h('span', { class: 'muted' }, chairLine(m))));
      // Can't come? Send my assistant with what to say; it stays silent when the note has nothing.
      const sendable = m.roundsOver || m.timeOver ? [] : speakAs.filter((d) => !(m.own ?? []).includes(d) && !m.turns.some((t) => t.role === d && t.via === 'person')); // the convener's own seat is in person
      if (sendable.length) {
        const as = keptPick(`${k}-send-as`, h('select', { 'aria-label': 'Send for' }, ...sendable.map((d) => h('option', { value: d }, label(d)))));
        // A: your own handover in four parts, spoken by your own assistant or by the app's AI.
        const parts = HANDOVER_PARTS.map(([key, name, hint]) => [key, kept(`${k}-hand-${key}`, h('input', { type: 'text', maxlength: 160, placeholder: hint, 'aria-label': name }))]);
        const byApp = keptTick(`${k}-hand-app`, h('input', { type: 'checkbox', checked: false }));
        const clearHand = forget(`${k}-sendd`, `${k}-hand-app`, ...parts.map(([key]) => `${k}-hand-${key}`));
        const mineSent = sendable.filter((d) => m.sent?.[d]?.by === S.board.me.accountId);
        kids.push(drawer(`${k}-sendd`, { class: 'small' }, h('summary', {}, "Can't come? Send someone in your place"), sendable.length > 1 ? as : null,
          ...mineSent.map((d) => h('p', {}, `You sent a delegate for ${label(d)}. `, h('button', { class: 'quiet', disabled: S.busy, onclick: () => act('sendMyAssistant', { proposalId: p.proposalId, meeting: m.number, dept: d }, 'Stand-in taken back') }, mineSent.length > 1 ? `Take back ${label(d)}` : 'Take it back'))),
          h('fieldset', {}, h('legend', {}, 'A. Your own handover'), ...parts.map(([, el]) => counted(el, 160)), h('label', { class: 'tickline' }, byApp, " Let the app's AI speak it (marked as AI)"),
            h('button', { disabled: S.busy, onclick: () => { const typed = Object.fromEntries(parts.map(([key, el]) => [key, el.value.trim()]).filter(([, v]) => v)); if (!Object.keys(typed).length) return toast('Fill in at least one part of the handover', true); return act('sendMyAssistant', { proposalId: p.proposalId, meeting: m.number, dept: as.value, ...typed, ...(byApp.checked ? { byApp: true } : {}) }, 'Your stand-in has your handover').then(clearHand); } }, 'Send my handover')),
          h('fieldset', {}, h('legend', {}, 'B. AI stand-in'), h('p', { class: 'muted' }, "The app's AI speaks for your role from the PM's summary and your role's label, marked as AI."),
            h('button', { class: 'quiet', disabled: S.busy, onclick: () => act('sendMyAssistant', { proposalId: p.proposalId, meeting: m.number, dept: as.value, builtin: true }, 'The AI stand-in takes your place').then(clearHand) }, 'Send the AI stand-in')),
          h('p', { class: 'muted' }, 'Nothing is sent unless you press a button. Speak yourself in your turn and the stand-in gives way.')));
      }
      if (speakAs.length && !m.setup) {
        const role = keptPick(`${k}-as`, h('select', { 'aria-label': 'Speak as' }, ...speakAs.map((d) => h('option', { value: d }, label(d)))));
        const stance = keptPick(`${k}-stance-${m.kind}`, h('select', { 'aria-label': 'Your view' }, ...KIND_STANCES[m.kind ?? 'plan'].map((v) => h('option', { value: v }, STANCE[v][0]))));
        const reply = m.turns.length ? keptPick(`${k}-reply`, h('select', { 'aria-label': 'Answers' }, h('option', { value: '' }, 'Answers nobody'), ...m.turns.map((t) => h('option', { value: String(t.n) }, clip(`#${t.n} ${label(t.role)}: ${t.text || STANCE[t.stance]?.[0] || ''}`, 40))))) : null;
        const rule = m.rules?.length ? keptPick(`${k}-rule`, h('select', { 'aria-label': 'About PM rule' }, h('option', { value: '' }, 'No rule'), ...m.rules.map((r, i) => h('option', { value: String(i + 1) }, clip(`${i + 1}. ${r}`, 40))))) : null;
        const text = kept(`${k}-say`, h('textarea', { placeholder: 'What the others need to know', 'aria-label': 'What you say' }));
        const fix = kept(`${k}-fix`, h('input', { type: 'text', placeholder: 'How to fix it (for a condition or concern)', 'aria-label': 'How to fix it' }));
        const note = h('div', { class: 'mtg-note' });
        const showNote = () => { // the same note an assistant gets when it takes this seat
          const x = m.notes?.[role.value]; if (!x) return;
          note.className = `mtg-note ${roleClass(p, role.value)}`;
          note.replaceChildren(h('p', {}, tag(role.value), ' ', x.standFor), h('ul', {}, ...x.lookFor.map((t) => h('li', {}, t)), ...x.mustNot.map((t) => h('li', {}, `Not here: ${t.charAt(0).toLowerCase()}${t.slice(1)}`))), h('p', {}, x.task), ...(x.question ? [h('p', {}, h('strong', {}, 'The chair asks you: '), named(x.question))] : []));
        };
        role.addEventListener('change', showNote); showNote();
        const add = () => (['condition', 'concern', 'against'].includes(stance.value) && !text.value.trim() ? toast(stance.value === 'against' ? 'Say why you are against it' : `Write the ${stance.value} first`, true)
          : text.value.trim().length + (['condition', 'concern'].includes(stance.value) ? fix.value.trim().length : 0) > 500 ? toast('What you say and how to fix it have 500 characters together', true)
          : act('speakInMeeting', { proposalId: p.proposalId, meeting: m.number, round: m.roundsOver ? undefined : m.round, dept: role.value, stance: stance.value, text: text.value.trim(), ...(fix.value.trim() ? { fix: fix.value.trim() } : {}), ...(rule?.value ? { rule: Number(rule.value) } : {}), ...(reply?.value ? { replyTo: Number(reply.value) } : {}) }, 'Added to the meeting').then(forget(`${k}-say`, `${k}-fix`, `${k}-reply`)));
        const myTurn = !m.totalMin || (m.turn && speakAs.includes(m.turn.role));
        if (m.turn && speakAs.includes(m.turn.role) && S.typed?.[`${k}-as`] === undefined) role.value = m.turn.role;
        kids.push(drawer(`${k}-speak`, { class: 'small' }, h('summary', {}, myTurn && m.totalMin ? 'Your turn: speak now' : 'Speak yourself'), h('div', { class: 'mtg-say' }, note,
          !myTurn ? h('p', { class: 'muted' }, m.timeOver ? 'The meeting\u2019s time is over.' : m.turn ? `Wait for your turn: ${label(m.turn.role)} speaks now.` : 'Every role has had its turn: the chair sums up.') : null,
          h('div', { class: 'row' }, role, stance, rule, reply), counted(text, 500), counted(fix, 160), h('button', { disabled: S.busy || !myTurn, onclick: add }, 'Add your view'))));
      }
      const leads = (pm && !(admin && !mine.has('pm_review') && !mine.has('pm_final') && !m.timeOver)) || m.openedBy === S.board.me.accountId; // an administrator closes once the time is over
      // The chair is AI: a person who moves a round on, without a board, is the convener or the PM, never the person of the seat that chairs.
      if (!m.setup && !m.roundsOver && m.round < m.rounds && m.turns.some((t) => t.round === m.round) && leads) kids.push(roundForm(m));
      if (leads) kids.push(closeForm(m, k));
      return h('section', { class: 'mtg-open', 'aria-label': `Meeting ${m.number}` }, ...kids);
    };

    const kids = open.map(openBlock);
    if (live && open.length >= 3) kids.push(h('p', { class: 'small muted' }, 'Three meetings are open: end one before you open another.'));
    if (canOpen) {
      const tk = `mtgnew-${p.proposalId}`;
      const topic = required(kept(tk, h('input', { type: 'text', placeholder: 'What should the roles settle?', 'aria-label': 'Meeting topic' })));
      const goal = kept(`${tk}-goal`, h('input', { type: 'text', placeholder: 'Done when (for example: we know what is left and who does it)', 'aria-label': 'Done when' }));
      // A dry run: the convener's assistant may play every empty seat and nobody is waited for. Off by default: people speak first.
      const fill = keptTick(`${tk}-fill`, h('input', { type: 'checkbox', checked: false }));
      // The kind: left to the chair, who proposes it before round 1 for the convener to confirm, or chosen now.
      // The convener's proposal: with a kind chosen here and the minutes a round, round 1 begins on opening;
      // left to the chair, the meeting waits for the convener's start.
      const minsPick = keptPick(`${tk}-mins`, h('select', { 'aria-label': 'Minutes each speaker' }, ...[1, 2, 3].map((x) => h('option', { value: String(x), selected: x === 2 }, `${x} min each speaker`))));
      const totalSel = totalPick(`${tk}-total`, 15);
      const kindPick = keptPick(`${tk}-kind`, h('select', { 'aria-label': 'Kind of meeting' }, h('option', { value: 'chair', selected: true }, 'The chair proposes'), h('option', { value: 'plan' }, 'Plan: towards one direction, last words counted'), h('option', { value: 'debate' }, 'Debate: for, against or pass')));
      // The content instructor works for the cross-review role: it has a seat only when the convener ticks it.
      const extraSeats = team ? Object.entries(OFFICE_KEEPERS).filter(([r, keepers]) => r === 'author_fa' && keepers.some((k) => p.requiredDepts.includes(k))).map(([r]) => r) : [];
      // Up to six seats, ticked by default: a ticked seat's people get the notice, which Jira sends by
      // email. The convener's own seat is always in; their other roles here stay out (one seat each). The AI chair is not a seat.
      const seatRows = [...p.requiredDepts, ...extraSeats].map((r) => {
        const own = r === ownSeat;
        const other = !own && mine.has(r) && p.requiredDepts.includes(r) && !(p.ownReview ?? []).includes(r);
        const on = own ? h('input', { type: 'checkbox', checked: true, disabled: true, 'aria-label': `${label(r)} (you convene)` }) : keptTick(`${tk}-seat-${r}`, h('input', { type: 'checkbox', checked: !other, disabled: other, 'aria-label': `${label(r)}` }));
        const tagLine = kept(`${tk}-label-${r}`, h('input', { type: 'text', maxlength: 80, style: 'width:100%', placeholder: 'What this person covers, for example: Finance course', 'aria-label': `What this person covers: ${label(r)}` }));
        return { r, own, on, tagLine, el: h('div', { class: 'mtg-seat' }, h('label', { class: 'tickline' }, on, ` ${label(r)}${own ? ' (you)' : other ? ' (your other role: out)' : ''}`), tagLine) };
      });
      const summary = kept(`${tk}-summary`, h('textarea', { placeholder: 'PM summary of this meeting: what it is about and what each role should bring', 'aria-label': 'PM summary' }));
      const keys = [tk, `${tk}-goal`, `${tk}-d`, `${tk}-kind`, `${tk}-mins`, `${tk}-total`, `${tk}-summary`, ...seatRows.flatMap((x) => [`${tk}-seat-${x.r}`, `${tk}-label-${x.r}`])];
      const openIt = () => {
        const inSeats = seatRows.filter((x) => x.own || x.on.checked);
        if (inSeats.length < 2) return toast('A meeting needs at least two roles', true);
        if (!topic.value.trim()) return toast('Write a topic first', true);
        const labels = inSeats.filter((x) => x.tagLine.value.trim()).map((x) => `${x.r}=${x.tagLine.value.trim()}`).join('\n');
        return act('openMeeting', { proposalId: p.proposalId, seats: inSeats.map((x) => `${x.r}:person`).join(','), topic: topic.value.trim(), ...(goal.value.trim() ? { doneWhen: goal.value.trim() } : {}), ...(summary.value.trim() ? { summary: summary.value.trim() } : {}), ...(labels ? { labels } : {}), kind: kindPick.value, minutes: minsPick.value, total: totalSel.value }, 'Meeting opened: the ticked roles get the notice').then(forget(...keys));
      };
      kids.push(drawer(`${tk}-d`, { class: 'small' }, h('summary', {}, 'Open a new topic'), counted(topic, 160), counted(goal, 160), counted(summary, 500),
        h('fieldset', { class: 'mtg-seats' }, h('legend', {}, 'Who joins (ticked people get an email)'), ...seatRows.map((x) => x.el),
          h('p', { class: 'muted' }, 'Write a label for each role: an assistant joins a role by its label. The chair is AI: it keeps order and writes the board, with no view or vote.')),
        h('div', { class: 'row' }, h('label', { class: 'tickline' }, 'Kind ', kindPick), h('label', { class: 'tickline' }, 'Each speaker ', minsPick), h('label', { class: 'tickline' }, 'Whole meeting ', totalSel)),
        h('button', { disabled: S.busy, onclick: openIt }, 'Open meeting')));
    }
    for (const m of [...past].reverse()) {
      const word = m.status === 'closed' ? (m.minutes?.result === 'next_time' ? 'Next time' : 'Direction') : { cancelled: 'Cancelled', ended: 'Ended with the request' }[m.status] ?? m.status;
      kids.push(drawer(`mtgpast-${p.proposalId}-${m.number}`, { class: 'mtg-past' }, h('summary', {}, `${m.number}. ${word}: `, named(m.topic)), m.minutes ? minutes(m) : table(m)));
    }
    if (pm && live) {
      const rk = `mtgrules-${p.proposalId}`;
      const area = kept(rk, h('textarea', { placeholder: 'One rule a line, for example: Every chart shows its data date', 'aria-label': 'PM rules' }));
      if (!area.value) area.value = (p.reviewRules ?? []).join('\n');
      kids.push(drawer(`${rk}-d`, { class: 'small' }, h('summary', {}, `PM rules for new meetings (${(p.reviewRules ?? []).length})`), h('p', { class: 'muted' }, 'Every request on this site uses them. At most 12, one a line.'), area,
        h('button', { class: 'quiet', disabled: S.busy, onclick: () => act('setReviewRules', { proposalId: p.proposalId, rules: area.value }, 'Rules saved').then(forget(rk)) }, 'Save rules')));
    }
    return h('div', { class: 'card meeting', role: 'region', 'aria-label': 'Meetings' },
      h('div', { class: 'row', style: 'justify-content:space-between' }, h('h3', { style: 'margin:0' }, 'Meetings'), h('span', { class: 'small muted' }, 'Talk only: nothing is approved here')),
      ...kids);
  }

  /** Status tab: leave, cover and where each role stands on this request; then one form to note leave. */
  function statusTab(p, m) {
    const rows = m.facts.map(({ r, leave, covered }) => {
      const ids = r.dept ? m.people[r.dept] ?? [] : [];
      const isPm = m.PM.includes(r.key);
      const standIns = r.dept ? (approverOf(r.dept)?.standIns || []) : [];
      const gone = leave?.beforeRelease && p.state !== 'COMMITTED';
      const coverCell = covered && m.cover.deputy ? [pill('Covering now', 'purple'), ' ', named(who(m.cover.deputy))]
        : isPm ? (m.cover.deputy ? ['Deputy: ', named(who(m.cover.deputy))] : h('span', { class: 'muted' }, 'No deputy set'))
          : gone ? h('span', { class: 'warn' }, 'No deputy: finish before the leave') : dash();
      return h('tr', {},
        h('th', { scope: 'row' }, r.label, ids.length ? h('div', { class: 'muted' }, ...ids.slice(0, 3).map((id) => named(who(id)))) : null),
        h('td', {}, leave ? [pill(leave.offToday ? 'Day Off' : 'Leave planned', 'amber'), h('div', { class: 'small' }, `${leave.from} to ${leave.to}`)] : dash()),
        h('td', {}, coverCell, standIns.length && !covered ? h('div', { class: 'muted' }, 'Stand-in: ', ...standIns.map((id) => named(who(id)))) : null),
        h('td', {}, m.factOf(r)));
    });
    // Leave is noted, and the PM deputy set, on People & access (design 2026-12-04): one place for who is away.
    const leavable = m.roles.filter((r) => m.ownRow(r) || m.schedules);
    const toPeople = leavable.length || m.admin ? h('p', { class: 'small muted' }, leavable.length ? 'Leave is noted under ' : 'The PM deputy is set under ',
      h('button', { class: 'linkbtn nocount', onclick: () => { S.tab = 'access'; refresh(true); } }, 'People & access'), '.') : null;
    const flags = [m.away ? pill(`${m.away} away before release`, 'amber') : null, m.cover.active.length ? pill('PM covered', 'purple') : null].filter(Boolean);
    return h('div', { class: 'card team' }, h('h3', {}, 'Who is here'),
      flags.length ? h('div', { class: 'row' }, ...flags) : null,
      rosterTable('Status: leave and cover', ['Role', 'Leave', 'Cover', 'This request'], rows),
      h('p', { class: 'small muted' }, 'Only the PM has a deputy; it takes over by itself during the PM’s announced leave.'),
      toPeople);
  }

  /** Progress tab, first card: what is stuck and how to fix it (fixPlan). It sends nothing and signs nothing. */
  function fixCard(p, m, stuck) {
    if (!['COLLECTING', 'PENDING_SIGNOFF', 'SCOPE_PENDING', 'ESCALATED'].includes(p.state)) return null;
    const card = (...kids) => h('div', { class: 'card team fixes' }, h('h3', {}, 'What is stuck and how to fix it'), ...kids);
    if (!stuck) return card(h('p', { class: 'small muted' }, 'Looking up who owes what.'));
    if (stuck.error) return card(h('p', { class: 'small' }, 'Couldn’t load who owes. Try again later.'));
    const rows = fixPlan({
      blockers: stuck.blockers ?? [], hold: stuck.hold ?? null, rework: p.signoffChain?.rework ?? null, pace: p.milestonePace ?? null,
      away: m.facts.filter((f) => f.r.dept && f.leave?.offToday && !f.covered && !(m.PM.includes(f.r.key) && m.cover.deputy)).map((f) => f.r.dept),
      buffers: m.facts.filter((f) => f.e?.hasBuffer).map((f) => f.r.key),
      outcomeReason: p.outcome?.reason ?? '', nowMs: now(), nameOf: (d) => m.roles.find((r) => r.key === d)?.label ?? deptName(d),
    });
    if (!rows.length) return card(h('p', { class: 'small' }, 'Nothing is stuck.'));
    const TONE = { fix: ['Fix now', 'red'], soon: ['Act soon', 'amber'], ok: ['In time', 'gray'] };
    const line = (k, ...v) => [h('dt', {}, k), h('dd', {}, ...v)];
    const people = new Map((stuck.blockers ?? []).flatMap((b) => b.people ?? []).map((x) => [x.accountId, x]));
    const label = (a) => `${people.get(a)?.name || who(a)}${people.get(a)?.you ? ' (you)' : ''}`;
    return card(...rows.map((r) => h('section', { class: `fix ${r.level}`, 'aria-label': r.problem },
      h('div', { class: 'fixhead' }, pill(...TONE[r.level]), h('strong', {}, r.problem), r.waited ? h('span', { class: 'small muted' }, `waiting ${r.waited}`) : null),
      h('dl', { class: 'small' },
        ...line('Why', r.cause.quote ? ['Reason given: ', h('q', { 'data-wc': 'skip' }, r.cause.quote)] : [r.cause.text, r.cause.at ? [' It was ', tm(r.cause.at), '.'] : null]),
        ...line('How to fix', r.steps.length > 1 ? h('ol', {}, ...r.steps.map((x) => h('li', {}, x))) : r.steps[0]),
        ...line('Who', r.owner === null ? 'An administrator' : r.owner.length ? named(r.owner.map(label).join(', ')) : 'The people in this role'),
        ...(r.by ? line('By', tm(r.by)) : []),
        ...line('Clears when', `${r.done[0].toUpperCase()}${r.done.slice(1)}.`)))));
  }

  /** Progress tab: the number each role entered, as entered; then one form to enter it. */
  function progressTab(p, m) {
    const rows = m.facts.map(({ r, e }) => {
      return h('tr', {},
        h('th', { scope: 'row' }, roleTag(p, r.dept ?? r.key, r.label)),
        h('td', {}, e ? [h('progress', { max: 100, value: String(e.progress), 'aria-label': `${r.label}: ${e.progress} percent` }), ' ', `${e.progress}%`] : dash()),
        h('td', {}, e?.hasBuffer ? pill('Spare time kept', 'blue') : dash()),
        h('td', { class: 'muted' }, e?.updatedBy ? who(e.updatedBy) : '', e?.updatedAt ? [' · ', tm(e.updatedAt)] : null));
    });
    const writable = m.roles.filter(m.ownRow);
    let form = null;
    if (writable.length) {
      const pickKey = `row-${p.proposalId}`, pctKey = `pct-${p.proposalId}`, bufKey = `buf-${p.proposalId}`;
      const row = kept(pickKey, h('select', { 'aria-label': 'Progress for' }, ...writable.map((r) => h('option', { value: r.key }, r.label))));
      const pct = kept(pctKey, h('input', { type: 'number', min: 0, max: 100, class: 'roster-pct', placeholder: '0–100', 'aria-label': 'Progress in percent' }));
      const buffer = keptTick(bufKey, h('input', { type: 'checkbox', checked: false }));
      const save = () => (String(pct.value).trim() === '' ? toast('Enter a number from 0 to 100', true)
        : act('setRoleProgress', { proposalId: p.proposalId, role: row.value || writable[0].key, progress: Number(pct.value), hasBuffer: Boolean(buffer.checked) }, 'Progress saved').then((res) => { if (res) { forget(pctKey)(res); if (S.ticked) delete S.ticked[bufKey]; } return res; }));
      form = h('div', { class: 'row roster-entry' }, row, pct, h('label', { class: 'tickline' }, buffer, ' Spare time kept'), h('button', { class: 'quiet', disabled: S.busy, onclick: save }, 'Save progress'));
    }
    return h('div', { class: 'card team' }, h('h3', {}, 'How far along'),
      h('p', { class: 'small muted' }, `${m.count} of ${m.roles.length} entered`),
      rosterTable('Progress on this request', ['Role', 'Progress', 'Spare time', 'Entered'], rows),
      (() => { const mp = milestonePill(p.milestonePace); return h('p', { class: 'small muted' }, mp ? ['Against the PM’s step target dates: ', pill(mp[0], mp[1]), p.milestonePace.missed ? ` ${deptName(p.milestonePace.currentDept)} missed its date, ${String(p.milestonePace.dueAt).slice(0, 10)}${p.milestonePace.movedTo ? `; it was then moved to ${String(p.milestonePace.movedTo).slice(0, 10)}` : ''}. ` : ' '] : 'No step target dates set, so no ahead or behind is shown. ', 'Progress is what each person entered; Concordia does not turn it into a verdict. Nothing here signs anything.'); })(),
      form);
  }

  const BSTAT = { done: ['done', 'green'], partial: ['in progress', 'amber'], todo: ['to do', 'gray'], 'n/a': ['not needed', 'gray'], failed: ['not intact', 'red'] };
  const RCOL = { green: 'var(--green)', amber: 'var(--amber)', red: 'var(--red)', gray: 'var(--gray)' };
  const clip = (s, n) => (String(s).length > n ? `${String(s).slice(0, n - 1)}…` : String(s));
  /** Draws relationLayout(): goal(s) on top, this launch in the middle, the teams below (hand-drawn SVG, no library). */
  function relationMap(p, layout) {
    const NW = 116, NH = 46, GAP = 12, LW = 260;
    const n = Math.max(1, layout.teams.length);
    const W = Math.max(LW + 40, n * NW + (n - 1) * GAP + 24);
    const goalsH = layout.goals.length ? 56 : 0;
    const yLaunch = 10 + goalsH + (goalsH ? 24 : 0), yTeams = yLaunch + NH + 40, H = yTeams + NH + 12;
    const cx = W / 2;
    const summary = `Relationship map: ${layout.goals.length ? `supports ${layout.goals.map((g) => g.name).join(' and ')}; ` : 'no company goal linked; '}${layout.teams.filter((t) => t.kind === 'team').map((t) => `${t.name} ${t.label}`).join(', ')}${layout.teams.some((t) => t.kind === 'mentioned') ? `; mentioned in comments but not added: ${layout.teams.filter((t) => t.kind === 'mentioned').map((t) => t.name).join(', ')}` : ''}.`;
    const svg = svgEl('svg', { viewBox: `0 0 ${W} ${H}`, width: W, height: H, role: 'img', 'aria-label': summary, style: 'max-width:100%;height:auto' });
    const box = (x, y, w, color, dashed, lines, tip) => {
      const g = svgEl('g', {});
      g.append(svgEl('rect', { x, y, width: w, height: NH, rx: 8, fill: RCOL[color] || 'var(--panel)', 'fill-opacity': color ? 0.16 : 1, stroke: RCOL[color] || 'var(--rule)', 'stroke-width': 1.4, 'stroke-dasharray': dashed ? '4 3' : '' }));
      g.append(svgEl('text', { x: x + w / 2, y: y + 19, 'text-anchor': 'middle', style: 'font-weight:600;fill:var(--ink)' }, lines[0]));
      if (lines[1]) g.append(svgEl('text', { x: x + w / 2, y: y + 35, 'text-anchor': 'middle', style: 'font-size:11px;fill:var(--muted)' }, lines[1]));
      if (tip) g.append(svgEl('title', {}, tip));
      return g;
    };
    const edge = (x1, y1, x2, y2, dashed) => svgEl('line', { x1, y1, x2, y2, stroke: 'var(--rule)', 'stroke-width': 1.2, 'stroke-dasharray': dashed ? '4 3' : '' });
    // Company goal(s) from Teamwork Graph, side by side above the launch.
    const gw = layout.goals.length > 1 ? Math.min(220, (W - 36) / 2) : Math.min(300, W - 24);
    layout.goals.forEach((g, i) => {
      const x = layout.goals.length > 1 ? cx + (i ? 6 : -6 - gw) : cx - gw / 2;
      const stateColor = g.state === 'at risk' ? 'amber' : g.state === 'off track' ? 'red' : g.state === 'on track' || g.state === 'done' ? 'green' : null;
      svg.append(edge(x + gw / 2, 10 + NH, cx, yLaunch, false));
      svg.append(box(x, 10, gw, stateColor, false, [clip(`Goal: ${g.name}`, Math.floor(gw / 7.5)), [g.state && `goal ${g.state}`, g.due && `target ${g.due}`, g.viaParent && 'via parent work item'].filter(Boolean).join(' · ')], `Company goal: ${g.name}`));
    });
    // The teams below, each linked to the launch.
    const x0 = (W - (n * NW + (n - 1) * GAP)) / 2;
    layout.teams.forEach((t, i) => {
      const x = x0 + i * (NW + GAP);
      svg.append(edge(cx, yLaunch + NH, x + NW / 2, yTeams, t.kind === 'mentioned'));
      svg.append(box(x, yTeams, NW, t.color, t.kind === 'mentioned', [clip(t.name, 15), t.label], t.kind === 'mentioned' ? `${t.name}: mentioned in a recent comment on this work item, not part of this decision` : `${t.name}: ${t.label}`));
    });
    svg.append(box(cx - LW / 2, yLaunch, LW, null, false, [clip(p.title || 'This launch', 34), p.issueKey || ''], null));
    const legend = h('div', { class: 'legend small muted' },
      h('span', {}, h('i', { class: 'dot', style: 'background:var(--green)' }), 'Agreed or in'),
      h('span', {}, h('i', { class: 'dot', style: 'background:var(--amber)' }), 'Owed'),
      h('span', {}, h('i', { class: 'dot', style: 'background:var(--red)' }), 'Said no'),
      layout.closed ? h('span', {}, h('i', { class: 'dot', style: 'background:var(--gray)' }), 'Closed') : null,
      layout.teams.some((t) => t.kind === 'mentioned') ? h('span', {}, h('i', { class: 'dot', style: 'background:var(--gray)' }), 'Dashed: mentioned in a comment, not added') : null,
      h('span', {}, 'Goal and comments linked to this work item'));
    const waiting = layout.closed ? h('div', { class: 'small', style: 'margin-top:4px' }, h('strong', {}, 'Closed: '), 'this request was withdrawn or rejected, so nobody is waiting.')
      : layout.allAgreed ? h('div', { class: 'small', style: 'margin-top:4px' }, h('strong', {}, 'Every team has agreed.'))
      : layout.waitingFor.length ? h('div', { class: 'small', style: 'margin-top:4px' }, h('strong', {}, 'Waiting for: '), layout.waitingFor.join(', ')) : null;
    const noGoal = layout.goals.length ? null : h('div', { class: 'small muted' }, 'Company goal: none linked');
    return h('div', { class: 'relmap', style: 'overflow-x:auto' }, svg, waiting, noGoal, legend);
  }
  function mapCard(p) {
    const body = h('div', { class: 'small' }, h('span', { class: 'muted' }, 'Loading…'));
    const fill = (r) => {
      const m = r.proposals?.[0];
      if (!m) { body.textContent = 'Nothing to show yet.'; return; }
      const cell = (st) => { const [t, c] = BSTAT[st] || [st, 'gray']; return pill(t, c); };
      const ctx = S.issueCtx && (!m.issueKey || S.issueCtx.issueKey === m.issueKey) ? S.issueCtx : null;
      const hints = (ctx?.suggestedDepts ?? []).filter((x) => (x.because ?? []).some((w) => String(w).startsWith('a comment'))).map((x) => ({ dept: x.dept, name: deptName(x.dept) }));
      body.replaceChildren(
        relationMap(m, relationLayout({ goals: ctx?.goals ?? [], team: m.team, hints, state: m.state })),
        h('div', { style: 'margin-top:8px' }, pill(`${m.completion.done} of ${m.completion.total} parts done · ${m.completion.percent}%`, m.completion.percent === 100 ? 'green' : 'blue')),
        h('div', { class: 'scroll' }, h('table', { style: 'margin-top:6px' }, h('caption', { class: 'sr-only' }, 'Parts of this decision'),
          h('thead', {}, h('tr', {}, h('th', { scope: 'col' }, 'Part'), h('th', { scope: 'col' }, 'Status'), h('th', { scope: 'col' }, 'Done'))),
          h('tbody', {}, m.blocks.map((b) => h('tr', {}, h('td', {}, plainText(b.label)), h('td', {}, cell(b.status)), h('td', { class: 'muted' }, b.status === 'n/a' ? '—' : `${b.done}/${b.total}`)))))));
    };
    S.openMaps = S.openMaps || new Set();
    const d = h('details', { class: 'card', open: S.openMaps.has(p.proposalId) }, h('summary', {}, 'Relationship map'), body);
    let loaded = false;
    const load = async () => {
      if (loaded) return;
      loaded = true;
      const r = await call('getProgress', { proposalId: p.proposalId });
      if (r?.ok === false) { loaded = false; body.textContent = say(r.error); return; }
      fill(r);
    };
    d.addEventListener('toggle', () => { if (d.open) { S.openMaps.add(p.proposalId); load(); } else S.openMaps.delete(p.proposalId); });
    if (S.openMaps.has(p.proposalId)) load();
    return d;
  }

  // -------- Timeline: a swimlane of what happened in order (hand-drawn SVG, no library).
  // Columns are moments in sequence, not a true time scale, so actions seconds apart stay readable.
  const KCOL = { submit_constraints: 'var(--blue)', sign_off: 'var(--green)', clarify: 'var(--amber)', scope_ack: 'var(--purple)' };
  const KSHORT = { submit_constraints: 'Requirements', sign_off: 'Approval', clarify: 'Question', scope_ack: 'Team change' };
  function sysLabel(ev) {
    if (ev.tool === 'create_proposal' && String(ev.result).startsWith('ok')) return 'Opened';
    // Where the change ends up: "PENDING_SIGNOFF→COMMITTED" is the decision, not a second plan.
    if (ev.tool === 'transition') return { PENDING_SIGNOFF: 'Plan ready', COMMITTED: 'Decided', ESCALATED: 'Needs a person', REJECTED: 'Rejected' }[String(ev.result).match(/^[A-Z_]+(?:→[A-Z_]+)*→([A-Z_]+)/)?.[1]] ?? null;
    return { approval_sent: 'Sent to approver', scope_apply: 'Team changed', scope_propose: 'Team change proposed', scope_rejected: 'Team change refused', scope_expired: 'Team change expired' }[ev.tool] || null;
  }
  const REQ_STATE = { OPEN: 'Waiting', DONE: 'Done', CANCELLED: 'Cancelled', EXPIRED: 'Expired' };
  function timeline(p) {
    const reqs = p.requests;
    const sys = p.timeline.map((e) => ({ ...e, label: sysLabel(e) })).filter((e) => e.label);
    if (!reqs.length && !sys.length) return h('p', { class: 'muted' }, 'Nothing has happened yet.');
    const lanes = [...new Set([...p.requiredDepts, ...reqs.flatMap((r) => [r.to, r.from]).filter(Boolean)])];
    const laneY = (d) => 1 + lanes.indexOf(d); // row 0 is the system lane
    const stamps = new Set([time(p.createdAt)]);
    for (const r of reqs) { stamps.add(time(r.createdAt)); if (r.resolvedAt) stamps.add(time(r.resolvedAt)); }
    for (const e of sys) stamps.add(time(e.at));
    const cols = [];
    for (const t of [...stamps].filter(Boolean).sort((a, b) => a - b)) { const last = cols.at(-1); if (last && t - last.max < 2000) last.max = t; else cols.push({ min: t, max: t }); }
    const colOf = (iso) => Math.max(0, cols.findIndex((c) => time(iso) >= c.min && time(iso) <= c.max));
    const n = cols.length + 1, NOW = n - 1;
    // The columns share the room there is, so a narrow panel does not scroll sideways for a short history.
    const L = S.w < 560 ? 88 : 112, colW = Math.max(66, Math.min(120, Math.floor(Math.min(620, S.w - 72 - L) / n))), T = 30, LH = 38;
    const W = L + n * colW + 12, H = T + (lanes.length + 1) * LH + 30;
    const cx = (i) => L + i * colW + colW / 2, cy = (row) => T + row * LH + LH / 2;
    const lay = layoutBoard(W, H);
    lay.claim({ x0: 0, y0: 0, x1: L - 6, y1: H });
    const omitted = [];
    const span = (cols.at(-1)?.max ?? 0) - (cols[0]?.min ?? 0);
    const clock = (t) => new Date(t).toLocaleTimeString(UI_LOCALE, span < 600000 ? { hour: '2-digit', minute: '2-digit', second: '2-digit' } : { hour: '2-digit', minute: '2-digit' });
    const svg = svgEl('svg', { viewBox: `0 0 ${W} ${H}`, width: W, height: H, role: 'img', 'aria-label': `Timeline of what happened: ${sys.length} decision step${sys.length === 1 ? '' : 's'} and ${reqs.length} request${reqs.length === 1 ? '' : 's'} across ${lanes.length} ${unit()}${lanes.length === 1 ? '' : 's'}${sys.length ? `; latest: ${sys.at(-1).label}` : ''}.` });
    const defs = svgEl('defs', {});
    for (const [k, c] of Object.entries(KCOL)) defs.append(svgEl('marker', { id: `ar-${k}`, markerWidth: 7, markerHeight: 6, refX: 6, refY: 3, orient: 'auto' }, svgEl('polygon', { points: '0 0, 7 3, 0 6', fill: c })));
    svg.append(defs);
    const rows = ['System', ...lanes.map(deptName)];
    rows.forEach((label, i) => {
      svg.append(svgEl('rect', { x: 0, y: T + i * LH, width: W, height: LH, fill: i % 2 ? 'transparent' : 'var(--panel)', 'fill-opacity': 0.6 }), svgEl('text', { x: 6, y: T + i * LH + LH / 2 + 3, style: 'font-weight:600' }, fitText(label, L - 12, 11, true)));
    });
    cols.forEach((c, i) => {
      svg.append(svgEl('line', { x1: cx(i), x2: cx(i), y1: T - 4, y2: H - 22, stroke: 'var(--rule)', 'stroke-dasharray': '2 3' }));
      const cl = lay.place(clock(c.min), 11, false, [{ x: cx(i), y: H - 8, anchor: 'middle' }]);
      if (cl) svg.append(svgEl('text', { x: cl.x, y: cl.y, 'text-anchor': cl.anchor }, clock(c.min)));
    });
    svg.append(svgEl('line', { x1: cx(NOW), x2: cx(NOW), y1: T - 4, y2: H - 22, stroke: 'var(--red)', 'stroke-dasharray': '4 3' }));
    const nowLbl = lay.place('now', 11, true, [{ x: cx(NOW), y: H - 8, anchor: 'middle' }]);
    if (nowLbl) svg.append(svgEl('text', { x: nowLbl.x, y: nowLbl.y, 'text-anchor': nowLbl.anchor, style: 'fill:var(--red);font-weight:600' }, 'now'));
    const nowMs = now();
    // arrows between departments first (questions, scope changes), so bars sit on top
    for (const r of reqs) {
      if (!r.from || !laneY(r.from) || !laneY(r.to) || (r.kind !== 'clarify' && r.kind !== 'scope_ack')) continue;
      const x = cx(colOf(r.createdAt)), y1 = cy(laneY(r.from)), y2 = cy(laneY(r.to));
      svg.append(svgEl('line', { x1: x, x2: x, y1, y2: y2 + (y2 > y1 ? -8 : 8), stroke: KCOL[r.kind], 'stroke-width': 1.5, 'marker-end': `url(#ar-${r.kind})` }));
    }
    // System milestones first (above the diamond so they never collide with row 1's "waiting" label below).
    const sysLabels = [];
    for (const ev of sys) {
      const col = colOf(ev.at), x = cx(col), y = cy(0);
      const d = svgEl('polygon', { points: `${x},${y - 7} ${x + 7},${y} ${x},${y + 7} ${x - 7},${y}`, fill: ev.label === 'Decided' ? 'var(--green)' : ev.label === 'Needs a person' || ev.label === 'Rejected' ? 'var(--red)' : 'var(--ink)' });
      d.append(svgEl('title', {}, `${ev.label} · ${fmt(ev.at)}`));
      svg.append(d);
      lay.claim({ x0: x - 7, x1: x + 7, y0: y - 7, y1: y + 7 });
      const pl = lay.place(ev.label, 11, false, [
        { x, y: y - 11, anchor: 'middle' },
        { x, y: y + 19, anchor: 'middle' },
        { x: x + 10, y: y + 3, anchor: 'start' },
      ]);
      if (pl) sysLabels.push(svgEl('text', { x: pl.x, y: pl.y, 'text-anchor': pl.anchor, style: 'font-size:11px' }, ev.label));
      else omitted.push(`${ev.label} (${fmt(ev.at)})`);
    }
    const barLabels = [];
    for (const r of reqs) {
      const row = laneY(r.to); if (!row) continue;
      const a = cx(colOf(r.createdAt)), open = r.status === 'OPEN', e = open ? cx(NOW) : cx(colOf(r.resolvedAt)), y = cy(row);
      const due = time(r.dueAt), overdue = open && due && due < nowMs, ok = r.status === 'DONE';
      const col = KCOL[r.kind] || 'var(--gray)';
      const bar = svgEl('rect', { x: a, y: y - 7, width: Math.max(e - a, 0) + 1, height: 14, rx: 7, fill: ok || open ? col : 'var(--gray)', 'fill-opacity': open ? 0.14 : ok ? 0.8 : 0.3, stroke: overdue ? 'var(--red)' : open ? col : 'none', 'stroke-width': overdue ? 2 : 1.2, 'stroke-dasharray': open ? '4 3' : '', ...(open ? { 'data-open': 'yes' } : {}) });
      bar.append(svgEl('title', {}, `${kindLabel(r)} · ${REQ_STATE[r.status] ?? r.status}${r.kind === 'clarify' || r.kind === 'scope_ack' ? `\n${r.body}` : ''}${r.answer ? `\nAnswer: ${r.answer}` : ''}\nOpened ${fmt(r.createdAt)}${r.resolvedAt ? `\nClosed ${fmt(r.resolvedAt)}` : ''}${r.dueAt ? `\nDue ${fmt(r.dueAt)}` : ''}`));
      svg.append(bar, svgEl('circle', { cx: a, cy: y, r: 4, fill: 'var(--bg)', stroke: col, 'stroke-width': 1.5 }));
      if (ok) svg.append(svgEl('circle', { cx: e, cy: y, r: 6, fill: col }), svgEl('text', { x: e, y: y + 3, 'text-anchor': 'middle', style: 'fill:var(--on-accent);font-weight:700' }, '✓'));
      else if (!open) svg.append(svgEl('text', { x: e, y: y + 3, 'text-anchor': 'middle', style: 'font-weight:700' }, '×'));
      else {
        const stTxt = overdue ? 'overdue' : 'waiting';
        const pl = lay.place(stTxt, 11, false, [{ x: Math.min(e - 4, a + 10), y: y - 10, anchor: 'start' }]);
        if (pl) barLabels.push(svgEl('text', { x: pl.x, y: pl.y, 'text-anchor': pl.anchor, style: `fill:${overdue ? 'var(--red)' : 'var(--muted)'}` }, stTxt));
        else omitted.push(`${deptName(r.to)}: ${KSHORT[r.kind] || r.kind} (${stTxt})`);
      }
      if (e - a > 52 || open) {
        const kTxt = KSHORT[r.kind] || r.kind;
        const pl = lay.place(kTxt, 11, false, [{ x: a + 9, y: y + 3, anchor: 'start' }]);
        if (pl) barLabels.push(svgEl('text', { x: pl.x, y: pl.y, 'text-anchor': pl.anchor, style: 'font-size:11px;fill:var(--ink)' }, kTxt));
      }
    }
    svg.append(...sysLabels, ...barLabels);
    const extraNotes = omitted.length ? h('ul', { class: 'small muted tlist' }, ...omitted.map((t) => h('li', {}, t))) : null;
    return h('div', {}, h('div', { class: 'scroll' }, svg), extraNotes, timelineKey('Not to scale'));
  }

  /** The timeline's legend: the shapes themselves, each with a word. */
  function timelineKey(...notes) {
    const shape = (word, kid) => h('span', {}, svgEl('svg', { class: 'keyshape', viewBox: '0 0 22 14', width: 22, height: 14, 'aria-hidden': 'true' }, kid), ' ', word);
    const bar = (attrs) => svgEl('rect', { x: 1, y: 2, width: 20, height: 10, rx: 5, ...attrs });
    return h('div', { class: 'legend small muted' },
      ...Object.entries(KSHORT).map(([k, t]) => h('span', {}, h('i', { class: 'dot', style: `background:${KCOL[k]}` }), t)),
      shape('done', bar({ fill: 'var(--muted)' })),
      shape('open', bar({ fill: 'none', stroke: 'var(--muted)', 'stroke-dasharray': '3 3' })),
      shape('overdue', bar({ fill: 'none', stroke: 'var(--red)', 'stroke-width': 2 })),
      shape('milestone', svgEl('polygon', { points: '11,1 17,7 11,13 5,7', fill: 'var(--ink)' })),
      ...notes.map((t) => h('span', {}, t)));
  }
  /** The same facts as lines of text, for a keyboard and a screen reader (the pictures keep them in tooltips).
   * Events sharing the same display timestamp are grouped under one expandable label without altering stored timestamps. */
  function timelineList(p) {
    if (!p.requests.length && !p.timeline.length) return null;
    const rows = [
      ...p.requests.map((r) => ({
        at: r.createdAt,
        stamp: fmt(r.createdAt),
        node: () => h('li', {}, `${deptName(r.to)} · ${kindLabel(r)} · ${REQ_STATE[r.status] ?? r.status}`,
          r.resolvedAt ? [' · closed ', tm(r.resolvedAt)] : r.dueAt ? [' · due ', tm(r.dueAt)] : null),
        single: () => h('li', {}, `${deptName(r.to)} · ${kindLabel(r)} · ${REQ_STATE[r.status] ?? r.status} · opened `, tm(r.createdAt),
          r.resolvedAt ? [' · closed ', tm(r.resolvedAt)] : r.dueAt ? [' · due ', tm(r.dueAt)] : null),
      })),
      ...p.timeline.map((e) => ({ at: e.at, label: sysLabel(e) })).filter((e) => e.label).map((e) => ({
        at: e.at,
        stamp: fmt(e.at),
        node: () => h('li', {}, e.label),
        single: () => h('li', {}, `${e.label} · `, tm(e.at)),
      })),
    ];
    const groups = [];
    for (const row of rows) {
      const last = groups.at(-1);
      if (last && last.stamp === row.stamp) last.items.push(row);
      else groups.push({ stamp: row.stamp, at: row.at, items: [row] });
    }
    return drawer(`tlist-${p.proposalId}`, {}, h('summary', { class: 'small' }, 'As a list'),
      h('ul', { class: 'small tlist' },
        ...groups.map((g, idx) => (g.items.length > 1
          ? h('li', { class: 'tgroup' },
            drawer(`tgrp-${p.proposalId}-${idx}`, {},
              h('summary', { class: 'small' }, `${g.items.length} events · `, tm(g.at)),
              h('ul', { class: 'small tlist' }, ...g.items.map((it) => it.node()))))
          : g.items[0].single()))));
  }

  // -------- Gantt: bars to time scale, duration labels, and a pin for everyone who is here
  const fmtDur = (ms) => { const m = Math.round(ms / 60000), s = Math.round(ms / 1000); if (ms < 90000) return `${s}s`; if (m < 60) return `${m}m`; const h = Math.floor(m / 60); if (h < 24) return `${h}h${m % 60 ? ` ${m % 60}m` : ''}`; const d = Math.floor(h / 24); return `${d}d${h % 24 ? ` ${h % 24}h` : ''}`; };
  const DEPT_COLOR = ['#0c66e4', '#1f845a', '#b65c02', '#6e5dc6', '#c9372c', '#0b7285', '#8f4fb8', '#5e6c84'];
  const deptColor = (d) => DEPT_COLOR[Math.max(0, S.board.config.departments.findIndex((x) => x.key === d)) % DEPT_COLOR.length];
  function niceStep(span) {
    const steps = [60e3, 5 * 60e3, 15 * 60e3, 30 * 60e3, 3600e3, 2 * 3600e3, 3 * 3600e3, 6 * 3600e3, 12 * 3600e3, 86400e3, 2 * 86400e3, 7 * 86400e3];
    return steps.find((st) => span / st <= 10) ?? steps.at(-1);
  }
  // ---- label layout: nothing may sit on top of anything else. Every label tries a few places in order of
  // preference and is dropped (it stays in the tooltip) when none is free. Widths are estimated, with a margin.
  // CJK characters (and full-width forms) are about a full em wide; Latin letters about 0.6 em. Times and dates follow the viewer's locale, so both occur.
  const tw = (t, fs = 11, bold = false) => Math.ceil([...String(t)].reduce((w, ch) => w + (/[\u2e80-\u9fff\uff00-\uffef✓○◆]/.test(ch) ? fs * 1.05 : fs * (bold ? 0.62 : 0.58)), 0)) + 2;
  const hit = (a, b, pad = 2) => a.x0 < b.x1 + pad && a.x1 + pad > b.x0 && a.y0 < b.y1 + pad && a.y1 + pad > b.y0;
  const segHits = (sg, b) => Math.min(sg.a[0], sg.b[0]) < b.x1 && Math.max(sg.a[0], sg.b[0]) > b.x0 && Math.min(sg.a[1], sg.b[1]) < b.y1 && Math.max(sg.a[1], sg.b[1]) > b.y0;
  const fitText = (t, maxW, fs = 11, bold = false) => { let out = String(t); while (out.length > 2 && tw(out, fs, bold) > maxW) out = `${out.slice(0, -2)}…`; return out; };
  function layoutBoard(W, H) {
    const occ = [];
    const api = {
      claim: (b) => { occ.push(b); return b; },
      free: (b, ignore) => b.x0 >= 0 && b.x1 <= W && b.y0 >= 0 && b.y1 <= H && !occ.some((o) => o !== ignore && hit(o, b)),
      // candidates: [{ x, y, anchor }]; returns the first free one (and claims it) or null
      place(text, fs, bold, candidates, ignore) {
        const w = tw(text, fs, bold);
        for (const c of candidates) {
          const x0 = c.anchor === 'end' ? c.x - w : c.anchor === 'middle' ? c.x - w / 2 : c.x;
          const bx = { x0, x1: x0 + w, y0: c.y - fs * 0.85, y1: c.y + fs * 0.25 };
          if (api.free(bx, ignore)) { occ.push(bx); return c; }
        }
        return null;
      },
    };
    return api;
  }

  function gantt(p, blk) {
    const nowMs = now(), reqs = S.openOnly ? p.requests.filter((r) => r.status === 'OPEN') : p.requests;
    const sys = p.timeline.map((e) => ({ ...e, label: sysLabel(e) })).filter((e) => e.label);
    const lanes = [...new Set([...p.requiredDepts, ...reqs.map((r) => r.to)])];
    const items = reqs.map((r) => ({ r, lane: r.to, s: time(r.createdAt), e: r.resolvedAt ? time(r.resolvedAt) : nowMs, due: time(r.dueAt), open: r.status === 'OPEN' }));
    const t0raw = Math.min(time(p.createdAt), ...items.map((i) => i.s));
    const lastReal = Math.max(nowMs, ...items.map((i) => i.e));
    const span0 = Math.max(lastReal - t0raw, 10 * 60e3);
    const t0 = t0raw - span0 * 0.03, t1 = lastReal + Math.max(span0 * 0.3, 15 * 60e3);
    const narrow = S.w < 560, R = 24, TOP = 64, L = narrow ? 88 : 124;
    const avail = S.w - 72; // one column: the panel less its side gutters and the card's own padding
    const CW = Math.round(Math.max(300, Math.min(900, avail - L - R)) * S.zoom);
    const x = (t) => L + ((Math.min(Math.max(t, t0), t1) - t0) / (t1 - t0)) * CW;
    // pack overlapping bars of one department into sub-rows (a bar's faint "until due" part counts)
    const sub = new Map();
    for (const lane of lanes) {
      const rowsEnd = [];
      for (const it of items.filter((i) => i.lane === lane).sort((a, b) => a.s - b.s)) {
        const end = x(Math.max(it.e, it.open && it.due ? Math.min(it.due, t1) : it.e)) + 16;
        let k = rowsEnd.findIndex((e) => e <= x(it.s));
        if (k < 0) { k = rowsEnd.length; rowsEnd.push(0); }
        rowsEnd[k] = end; it.k = k;
      }
      sub.set(lane, Math.max(1, rowsEnd.length));
    }
    const laneH = (lane) => (sub.get(lane) ?? 1) * 24 + 12;
    let y = TOP; const laneTop = new Map();
    const MS_H = 50; const msTop = y; y += MS_H;
    for (const lane of lanes) { laneTop.set(lane, y); y += laneH(lane); }
    const H = y + 30, W = L + CW + R;
    const lay = layoutBoard(W, H);
    const svg = svgEl('svg', { viewBox: `0 0 ${W} ${H}`, width: W, height: H, role: 'img', 'aria-label': (() => { const open = items.filter((i) => i.open).length, late = items.filter((i) => i.open && i.due && i.due < nowMs).length; return `Gantt chart to time scale: ${items.length} request${items.length === 1 ? '' : 's'} across ${lanes.length} ${unit()}${lanes.length === 1 ? '' : 's'}, ${open} open${late ? `, ${late} overdue` : ''}.`; })() });
    const defs = svgEl('defs', {});
    for (const [k, c] of Object.entries(KCOL)) defs.append(svgEl('marker', { id: `gar-${k}`, markerWidth: 7, markerHeight: 6, refX: 6, refY: 3, orient: 'auto' }, svgEl('polygon', { points: '0 0, 7 3, 0 6', fill: c })));
    svg.append(defs);
    const labels = []; // text drawn last, on top of every line
    const segs = []; // every line drawn over the chart, so a label that cannot take a halo can avoid them
    const line = (a, b) => segs.push({ a, b });

    // bands + row names (truncated to the label column)
    svg.append(svgEl('text', { x: 6, y: msTop + 18, style: 'font-weight:600' }, 'Milestones'));
    lanes.forEach((lane, i) => {
      svg.append(svgEl('rect', { x: 0, y: laneTop.get(lane), width: W, height: laneH(lane), fill: i % 2 ? 'transparent' : 'var(--panel)', 'fill-opacity': 0.7 }),
        svgEl('text', { x: 6, y: laneTop.get(lane) + laneH(lane) / 2 + 3, style: 'font-weight:600' }, fitText(deptName(lane), L - 14, 10, true)));
    });
    // top rows are reserved for pins (y 4-24); date row (y 36) and time row (y 54) sit below them
    lay.claim({ x0: 0, y0: 0, x1: W, y1: 26 });
    lay.claim({ x0: 0, y0: TOP - 4, x1: L - 10, y1: H }); // the row-name column: no chart labels in here

    // time axis, thinned so labels never touch
    const step = niceStep(t1 - t0);
    const d0 = new Date(t0); if (step >= 86400e3) d0.setHours(0, 0, 0, 0); else if (step >= 3600e3) d0.setMinutes(0, 0, 0); else d0.setSeconds(0, 0);
    let t = d0.getTime(); while (t < t0) t += step; let lastDay = '';
    for (; t <= t1; t += step) {
      const dt = new Date(t), day = dt.toLocaleDateString(UI_LOCALE, { month: 'short', day: 'numeric' }), xx = x(t);
      const label = step >= 86400e3 ? day : dt.toLocaleTimeString(UI_LOCALE, { hour: '2-digit', minute: '2-digit' });
      svg.append(svgEl('line', { x1: xx, x2: xx, y1: TOP - 6, y2: H - 24, stroke: 'var(--rule)' }));
      const pl = lay.place(label, 11, false, [{ x: xx, y: TOP - 8, anchor: 'middle' }, { x: W - 4, y: TOP - 8, anchor: 'end' }]);
      if (pl) svg.append(svgEl('text', { x: pl.x, y: pl.y, 'text-anchor': pl.anchor, class: 'halo' }, label));
      if (step < 86400e3 && day !== lastDay) { const dl = lay.place(day, 11, true, [{ x: xx, y: TOP - 26, anchor: 'middle' }, { x: W - 4, y: TOP - 26, anchor: 'end' }]); if (dl) { svg.append(svgEl('text', { x: dl.x, y: dl.y, 'text-anchor': dl.anchor, class: 'halo', style: 'font-weight:600' }, day)); lastDay = day; } }
    }

    // arrows between departments (questions, scope changes)
    for (const it of items) {
      const r = it.r; if (!r.from || !laneTop.has(r.from) || !laneTop.has(it.lane) || (r.kind !== 'clarify' && r.kind !== 'scope_ack')) continue;
      const xx = x(it.s), ya = laneTop.get(r.from) + 14, yb = laneTop.get(it.lane) + 14 + it.k * 24;
      svg.append(svgEl('line', { x1: xx, x2: xx, y1: ya, y2: yb + (yb > ya ? -9 : 9), stroke: KCOL[r.kind], 'stroke-width': 1.4, 'marker-end': `url(#gar-${r.kind})` }));
      line([xx, ya], [xx, yb]);
    }
    // dependencies: constraints -> plan ready -> approvals (dotted)
    const planEv = [...sys].reverse().find((e) => e.label === 'Plan ready');
    if (planEv) {
      const px = x(time(planEv.at)), py = msTop + 14;
      for (const it of items) {
        const r = it.r; if (r.status !== 'DONE' && !it.open) continue;
        const by = laneTop.get(it.lane) + 6 + it.k * 24 + 8;
        if (r.kind === 'submit_constraints' && r.status === 'DONE' && time(r.resolvedAt) <= time(planEv.at) + 2000) { svg.append(svgEl('path', { d: `M${x(it.e)} ${by} H${px} V${py + 8}`, fill: 'none', stroke: 'var(--muted)', 'stroke-width': 1, 'stroke-dasharray': '1 3' })); line([x(it.e), by], [px, by]); line([px, by], [px, py + 8]); }
        if (r.kind === 'sign_off' && time(r.createdAt) >= time(planEv.at) - 2000) { svg.append(svgEl('path', { d: `M${px} ${py + 8} V${by} H${x(it.s)}`, fill: 'none', stroke: 'var(--muted)', 'stroke-width': 1, 'stroke-dasharray': '1 3' })); line([px, py + 8], [px, by]); line([px, by], [x(it.s), by]); }
      }
    }

    // bars (shapes first; their labels are placed afterwards, around the shapes)
    const bars = [];
    for (const it of items) {
      const r = it.r, col = KCOL[r.kind] || 'var(--gray)', by = laneTop.get(it.lane) + 6 + it.k * 24, xs = x(it.s), xe = Math.max(x(it.e), xs + 8);
      const ok = r.status === 'DONE', over = it.open && it.due && it.due < nowMs;
      const planned = it.open && it.due && it.due > it.e ? Math.max(x(Math.min(it.due, t1)), xe) : xe;
      const clamp = it.open && it.due && it.due > t1;
      const tip = `${kindLabel(r)} · ${REQ_STATE[r.status] ?? r.status}${r.kind === 'clarify' || r.kind === 'scope_ack' ? `\n${r.body}` : ''}${r.answer ? `\nAnswer: ${r.answer}` : ''}\nOpened ${fmt(r.createdAt)}${r.resolvedAt ? `\nClosed ${fmt(r.resolvedAt)} (took ${fmtDur(it.e - it.s)})` : ` (${fmtDur(nowMs - it.s)} ago)`}${r.dueAt ? `\nDue ${fmt(r.dueAt)}` : ''}`;
      const g = svgEl('g', {}); g.append(svgEl('title', {}, tip));
      const hot = blk?.req && blk.req.requestId === r.requestId;
      if (hot) g.append(svgEl('rect', { x: xs - 3, y: by - 3, width: Math.max(planned, xe) - xs + 6, height: 22, rx: 11, fill: 'none', stroke: over ? 'var(--red)' : 'var(--amber)', 'stroke-width': 2.5 }));
      // Only finished work is filled. Open work is an outline: faint to its due time, outlined for the time gone.
      if (it.open) g.append(svgEl('rect', { x: xs, y: by, width: Math.max(planned - xs, 6), height: 16, rx: 8, fill: col, 'fill-opacity': 0.06, stroke: over ? 'var(--red)' : col, 'stroke-width': over ? 1.8 : 1, 'stroke-dasharray': over ? '' : '3 3', 'data-open': 'yes' }));
      g.append(svgEl('rect', { x: xs, y: by, width: xe - xs, height: 16, rx: 8, fill: ok || it.open ? col : 'var(--gray)', 'fill-opacity': ok ? 0.85 : it.open ? 0.16 : 0.35, ...(it.open ? { stroke: over ? 'var(--red)' : col, 'stroke-width': 1.4, 'data-open': 'yes' } : {}) }));
      let right = Math.max(planned, xe);
      if (ok) { g.append(svgEl('circle', { cx: xe, cy: by + 8, r: 7, fill: col }), svgEl('text', { x: xe, y: by + 11, 'text-anchor': 'middle', style: 'fill:var(--on-accent);font-weight:700' }, '✓')); right = Math.max(right, xe + 8); }
      else if (!it.open) { g.append(svgEl('text', { x: xe + 3, y: by + 12, style: 'font-weight:700' }, '×')); right = xe + 12; }
      const hotPad = hot ? 4 : 0;
      const barBox = lay.claim({ x0: xs - hotPad, x1: right + hotPad, y0: by - hotPad, y1: by + 16 + hotPad });
      bars.push({ it, r, by, xs, xe, right, ok, over, planned, clamp, barBox });
      svg.append(g);
    }

    // milestones: diamonds first, then their names (below, shifted aside or onto a second line when crowded)
    const dia = [];
    for (const ev of sys) {
      const xx = x(time(ev.at)), yy = msTop + 14;
      const d = svgEl('polygon', { points: `${xx},${yy - 7} ${xx + 7},${yy} ${xx},${yy + 7} ${xx - 7},${yy}`, fill: ev.label === 'Decided' ? 'var(--green)' : ev.label === 'Needs a person' || ev.label === 'Rejected' ? 'var(--red)' : 'var(--ink)' });
      d.append(svgEl('title', {}, `${ev.label} · ${fmt(ev.at)}`));
      svg.append(d); lay.claim({ x0: xx - 7, x1: xx + 7, y0: yy - 7, y1: yy + 7 });
      dia.push({ ev, xx, yy });
    }

    // now line and one pin per person who is here (pins sit in the reserved top rows, side by side, never stacked)
    const nx = x(nowMs);
    svg.append(svgEl('line', { x1: nx, x2: nx, y1: TOP - 4, y2: H - 24, stroke: 'var(--red)', 'stroke-width': 1.2, 'stroke-dasharray': '4 3' }));
    line([nx, TOP - 4], [nx, H - 24]);
    const people = S.board.online || [];
    const shown = people.slice(0, 12), gap = Math.min(24, Math.max(22, (CW - 20) / Math.max(1, shown.length)));
    const block = gap * (shown.length - 1), startX = Math.min(Math.max(nx - block / 2, L + 10), L + CW - 10 - block);
    shown.forEach((o, i) => {
      const px = startX + i * gap, c = deptColor(o.depts[0]);
      const label = o.depts.map(deptName).join(' + ') + (o.you ? ' (you)' : '') + ' · here now';
      const pin = svgEl('g', {}); pin.append(svgEl('title', {}, label));
      pin.append(svgEl('line', { x1: px, x2: px, y1: 24, y2: H - 24, stroke: c, 'stroke-width': 1, 'stroke-opacity': 0.45 }), svgEl('circle', { cx: px, cy: 14, r: 10, fill: c, stroke: o.you ? 'var(--ink)' : 'var(--bg)', 'stroke-width': o.you ? 2.5 : 2 }), svgEl('text', { x: px, y: 18, 'text-anchor': 'middle', style: 'fill:#fff;font-size:11px;font-weight:700' }, (deptName(o.depts[0]) || '?').slice(0, 2).toUpperCase()));
      svg.append(pin);
      line([px, 24], [px, H - 24]);
    });
    if (people.length > 12) svg.append(svgEl('text', { x: W - 4, y: 17, 'text-anchor': 'end' }, `+${people.length - 12}`));
    const nl = lay.place('now', 10, true, [{ x: nx, y: H - 8, anchor: 'middle' }, { x: nx + 14, y: H - 8, anchor: 'start' }]);
    if (nl) labels.push(svgEl('text', { x: nl.x, y: nl.y, 'text-anchor': nl.anchor, class: 'halo', style: 'fill:var(--red);font-weight:600' }, 'now'));

    // ---- labels, most useful first: what is wrong or late, then the milestone names, then what each bar is
    const put = (text, fs, bold, cands, style, ignore) => {
      const c = lay.place(text, fs, bold, cands, ignore);
      if (c) labels.push(svgEl('text', { x: c.x, y: c.y, 'text-anchor': c.anchor, class: 'halo', style: `${style};font-size:${fs}px${bold ? ';font-weight:600' : ''}` }, text));
      return c;
    };
    for (const b of bars) {
      const { it, r, by, xs, right, ok, over, clamp } = b, ty = by + 11;
      let status = null, color = 'var(--muted)';
      if (over) { status = `overdue ${fmtDur(nowMs - it.due)}`; color = 'var(--red)'; }
      else if (ok && it.due && (r.kind === 'submit_constraints' || r.kind === 'sign_off')) { const d = it.due - it.e; status = `${d >= 0 ? 'early' : 'late'} ${fmtDur(Math.abs(d))}`; color = d >= 0 ? 'var(--green)' : 'var(--red)'; }
      else if (it.open && it.due) { status = clamp ? `due ${fmt(r.dueAt)} →` : `due in ${fmtDur(it.due - nowMs)}`; }
      if (status) put(status, 11, over, [{ x: right + 6, y: ty, anchor: 'start' }, { x: xs - 6, y: ty, anchor: 'end' }], `fill:${color}`, null);
      const name = `${KSHORT[r.kind] || r.kind} · ${fmtDur(it.e - it.s)}`;
      const wIn = tw(name, 11, true), boxIn = { x0: xs + 8, x1: xs + 8 + wIn, y0: ty - 8, y1: ty + 3 };
      const inside = b.xe - xs - 14 >= wIn && !segs.some((sg) => segHits(sg, boxIn)) ? lay.place(name, 11, true, [{ x: xs + 8, y: ty, anchor: 'start' }], b.barBox) : null;
      if (inside) labels.push(svgEl('text', { x: inside.x, y: inside.y, class: 'inside', style: `fill:${ok ? 'var(--on-accent)' : 'var(--ink)'};font-size:11px;font-weight:600` }, name));
      else put(name, 11, false, [{ x: right + 6, y: ty, anchor: 'start' }, { x: xs - 6, y: ty, anchor: 'end' }], 'fill:var(--ink)', null);
    }
    for (const d of dia) {
      const w = tw(d.ev.label, 11), yb = d.yy + 19;
      const cands = [0, -1, 1, -2, 2].map((k) => ({ x: d.xx + k * (w / 2 + 6), y: yb, anchor: 'middle' })).concat([{ x: d.xx, y: yb + 11, anchor: 'middle' }, { x: d.xx - w / 2 - 8, y: yb + 11, anchor: 'middle' }, { x: d.xx + w / 2 + 8, y: yb + 11, anchor: 'middle' }]);
      put(d.ev.label, 11, false, cands, 'fill:var(--ink)', null);
    }
    svg.append(...labels);
    return h('div', { class: 'scroll' }, svg);
  }

  // -------- live activity feed
  function feed(p) {
    if (!p.activity?.length) return null;
    const color = { opened: 'var(--gray)', submitted: 'var(--blue)', approved: 'var(--green)', question: 'var(--amber)', answer: 'var(--amber)', scope: 'var(--purple)', plan: 'var(--ink)', committed: 'var(--green)', escalated: 'var(--red)' };
    const item = (a) => h('li', { class: S.fresh.has(`${a.at}|${a.text}`) ? 'new' : '' },
      tm(a.at), h('span', { class: 'k', style: `background:${color[a.kind] || 'var(--gray)'}` }), h('span', {}, said(a.text)));
    return drawer(`activity-${p.proposalId}`, { class: 'card' }, h('summary', {}, `Activity (${p.activity.length})`), h('ul', { class: 'feed' }, ...p.activity.map(item)));
  }
  function timelineCard(p, blk) {
    const span = Math.max(0, ...p.requests.map((r) => (time(r.resolvedAt) ?? now()) - time(r.createdAt)));
    // A narrow panel starts with the sequence: the time scale needs sideways scrolling there.
    const view = S.view === 'auto' ? (S.w < 560 || span < 120000 ? 'sequence' : 'time') : S.view;
    const btn = (label, onclick, on, aria) => h('button', { class: on ? 'on' : '', 'aria-pressed': on === undefined ? null : on, 'aria-label': aria || null, onclick }, label);
    const zoomed = (f) => () => { S.zoom = Math.min(4, Math.max(0.5, S.zoom * f)); render(); };
    return drawer(`timeline-${p.proposalId}`, { class: 'card' },
      h('summary', {}, 'Timeline'),
      h('div', { class: 'strip' },
        btn('Time scale', () => { S.view = 'time'; render(); }, view === 'time'), btn('Sequence', () => { S.view = 'sequence'; render(); }, view === 'sequence'),
        view === 'time' ? [btn('−', zoomed(1 / 1.5), undefined, 'Zoom out'), btn('Fit', () => { S.zoom = 1; render(); }), btn('+', zoomed(1.5), undefined, 'Zoom in'), btn('Open only', () => { S.openOnly = !S.openOnly; render(); }, S.openOnly)] : null),
      view === 'time' ? [gantt(p, blk), timelineKey('thick outline: blocking now', 'circles: here now')] : timeline(p),
      timelineList(p));
  }

  // -------- requests addressed to me
  function inbox(p, mine) {
    const open = p.requests.filter((r) => r.status === 'OPEN' && mine.has(r.to) && (r.kind === 'clarify' || r.kind === 'scope_ack'));
    if (!open.length) return [];
    return [h('div', { class: 'card inbox' }, h('h2', {}, 'Needs your answer'), ...open.map((r, i) => {
      const lead = i === 0 ? 'lead' : null;
      const ta = required(kept(`ans-${r.requestId}`, h('textarea', { placeholder: r.kind === 'clarify' ? 'Your answer' : 'Reason (required to refuse)', 'data-focus': i === 0 ? 'yes' : null })));
      const send = (name, payload, done) => act(name, payload, done).then(forget(`ans-${r.requestId}`));
      const body = h('div', { style: 'margin-bottom:8px' }, h('div', {}, h('strong', {}, `${deptName(r.from)} asks`), r.dueAt ? [' · ', h('span', { class: 'pill p-gray', 'data-due': r.dueAt }, rel(r.dueAt))] : null), h('div', { class: 'small', 'data-wc': 'skip' }, r.body), counted(ta, r.kind === 'clarify' ? 1000 : 500));
      if (r.kind === 'clarify') return h('div', {}, body, h('button', { class: lead, disabled: S.busy, onclick: () => ta.value.trim() ? send('answerRequest', { requestId: r.requestId, answer: ta.value.trim() }, 'Answer sent') : toast('Write an answer first', true) }, 'Send answer'));
      const human = S.board.config.departments.find((d) => d.key === r.to)?.humanConfirm;
      let refuseBtn;
      return h('div', {}, body, human ? h('div', { class: 'small muted' }, `${deptName(r.to)} confirms in person.`) : null,
        h('div', { class: 'row' },
          h('button', { class: lead, disabled: S.busy, onclick: () => send('ackScope', { proposalId: p.proposalId, decision: 'ack', dept: r.to }, 'Team change accepted') }, 'Accept change'),
          refuseBtn = h('button', { class: 'danger', disabled: S.busy, onclick: () => ta.value.trim() ? send('ackScope', { proposalId: p.proposalId, decision: 'reject', reason: ta.value.trim(), dept: r.to }, 'Team change refused') : toast('Give a reason for refusing', true) }, 'Refuse'), needsReason(ta, refuseBtn, 'Write the reason first.')));
    }))];
  }

  // -------- conditions an assistant found in the issue's comments (2026-11-22)
  const URGENCY = { hotfix: 'as soon as possible', normal: 'normal', low: 'low priority', planned: 'by the deadline' };
  /** One line in plain words for a suggested condition: names and local dates, never keys or raw timestamps. */
  function suggestionText(x) {
    const f = x.fields || {};
    if (x.kind === 'required_checks') return `Checks: ${String(f.checks || '').split(',').map((k) => k.trim()).filter(Boolean).map(checkName).join(', ')}`;
    if (x.kind === 'review_requirement') return `Review time: at least ${f.minReviewHours ?? '?'} hours${f.gdprImpact === true || f.gdprImpact === 'true' ? ' · GDPR impact review' : ''}${f.dpia === true || f.dpia === 'true' ? ' · DPIA' : ''}`;
    if (x.kind === 'release_window') {
      const from = f.earliestIso ? fmtDay(f.earliestIso) : null, to = f.latestIso ? fmtDay(f.latestIso) : null;
      return `Timing: ${URGENCY[f.urgency || 'normal'] ?? f.urgency}${from && to ? ` · ${from} to ${to}` : from ? ` · from ${from}` : to ? ` · until ${to}` : ''}${f.prepHours ? ` · ${f.prepHours} h preparation` : ''}`;
    }
    return 'Suggested requirement';
  }
  /** The suggestions of an open proposal, those of the higher earned level first. */
  function suggestionsOf(p) {
    const list = p.state === 'COLLECTING' ? (p.suggestions || []) : [];
    const levelOf = (x) => Number(((p.aiTrust || []).find((t) => t.dept === x.dept && t.kind === x.kind)?.level || 'L0').slice(1));
    return [...list].sort((a, b) => levelOf(b) - levelOf(a)).map((x) => ({ ...x, level: levelOf(x) }));
  }
  /**
   * A letter per quoted comment: the same letter sits on the department's card and on the sentence, and stays with that
   * suggestion when others are used or dismissed (the server gives each one its place in the order they were made).
   */
  function suggestionLetters(p) {
    const list = p.state === 'COLLECTING' ? (p.suggestions || []) : [];
    const ordered = [...list].sort((a, b) => (a.place ?? 0) - (b.place ?? 0) || p.requiredDepts.indexOf(a.dept) - p.requiredDepts.indexOf(b.dept) || String(a.suggestionId).localeCompare(String(b.suggestionId)));
    const out = {};
    S.letterOf = new Map();
    ordered.forEach((x, i) => {
      const letter = String.fromCharCode(65 + ((x.place ?? i) % 26));
      S.letterOf.set(x.suggestionId, letter);
      (out[x.dept] ??= []).push(letter);
    });
    return out;
  }
  const sampleNote = () => h('div', { class: 'small muted samplenote' }, 'Sample sentence, not from Jira');
  /**
   * One condition an assistant drafted from the issue's comments, with the sentence it quotes (checked word for word
   * against the comment by the server). Everyone on the proposal sees it; only that department can use or dismiss it,
   * and using it only makes it that department's draft, which they still send themselves.
   */
  function suggestionItem(p, x, mine) {
    const can = mine.has(x.dept);
    const letter = S.letterOf?.get(x.suggestionId);
    return h('div', { class: 'suggestion' },
      h('div', { class: 'strip' }, letter ? h('span', { class: 'letter' }, letter) : null, h('strong', {}, deptName(x.dept)), x.source === 'sample' ? null : pill('From a comment', 'blue'), h('span', { class: 'small' }, suggestionText(x))),
      x.quoteHidden ? h('div', { class: 'small muted' }, `Quote shown to ${deptName(x.dept)} only.`) : h('blockquote', { class: 'small', 'data-wc': 'skip' }, `“${x.quote}”`),
      // The quote is checked word for word; whether it states the condition is only a hint, shown so a person reads it.
      x.warnings && x.warnings.length ? h('div', { class: 'small warn', role: 'note' }, `Read carefully: the sentence ${x.warnings.join('; ')}.`) : null,
      x.source === 'sample' ? null : h('div', { class: 'small muted' }, x.commentAt ? ['Comment ', h('time', { datetime: x.commentAt }, x.commentAt), ' · quote checked'] : 'Quote checked word for word'),
      can ? h('div', { class: 'row', style: 'margin-top:4px' },
        h('button', { disabled: S.busy, onclick: () => act('adoptSuggestion', { proposalId: p.proposalId, suggestionId: x.suggestionId }, `Now your ${deptName(x.dept)} draft: check it and send it`) }, 'Use draft'),
        h('button', { disabled: S.busy, onclick: () => act('dismissSuggestion', { proposalId: p.proposalId, suggestionId: x.suggestionId }, 'Suggestion dismissed') }, 'Dismiss'))
        : h('div', { class: 'small muted' }, `${deptName(x.dept)} only`));
  }
  /** The viewer's own department: its suggestions, shown above its form. */
  function ownSuggestions(p, d, mine) {
    const list = suggestionsOf(p).filter((x) => x.dept === d);
    if (!list.length) return [];
    const useAll = list.length > 1 && (p.aiTrust || []).some((t) => t.dept === d && t.level === 'L2' && list.every((x) => x.kind === t.kind));
    return [
      list.some((x) => x.source === 'sample') ? sampleNote() : null,
      useAll ? h('div', { class: 'row' }, h('button', { disabled: S.busy, onclick: () => act('adoptAllSuggestions', { proposalId: p.proposalId, dept: d }, `All ${deptName(d)} suggestions are now your draft: check and send`) }, 'Use all')) : null,
      ...list.map((x) => suggestionItem(p, x, mine)),
    ].filter(Boolean);
  }
  /** In Context: where the suggestions come from, other departments' ones, and the level each department's AI has earned. */
  function suggestionsCard(p, mine) {
    const list = suggestionsOf(p);
    const st = p.aiSuggestions;
    const trust = p.state === 'COLLECTING' ? (p.aiTrust || []) : [];
    const hasRecord = trust.some((t) => t.samples || t.score || t.paused || t.off);
    if (!list.length && !(st && st.suggested) && !hasRecord) return null;
    // The sample's examples, shown or already used: no real suggestion exists, so nothing was read.
    const sampleOnly = !(st && st.suggested) && list.every((x) => x.source === 'sample') && (list.length > 0 || trust.some((t) => t.sample));
    const others = list.filter((x) => !mine.has(x.dept));
    const counts = st && st.suggested ? h('div', { class: 'small muted', role: 'status' }, `From comments so far: ${st.suggested} suggested · ${st.verified} quotes verified · ${st.rejected} refused · ${st.adopted} used`) : null;
    // AI level per department: earned by its record, shown with the score and how often its quotes checked out.
    // Design decision 2026-11-22: no level fills a draft by itself; L1 puts the department's suggestions first, L2 adds "Use all".
    const LV = { L0: ['L0 · suggests', 'gray'], L1: ['L1 · shown first', 'blue'], L2: ['L2 · can use all', 'green'] };
    const levels = trust.map((t) => {
      const can = mine.has(t.dept);
      const state = t.off ? pill('AI off', 'gray') : t.paused ? pill('Paused: a made-up comment ref', 'red') : t.pausedAssistants ? pill(`${t.pausedAssistants} outside assistant${t.pausedAssistants === 1 ? '' : 's'} paused`, 'amber') : null;
      return h('div', { class: 'strip small', style: 'margin:2px 0' },
        h('strong', {}, deptName(t.dept)), pill(LV[t.level]?.[0] || t.level, LV[t.level]?.[1] || 'gray'), state,
        h('span', { class: 'muted' }, `score ${t.score} · ${t.samples ? `${t.passRate}% of ${t.samples} used by the ${unit()}` : 'no record yet'}${t.cap === 'L1' ? ' · max L1' : ''}${t.sample ? ' · sample record' : ''}`),
        can ? h('button', { disabled: S.busy, onclick: () => act('setAiSuggestions', { proposalId: p.proposalId, dept: t.dept, kind: t.kind, enabled: Boolean(t.off || t.paused) }, t.off || t.paused ? 'AI suggestions on' : 'AI suggestions off') }, t.off || t.paused ? 'Turn AI on' : 'Turn AI off') : null,
        // An outside assistant's pause never hides the department's own off switch; lifting it is a separate press.
        can && t.pausedAssistants && !t.off && !t.paused ? h('button', { disabled: S.busy, onclick: () => act('setAiSuggestions', { proposalId: p.proposalId, dept: t.dept, kind: t.kind, enabled: true }, 'Outside assistants can suggest again') }, 'Resume assistants') : null);
    });
    return drawer(`ai-${p.proposalId}`, { class: 'card', role: 'region', 'aria-label': 'Found in comments' },
      h('summary', {}, `Found in comments${others.length ? ` (${others.length})` : ''}`),
      // With only the sample's examples on show, nothing was read or checked, and the text says so.
      h('p', { class: 'small', style: 'margin:0 0 4px' }, sampleOnly
        ? partyWords('Examples only: these sentences were written for the sample. No comment was read and no quote check ran. On a site with Rovo, an assistant reads this work item\'s comments, quotes the sentence each requirement comes from, and Concordia checks the quote. Nothing counts until that department uses it and sends it.')
        : partyWords('An assistant read this work item\'s comments and drafted each department\'s requirements, quoting the sentence each comes from. Nothing counts until that department uses it and sends it; each department\'s AI level grows only from what it sends.')),
      list.some((x) => mine.has(x.dept)) ? h('p', { class: 'small muted', style: 'margin:0 0 4px' }, 'Yours are above your forms under Now.') : null,
      counts, levels.length ? drawer(`ailevels-${p.proposalId}`, {}, h('summary', { class: 'small' }, partyWords('AI level by department, earned from what each one sends')), h('div', { role: 'list', 'aria-label': partyWords('AI level by department') }, ...levels)) : null,
      others.some((x) => x.source === 'sample') ? sampleNote() : null,
      ...others.map((x) => suggestionItem(p, x, mine)));
  }

  // -------- where it is stuck (2026-12-01): who owes what, how long, who can act, and a person's reminder
  // What the answer to "who owes" depends on in the board's own facts.
  const blockerKey = (p) => `${p.version}:${p.state}:${(p.requests || []).filter((r) => r.status === 'OPEN').map((r) => r.requestId).sort().join(',')}:${Object.values(p.depts || {}).join(',')}`;
  /** The board brings "who owes" for one request: keep it as if this panel had just asked. */
  function takeOwes(b) {
    const owes = b?.owes;
    if (!owes) return;
    delete b.owes;
    const p = b.proposals?.find((x) => x.proposalId === owes.proposalId);
    if (!p) return;
    S.blockers ??= new Map();
    S.blockers.set(p.proposalId, { key: blockerKey(p), at: now(), data: owes.data, fresh: true, done: true });
  }
  /** Read once per change of what is owed (and again after five minutes): the server looks up people and the time left,
   * which costs queries. Not while an action is on its way: the screen then shows a guess that the answer replaces. */
  function loadBlockers(p) {
    const key = blockerKey(p);
    S.blockers ??= new Map();
    const hit = S.blockers.get(p.proposalId);
    if (S.busy || (hit && hit.key === key && now() - hit.at < READS_MS)) return hit?.data ?? null;
    const entry = { key, at: now(), data: hit?.data ?? null, fresh: false, done: false };
    S.blockers.set(p.proposalId, entry);
    call('getBlockers', { proposalId: p.proposalId }).then((r) => {
      if (S.blockers.get(p.proposalId) !== entry) return;
      entry.data = r?.ok === false ? { error: r.error?.message || 'could not be read', blockers: [] } : r?.data ?? r;
      entry.fresh = r?.ok !== false;
      entry.done = entry.fresh;
      keepReads();
      if (typing() || S.draftDirty) S.pending = true; else render();
    });
    return entry.data;
  }

  /** What one department (or the decision-maker) owes, in that department's block under the graph. */
  function blockerLine(p, b, first) {
    const me = S.board.me;
    const toAccess = () => { S.tab = 'access'; refresh(true); };
    const narrow = S.w < 560;
    const to = b.dept ?? 'decision';
    const key = `nudge-${p.proposalId}-${to}-${b.kind}`;
    const whom = b.dept ? b.deptName : 'decision-maker';
    const text = b.canRemind ? required(kept(key, h('textarea', { 'aria-label': `Reminder to ${b.dept ? b.deptName : 'the decision-maker'}`, style: 'width:100%;min-height:4.5em' }))) : null;
    const box = text ? counted(text, 600) : null;
    if (text && S.typed?.[key] === undefined) text.value = localizeUtc(plainText(b.draft), fmtZone);
    const label = (x) => `${x.name || who(x.accountId)}${x.you ? ' (you)' : ''}`;
    const names = (b.people || []).map(label);
    const more = b.peopleCount > names.length ? ` +${b.peopleCount - names.length}` : '';
    // A request waiting for a person: who may approve over the plan, and who may only re-open or reject it.
    const decisionLines = () => {
      const approvers = b.approvers ?? [];
      const others = (b.people || []).filter((x) => !approvers.some((a) => a.accountId === x.accountId)).sort((x, y) => Number(y.accountId === p.createdBy) - Number(x.accountId === p.createdBy));
      return [
        h('span', { class: 'canact' }, h('strong', {}, 'Can approve: '), approvers.length ? named(approvers.map(label).join(', ')) : b.unheard?.length ? `nobody yet (nothing from ${b.unheard.map(deptName).join(', ')})` : 'no one over this plan. Re-open it and the approvals start again.'),
        others.length ? h('span', { class: 'canact' }, h('strong', {}, 'Can reopen or reject: '), named(others.map(label).join(', '))) : null,
      ];
    };
    const canAct = () => (b.noOne ? null : !b.dept ? decisionLines() : h('span', { class: 'canact' }, h('strong', {}, 'Who can act: '), b.peopleCount === null ? 'lookup failed' : [named(names.join(', ')), more]));
    // You are the only one who could be asked: naming you back to yourself, or saying you cannot remind yourself, is noise.
    const onlyYou = Boolean(b.dept && !b.canRemind && b.peopleCount === 1 && b.people?.[0]?.you);
    // The proposal's own deadline is in the head of the page: a block names a due time only when its own differs or has passed.
    const ownDue = b.dueAt && (time(b.dueAt) < now() || !p.dueAt || Math.abs(time(b.dueAt) - time(p.dueAt)) >= 60000);
    return h('div', { class: 'blocker' },
      h('div', { class: 'facts small' },
        // The department's card in the graph already says what the first item is and how long it has waited.
        first ? null : [pill(plainText(b.what), b.noOne ? 'red' : 'amber'), h('span', {}, `waiting ${b.waited}`)],
        ownDue ? h('span', { class: 'muted' }, 'Due ', tm(b.dueAt)) : null,
        // On a narrow panel the names sit with the reminder, where there is room for them.
        // Who may decide stays on screen at every width: it is the answer a waiting request needs.
        (narrow && b.canRemind && b.dept) || onlyYou ? null : canAct()),
      b.canRemind
        ? drawer(key, { class: 'remind' }, h('summary', {}, b.noOne ? 'Ask administrators' : `Remind ${whom}${b.question ? ' (question)' : ''}`),
          narrow && b.dept ? h('div', { class: 'small' }, canAct()) : null,
          h('p', { class: 'small muted', style: 'margin:4px 0' }, 'Posted on the work item only when you send it.'),
          b.toSelf ? h('p', { class: 'small', role: 'note', style: 'margin:4px 0' }, 'Sample: this goes to you.') : null, box,
          h('div', { class: 'row', style: 'margin-top:4px' }, h('button', { disabled: S.busy, onclick: () => (text.value.trim() ? act('sendReminder', { proposalId: p.proposalId, dept: to, message: text.value.trim() }, 'Reminder sent').then((r) => { S.blockers.delete(p.proposalId); forget(key)(r); render(); }) : toast('Write the reminder first', true)) }, 'Send reminder')))
        : null,
      b.question ? drawer(`q-${key}`, { class: 'wide small' }, h('summary', {}, 'Open question'), h('div', { class: 'muted' }, `${deptName(b.askedBy)} asked: “${b.question}”`)) : null,
      b.help ? drawer(`help-${key}`, { class: 'wide small' }, h('summary', {}, 'Suggested help'), h('div', { role: 'note' }, said(b.help.text))) : null,
      b.help && me.isAdministrator ? h('div', { class: 'row wide' }, h('button', { onclick: toAccess }, b.help.type === 'assign' ? 'Assign someone' : 'Set stand-in')) : null,
      b.lastReminderAt ? h('div', { class: 'small muted wide' }, 'Reminded ', tm(b.lastReminderAt)) : null,
      !b.canRemind && !onlyYou && b.cannotRemind && b.kind !== 'rework' ? h('div', { class: 'small muted wide cannot' }, 'Reminder not available now: ', ...said(b.cannotRemind), '.') : null);
  }

  /** Sentences in the issue's comments that raise something and leave it open, for a person to read and settle or ask. */
  function openPointsSection(p, points, source) {
    if (!points.length) return source === 'unavailable' ? h('div', { class: 'small muted' }, 'Comments are unavailable right now. Try again later.') : null;
    const mine = S.board.me.departments;
    const mark = (x, how, done) => act('settleOpenPoint', { proposalId: p.proposalId, pointId: x.id, how }, done).then(() => { S.blockers.delete(p.proposalId); render(); });
    return drawer(`points-${p.proposalId}`, { class: 'card' },
      h('summary', {}, `Open in comments (${points.length})`),
      h('div', { class: 'small muted' }, 'Picked out by fixed wording rules (a question, or words like “not decided”), so read each sentence yourself.'),
      points.some((x) => x.sample) ? sampleNote() : null,
      ...points.map((x) => {
        const from = x.inDecision ? mine.find((m) => m !== x.dept && p.requiredDepts.includes(m)) : null;
        const ask = from && ['COLLECTING', 'PENDING_SIGNOFF'].includes(p.state);
        const question = `A comment${x.commentAt ? ` of ${x.commentAt}` : ''} leaves this open: "${x.quote}" What is decided?`.slice(0, 500);
        return h('div', { class: 'openpoint' },
          h('div', { class: 'strip' }, h('strong', {}, x.deptName), x.sample ? pill('Sample', 'gray') : pill('From a comment', 'blue'), x.inDecision ? null : pill('Not in this decision', 'amber')),
          h('blockquote', { class: 'small', 'data-wc': 'skip' }, `“${x.quote}”`),
          x.sample || !x.commentAt ? null : h('div', { class: 'small muted' }, 'Comment ', h('time', { datetime: x.commentAt }, x.commentAt)),
          x.canSettle || ask ? h('div', { class: 'row', style: 'margin-top:4px' },
            ask ? h('button', { disabled: S.busy, onclick: () => act('askDepartment', { proposalId: p.proposalId, fromDept: from, toDept: x.dept, question }, `Asked ${x.deptName}`).then((r) => { if (r && x.canSettle) return mark(x, 'asked'); S.blockers.delete(p.proposalId); render(); return null; }) }, `Ask ${x.deptName}`) : null,
            x.canSettle ? h('button', { disabled: S.busy, onclick: () => mark(x, 'settled', 'Marked as settled') }, 'Mark settled') : null,
            x.canSettle ? h('button', { disabled: S.busy, onclick: () => mark(x, 'not-open', 'Removed from the list') }, 'Drop point') : null) : null);
      }));
  }

  // -------- what happened after a decision, and what was decided before (2026-12-01)
  /** Read when a proposal (or an issue with none yet) is shown, and again only when `key` changes or after five minutes:
   * the server asks Jira and several tables. Not while an action is on its way. */
  function loadHistory(ref, key) {
    const id = ref.proposalId ?? `issue:${ref.issueKey}`;
    S.history ??= new Map();
    const hit = S.history.get(id);
    if (S.busy || (hit && hit.key === key && now() - hit.at < READS_MS)) return hit?.data ?? null;
    const entry = { key, at: now(), data: hit?.data ?? null, done: false };
    S.history.set(id, entry);
    call('getHistory', ref).then((r) => {
      if (S.history.get(id) !== entry) return;
      entry.data = r?.ok === false ? { error: r.error?.message || 'could not be read' } : r?.data ?? r;
      entry.done = r?.ok !== false;
      keepReads();
      if (typing() || S.draftDirty) S.pending = true; else render();
    });
    return entry.data;
  }
  // A decided proposal's follow-up changes with its record; an open one's earlier decisions do not move with it.
  const historyOf = (p) => loadHistory({ proposalId: p.proposalId }, p.state === 'COMMITTED' ? `${p.version}:${p.chain?.length}` : 'open');

  const TSTAT = { done: ['done', 'green'], done_late: ['done late', 'amber'], open: ['open', 'blue'], overdue: ['overdue', 'red'], unreadable: ['could not be read', 'gray'], no_subtask: ['no sub-task on record', 'gray'] };
  const BEFORE = {
    yes: 'Everything due by the release time was done before it.',
    no: 'Not everything due by the release time was done before it.',
    not_yet: 'The release time has not come, and some tasks are still open.',
    unknown: 'Whether everything was done before the release time cannot be told from what could be read.',
  };
  const BEFORE_SHORT = { yes: 'Ready before release', no: 'Not ready in time', not_yet: '', unknown: 'Readiness unknown' };
  /** The completion of the follow-up tasks in words. Nothing unread is counted as done or as not done. */
  function progressText(s, source) {
    if (!s?.total) return 'The decision has no follow-up tasks.';
    if (source === 'none') return `No sub-task is on record for the ${s.total} follow-up task${s.total === 1 ? '' : 's'}, so their completion is not known.`;
    if (!s.readable) return 'Sub-task status could not be read from Jira, so nothing is counted as done or not done.';
    const parts = [`${s.done + s.doneLate} of ${s.total} done`];
    if (s.doneLate) parts.push(`${s.doneLate} done late`);
    if (s.overdue) parts.push(`${s.overdue} overdue`);
    if (s.open) parts.push(`${s.open} open`);
    if (s.unreadable) parts.push(`${s.unreadable} could not be read`);
    if (s.noSubtask) parts.push(`${s.noSubtask} with no sub-task on record`);
    return parts.join(' · ');
  }
  const sentenceEnd = (t) => (/[.!?]$/.test(t) ? t : `${t}.`);
  const previewNote = (source) => (source === 'preview' ? h('div', { class: 'small', role: 'note' }, pill('Sample data', 'purple')) : null);
  const goalText = (g) => `${RELATION_GOAL_STATE[g?.state] ?? 'state not reported'}${g?.dueDate ? `, target ${g.dueDate}` : ''}`;
  /** A task's short name from what kind of task it is; the full title stays beside it. */
  const taskName = (t) => {
    const key = String(t.id ?? '').split(':').at(-1);
    if (t.kind === 'release' && t.dept === 'pm_review') return 'Publish and record';
    return t.kind === 'check' ? checkName(key) : { review: 'Review', prepare: 'Be ready', release: 'Ship release', prep: courseTeam() ? 'Release preparation' : 'Launch preparation' }[t.kind] ?? t.title;
  };

  /** What was written back to Jira and to the record. A step that failed shows "!", never a tick. */
  function receipt(p, o, total) {
    const failures = (p.timeline ?? []).filter((e) => e.tool === 'jira_side_effect' && /^failed/.test(String(e.result))).map((e) => String(e.result));
    const comment = failures.some((t) => /(?:^failed: |; )comment:/.test(t));
    const stored = failures.some((t) => /(?:^failed: |; )property:/.test(t));
    const sub = failures.some((t) => /subtask/.test(t));
    const made = o ? (o.tasks ?? []).filter((t) => t.subtaskKey).length : null;
    const subRow = total === 0 ? ['none', '–', 'No tasks']
      : made === null ? [sub ? 'bad' : 'wait', sub ? '!' : '…', 'Sub-tasks']
        : made >= total && !sub ? ['ok', '✓', `${made} follow-up task${made === 1 ? '' : 's'}`] : ['bad', '!', made ? `${made} of ${total} follow-up task${total === 1 ? '' : 's'}` : 'No follow-up tasks'];
    const rows = [
      comment ? ['bad', '!', 'Comment not posted'] : ['ok', '✓', 'Decision comment'],
      subRow,
      p.chain.valid ? ['ok', '✓', 'Record unchanged'] : ['bad', '!', 'Record altered'],
      stored ? ['bad', '!', 'Decision not stored'] : null,
    ].filter(Boolean);
    return h('ul', { class: 'receipt', 'aria-label': 'Written back' }, ...rows.map(([tone, mark, text]) => h('li', { class: `r-${tone}` }, h('span', { class: 'mark' }, mark), h('span', {}, text))));
  }

  /**
   * A committed proposal: what was written back, the follow-up tasks (status, department, sub-task, due time, evidence)
   * and the release result. The tasks come from the decision itself, so evidence can be attached before the statuses
   * have been read.
   */
  function afterCard(p, d, { lift = false } = {}) {
    if (p.state !== 'COMMITTED') return null;
    const o = d && !d.error ? d.outcome : null;
    const planned = p.outcome?.plan?.tasks ?? [];
    const mine = new Set(S.board.me.departments);
    const read = new Map((o?.tasks || []).map((t) => [t.id, t]));
    const base = planned.length ? planned : o?.tasks ?? [];
    const rank = { overdue: 0, done_late: 1, unreadable: 2, no_subtask: 3, open: 4, done: 5 };
    const tasks = base.map((t) => ({ ...t, ...(read.get(t.id) || {}) })).sort((a, b) => (rank[a.state] ?? 6) - (rank[b.state] ?? 6) || String(a.dueAt).localeCompare(String(b.dueAt)));
    const s = o?.summary;
    const rows = tasks.map((t) => {
      const [text, color] = t.state ? TSTAT[t.state] || [t.state, 'gray'] : [null, null];
      const key = t.kind === 'check' ? String(t.id).split(':').at(-1) : null;
      const ev = key ? (p.evidence || []).filter((e) => e.check === key) : [];
      const typedKey = `ev-${p.proposalId}-${t.id}`;
      const url = key && mine.has(t.dept) ? required(kept(typedKey, h('input', { placeholder: `Link to the ${checkName(key)} result (https://…)` }))) : null;
      const note = url ? kept(`${typedKey}-note`, h('input', { 'aria-label': 'Note on the evidence (optional)', placeholder: 'Note (optional)' })) : null;
      return h('div', { class: 'past task' },
        h('div', { class: 'strip' }, text ? pill(text, color) : null, h('strong', {}, deptName(t.dept ?? '')), h('span', { title: plainText(localSentence(t.title ?? '')) }, taskName(t))),
        h('div', { class: 'small' }, 'Due ', tm(t.dueAt),
          t.doneAt ? [' · done ', tm(t.doneAt), t.doneAtFrom === 'status_change' ? h('span', { class: 'sr-only' }, ' (time of the status change; no resolution date)') : null] : null,
          h('span', { class: 'muted' }, t.ownerAccountId ? [' · owner ', named(who(t.ownerAccountId))] : planned.length ? ' · no named owner' : '', t.subtaskKey ? [' · ', named(t.subtaskKey)] : null)),
        key ? h('div', { class: 'small' }, ev.length ? ev.map((e) => h('div', {}, 'Evidence: ', extLink(e.url, e.note || e.url), h('span', { class: 'muted' }, ' · ', named(who(e.addedBy)), ' · ', tm(e.addedAt)))) : h('span', { class: 'muted' }, 'No evidence attached yet.')) : null,
        url ? h('div', { class: 'row evidence', style: 'margin-top:4px' }, counted(url, 500), counted(note, 300), h('button', { disabled: S.busy, onclick: () => (url.value.trim() ? act('attachEvidence', { proposalId: p.proposalId, check: key, url: url.value.trim(), ...(note.value.trim() ? { note: note.value.trim() } : {}) }, 'Link saved. Concordia does not check what is behind it.').then(forget(typedKey, `${typedKey}-note`)) : toast('Paste the link first', true)) }, 'Add evidence')) : null);
    });
    const r = o?.result;
    const [rText, rColor] = r ? resultWords(r) : [null, null];
    const key = `result-${p.proposalId}`;
    const readAs = S.history?.get(p.proposalId)?.key;
    let form = null;
    // Course team: the result form moves into the action card under the relay (lifted); "Record again" stays here.
    const lifted = lift && Boolean(o?.canRecord) && !r;
    if (o?.canRecord) {
      // The person chooses how it went: nothing is picked for them, so a result is never recorded by accident.
      // Before the planned time it can only have gone out early (or gone out and been taken back).
      const choices = o.releasePassed ? Object.entries(RSTAT).map(([v, [t]]) => [v, t]) : [['as_planned', 'Published early'], ['rolled_back', 'Published, then taken back']];
      const pick = required(kept(`${key}-value`, h('select', { 'aria-label': 'How the release went' }, h('option', { value: '' }, 'Choose result'), ...choices.map(([v, t]) => h('option', { value: v }, t)))));
      const note = kept(`${key}-note`, h('input', { 'aria-label': 'Note on the result', placeholder: 'Note (optional)' }));
      const open = lifted && o.releasePassed;
      const row = h('div', { class: 'row result-form' }, h('span', { class: 'req', 'aria-hidden': 'true' }, '*'), pick, counted(note, 200),
          h('button', { class: open ? 'primary' : o.releasePassed ? 'lead' : 'quiet', disabled: S.busy, onclick: () => (pick.value ? act('recordResult', { proposalId: p.proposalId, result: pick.value, note: note.value.trim() }, 'Result recorded').then((res) => {
            if (!res) return;
            forget(key, `${key}-value`, `${key}-note`)(res);
            // Other proposals' "Decided before" show this result too; this one is read again here only if the reload did not.
            for (const [id, entry] of S.history) if (id !== p.proposalId || entry.key === readAs) S.history.delete(id);
            render();
          }) : toast('Choose how the release went', true)) }, o.releasePassed ? 'Record result' : 'Record early publish'));
      form = open ? h('div', { class: 'resultfold ac-result' }, row)
        : drawer(key, { class: 'resultfold' }, h('summary', {}, r ? 'Record again' : o.releasePassed ? 'Record result' : 'Already published? Record it'),
          h('p', { class: 'small muted', style: 'margin:4px 0' }, 'The latest result is shown; every recording stays in the record.'), row);
    }
    const goals = o?.goals || [];
    const approvals = Object.entries(p.outcome?.plan?.approvals ?? {});
    // "What happened after" only once the release time has passed (or its result is recorded).
    const releaseMs = p.outcome?.plan?.release_at != null ? Number(p.outcome.plan.release_at) * 60000 : Date.parse(releaseIso(p.arbitration) ?? '');
    const happened = Boolean(r) || releaseMs <= now();
    const heading = o && happened ? 'What happened after' : 'Follow-up tasks';
    const card = h('div', { class: 'after', role: 'region', 'aria-label': heading },
      h('h2', {}, heading),
      receipt(p, o, base.length),
      d?.error ? drawer(`aftererr-${p.proposalId}`, {}, h('summary', { class: 'small' }, 'Couldn’t load follow-up'), h('p', { class: 'small' }, said(d.error))) : null,
      o ? h('div', {}, h('strong', {}, progressText(s, o.statusSource))) : null,
      o && BEFORE_SHORT[s?.beforeRelease] && o.statusSource !== 'none' ? h('div', { class: 'small' }, BEFORE_SHORT[s.beforeRelease]) : null,
      o ? previewNote(o.statusSource) : null,
      r ? h('div', { class: 'past' }, h('div', { class: 'strip' }, h('strong', {}, 'Result: '), pill(rText, rColor), h('span', { class: 'small muted' }, r.byName ? [named(r.byName), ' · '] : null, tm(r.at))), r.note ? h('div', { class: 'small', 'data-wc': 'skip' }, `“${r.note}”`) : null) : null,
      lifted ? null : form ?? (o && !r ? drawer(`noresult-${p.proposalId}`, {}, h('summary', { class: 'small' }, 'Result not recorded'), h('div', { class: 'small muted' }, o.cannotRecord ? `Recording: ${plainText(o.cannotRecord)}.` : 'No release result recorded.')) : null),
      rows.length ? drawer(`tasks-${p.proposalId}`, { class: 'tasks' }, h('summary', {}, `Tasks (${rows.length})`), ...rows) : null,
      approvals.length || goals.length || p.outcome?.plan?.override ? drawer(`approved-${p.proposalId}`, {}, h('summary', { class: 'small' }, 'Approvals and goals'),
        p.outcome?.plan?.override ? h('div', { class: 'small' }, 'Approved over the plan by a person.') : null,
        ...approvals.map(([dept, id]) => h('div', { class: 'small' }, `${deptName(dept)}: `, named(who(id)))),
        ...goals.map((g) => h('div', { class: 'small' }, h('strong', { 'data-wc': 'skip' }, g.name), `: ${goalText(g.atDecision)} → ${g.nowStatus === 'read' ? goalText(g.now) : g.nowStatus === 'not_linked' ? 'not among the goals you can see on this work item' : 'could not be read'}`))) : null);
    card.resultFold = form;
    card.lifted = lifted;
    card.releasePassed = Boolean(o?.releasePassed);
    return card;
  }

  /** Decided proposals on this issue, its parent and linked issues that this person may see; nothing at all when none. */
  function decidedBeforeCard(d, id) {
    if (!d) return null;
    if (d.error) return drawer(`beforeerr-${id}`, { class: 'card' }, h('summary', {}, 'Couldn’t load earlier'), h('p', { class: 'small' }, said(d.error)));
    const list = d.decisions || [];
    if (!list.length) return null;
    return drawer(`before-${id}`, { class: 'card before' }, h('summary', {}, `Decided before (${list.length})`),
      h('div', { class: 'small muted' }, d.relatedSource === 'jira-issue' ? 'From this work item, its parent and its linked work items, only those you can see.' : 'The parent and linked work items could not be read, so only this work item is listed.'),
      ...list.map((x) => {
        const [rText, rColor] = x.result ? resultWords(x.result) : ['No result recorded', 'gray'];
        const checks = (x.requiredChecks || []).map(checkName);
        return h('div', { class: 'past' },
          h('div', { class: 'strip' }, h('strong', {}, x.title), pill(rText, rColor), h('span', { class: 'small muted' }, `${x.issueKey} · ${x.relation}`)),
          h('div', { class: 'small' }, 'Decided ', tm(x.decidedAt), ' · release ', tm(x.releaseAt), x.approvedByPerson ? ' · approved by a person over the plan' : ''),
          x.why ? h('div', { class: 'small' }, h('strong', {}, 'Why: '), said(x.why)) : null,
          h('div', { class: 'small' }, `Required checks: ${checks.length ? checks.join(', ') : 'none'} · review ${x.reviewHours ?? 0} h`),
          h('div', { class: 'small' }, h('strong', {}, 'After: '), sentenceEnd(progressText(x.summary, x.statusSource)), x.statusSource !== 'none' && BEFORE[x.summary?.beforeRelease] ? ` ${BEFORE[x.summary.beforeRelease]}` : ''),
          previewNote(x.statusSource),
          x.result?.note ? h('div', { class: 'small muted' }, `Result note: “${x.result.note}”`) : null);
      }));
  }

  /** Sent back: nothing is approved until a new version is added or someone says it is ready again. */
  function reworkBlock(p, cm) {
    const w = p.state === 'PENDING_SIGNOFF' ? cm?.rework : null;
    if (!w) return null;
    return h('div', { class: 'sentback rework', role: 'status' },
      h('p', { class: 'small', style: 'margin:0 0 4px' },
        h('strong', {}, w.by ? `Sent back by ${deptName(w.by)}: ` : 'Sent back: '),
        h('span', { 'data-wc': 'skip' }, w.reason || 'no reason recorded')),
      h('p', { class: 'small muted', style: 'margin:0 0 4px' }, 'Approvals wait for the new video. Choose the new file under Who signs off, or say it is ready.'),
      w.may ? h('div', { class: 'row' }, h('button', { class: 'lead', disabled: S.busy, onclick: () => act('readyForReview', { proposalId: p.proposalId }, 'Ready: step 1 has been told') }, 'Ready for review')) : null);
  }

  // -------- what I can do now
  /**
   * answers: questions addressed to me. panels: one per department I can answer for (one shown at a time). decide: the
   * decision on an escalated proposal. more: ask, change who is involved, escalate, withdraw (folded together).
   * The page's one solid button is in its head and brings the person here; each block marks its main button as the lead.
   */
  function actionsFor(p, mine, answers) {
    const panels = [], more = [];
    let decide = null, ask = null;
    const out = { answers, panels, get decide() { return decide; }, more, get ask() { return ask; } };
    const cfg = S.board.config;
    const myDepts = p.requiredDepts.filter((d) => mine.has(d));
    const creatorOfEscalated = p.state === 'ESCALATED' && p.createdBy === S.board.me.accountId;
    const involved = myDepts.length || S.board.me.isDecider || creatorOfEscalated;
    const deptInfo = (d) => cfg.departments.find((x) => x.key === d);

    if (involved && p.state === 'COLLECTING') {
      // A department with two kinds of condition: the first form is open, the next is one line, and a form with a draft
      // waiting in it is always open (2026-12-01).
      for (const d of myDepts) {
        const info = deptInfo(d), st = p.depts[d];
        const nodes = [...ownSuggestions(p, d, mine)];
        const kinds = FORM_KINDS.filter((k) => info.can.includes(k));
        // One form per kind of condition: Product, Marketing and Support state timing and required checks apart. A kind
        // stays offered until it is on file, and again while a draft of it is kept.
        // Re-opened: a department that had sent is asked again. It keeps what is on file with one press, or opens the
        // forms (filled with what it sent) to change it .
        const again = Boolean(p.outcome?.reopened) && st === 'SUBMITTED' && kinds.length > 0;
        const answered = (p.outcome?.answered ?? []).includes(d);
        const draft = Object.keys(p.drafts?.[d] ?? {}).length > 0;
        const wanted = st !== 'WAITING' && st !== 'SUBMITTED' ? [] : !kinds.length ? (st === 'WAITING' ? [null] : [])
          : kinds.filter((k) => again || st === 'WAITING' || !(p.sent?.[d] ?? []).includes(k) || p.drafts?.[d]?.[k]);
        const forms = [];
        wanted.forEach((k, i) => {
          const form = constraintsForm(p, d, info, k, i === 0 && !(again && !answered));
          if (i === 0 || (k && p.drafts?.[d]?.[k])) { forms.push(form); return; }
          form.className = 'fold';
          forms.push(drawer(`form-${p.proposalId}-${d}-${k}`, { class: 'card' }, h('summary', {}, formTitle(info, k)), form));
        });
        if (again) {
          if (!answered) nodes.push(keepCard(p, d, info));
          const fold = `change-${p.proposalId}-${d}`;
          if (draft) openDrawer(fold);
          nodes.push(drawer(fold, { class: 'change' }, h('summary', {}, 'Change requirements'), h('p', { class: 'small muted' }, 'Sending replaces what is on file.'), ...forms));
        } else nodes.push(...forms);
        const review = again && !answered;
        if (nodes.length) panels.push({ dept: d, owes: st === 'WAITING' || review, review, optional: again && answered && !draft, draft, nodes });
      }
    }
    if (involved && p.state === 'PENDING_SIGNOFF' && !p.signoffChain?.rework) {
      for (const d of myDepts) {
        const st = p.depts[d];
        // Their role, but not their step (they opened the request, or already signed as another role): no button that is always refused.
        if (st === 'ACK' || queuedInChain(p, d) || p.notYou?.dept === d || p.rolesMissing?.length) continue;
        const info = deptInfo(d), sol = p.arbitration?.chosen?.id;
        const c = p.arbitration?.chosen;
        const reason = required(kept(`rej-${p.proposalId}-${d}`, h('input', { placeholder: p.signoffChain?.sequential ? 'Why is it sent back?' : 'Reason for rejecting', style: 'width:100%' })));
        const rej = rejectForm(p, d, info, sol, reason);
        // A named approver: theirs is "Approve plan"; anyone else's press sends it to them, and after that only waits.
        const route = approverOf(d);
        const send = notApprover(d);
        const holder = route ? approverText(d) : null;
        const nobody = Boolean(route) && !route.ids.length;
        // A draft that never reached anyone (Jira refused the mention, or it was made before an approver was named) can be sent.
        const sent = send && st === 'DRAFT' && (Boolean(p.handoff?.[d]?.sent) || nobody);
        const by = p.handoff?.[d]?.by;
        const approve = sent ? null : h('button', { class: 'lead', 'data-focus': 'yes', disabled: S.busy, onclick: () => act('signOff', { proposalId: p.proposalId, solutionId: sol, dept: d, decision: 'ack', expectedVersion: p.version }, send ? `Sent to ${holder}` : `${info.name} approved`) }, send ? (nobody ? 'Keep draft' : `Send to ${holder}`) : st === 'DRAFT' ? APPROVE_LABEL.draft : APPROVE_LABEL.plan);
        // What the approval is for, on the card itself: when it goes out, what must pass first and how long the review is.
        const at = releaseIso(p.arbitration);
        // In a chain the card lists the checks this role asked for: approving says those are done. Other roles answer for theirs.
        const mineChecks = p.signoffChain?.sequential ? p.myChecks?.[d] ?? [] : null;
        const listed = mineChecks ?? c?.checks ?? [];
        // Course team (design 2026-12-04): the version is its own line above the buttons; the release is in the relay head.
        const inCard = courseTeam() && Boolean(p.signoffChain?.sequential);
        const dv = p.deliverableVersion;
        const verLine = inCard ? h('div', { class: `ac-ver${dv ? '' : ' none'}` }, h('span', { class: 'ac-verk' }, 'File to review'),
          dv ? [h('b', {}, dv.label), dv.url ? extLink(dv.url, 'Open link ↗', 'tap') : null] : [h('span', {}, 'No file chosen yet'), tip(courseTeam() ? 'Choose the file first: an approval is for one file. Changing the file later cancels earlier approvals.' : 'Approval still works, but the record will not name a file. Changing the file later cancels earlier approvals.'),
            // A way to add it from the card, not a search further down the page.
            h('button', { class: 'quiet tap ac-veradd', onclick: () => S.openVersion?.() }, 'Choose the file to review')]) : null;
        const facts = c && inCard ? h('dl', { class: 'facts-sign', 'aria-label': 'What you approve' },
          h('dt', {}, mineChecks ? 'Your check' : 'Checks'), h('dd', {}, listed.length ? listed.map(checkName).join(', ') : 'none'),
          h('dt', {}, 'Review'), h('dd', {}, `${c.review_hours ?? 0} h`)) : c ? h('dl', { class: 'facts-sign', 'aria-label': 'What you approve' },
          // What the file is: the version a person bound to this request. Changing it later voids this approval.
          courseTeam() || p.deliverableVersion ? [h('dt', {}, 'File to review'), p.deliverableVersion
            ? h('dd', {}, p.deliverableVersion.label, p.deliverableVersion.url ? ' · ' : null, p.deliverableVersion.url ? extLink(p.deliverableVersion.url, 'Open link ↗', 'tap') : null)
            : h('dd', {}, h('span', { class: 'muted' }, 'No file chosen yet'))] : null,
          h('dt', {}, 'Release'), h('dd', {}, at ? tm(at) : 'no date'),
          h('dt', {}, mineChecks ? 'Your check' : 'Checks'), h('dd', {}, listed.length ? listed.map(checkName).join(', ') : 'none'),
          h('dt', {}, 'Review'), h('dd', {}, `${c.review_hours ?? 0} h`)) : null;
        const roleEvidence = (p.evidence ?? []).filter((e) => e.dept === d);
        const evLine = roleEvidence.length ? h('div', { class: 'small', style: 'margin:4px 0' },
          h('strong', {}, 'Evidence: '),
          ...roleEvidence.flatMap((e, i) => [i ? ' · ' : null, `${checkName(e.check)}: `, extLink(e.url, e.note || e.url, 'tap')])) : null;
        const openQs = (p.requests ?? []).filter((r) => r.kind === 'clarify' && r.status === 'OPEN');
        const qLine = openQs.length ? h('div', { class: 'small muted', style: 'margin:2px 0' },
          pill(`Open questions (${openQs.length})`, 'amber'), ' ',
          openQs.slice(0, 2).map((r) => `${deptName(r.from)} → ${deptName(r.to)}`).join(' · ')) : null;
        const seatedAgent = p.agentSeats?.[d];
        const note = (...kids) => h('p', { class: 'small', role: 'note' }, ...kids);
        const who_ = nobody ? note('No approver can act. Ask a Concordia administrator.')
          : sent ? note('Sent to ', named(holder), '. Waiting for their approval.')
            : send ? note('Only ', named(holder), ' approves.')
              : st !== 'DRAFT' ? null
                // A verified assistant draft says so for a named approver too (2026-12-06: the route line used to hide it).
                : seatReady(seatedAgent) ? note(VERIFIED_BY, named(agentName(seatedAgent)), route && by && by !== S.board.me.accountId ? [' · sent by ', named(who(by))] : null, ': confirm approval here.')
                  : route ? (by && by !== S.board.me.accountId ? note('Sent by ', named(who(by)), ': confirm it here.') : note('Your draft: confirm it here.'))
                    : note('AI draft: confirm it here.');
        const backFold = drawer(`rej-${p.proposalId}-${d}`, { class: 'actfold' }, h('summary', {}, p.signoffChain?.sequential ? 'Send back' : 'Reject plan'),
          h('p', { class: 'small muted warnnote', role: 'note' }, p.signoffChain?.sequential ? 'Sending back re-plans the release, so the release time may move. Approvals wait for a new version or for Ready for review, then start again at step 1.' : 'Sending back re-plans the release, so the release time may move. Approvals are asked for again.'),
          counted(reason, 500), rej);
        const approveTip = approve && p.signoffChain?.sequential && !send ? tip(listed.length ? 'Approving says your check is done on this version.' : 'Approving says this version can go out at this time.') : null;
        const title = send ? `${info.name} approval` : `Approve as ${info.name}`;
        panels.push({ dept: d, owes: !sent, draft: st === 'DRAFT' && !sent, optional: sent, approve, title, nodes: [h('div', { class: 'card approve' }, inCard ? null : h('h2', {}, title),
          who_,
          verLine,
          evLine,
          qLine,
          facts,
          null,
          // In the course card Send back sits beside the one solid button and opens below it.
          inCard ? h('div', { class: 'row ac-btns' }, approve, approveTip, backFold) : approve ? h('div', { class: 'row' }, approve, approveTip) : null,
          inCard ? null : backFold)] });
      }
    }
    // Who may decide is the server's rule: a decision-maker, the person who opened it, or someone holding all its
    // departments. Approving overrides everyone, so the opener alone can only re-open or reject.
    const holdsAll = p.requiredDepts.every((d) => mine.has(d));
    // the PM (or the deputy covering their leave) may re-open, reject or withdraw, as the server allows; never approve over.
    const pmCloses = p.requiredDepts.includes('pm_review') && mine.has('pm_review');
    if (involved && p.state === 'ESCALATED' && (S.board.me.isDecider || holdsAll || creatorOfEscalated || pmCloses)) {
      const mayApprove = S.board.me.isDecider || holdsAll;
      const rk = `decide-${p.proposalId}`; // kept: a refused decision redraws the card and must not clear the reason
      const reason = required(kept(rk, h('input', { placeholder: 'Reason', style: 'width:100%' })));
      let rejectBtn;
      const decideAs = (decision, done) => () => (reason.value.trim() ? act('resolveEscalation', { proposalId: p.proposalId, decision, reason: reason.value.trim() }, done).then(forget(rk)) : toast('Give a reason', true));
      // A department whose approval must come from a person (Legal) is never overridden from outside it: the server always
      // refuses that approval, so it is not offered; a plain note says who must decide instead.
      const human = (d) => { const x = deptInfo(d); return x ? Boolean(x.humanConfirm) : d === 'legal'; };
      const personal = p.requiredDepts.filter((d) => human(d) && !mine.has(d));
      const names = personal.map(deptName).join(', ');
      // The server never approves over a department that sent nothing, so that button is not offered then.
      // In the course setup, decision-maker overrides to skip the five-role chain are disabled as well.
      const unheard = p.requiredDepts.filter((d) => p.depts[d] === 'WAITING');
      const fixedChainBlock = courseTeam();
      const rejectKey = `no-${p.proposalId}`;
      decide = h('div', { class: 'card decide' }, h('h2', {}, 'Your decision'), counted(reason, 1000),
        fixedChainBlock ? h('p', { class: 'small', role: 'note', style: 'margin:6px 0 0' }, 'This team uses a fixed five-role sign-off order, so an escalated request cannot be approved over the plan. Reopen or reject it instead.')
          : personal.length ? h('p', { class: 'small', role: 'note', style: 'margin:6px 0 0' }, `Approving needs a decision-maker in ${names}. Reopen lets ${names} confirm in person.`)
            : mayApprove ? null : h('p', { class: 'small', role: 'note', style: 'margin:6px 0 0' }, 'Approving needs a decision-maker.'),
        unheard.length ? h('p', { class: 'small', role: 'note', style: 'margin:6px 0 0' }, `No requirements from ${unheard.map(deptName).join(', ')} yet, so there is no plan to approve.`) : null,
        h('div', { class: 'row', style: 'margin-top:6px' },
          fixedChainBlock || personal.length || !mayApprove || unheard.length ? null : h('button', { class: 'lead', disabled: S.busy, onclick: decideAs('approve', 'Approved over the plan') }, 'Approve anyway'),
          h('button', { class: unheard.length ? 'lead' : null, disabled: S.busy, onclick: decideAs('reopen', partyWords('Reopened: departments can change their requirements')) }, 'Reopen'),
          rejectBtn = h('button', { class: 'danger', 'data-fk': rejectKey, disabled: S.busy, onclick: () => (reason.value.trim() ? twice(rejectKey, 'This closes the request for everyone.', decideAs('reject', 'Rejected')) : toast('Give a reason', true)) }, S.armed === rejectKey ? 'Confirm' : 'Reject request'), needsReason(reason, rejectBtn, 'Write the reason first.')));
    }
    if (involved && myDepts.length && ['COLLECTING', 'PENDING_SIGNOFF'].includes(p.state)) {
      ask = askForm(p, myDepts);
      const ek = `esc-why-${p.proposalId}`, escKey = `esc-${p.proposalId}`;
      const why = required(kept(ek, h('input', { 'aria-label': 'Why does a person need to decide?', placeholder: 'Why a person?', style: 'width:100%;max-width:360px' })));
      more.push(...[ask?.el, p.state === 'COLLECTING' ? scopeForm(p, myDepts) : null,
        h('div', { class: 'row' }, counted(why, 1000), h('button', { class: 'danger', 'data-fk': escKey, disabled: S.busy, onclick: () => (why.value.trim() ? twice(escKey, 'This hands the request to a decision-maker.', () => act('requestEscalation', { proposalId: p.proposalId, reason: why.value.trim() }, 'Sent to a person to decide').then(forget(ek))) : toast('Say why first', true)) }, S.armed === escKey ? 'Confirm' : 'Ask a person'))].filter(Boolean));
    }
    // The person who opened it (or an administrator) can withdraw an open proposal, e.g. one opened by mistake, so it stops holding up the issue.
    if (involved && ['COLLECTING', 'PENDING_SIGNOFF', 'ESCALATED'].includes(p.state) && (p.createdBy === S.board.me.accountId || S.board.me.isAdministrator || pmCloses)) {
      const wk = `wd-${p.proposalId}`;
      const why = required(kept(wk, h('input', { placeholder: 'Why is it being withdrawn?', style: 'width:100%;max-width:360px' }))); // arming the button redraws the page: the reason must survive it
      more.push(drawer(wk, {}, h('summary', {}, 'Withdraw request'), h('p', { class: 'small muted' }, 'Closes it for everyone; a waiting Jira workflow can then move on.'),
        h('div', { class: 'row' }, counted(why, 300), h('button', { class: 'danger', 'data-fk': wk, disabled: S.busy, onclick: () => (why.value.trim() ? twice(`wd-${p.proposalId}`, 'This closes the request for everyone.', () => act('withdrawProposal', { proposalId: p.proposalId, reason: why.value.trim() }, 'Request withdrawn').then(forget(wk))) : toast('Say why it is withdrawn', true)) }, S.armed === `wd-${p.proposalId}` ? 'Confirm' : 'Withdraw'))));
    }
    return out;
  }

  /** A re-opened request, one department: what is on file, and one press to keep it. */
  function keepCard(p, d, info) {
    const onFile = Object.entries(p.onFile?.[d] ?? {});
    const line = ([kind, fields]) => {
      const more = kind === 'review_requirement' ? [Number(fields.preferredReviewHours) > Number(fields.minReviewHours) ? `preferred ${fields.preferredReviewHours} h` : '', ...String(fields.otherChecks || '').split(',').filter(Boolean).map(checkName)].filter(Boolean) : [];
      return h('div', { class: 'small' }, `On file: ${suggestionText({ kind, fields })}${more.length ? ` · ${more.join(' · ')}` : ''}`);
    };
    return h('div', { class: 'card keep' }, h('h2', {}, `${info.name}: keep or change`),
      onFile.length ? onFile.map(line) : h('div', { class: 'small muted' }, 'What you sent is on file.'),
      h('div', { class: 'row', style: 'margin-top:6px' }, h('button', { class: 'lead', 'data-focus': 'yes', disabled: S.busy, onclick: () => act('keepRequirements', { proposalId: p.proposalId, dept: d, expectedVersion: p.version }, `${info.name} keeps its requirements`) }, 'Keep as is')));
  }

  /** A date field's value ("2026-12-10") as the start or the end of that day on this person's clock. */
  const dayAt = (value, end) => {
    const m = /^(\d{4})-(\d\d)-(\d\d)$/.exec(String(value ?? '').trim());
    if (!m) return null;
    const t = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]), end ? 23 : 0, end ? 59 : 0);
    return t.getMonth() === Number(m[2]) - 1 && t.getDate() === Number(m[3]) ? t : null; // 02-31 is no day
  };
  /** Dates are typed as YYYY-MM-DD: the browser's own date field speaks the computer's language, not the panel's. */
  const dateInput = (attrs) => h('input', { type: 'text', class: 'date', placeholder: 'YYYY-MM-DD', maxlength: '10', autocomplete: 'off', ...attrs });
  /** True, with a notice, when one of these fields holds something that is not a real date (empty is fine). */
  const badDate = (...inputs) => {
    const bad = inputs.some((i) => String(i.value ?? '').trim() && !dayAt(i.value, false));
    if (bad) toast('Type the date as YYYY-MM-DD, for example 2026-12-10', true);
    return bad;
  };
  const dayValue = (iso) => { const t = new Date(iso ?? ''); return Number.isNaN(t.getTime()) ? '' : `${t.getFullYear()}-${String(t.getMonth() + 1).padStart(2, '0')}-${String(t.getDate()).padStart(2, '0')}`; };
  /** A window needs both ends. One date given: the other end is now, or 90 days on (as "must not go out before" does). */
  function dateWindow(from, until) {
    const a = dayAt(from, false), b = dayAt(until, true);
    if (!a && !b) return {};
    const start = a ?? new Date(now());
    return { earliestIso: start.toISOString(), latestIso: (b ?? new Date(start.getTime() + 90 * DAY)).toISOString() };
  }

  /**
   * A department's form. What is typed is kept on the server as a draft (saved a moment after the last change, or with
   * "Save draft"), so a reload, a new round or a closed tab does not lose it; submitting sends it, discarding drops it.
   */
  function formTitle(info, kind) {
    const two = FORM_KINDS.filter((k) => info.can.includes(k)).length > 1;
    return `${info.name} input${two ? ` — ${kind === 'release_window' ? 'timing' : 'required checks'}` : ''}`;
  }

  function constraintsForm(p, d, info, kind, lead = false) {
    const solid = lead ? 'lead' : null;
    const two = FORM_KINDS.filter((k) => info.can.includes(k)).length > 1;
    const box = h('div', { class: 'card form' }, h('h2', {}, formTitle(info, kind)),
      two ? h('p', { class: 'small muted', style: 'margin:0 0 6px' }, 'Send both before the last answer is in.') : null);
    const base = { proposalId: p.proposalId, expectedVersion: p.version, dept: d };
    const saved = kind ? p.drafts?.[d]?.[kind] : null;
    const onFile = kind && p.outcome?.reopened ? p.onFile?.[d]?.[kind] : null;
    // Where this draft came from, as the server recorded it (never read from the reason's text).
    const fc = saved?.fromComment;
    if (fc) box.append(h('div', { class: `small${fc.prefilled ? ' warn' : ''}`, role: 'note', style: 'margin:0 0 6px' },
      fc.prefilled ? 'Pre-filled by AI, read before sending: ' : fc.sample ? 'From the sample sentence: ' : 'From a checked comment: ',
      h('span', { 'data-wc': 'skip' }, `“${fc.quote}”`), fc.warnings && fc.warnings.length ? ` (the sentence ${fc.warnings.join('; ')})` : ''));
    // a new video starts from what this role sent last time; nothing is sent until the person presses the button.
    const last = !saved && !onFile && kind ? p.lastSent?.[d]?.[kind] : null;
    if (last) box.append(h('div', { class: 'small muted', style: 'margin:0 0 6px' }, 'Filled in from what this role sent last time. Check it, then submit.'));
    const f = saved?.fields || onFile || last || {};
    const rationale = h('input', { class: 'form-rationale', 'aria-label': 'Reason (optional)', placeholder: 'Reason (optional)', style: 'width:100%', value: f.rationale || '', maxlength: '1000' });
    // Approve in advance: when the plan meets this department's conditions it counts as this person's approval, so they
    // need not come back (not offered where a person must confirm, i.e. Legal). 2026-11-09 flow optimisation. Never ticked
    // for anyone: the person ticks it.
    const autoKey = `auto-${p.proposalId}-${d}`;
    const auto = info.humanConfirm || info.approver || p.signoffChain?.sequential ? null : keptTick(autoKey, h('input', { type: 'checkbox', checked: f.autoApprove === true || f.autoApprove === 'true' }));
    const autoBox = auto ? h('label', { class: 'small tickline' }, auto, ' Approve automatically if met') : null;
    // One form's drafts, whichever redraw made it: the timer, the save on its way and whether a send is running.
    const D = (S.drafting ??= { timers: new Map(), saves: new Map(), sending: new Set(), unsaved: new Set() });
    const fk = `${p.proposalId}:${d}:${kind}`;
    let spent = false; // sent from this form: a late event from its fields must not write the draft back
    const send = async (name, extra) => {
      if (D.sending.has(fk)) return null;
      D.sending.add(fk);
      clearTimeout(D.timers.get(fk));
      S.draftDirty = false;
      const typed = D.unsaved.delete(fk);
      const auto_ = Boolean(auto?.checked);
      const body = { ...base, rationale: rationale.value.trim() || undefined, ...(auto_ ? { autoApprove: true } : {}), ...extra };
      let r = null;
      try {
        const pending = D.saves.get(fk);
        if (pending) await pending; // a save already on its way lands first, and the send then removes that draft
        r = await act(name, body, auto_ ? 'Sent: you approve automatically if the plan meets it' : 'Sent');
        if (r) { spent = true; delete S.ticked?.[autoKey]; }
      } finally {
        D.sending.delete(fk);
      }
      if (!r && typed) { await store(false); await refresh(true); } // refused: what was typed is kept as a draft
      return r;
    };
    let gather = () => ({});
    let submitBtn = null;
    if (kind === 'release_window') {
      const URG = { hotfix: courseTeam() ? 'urgent (as soon as possible)' : 'hotfix (as soon as possible)', normal: 'normal', low: 'low', planned: 'planned (aim for the deadline)' };
      const urg = h('select', { 'aria-label': 'How soon?' }, ...Object.keys(URG).map((u) => h('option', { value: u, selected: u === (f.urgency || 'normal') }, URG[u])));
      const prep = h('input', { type: 'number', min: '1', max: '1440', placeholder: 'e.g. 72', style: 'width:8em', value: f.prepHours ?? '', 'aria-label': 'Preparation hours after release (optional)' });
      const dateField = (label, iso) => dateInput({ 'aria-label': `${label} (optional)`, value: dayValue(iso) });
      const from = dateField('Not before', f.earliestIso), until = dateField('Not after', f.latestIso);
      // Typed text is checked here too, so 0, -5 or 99999 is refused with a sentence instead of being dropped or sent on.
      const badPrep = () => { const v = prep.value.trim(); if (v === '') return false; const n = Number(v); if (Number.isFinite(n) && n >= 1 && n <= 1440) return false; toast('Preparation time must be from 1 to 1440 hours', true); return true; };
      const timing = () => ({ urgency: urg.value, ...dateWindow(from.value, until.value), ...(Number(prep.value) > 0 ? { prepHours: Math.round(Number(prep.value)) } : {}) });
      gather = timing;
      const dates = `dates-${p.proposalId}-${d}`;
      if (f.earliestIso || f.latestIso) openDrawer(dates);
      submitBtn = h('button', { class: solid, disabled: S.busy, onclick: () => (badDate(from, until) || badPrep() ? null : send('submitReleaseWindow', timing())) }, 'Submit timing');
      box.append(...[h('div', { class: 'form-inline' }, h('div', {}, h('label', {}, 'How soon?'), urg), h('div', {}, h('label', {}, 'Prep hours (optional)'), prep)),
        drawer(dates, {}, h('summary', { class: 'small' }, 'Dates (optional)'), h('div', { class: 'row' }, h('span', {}, 'Not before ', from), h('span', {}, 'Not after ', until)), h('div', { class: 'small muted' }, 'One date only: open for 90 days. Days are your local time; notices on the work item show UTC.')),
        rationale, autoBox].filter(Boolean));
    } else if (kind === 'required_checks') {
      const want = new Set(String(f.checks || '').split(',').filter(Boolean));
      const offered = new Set(offeredChecks().map((c) => c.key));
      const cb = cfg().checks.filter((c) => offered.has(c.key) || want.has(c.key)).map((c) => h('label', {}, h('input', { type: 'checkbox', value: c.key, checked: want.has(c.key) }), `${checkName(c.key)} (${c.durationHours}h)`));
      const blocking = h('input', { type: 'checkbox', checked: f.blocking === undefined ? true : f.blocking !== false && f.blocking !== 'false' });
      const keys = () => cb.map((l) => l.firstChild).filter((i) => i.checked).map((i) => i.value);
      gather = () => ({ checks: keys().join(','), blocking: blocking.checked });
      const fold = `checks-${p.proposalId}-${d}`;
      // a course team has a handful of checks, so the list starts open (and stays closed once the person closes it).
      if (courseTeam() && !(S.openedOnce ??= new Set()).has(fold)) { S.openedOnce.add(fold); openDrawer(fold); }
      submitBtn = h('button', { class: solid, disabled: S.busy, onclick: () => { if (keys().length) return send('submitRequiredChecks', { checks: keys().join(','), blocking: blocking.checked }); openDrawer(fold); return toast('Choose at least one check', true); } }, 'Submit checks');
      box.append(...[drawer(fold, { 'data-jump-open': fold }, h('summary', {}, `Choose checks${want.size ? ` (${want.size})` : ''}`), h('label', {}, 'Checks that must pass before release'), h('div', { class: 'checks' }, cb)),
        h('label', { class: 'tickline' }, h('span', {}, blocking, ' Must pass')), rationale, autoBox].filter(Boolean));
    } else if (kind === 'review_requirement') {
      const min = h('input', { type: 'number', min: 0, max: 1440, value: f.minReviewHours ?? 4, style: 'width:80px', 'aria-label': 'Minimum review hours' }), pref = h('input', { type: 'number', min: 0, max: 1440, value: f.preferredReviewHours ?? 24, style: 'width:80px', 'aria-label': 'Preferred review hours' });
      // The privacy review boxes belong to the general setup; a course team's release review is about the video.
      const privacy = !courseTeam();
      const gdpr = h('input', { type: 'checkbox', checked: f.gdprImpact === undefined ? privacy : f.gdprImpact === true || f.gdprImpact === 'true' }), dpia = h('input', { type: 'checkbox', checked: f.dpia === true || f.dpia === 'true' });
      gather = () => ({ minReviewHours: Number(min.value), preferredReviewHours: Number(pref.value), gdprImpact: gdpr.checked, dpia: dpia.checked });
      submitBtn = h('button', { class: solid, disabled: S.busy, onclick: () => send('submitReviewRequirement', { minReviewHours: Number(min.value), preferredReviewHours: Number(pref.value), gdprImpact: gdpr.checked, dpia: dpia.checked }) }, 'Submit review');
      box.append(...[h('div', { class: 'row' }, h('span', {}, 'Minimum review ', min, ' h'), h('span', {}, 'Preferred ', pref, ' h')), h('div', { class: 'small muted' }, 'Longer preferred review can move the release.'), privacy ? h('div', { class: 'checks' }, h('label', {}, gdpr, 'GDPR impact review'), h('label', { title: 'Data protection impact assessment' }, dpia, 'DPIA')) : null, rationale, autoBox].filter(Boolean));
    } else { box.append(h('p', { class: 'muted' }, partyWords('This department has no input form yet.'))); return box; }

    // ---- draft handling
    // Silent until there is something to say: a kept draft, one being kept, or one that failed.
    const status = h('span', { class: 'small muted', role: 'status' }, ...(saved ? ['Draft kept · ', named(who(saved.updatedBy)), ' · ', tm(saved.updatedAt)] : []));
    async function store(explicit) {
      clearTimeout(D.timers.get(fk));
      if (spent || D.sending.has(fk)) return;
      D.unsaved.delete(fk);
      const body = { proposalId: p.proposalId, dept: d, kind, rationale: rationale.value.trim() || undefined, ...gather() };
      const before = D.saves.get(fk); // saves of one form land in the order they were made
      const run = (async () => {
        if (before) await before;
        const r = await (explicit ? working(() => call('saveDraft', body)) : call('saveDraft', body)); // typing saves quietly
        S.draftDirty = false;
        if (r?.ok === false) { status.textContent = say(r.error) || 'Draft not saved'; if (explicit) toast(say(r.error), true); return; }
        status.textContent = r?.alreadySent ? 'Same as sent' : `Draft kept · ${fmt(new Date().toISOString())}`;
        if (explicit) toast(r?.alreadySent ? 'Same as sent: no draft needed' : 'Draft kept');
      })();
      D.saves.set(fk, run);
      try { await run; } finally { if (D.saves.get(fk) === run) D.saves.delete(fk); }
    }
    const dirty = () => {
      if (spent || D.sending.has(fk)) return;
      S.draftDirty = true; D.unsaved.add(fk); status.textContent = 'Keeping draft…';
      clearTimeout(D.timers.get(fk));
      D.timers.set(fk, setTimeout(() => store(false), 700));
    };
    // Discarding is held to the same order as sending: no save that is waiting or on its way may bring the draft back.
    async function discard() {
      if (D.sending.has(fk)) return;
      D.sending.add(fk);
      clearTimeout(D.timers.get(fk));
      D.unsaved.delete(fk);
      S.draftDirty = false;
      try {
        const pending = D.saves.get(fk);
        if (pending) await pending;
        if (await act('discardDraft', { proposalId: p.proposalId, dept: d, kind }, 'Draft discarded')) spent = true;
      } finally {
        D.sending.delete(fk);
      }
      if (spent) render(); // a fresh form: this one no longer keeps what is typed into it
    }
    const walk = (n) => { if (!n || typeof n !== 'object') return; if (/^(INPUT|SELECT|TEXTAREA)$/i.test(n.tagName || n.tag || '')) { if (n !== auto) { n.addEventListener('input', dirty); n.addEventListener('change', dirty); } } for (const k of n.children ? [...n.children] : n.kids || []) walk(k); };
    walk(box);
    box.append(h('div', { class: 'row draftrow' },
      submitBtn,
      h('button', { class: 'quiet', disabled: S.busy, onclick: () => store(true) }, 'Save draft'),
      saved ? h('button', { class: 'quiet', disabled: S.busy, onclick: discard }, 'Discard draft') : null,
      status));
    return box;
  }
  const cfg = () => S.board.config;

  function askForm(p, myDepts) {
    const others = p.requiredDepts.filter((d) => !myDepts.includes(d));
    if (!others.length) return null;
    const from = h('select', { 'aria-label': 'From' }, ...myDepts.map((d) => h('option', { value: d }, deptName(d)))), to = h('select', { 'aria-label': 'To' }, ...others.map((d) => h('option', { value: d }, deptName(d))));
    const ak = `ask-${p.proposalId}`;
    const q = required(kept(ak, h('textarea', { placeholder: 'Ask a clear question' })));
    const el = drawer(ak, { class: 'card' }, h('summary', {}, 'Ask a question'), h('div', { class: 'row' }, 'From', from, 'to', to), counted(q, 1000),
      h('button', { disabled: S.busy, onclick: () => q.value.trim() ? act('askDepartment', { proposalId: p.proposalId, fromDept: from.value, toDept: to.value, question: q.value.trim() }, 'Question sent').then(forget(ak)) : toast('Write a question first', true) }, 'Send question'));
    return { el, to, question: q };
  }

  function scopeForm(p, myDepts) {
    const c = cfg();
    const fixed = courseTeam();
    const addable = c.departments.filter((d) => !p.requiredDepts.includes(d.key)), removable = p.requiredDepts;
    const sel = (list, label) => h('select', { multiple: true, 'aria-label': label, size: Math.min(5, list.length || 1), style: 'min-width:140px' }, ...list.map((d) => h('option', { value: d.key ?? d }, d.name ?? deptName(d))));
    const add = fixed ? null : sel(addable, 'Bring in'), rem = fixed ? null : sel(removable.map((d) => ({ key: d, name: deptName(d) })), 'Take out');
    const hChk = h('select', { 'aria-label': 'Hand a check over' }, h('option', { value: '' }, 'No handover'), ...offeredChecks().map((k) => h('option', { value: k.key }, checkName(k.key))));
    const hFrom = h('select', { 'aria-label': 'Handover from' }, ...removable.map((d) => h('option', { value: d }, deptName(d)))), hTo = h('select', { 'aria-label': 'Handover to' }, ...removable.map((d) => h('option', { value: d }, deptName(d))));
    const sk = `scope-${p.proposalId}`;
    const reason = required(kept(sk, h('input', { placeholder: fixed ? 'Why should this check move?' : 'Why should the split of work change?', style: 'width:100%' })));
    const vals = (s) => (s ? [...s.selectedOptions].map((o) => o.value).join(',') : '');
    return drawer(sk, { class: 'card' }, h('summary', {}, fixed ? 'Hand over a check' : (courseTeam() ? 'Change roles' : 'Change departments')),
      h('div', { class: 'row' },
        add ? h('div', {}, h('label', {}, 'Bring in'), add) : null,
        rem ? h('div', {}, h('label', {}, 'Take out'), rem) : null,
        h('div', {}, h('label', {}, 'Hand a check over'), hChk, h('div', { class: 'small' }, 'from ', hFrom, ' to ', hTo))),
      h('label', {}, 'Reason *'), counted(reason, 500), h('p', { class: 'small muted' }, fixed ? 'Fixed five-role order: roles stay fixed; both roles in the handover must agree.' : (courseTeam() ? 'Every affected role must agree.' : 'All affected departments must agree.')),
      h('button', { disabled: S.busy, onclick: () => reason.value.trim() ? act('proposeScope', { proposalId: p.proposalId, expectedVersion: p.version, addDepts: vals(add), removeDepts: vals(rem), handover: hChk.value ? `${hChk.value}:${hFrom.value}>${hTo.value}` : '', reason: reason.value.trim(), dept: myDepts[0] }, 'Team change proposed').then(forget(sk)) : toast('Give a reason', true) }, 'Propose change'));
  }

  function scopeHistory(p) {
    if (!p.scope.length) return null;
    const SCOPE = { ACTIVE: ['Applied', 'green'], PROPOSED: ['Waiting', 'purple'], REJECTED: ['Refused', 'red'], EXPIRED: ['Expired', 'gray'], SUPERSEDED: ['Replaced', 'gray'] };
    const ANSWER = { ack: 'accepted', reject: 'refused' };
    return drawer(`scopehist-${p.proposalId}`, { class: 'card' }, h('summary', {}, `Team changes (${p.scope.length})`), ...p.scope.map((r) => {
      const ch = r.change, parts = [ch.add.length ? `add ${ch.add.map(deptName).join(', ')}` : '', ch.remove.length ? `remove ${ch.remove.map(deptName).join(', ')}` : '', ...ch.handover.map((m) => `${checkName(m.check)}: ${deptName(m.from)} → ${deptName(m.to)}`)].filter(Boolean).join(' · ');
      const [text, color] = SCOPE[r.status] || ['Changed', 'gray'];
      return h('div', { class: 'small', style: 'margin:6px 0' }, pill(`Change ${r.rev}: ${text}`, color), ` ${parts} — ${r.reason}`, r.answers.length ? h('span', { class: 'muted' }, `  (${r.answers.map((a) => `${deptName(a.dept)}: ${a.status === 'OPEN' ? 'waiting' : ANSWER[a.answer] ?? 'answered'}`).join('; ')})`) : null);
    }));
  }

  function createForm({ folded = false } = {}) {
    const c = cfg();
    const isCourse = courseTeam();
    const title = required(h('input', { placeholder: isCourse ? 'Which video is being released?' : 'What is being released?', style: 'width:100%', maxlength: '200' })), summary = h('textarea', { placeholder: 'Description (optional)', maxlength: '2000' });
    const boxes = c.departments.map((d) => h('label', {}, h('input', { type: 'checkbox', value: d.key, checked: isCourse ? true : ['engineering', 'security', 'legal'].includes(d.key), ...(isCourse ? { disabled: true } : {}) }), d.name));
    const seqKey = `seq-${S.board.issueKey}`;
    // The course team is always a chain (the server decides), so there is nothing to tick.
    const seqBox = isCourse ? h('input', { type: 'checkbox', checked: true }) : keptTick(seqKey, h('input', { type: 'checkbox', checked: false }));
    const seqRow = isCourse ? h('div', { class: 'small tickline' }, 'Roles approve one at a time, in order.') : h('label', { class: 'small tickline' }, seqBox, ' Sign off in order');
    const why = h('div', { class: 'small muted', style: 'margin-top:6px' });
    const reasons = (list, heading) => drawer('why-suggested', {}, h('summary', { class: 'small' }, heading), ...list.map((d) => h('div', { class: 'small muted' }, `${deptName(d.dept)} — ${d.because.join('; ')}`)));
    const suggest = async () => {
      const r = await working(() => call('getIssueContext', { issueKey: S.board.issueKey }));
      if (r.ok === false) { toast(say(r.error), true); return; }
      if (r.source !== 'jira-issue') { why.textContent = partyWords('No suggestions are available for this work item. Choose departments yourself.'); return; }
      const picked = new Set(r.suggestedDepts.map((d) => d.dept));
      if (!isCourse && (r.suggestedDepts.length >= 2 || picked.size)) { boxes.forEach((l) => { l.firstChild.checked = picked.has(l.firstChild.value); }); syncTiming(); }
      if (!title.value.trim() && r.nodes[0]?.label) title.value = r.nodes[0].label === '[withheld]' ? '' : r.nodes[0].label;
      why.replaceChildren(r.suggestedDepts.length ? reasons(r.suggestedDepts, 'Suggested from this Jira work item (advice)') : h('div', {}, partyWords('Nothing in this work item points to a particular department.')));
    };
    // Filled in from what the panel already read about this issue (2026-11-09 flow optimisation): the issue's summary as
    // the title and the suggested departments plus your own, so opening a proposal is usually one press. You can change it.
    const ctx = S.issueCtx;
    if (ctx?.source === 'jira-issue') {
      const label = ctx.nodes?.[0]?.label;
      if (label && label !== '[withheld]') title.value = label;
      const picked = new Set([...(ctx.suggestedDepts ?? []).map((d) => d.dept), ...S.board.me.departments]);
      if (!isCourse && picked.size >= 2) boxes.forEach((l) => { l.firstChild.checked = picked.has(l.firstChild.value); });
      if ((ctx.suggestedDepts ?? []).length) why.replaceChildren(reasons(ctx.suggestedDepts, 'Filled in from this Jira work item (advice)'));
    }
    // Your own department's timing can go with the request, so you need not come back for it: only when you tick it.
    const timingDept = S.board.me.departments.find((d) => (c.departments.find((x) => x.key === d)?.can ?? []).includes('release_window'));
    const alsoKey = `also-${S.board.issueKey}`;
    const alsoMine = timingDept ? keptTick(alsoKey, h('input', { type: 'checkbox', checked: false })) : null;
    // No advance approval in a sign-off chain: the line mentions it only while the chain box is not ticked.
    const timingNote = alsoMine ? h('span', {}) : null;
    const syncAutoNote = () => { if (timingNote) timingNote.textContent = ` Also send ${deptName(timingDept)}'s timing${seqBox.checked || inPerson(timingDept) ? '' : ' (auto-approves)'}`; };
    seqBox.addEventListener('change', syncAutoNote);
    syncAutoNote();
    const timingRow = alsoMine ? h('label', { class: 'small tickline' }, alsoMine, timingNote) : null;
    // Offered only while that department takes part: leaving it out hides the line and unticks it.
    const syncTiming = () => {
      if (!timingRow) return;
      const out = !boxes.some((l) => l.firstChild.value === timingDept && l.firstChild.checked);
      if (Boolean(timingRow.hidden) === out) return;
      timingRow.hidden = out;
      if (out) { alsoMine.checked = false; delete S.ticked?.[alsoKey]; }
    };
    boxes.forEach((l) => l.firstChild.addEventListener('change', syncTiming));
    syncTiming();
    const open = async () => {
      const ds = boxes.map((l) => l.firstChild).filter((i) => i.checked).map((i) => i.value);
      if (!title.value.trim() || ds.length < 2) { toast(isCourse ? 'Add a title and pick at least two roles' : 'Add a title and at least two departments', true); return; }
      const alsoSend = Boolean(alsoMine?.checked);
      const res = await act('createProposal', { title: title.value.trim(), summary: summary.value.trim(), requiredDepts: ds.join(','), ...(seqBox.checked ? { sequential: true } : {}) }, 'Request opened');
      if (res) { delete S.ticked?.[alsoKey]; delete S.ticked?.[seqKey]; }
      if (res?.proposalId && alsoSend && ds.includes(timingDept)) {
        const auto = !seqBox.checked && !inPerson(timingDept); // a named approver or a role that confirms in person approves each plan
        await act('submitReleaseWindow', { proposalId: res.proposalId, expectedVersion: res.version, dept: timingDept, urgency: 'normal', ...(auto ? { autoApprove: true } : {}) }, `Request opened and ${deptName(timingDept)}'s timing sent (normal${auto ? '; approves automatically if the plan meets it' : ''})`);
      }
    };
    return h('div', { class: folded ? null : 'card create' }, folded ? null : h('h2', {}, 'New release request'), h('label', {}, 'Title *'), title, h('label', {}, 'Description (optional)'), summary, h('label', {}, isCourse ? 'Roles *' : 'Departments *'), h('div', { class: 'checks' }, boxes), h('div', { class: 'row', style: 'margin-top:6px' }, isCourse ? null : h('button', { class: 'quiet', disabled: S.busy, onclick: suggest }, 'Suggest departments')), why,
      seqRow, timingRow, h('div', { style: 'margin-top:8px' }, h('button', { class: 'lead', disabled: S.busy || !S.board.me.departments.length, onclick: open }, 'Open request'), !S.board.me.departments.length ? h('span', { class: 'muted small' }, isCourse ? '  You need a role first.' : '  Join a department first.') : null));
  }

  /**
   * What a department can say when it cannot accept a plan. The choices follow what that department may
   * actually ask for (its capabilities), so Legal can ask for a longer review and Security for a missing check
   * instead of everyone being pushed into a timing objection. "Ask a person" needs no constraint at all.
   */
  function rejectForm(p, d, info, sol, reason) {
    const can = new Set(info.can || []);
    const checks = offeredChecks();
    const opts = [];
    // In a sign-off chain the usual "no" is about the work itself: send it back, keep every requirement as it is.
    const chained = Boolean(p.signoffChain?.sequential);
    if (chained) opts.push(['redo', 'The work needs to be redone']);
    if (can.has('required_checks') || can.has('review_requirement')) opts.push(['check', 'A check is missing']);
    if (can.has('review_requirement')) opts.push(['review', 'The review must be longer']);
    if (can.has('release_window')) opts.push(['later', 'It must not go out before…']);
    opts.push(['sooner', 'It must go out sooner']);
    opts.push(['person', 'I cannot accept this: ask a person to decide']);
    const kind = h('select', { 'aria-label': 'Change needed' }, ...opts.map(([v, l]) => h('option', { value: v }, l)));
    const hours = h('input', { type: 'number', min: 1, max: 720, value: 24, style: 'width:70px' });
    const check = h('select', { 'aria-label': 'Missing check' }, ...checks.map((c) => h('option', { value: c.key }, `${checkName(c.key)} (${c.durationHours}h)`)));
    const hoursBox = h('span', {}, h('span', { id: `rejlabel-${d}` }, ' hours'), ' ', hours);
    const sync = () => {
      const k = kind.value;
      check.style.display = k === 'check' ? '' : 'none';
      hoursBox.style.display = k === 'review' || k === 'later' || k === 'sooner' ? '' : 'none';
      hoursBox.firstChild.textContent = k === 'review' ? ' hours of review at least:' : k === 'later' ? ' hours from now at the earliest:' : ' I can wait at most (hours):';
    };
    kind.addEventListener('change', sync);
    sync();
    const submit = () => {
      const why = reason.value.trim();
      if (!why) return toast(chained ? 'Give a reason for sending it back' : 'Give a reason for rejecting', true);
      const k = kind.value;
      const n = Math.max(1, Math.min(720, Number(hours.value) || 24));
      const clear = forget(`rej-${p.proposalId}-${d}`);
      if (k === 'person') return act('requestEscalation', { proposalId: p.proposalId, reason: `${info.name}: ${why}` }, 'Sent to a person to decide').then(clear);
      let cs;
      if (k === 'check') cs = [{ kind: 'hard', type: 'required_check', key: check.value }];
      else if (k === 'review') cs = [{ kind: 'hard', type: 'review_duration', min_hours: n, preferred_hours: n }];
      // server time (now()), not this browser's clock; the server keeps the department's own latest date if earlier
      else if (k === 'later') cs = [{ kind: 'hard', type: 'release_window', earliest: new Date(now() + n * 3600e3).toISOString(), latest: new Date(now() + 90 * 86400e3).toISOString() }];
      else if (k === 'redo') cs = [{ kind: 'soft', type: 'release_asap', horizon_hours: 96, weight: 0.1 }];
      else cs = [{ kind: 'soft', type: 'release_asap', horizon_hours: n, weight: 0.5 }];
      return act('signOff', { proposalId: p.proposalId, solutionId: sol, dept: d, decision: 'reject', reason: why, expectedVersion: p.version, newConstraintsJson: JSON.stringify(cs) }, chained ? 'Sent back. Approvals wait for the new work, then start again at step 1.' : 'Sent back. A new plan is being calculated.').then(clear);
    };
    const go = h('button', { class: 'danger', disabled: S.busy, onclick: submit }, chained ? 'Send back' : 'Reject');
    return h('div', { class: 'row', style: 'margin-top:6px' }, kind, check, hoursBox, go, needsReason(reason, go, 'Write the reason first.'));
  }

  // -------- All releases (across all issues): one sentence, three numbers that filter, a lane per release, what needs you
  /** Open one release: here when it is this issue's, else its own issue in Jira. */
  function openRelease(x) {
    if (x.issueKey === S.board?.issueKey) { S.tab = 'board'; S.selected = x.proposalId; S.section = 'now'; return refresh(true); }
    if (openIssue) return Promise.resolve(openIssue(x.issueKey, x.proposalId)).catch(() => toast(`Open ${x.issueKey} in Jira`, true));
    return toast(`Open ${x.issueKey} in Jira`);
  }
  const DOT = { in: ['✓', 'done'], owed: ['…', 'owes'], nobody: ['!', 'nobody listed'], draft: ['✎', 'draft'], rejected: ['×', 'said no'], none: ['–', 'sent nothing'], queued: ['–', 'not its turn'], unknown: ['–', 'not read'] };
  const SHORT = (key) => {
    const words = deptName(key).split(/\s+/).filter((w) => /[A-Za-z0-9]/.test(w));
    return words.length > 1 ? words.map((w) => w[0]).join('').slice(0, 3).toUpperCase() : deptName(key).slice(0, 3);
  };
  const SLOT = 26;
  /** One department's circle, the same shape in a lane and in the legend. */
  const DOT_MARK = { nobody: '!', draft: '✎', rejected: '×', in: '✓', none: '–', queued: '–' };
  const dotShape = (state, x, ...kids) => [svgEl('circle', { cx: x, cy: 10, r: 7, class: `dot-${state}` }, ...kids),
    DOT_MARK[state] ? svgEl('text', { x, y: 14, 'text-anchor': 'middle', class: `dotmarkt dotmark-${state}` }, DOT_MARK[state]) : null].filter(Boolean);
  const LANE_WORD = { decided: 'decided', proposed: 'proposed', stuck: 'stuck', infeasible: 'no fit' };
  const diamondClass = (r) => `diamond${r.decided ? ' decided' : ''}${r.stuck ? ' late' : ''}`;
  const diamondWord = (r) => `${r.decided ? 'decided' : 'proposed'} release${r.stuck ? ', stuck' : ''}`;
  /** The legend draws what the chart draws, and only what is on it now. */
  function routeKey(rows, departments = []) {
    const key = (shape, word) => h('span', {}, shape, ' ', word);
    const states = ['in', 'owed', 'nobody', 'draft', 'rejected', 'none'].filter((s) => rows.some((r) => r.dots.some((x) => x.state === s || (s === 'none' && x.state === 'unknown'))));
    // A line of no length (a release that is now or past) is not on the chart; each kind of diamond has its own entry.
    const lines = Object.keys(LANE_WORD).filter((k) => rows.some((r) => r.line.kind === k && r.line.to > 0));
    const diamonds = [...new Map(rows.filter((r) => r.diamond != null).map((r) => [diamondClass(r), diamondWord(r)]))].sort((a, b) => a[1].localeCompare(b[1]));
    // Only initials need spelling out; a cut-off single word ("Eng") already reads.
    const initials = departments.filter((k) => deptName(k).split(/\s+/).filter((w) => /[A-Za-z0-9]/.test(w)).length > 1).map((k) => `${SHORT(k)} = ${deptName(k)}`);
    return h('div', { class: 'graphkey small muted' },
      initials.length ? h('span', { class: 'initials' }, ...initials.map((x) => h('span', {}, x))) : null,
      ...states.map((s) => key(svgEl('svg', { class: 'dots keyshape', viewBox: '0 0 20 20', width: 16, height: 16, 'aria-hidden': 'true' }, ...dotShape(s, 10)), (DOT[s] ?? DOT.unknown)[1])),
      ...lines.map((k) => key(svgEl('svg', { class: 'keyshape', viewBox: '0 0 24 12', width: 24, height: 12, 'aria-hidden': 'true' }, svgEl('line', { x1: 1, x2: 23, y1: 6, y2: 6, class: `lane-${k}` }), k === 'stuck' ? svgEl('circle', { cx: 18, cy: 6, r: 4, class: 'lane-stop' }) : null), LANE_WORD[k])),
      ...diamonds.map(([cls, word]) => key(svgEl('svg', { class: 'keyshape', viewBox: '0 0 14 14', width: 14, height: 14, 'aria-hidden': 'true' }, svgEl('path', { d: 'M7 1 L13 7 L7 13 L1 7Z', class: cls })), word)));
  }
  function dotRow(row, departments) {
    const states = new Map(row.dots.map((x) => [x.dept, x.state]));
    const label = departments.filter((k) => states.has(k)).map((k) => `${deptName(k)}: ${(DOT[states.get(k)] ?? DOT.unknown)[1]}`).join('; ');
    return svgEl('svg', { class: 'dots', viewBox: `0 0 ${departments.length * SLOT} 20`, width: departments.length * SLOT, height: 20, role: 'img', 'aria-label': label },
      ...departments.flatMap((key, i) => {
        const state = states.get(key);
        const x = i * SLOT + SLOT / 2;
        if (!state) return [];
        return dotShape(state, x, svgEl('title', {}, `${deptName(key)}: ${(DOT[state] ?? DOT.unknown)[1]}`));
      }));
  }
  /** Today at the left; the line runs to the release diamond. A stuck line stops half way and says why on it. Without a
   * date there is nothing to place on the axis: the lane says "no date" instead of drawing one. */
  function laneOf(row, ticks) {
    const pct = (v) => `${Math.round(v * 1000) / 10}%`;
    const { kind, to } = row.line;
    // Words only for what is wrong or missing; a normal lane is told by its line (the picture's description says it in words).
    const why = [row.stuck || row.infeasible || row.followUp ? row.status : null, kind === 'nodate' ? 'no date' : null].filter(Boolean).join(' · ');
    return svgEl('svg', { class: 'lane', width: '100%', height: 22, role: 'img', 'aria-label': `${row.status}${row.releaseAt ? `, release ${fmt(row.releaseAt)}` : ', no release date yet'}` },
      svgEl('line', { x1: '0%', x2: '100%', y1: 11, y2: 11, class: 'lane-axis' }),
      ...ticks.map((v) => svgEl('line', { x1: pct(v), x2: pct(v), y1: 8, y2: 14, class: 'lane-axis' })),
      kind === 'nodate' ? null : svgEl('line', { x1: '0%', x2: pct(to), y1: 11, y2: 11, class: `lane-${kind}` }),
      kind === 'stuck' ? svgEl('circle', { cx: pct(to), cy: 11, r: 5, class: 'lane-stop' }) : null,
      row.diamond != null ? svgEl('svg', { x: pct(Math.min(row.diamond, 0.97)), y: 11, overflow: 'visible' }, svgEl('path', { d: 'M0 -6 L6 0 L0 6 L-6 0Z', class: diamondClass(row) }, svgEl('title', {}, `Release ${fmt(row.releaseAt)}`))) : null,
      why ? svgEl('text', { x: pct(kind === 'nodate' ? 0.03 : Math.min(to + 0.04, 0.5)), y: 9, 'text-anchor': kind === 'infeasible' ? 'middle' : 'start', class: `halo lanewhy${row.stuck || row.infeasible ? ' bad' : ''}` }, why) : null);
  }
  /** The time left in a few characters, for a column that is already about time. */
  const left = (iso) => rel(iso).replace(/^due in /, 'Due in ').replace(/^overdue (.+)$/, 'Overdue $1');
  /** Two urgency levels only: past the due time, and due within a day. Everything else is plain. */
  const urgency = (n) => (n.late ? 'late' : n.dueAt && Date.parse(n.dueAt) - now() < DAY ? 'soon' : '');
  function miniRelay(r, departments, holder) {
    const states = new Map(r.dots.map((x) => [x.dept, x.state]));
    const ks = departments.filter((k) => states.has(k));
    const word = (k) => relayMark(r, k, states.get(k));
    return h('ol', { class: 'mrl', role: 'img', 'aria-label': ks.map((k, i) => `${i + 1} ${deptName(k)}: ${word(k)[1]}`).join('; ') },
      ...ks.map((k) => {
        const [cls, said] = word(k), name = who(holder(k));
        return h('li', { class: `mrl-${cls}`, title: `${deptName(k)} · ${name} · ${said}` }, cls === 'done' ? icon('check') : h('span', { 'data-wc': 'skip' }, initials(name)));
      }));
  }
  /** The key draws only what the list draws now. */
  function relayKey(rows) {
    const used = new Set(rows.flatMap((r) => r.dots.map((x) => relayMark(r, x.dept, x.state)[0])));
    const key = (cls, said) => (used.has(cls) ? h('span', {}, h('i', { class: `mrl-k mrl-${cls}`, 'aria-hidden': 'true' }), said) : null);
    const lines = Object.keys(LANE_WORD).filter((k) => rows.some((r) => r.line.kind === k && r.line.to > 0));
    const diamonds = [...new Map(rows.filter((r) => r.diamond != null).map((r) => [diamondClass(r), diamondWord(r)]))];
    return h('div', { class: 'graphkey small muted' },
      key('done', 'signed'), key('turn', 'current turn'), key('draft', 'draft'), key('back', 'sent back'), key('stop', 'nobody listed'), key('wait', 'not yet'),
      ...lines.map((k) => h('span', {}, svgEl('svg', { class: 'keyshape', viewBox: '0 0 24 12', width: 24, height: 12, 'aria-hidden': 'true' }, svgEl('line', { x1: 1, x2: 23, y1: 6, y2: 6, class: `lane-${k}` }), k === 'stuck' ? svgEl('circle', { cx: 18, cy: 6, r: 4, class: 'lane-stop' }) : null), ' ', LANE_WORD[k])),
      ...diamonds.map(([cls, said]) => h('span', {}, svgEl('svg', { class: 'keyshape', viewBox: '0 0 14 14', width: 14, height: 14, 'aria-hidden': 'true' }, svgEl('path', { d: 'M7 1 L13 7 L7 13 L1 7Z', class: cls })), ' ', said)));
  }
  function upcomingView() {
    const u = S.upcoming;
    if (!u) return [h('p', { class: 'muted', role: 'status' }, 'Reading all releases…')];
    if (u.error) return [h('div', { class: 'banner error', role: 'alert' }, `${u.error} `, h('button', { disabled: S.busy, onclick: () => refresh(true) }, 'Retry'))];
    const m = routeModel(u, now(), { filter: S.filter, limit: S.allRows ? 100 : ROUTE_LIMIT });
    const recent = (u.recent ?? []).length ? h('div', { class: 'recent', role: 'region', 'aria-label': 'Recently released' }, h('h3', {}, 'Recently released'),
      h('ul', { class: 'small' }, ...u.recent.map((r) => h('li', {}, named(r.issueKey), ' · ', h('span', { 'data-wc': 'skip' }, r.title), ' · ', r.label, ' · ', tm(r.releaseAt, fmtDay(r.releaseAt)))))) : null;
    if (!m.counts.total) return [h('div', { class: 'card overview' }, h('h2', {}, 'No open releases'), h('p', { class: 'small' }, 'Open one from a Jira work item.'), recent)];
    const stat = (key, label, n) => h('button', { class: 'stat', 'aria-pressed': S.filter === key, onclick: () => { S.filter = S.filter === key ? 'all' : key; render(); } }, h('span', {}, label), h('b', {}, String(n)));
    const departments = [...(S.board.config.departments ?? []).map((x) => x.key).filter((k) => m.departments.includes(k)), ...m.departments.filter((k) => !S.board.config.departments.some((x) => x.key === k))];
    const axis = h('div', { class: 'route axis small muted' }, h('span', { class: 'rt' }),
      svgEl('svg', { class: 'dots', viewBox: `0 0 ${departments.length * SLOT} 16`, width: departments.length * SLOT, height: 16, role: 'img', 'aria-label': `${partyWords('Department')} columns: ${departments.map(deptName).join(', ')}` },
        ...departments.map((k, i) => svgEl('text', { x: i * SLOT + SLOT / 2, y: 12, 'text-anchor': 'middle' }, SHORT(k), svgEl('title', {}, deptName(k))))),
      h('span', { class: 'timeaxis' },
        h('span', { class: 'ends' }, h('span', {}, 'Today'), h('time', { datetime: new Date(m.end).toISOString() }, fmtDay(new Date(m.end).toISOString()))),
        svgEl('svg', { class: 'ticks', width: '100%', height: 6, 'aria-hidden': 'true' }, ...m.ticks.map((v) => svgEl('line', { x1: `${Math.round(v * 1000) / 10}%`, x2: `${Math.round(v * 1000) / 10}%`, y1: 0, y2: 6, class: 'tick' })))));
    const rows = m.rows.map((r) => h('li', { class: `route${r.stuck || r.infeasible ? ' stuck' : ''}${r.mine ? ' mine' : ''}` },
      h('div', { class: 'rt' }, h('button', { class: 'rowopen', 'data-wc': 'skip', onclick: () => openRelease(r) }, r.title),
        h('div', { class: 'small muted' }, named(r.issueKey), r.stuck || r.infeasible || r.followUp ? null : h('span', { class: r.state === 'SCOPE_PENDING' ? 'bad' : 'sr-only' }, ` · ${r.status}`), r.releaseAt ? [' · ', tm(r.releaseAt, fmtDay(r.releaseAt))] : null)),
      dotRow(r, departments), laneOf(r, m.ticks)));
    const needs = m.needs.map((n) => h('li', { class: `need${urgency(n) ? ` u-${urgency(n)}` : ''}` },
      h('div', { class: `needdue${n.late ? ' late' : ''}${urgency(n) === 'soon' ? ' soon' : ''}` }, n.dueAt ? h('span', { 'data-due': n.dueAt, 'data-short': 'yes', title: utc(n.dueAt) }, left(n.dueAt)) : h('span', { class: 'muted' }, h('span', { 'aria-hidden': 'true' }, '–'), h('span', { class: 'sr-only' }, 'no due date')),
        n.used == null ? null : h('span', { class: 'meter', 'aria-hidden': 'true' }, h('i', { style: `width:${Math.round(n.used * 100)}%` }))),
      h('div', { class: 'needtitle' }, named(n.title, 'strong'), h('div', { class: 'small muted' }, named(n.issueKey))),
      h('button', { class: 'textaction', onclick: () => openRelease(n) }, n.action)));
    const cell = (r, key) => { const x = r.dots.find((y) => y.dept === key); if (!x) return h('td', { class: 'muted' }, h('span', { 'aria-hidden': 'true' }, ''), h('span', { class: 'sr-only' }, 'not part')); const [mark, word] = DOT[x.state] ?? DOT.unknown; return h('td', { class: `cell-${x.state}` }, h('span', { 'aria-hidden': 'true' }, mark), h('span', { class: 'sr-only' }, word)); };
    const names = keyNames();
    const table = drawer('upcoming-table', { class: 'card' }, h('summary', {}, 'Table view'),
      h('div', { class: 'scroll' }, h('table', {}, h('caption', { class: 'sr-only' }, 'All releases'),
        h('thead', {}, h('tr', {}, ['Release', 'Status', 'Release date', 'Reply due', ...departments.map(deptName)].map((t) => h('th', { scope: 'col' }, t)))),
        h('tbody', {}, m.rows.map((r) => h('tr', {},
          h('td', {}, h('strong', { 'data-wc': 'skip' }, r.title), ' ', named(r.issueKey)),
          h('td', {}, r.status, r.reason ? h('div', { class: 'small muted' }, firstSentence(r.reasonByPerson ? r.reason : plainText(localSentence(r.reason), names))) : null),
          h('td', {}, r.releaseAt ? tm(r.releaseAt) : h('span', { class: 'muted' }, 'not planned')),
          h('td', {}, r.dueAt ? tm(r.dueAt) : h('span', { class: 'muted' }, 'no deadline')),
          ...departments.map((k) => cell(r, k))))))));
    // Moving a release earlier voids every signature, so it is previewed first and confirmed with a second press.
    const moveKey = (id) => `move-${id}`;
    const moveEarlier = async (r, raw) => {
      const key = moveKey(r.proposalId);
      const payload = { proposalId: r.proposalId, expectedVersion: raw.version, earlierHours: 12 };
      if (S.armed === key) { S.armed = null; S.moveInfo = null; render(); return act('rescheduleEarlier', payload, 'Release moved earlier'); }
      S.busy = true; render();
      const pre = await working(() => call('previewRescheduleEarlier', { proposalId: r.proposalId, earlierHours: 12 }));
      S.busy = false;
      if (pre?.ok === false) { toast(say(pre.error), true); render(); return null; }
      if (!pre?.feasible) { toast(pre?.message ? `Not moved: ${plainText(pre.message)}` : 'This release cannot move earlier.', true); render(); return null; }
      const text = `${fmt(pre.previousReleaseAt)} → ${fmt(pre.newReleaseAt)} (${pre.movedHours}h earlier). ${pre.willVoid ? `${pre.willVoid} sign-off(s) will be voided and ` : ''}${pre.sequential ? 'the sign-off restarts at step 1.' : 'approvals are asked for again.'}${pre.replacesPmEarliest ? ` The PM’s own earliest time (${fmt(pre.replacesPmEarliest)}) is replaced.` : ''}${pre.replacesPmTarget ? ' The PM’s aim of a buffer before the deadline is replaced by “as early as allowed”.' : ''}${pre.dueDateIsLatest ? ' The Jira due date is kept as the latest time because of the PM’s preparation time.' : ''} Press Confirm move to go ahead.`;
      S.armed = key; S.moveInfo = { key, text }; render();
      setTimeout(() => { if (S.armed === key) { S.armed = null; S.moveInfo = null; render(); } }, 20000);
      return null;
    };
    // Course team (design 2026-12-04): one list. Each row says where the video is with the same words and shapes as its
    // own page; the PM's pace, leave and Move earlier sit on the row, and what needs this person is a button on its row.
    if (courseTeam()) {
      const byId = new Map((u.items || []).map((x) => [x.proposalId, x]));
      const me = S.board?.me;
      const canMove = Boolean(me?.isAdministrator || ['pm_review', 'pm_final'].some((d) => (me?.departments || []).includes(d)));
      const needOf = new Map(m.needs.map((n) => [n.proposalId, n]));
      const cover = S.board?.cover ?? { deputy: null, active: [] };
      const holder = (k) => (cover.deputy && (cover.active ?? []).includes(k) ? cover.deputy : (S.board?.people?.[k] ?? [])[0]);
      const chip = (key, label, n) => h('button', { class: 'chip', 'aria-pressed': S.filter === key, onclick: () => { S.filter = S.filter === key ? 'all' : key; render(); } }, label, ' ', h('b', {}, String(n)));
      const waitOn = Array.isArray(u.waitingByRole) && u.waitingByRole.length
        ? h('div', { class: 'waiton', role: 'region', 'aria-label': 'Waiting on by role' }, h('h3', {}, 'Waiting on'),
          h('ul', {}, ...u.waitingByRole.map((w) => h('li', {},
            h('span', { class: 'wo-name' }, w.name || deptName(w.dept)),
            h('span', { class: 'wo-boxes', 'aria-hidden': 'true' }, ...Array.from({ length: Math.min(w.count, 12) }, () => h('i', {}))),
            h('span', { class: 'small muted' }, `${w.count} ${w.count === 1 ? 'video' : 'videos'}${w.longestWaitHours >= 1 / 60 ? ` · longest ${spanWords(w.longestWaitHours * 3600000)}` : ''}`)))))
        : null;
      const rowsC = m.rows.map((r) => {
        const raw = byId.get(r.proposalId) || {};
        const cur = raw.currentStep;
        const need = needOf.get(r.proposalId);
        const status = r.stuck || r.infeasible || r.followUp ? r.status
          : r.mine ? 'Your turn'
            : cur ? `Waiting on ${who(holder(cur.dept))} · step ${cur.step} of ${cur.total}` : r.status;
        const pace = milestonePill(raw.milestonePace);
        const canShift = canMove && raw.state === 'PENDING_SIGNOFF' && raw.milestonePace?.status === 'ahead';
        const armed = S.armed === moveKey(r.proposalId);
        const extras = [
          pace ? pill(pace[0], pace[1]) : null,
          ...(raw.leaveImpact ? raw.leaveImpact.split('; ').map((x) => pill(x, x.includes('deputy') ? 'purple' : 'amber')) : []),
          canShift ? h('button', { class: 'quiet', disabled: S.busy, onclick: () => moveEarlier(r, raw) }, armed ? 'Confirm move' : 'Move up to 12h earlier…') : null,
        ].filter(Boolean);
        return h('li', { class: `crow${r.stuck || r.infeasible ? ' stuck' : ''}${r.mine ? ' mine' : ''}` },
          h('div', { class: 'crow-top' },
            h('div', { class: 'crow-title' }, h('button', { class: 'rowopen', 'data-wc': 'skip', onclick: () => openRelease(r) }, r.title),
              h('div', { class: `small ${r.stuck || r.infeasible ? 'bad' : r.mine ? 'accent' : 'muted'}` }, named(r.issueKey), ' · ', status)),
            miniRelay(r, departments, holder),
            h('div', { class: 'crow-rel' }, r.releaseAt ? tm(r.releaseAt, fmtDay(r.releaseAt)) : h('span', { class: 'muted' }, 'No date')),
            need ? h('button', { class: 'textaction', onclick: () => openRelease(need) }, need.action) : null),
          laneOf(r, m.ticks),
          extras.length || armed ? h('div', { class: 'crow-extra row' }, ...extras) : null,
          armed && S.moveInfo?.key === moveKey(r.proposalId) ? h('div', { class: 'small', role: 'note' }, S.moveInfo.text) : null);
      });
      const axisC = h('div', { class: 'crow-axis small muted', 'aria-hidden': 'true' }, h('span', {}, 'Today'), h('span', {}, fmtDay(new Date(m.end).toISOString())));
      return [h('div', { class: 'card overview', role: 'region', 'aria-label': 'All releases' },
        h('h2', { class: 'verdict' }, h('strong', {}, `${m.counts.moving} open ${m.counts.moving === 1 ? 'release' : 'releases'}`), ' ', h('span', { class: 'muted' }, m.counts.stuck ? `· ${m.counts.stuck} stuck` : '· none stuck')),
        h('div', { class: 'chips', role: 'group', 'aria-label': 'Show only' }, chip('mine', 'Needs you', m.counts.mine), chip('stuck', 'Stuck', m.counts.stuck), chip('soon', 'In 7 days', m.counts.soon),
          S.filter !== 'all' ? h('button', { class: 'quiet', onclick: () => { S.filter = 'all'; render(); } }, 'Show all') : null),
        waitOn,
        h('div', { class: 'crows' }, axisC, h('ul', { 'aria-label': 'Releases' }, ...rowsC)),
        rowsC.length ? relayKey(m.rows) : h('p', { class: 'small muted' }, 'None match.'),
        m.more || u.truncated && !S.allRows ? h('div', { class: 'row' }, m.more ? h('button', { class: 'quiet', onclick: () => { S.allRows = true; render(); } }, 'Show more') : h('span', { class: 'small muted' }, 'First 100 shown')) : null,
        recent),
      table];
    }
    return [h('div', { class: 'card overview', role: 'region', 'aria-label': 'All releases' },
      h('h2', { class: 'verdict' }, h('strong', {}, `${m.counts.moving} open ${m.counts.moving === 1 ? 'release' : 'releases'}`), ' ', h('span', { class: 'muted' }, m.counts.stuck ? `· ${m.counts.stuck} blocked` : '· none blocked', m.counts.decided ? ` · ${m.counts.decided} decided` : '')),
      h('div', { class: 'stats', role: 'group', 'aria-label': 'Show only' }, stat('stuck', 'Stuck', m.counts.stuck), stat('mine', 'I owe', m.counts.mine), stat('soon', 'In 7 days', m.counts.soon)),
      S.filter !== 'all' ? h('div', { class: 'row filterbar', role: 'status' }, h('span', { class: 'small' }, `Showing only: ${({ stuck: 'Stuck', mine: 'I owe', soon: 'In 7 days' })[S.filter] ?? S.filter}`), h('button', { class: 'quiet', onclick: () => { S.filter = 'all'; render(); } }, 'Show all')) : null,
      // What waits for this person comes before the chart; each line is a button to it.
      needs.length ? h('div', { class: 'needs' }, h('h3', {}, 'Needs you', h('span', { class: 'muted' }, ` (${needs.length})`)), h('ul', {}, ...needs)) : h('p', { class: 'small muted' }, 'Nothing needs you.'),
      Array.isArray(u.waitingByRole) && u.waitingByRole.length
        ? h('div', { class: 'waiting-roles', role: 'region', 'aria-label': 'Waiting on by role' },
            h('h3', {}, 'Waiting on'),
            h('ul', { class: 'row' }, ...u.waitingByRole.map((w) => h('li', { class: 'pill p-gray' }, `${w.name || deptName(w.dept)}: ${w.count}${w.longestWaitHours ? ` · ${Math.round(w.longestWaitHours)}h` : ''}`))))
        : null,
      h('div', { class: 'routes' }, axis, h('ul', { 'aria-label': 'Releases' }, ...rows)),
      routeKey(m.rows, departments),
      rows.length ? null : h('p', { class: 'small muted' }, 'None match.'),
      m.more || u.truncated && !S.allRows ? h('div', { class: 'row' }, m.more ? h('button', { class: 'quiet', onclick: () => { S.allRows = true; render(); } }, 'Show more') : h('span', { class: 'small muted' }, 'First 100 shown')) : null,
      recent),
      table].filter(Boolean);
  }

  // -------- Response windows and delegation
  const mins = (m) => (m % 1440 === 0 ? `${m / 1440}d` : m % 60 === 0 ? `${m / 60}h` : `${m} min`); // "4h" like the plan and the explanation
  /** A person is picked by name; the account id is carried along and never shown. */
  function personPicker(key, label, button = 'Find') {
    const q = kept(`${key}-q`, h('input', { 'aria-label': label, placeholder: label }));
    const found = h('div', { class: 'small found' });
    const selected = () => { const x = S.picked.get(key); found.replaceChildren(...(x ? [h('span', {}, 'Selected: ', named(x.name))] : [])); };
    selected();
    const look = async () => {
      const r = await working(() => call('searchUsers', { query: q.value.trim() }));
      if (r.ok === false) return toast(say(r.error), true);
      found.replaceChildren(...(r.users.length ? r.users.map((u) => h('div', {}, h('a', { href: '#', 'data-wc': 'skip', onclick: (e) => { e.preventDefault(); S.picked.set(key, { id: u.accountId, name: u.displayName }); selected(); } }, u.displayName))) : [h('span', { class: 'muted' }, 'Nobody found')]));
      return null;
    };
    return {
      el: h('div', { class: 'person' }, h('div', { class: 'row' }, q, h('button', { disabled: S.busy, onclick: look }, button)), found),
      id: () => S.picked.get(key)?.id ?? null,
      done: (r) => { if (r) { S.picked.delete(key); delete S.typed?.[`${key}-q`]; render(); } return r; },
    };
  }
  /** Run `fn` with the person picked in `picker`, or say that one has to be picked. */
  const withPerson = (picker, fn) => () => (picker.id() ? fn(picker.id()).then(picker.done) : toast('Search a name and pick a person first', true));

  function clockCard() {
    const c = cfg().clock || {};
    return drawer('clock', { class: 'card' }, h('summary', {}, 'Response windows'),
      h('p', { class: 'small' }, `Collect ${mins(c.collectMinutes)} · approve ${mins(c.signoffMinutes)} · team change ${mins(c.scopeMinutes)}.`),
      h('div', { class: 'row' },
        h('button', { disabled: S.busy, 'aria-pressed': c.preset === 'business', onclick: () => act('setClock', { preset: 'business' }, 'Business windows set (48h / 24h / 8h)') }, 'Business: 48h / 24h / 8h'),
        h('button', { disabled: S.busy, 'aria-pressed': c.preset === 'demo', onclick: () => act('setClock', { preset: 'demo' }, 'Demo windows set (30 / 15 / 15 min)') }, 'Demo: 30 / 15 / 15 min')),
      h('p', { class: 'small muted' }, 'New deadlines only. Halfway, those who owe are mentioned once; at the deadline a person decides.'),
      courseTeam() ? h('p', { class: 'small muted' }, 'A fixed sign-off order is different: it stays open until the release work has to start. The approve window sets how far ahead a request with no date is planned.') : null);
  }

  function delegateCard(me) {
    if (!me.departments.length && !me.actingFor?.length && !me.isAdministrator) return null;
    // An administrator may name a stand-in for somebody else (the only way one is set for a department confirmed in person).
    const forWhom = me.isAdministrator ? personPicker('standfor', 'For: a person (empty = you)') : null;
    const picker = personPicker('standin', 'Stand-in: search a person by name');
    const hours = h('select', { 'aria-label': 'For how long' }, ...[[24, '1 day'], [72, '3 days'], [168, '1 week'], [336, '2 weeks']].map(([v, l]) => h('option', { value: v, selected: v === 72 }, l)));
    // Every course role is approved by a person, so only an administrator can name its stand-in: no button that must fail.
    const inPersonRole = !me.isAdministrator && me.departments.some((d) => cfg().departments.find((x) => x.key === d)?.humanConfirm);
    return drawer('away', { class: 'card' }, h('summary', {}, 'While you are away'),
      me.actingFor?.length ? h('p', { class: 'small' }, 'You also act for: ', ...me.actingFor.map((a) => h('span', {}, named(who(a.from)), ' until ', tm(a.until), ' '))) : null,
      me.delegate
        ? h('div', { class: 'row' }, h('span', { class: 'small' }, 'Your roles are handed to ', named(who(me.delegate.to)), ' until ', tm(me.delegate.until), '.'), h('button', { disabled: S.busy, onclick: () => act('clearDelegate', {}, 'Delegation ended') }, 'End now'))
        : null,
      inPersonRole ? h('p', { class: 'small' }, 'Your approval must come from a person, so ask a Concordia administrator to name your stand-in.', courseTeam() ? ' The PM has a deputy instead, who takes over during announced leave.' : '')
        : me.delegate && !forWhom ? null
          : h('div', {}, forWhom?.el, picker.el, h('div', { class: 'row', style: 'margin-top:6px' }, hours, h('button', { disabled: S.busy, onclick: withPerson(picker, (id) => { const from = forWhom?.id(); return act('setDelegate', { toAccountId: id, ...(from ? { fromAccountId: from } : {}), hours: Number(hours.value) }, 'Stand-in set').then((r) => { forWhom?.done(r); return r; }); }) }, 'Set stand-in'))),
      h('p', { class: 'small muted' }, 'Ends by itself. Their actions are recorded under their name.'));
  }

  // Teamwork Graph: hand one of your Atlassian teams a department in one step (its members, at most 25).
  function teamAssignCard(me) {
    const teams = Array.isArray(me?.teams) ? me.teams.filter((t) => t?.id && t?.name) : [];
    // Empty state instead of a card that silently disappears.
    if (!teams.length) return drawer('teams', { class: 'card' }, h('summary', {}, 'Assign from your teams'), h('p', { class: 'small muted' }, 'No teams found for you yet.'));
    const team = h('select', { 'aria-label': 'Team' }, ...teams.map((t) => h('option', { value: t.id }, t.name)));
    const dept = h('select', { 'aria-label': partyWords('Department') }, ...cfg().departments.map((d) => h('option', { value: d.key }, d.name)));
    // A team named after a department (a "Legal" team) starts with that department chosen; the administrator can change it.
    const match = () => { const n = (teams.find((t) => t.id === team.value)?.name || '').toLowerCase(); const d = cfg().departments.find((x) => n.includes(x.key) || n.includes(String(x.name).toLowerCase())); if (d) for (const o of dept.kids ?? dept.options ?? []) o.selected = o.value === d.key; };
    team.addEventListener?.('change', match); match();
    return drawer('teams', { class: 'card' }, h('summary', {}, 'Assign from your teams'),
      h('p', { class: 'small' }, `Your teams; up to 25 members can then answer for the ${unit()}.`),
      h('div', { class: 'row' }, team, dept, h('button', { disabled: S.busy, onclick: async () => {
        const r = await act('assignTeam', { teamId: team.value, dept: dept.value }, null);
        if (r && r.ok !== false) toast(`${r.team}: ${r.added} added to ${deptName(r.dept)}${r.alreadyThere ? `, ${r.alreadyThere} already there` : ''}`);
      } }, 'Add team')));
  }

  // -------- People & access
  /** Course team (design 2026-12-04): who is away in the next 14 days, leave, the PM deputy; access folds away. */
  function accessView() {
    const cards = accessCards().filter(Boolean);
    if (!courseTeam()) return cards;
    const known = Boolean(S.board.cover); // the team's people, leave and deputy are sent only to those who work on it
    return [
      known ? leaveGrid() : h('div', { class: 'card' }, h('h2', {}, 'People and leave'), h('p', { class: 'small muted' }, 'Leave and the PM deputy are shown to the course team.')),
      known ? h('div', { class: 'lg-two' }, leaveCard(), deputyCard()) : null,
      drawer('settings', { class: 'card settings' }, h('summary', {}, 'Access and settings'), ...cards),
    ];
  }

  const utcDay = (iso) => new Date(`${iso}T00:00:00Z`);
  const dayWords = (iso) => utcDay(iso).toLocaleDateString(UI_LOCALE, { month: 'short', day: 'numeric', timeZone: 'UTC' });
  const spanOf = (r) => (r.from === r.to ? dayWords(r.from) : `${dayWords(r.from)} to ${dayWords(r.to)}`);

  /** People × the next 14 days (UTC dates): leave from the roster; on the PM row, the days the deputy covers. */
  function leaveGrid() {
    const roster = S.board.dutyRoster || {};
    const deputy = S.board.cover?.deputy ?? null;
    const people = S.board.people ?? {};
    const today = new Date(now()).toISOString().slice(0, 10);
    const days = Array.from({ length: 14 }, (_, i) => new Date(utcDay(today).getTime() + i * DAY).toISOString().slice(0, 10));
    const steps = new Map();
    for (const pr of S.board.proposals ?? []) for (const st of pr.signoffChain?.steps ?? []) if (st.dept && !steps.has(st.dept)) steps.set(st.dept, st);
    const stepText = (d) => (steps.has(d) ? `Step ${steps.get(d).step} · ${steps.get(d).stepLabel || deptName(d)}` : deptName(d));
    const releases = new Set((S.board.proposals ?? []).filter((pr) => pr.state !== 'REJECTED').map((pr) => releaseIso(pr.arbitration)?.slice(0, 10)).filter(Boolean));
    const pmSteps = PM_ROLES.map((d) => steps.get(d)?.step).filter(Boolean);
    const rows = [
      { keys: ['author_fa'], role: 'Content instructor', sub: 'Drafts the video' },
      { keys: ['peer_fa'], sub: stepText('peer_fa') },
      { keys: PM_ROLES, pm: true, role: 'PM', sub: pmSteps.length === 2 ? `Steps ${pmSteps[0]} and ${pmSteps[1]} · PM` : 'PM' },
      { keys: ['video_editor'], role: 'Video editor', sub: 'External cut' },
      { keys: ['director'], sub: stepText('director') },
      { keys: ['manager_two'], sub: stepText('manager_two') },
    ];
    const weekday = (iso) => utcDay(iso).toLocaleDateString(UI_LOCALE, { weekday: 'narrow', timeZone: 'UTC' });
    const head = h('div', { class: 'lg-days lg-head', 'aria-hidden': 'true' }, ...days.map((d, i) => {
      const dow = utcDay(d).getUTCDay();
      return h('i', { class: [i === 0 ? 't' : '', releases.has(d) ? 'r' : ''].filter(Boolean).join(' ') || null, title: `${d}${releases.has(d) ? ': a release is planned' : ''}` }, i === 0 || dow === 1 ? String(utcDay(d).getUTCDate()) : weekday(d));
    }));
    const line = (r) => {
      const ids = [...new Set(r.keys.flatMap((k) => people[k] ?? []))];
      const name = ids.length ? ids.slice(0, 2).map((id) => who(id)).join(', ') : r.role ?? deptName(r.keys[0]);
      const leave = r.keys.map((k) => roster[k]).filter(Boolean);
      const spans = [...new Set(leave.map(spanOf))].join(', ');
      const covers = r.pm && deputy;
      const flag = r.pm
        ? (leave.length ? h('span', { class: `lg-flag ${covers ? 'dep' : 'warn'}` }, covers ? icon('swap') : null, `On leave ${spans} · `, covers ? [named(who(deputy)), ' covers'] : 'no deputy set')
          : covers ? h('span', { class: 'lg-flag dep' }, icon('swap'), named(who(deputy)), ' covers PM leave') : h('span', { class: 'lg-flag' }, 'No deputy set'))
        : leave.length ? h('span', { class: 'lg-flag warn' }, `On leave ${spans} · no deputy`) : h('span', { class: 'lg-flag' }, 'no deputy');
      const cells = days.map((d) => {
        const off = leave.some((x) => x.from <= d && d <= x.to);
        const dow = utcDay(d).getUTCDay();
        return h('i', { class: off ? (covers ? 'off cov' : 'off') : dow === 0 || dow === 6 ? 'we' : null });
      });
      const says = leave.length ? `on leave ${spans}${r.pm ? (covers ? `, ${who(deputy)} covers` : ', no deputy set') : ', no deputy'}` : 'no leave noted';
      return h('li', { class: `lg-row${r.pm ? ' pm' : ''}` },
        h('span', { class: `lg-tok${r.pm ? ' hub' : ''}${ids.length ? '' : ' none'}`, 'aria-hidden': 'true' }, named(initials(name))),
        h('div', { class: 'lg-who' }, h('b', {}, named(name)), r.sub !== name ? h('span', { class: 'small muted' }, r.sub) : null, flag),
        h('div', { class: 'lg-days', role: 'img', 'aria-label': `${name}, next 14 days: ${says}` }, ...cells));
    };
    return h('div', { class: 'card leavegrid', role: 'region', 'aria-label': 'People and leave' },
      h('div', { class: 'lg-top' }, h('h2', {}, 'People and leave'), h('span', { class: 'small muted' }, 'Next 14 days · UTC dates')),
      h('div', { class: 'lg-row lg-headrow' }, h('span', {}), h('span', { class: 'small muted lg-who' }, 'Person and step'), head),
      h('ul', { class: 'lg-rows' }, ...rows.map(line)),
      h('ul', { class: 'lg-key small muted' },
        h('li', {}, h('i', { class: 'k-off' }), 'On leave'),
        h('li', {}, h('i', { class: 'k-cov' }), 'Deputy covers'),
        releases.size ? h('li', {}, h('i', { class: 'k-rel' }), 'Release day') : null));
  }

  /** Note or remove leave for a row this person may write; the dates are UTC days. */
  function leaveCard() {
    const me = S.board.me;
    const admin = Boolean(me.isAdministrator);
    // Only the roles the person holds themself: a deputy covering the PM may not change anyone's leave (the server refuses).
    const held = me.ownDepartments ?? me.departments;
    const schedules = PM_ROLES.some((d) => held.includes(d));
    const rows = OFFICE_ROLES.filter((r) => admin || schedules || (OFFICE_KEEPERS[r.key] ?? [r.key]).some((d) => held.includes(d)));
    // Leave for either PM step covers both (the server notes it on both), so the form offers the PM once, like the grid
    // above it.
    const pmBoth = PM_ROLES.every((d) => rows.some((r) => r.key === d));
    const leavable = pmBoth ? rows.filter((r) => r.key !== 'pm_final').map((r) => (r.key === 'pm_review' ? { ...r, label: 'PM (steps 2 and 3)' } : r)) : rows;
    if (!leavable.length) return null;
    // The person's own row first: a PM notes their own leave far more often than anyone else's.
    const ownKey = leavable.find((r) => r.dept && held.includes(r.dept))?.key ?? (pmBoth && held.includes('pm_final') ? 'pm_review' : null);
    const own = ownKey ?? leavable[0].key;
    const row = kept('leave-role', h('select', { 'aria-label': 'Leave for' }, ...leavable.map((r) => h('option', { value: r.key, selected: r.key === own }, r.label))));
    const from = kept('leave-from', dateInput({ 'aria-label': 'First day of leave' }));
    const to = kept('leave-to', dateInput({ 'aria-label': 'Last day of leave' }));
    const picked = () => row.value || own;
    const note = () => {
      const first = from.value.trim(), last = to.value.trim();
      if (!first) return toast('Type the first day of leave', true);
      if (badDate(from, to)) return null;
      return act('setRoleDuty', { role: picked(), from: first, to: last || first }, 'Leave noted').then(forget('leave-from', 'leave-to'));
    };
    return h('div', { class: 'card leaveform', role: 'region', 'aria-label': 'Note leave' },
      h('h3', { class: 'ac-kick' }, leavable.length > 1 ? 'Leave' : 'Your leave'),
      leavable.length > 1 ? h('label', { class: 'small lf-field' }, 'For ', row) : null,
      h('div', { class: 'lf-dates' }, h('label', { class: 'small lf-field' }, 'First day ', from), h('label', { class: 'small lf-field' }, 'Last day ', to)),
      // Leave is compared by the UTC date; near midnight that is not the reader's own "today" (2026-12-04).
      h('p', { class: 'small muted' }, `Leave days are UTC (Coordinated Universal Time) dates, which can differ from your local date. Today in UTC is ${new Date(now()).toISOString().slice(0, 10)}.`),
      h('div', { class: 'row' },
        h('button', { class: 'quiet', disabled: S.busy, onclick: note }, 'Note leave'),
        h('button', { class: 'quiet', disabled: S.busy, onclick: () => act('setRoleDuty', { role: picked(), clear: true }, 'Saved: no leave is set for this role') }, 'Remove leave')));
  }

  /** The PM deputy: who it is, when it acts; an administrator sets or removes it here. */
  function deputyCard() {
    const deputy = S.board.cover?.deputy ?? null;
    const picker = S.board.me.isAdministrator ? personPicker('deputy', 'PM deputy: search a person by name') : null;
    return h('div', { class: 'card deputy', role: 'region', 'aria-label': 'PM deputy' },
      h('h3', { class: 'ac-kick' }, icon('swap'), 'PM deputy'),
      h('p', { class: 'dp-name' }, deputy ? named(who(deputy)) : h('span', { class: 'muted' }, 'Not set')),
      h('p', { class: 'small muted' }, 'Takes both PM steps only while the PM is on announced leave. Only the PM has a deputy.'),
      picker ? drawer('deputy-set', {}, h('summary', { class: 'small' }, deputy ? 'Change the PM deputy' : 'Set the PM deputy'),
        h('p', { class: 'small muted', style: 'margin:4px 0' }, 'Pick someone without a PM role.'),
        picker.el, h('div', { class: 'row' },
          h('button', { class: 'quiet', disabled: S.busy, onclick: withPerson(picker, (id) => act('setPmDeputy', { accountId: id }, 'PM deputy saved')) }, 'Set PM deputy'),
          deputy ? h('button', { class: 'quiet', disabled: S.busy, onclick: () => act('setPmDeputy', { clear: true }, 'PM deputy removed') }, 'Remove deputy') : null)) : null);
  }

  function accessCards() {
    const me = S.board.me;
    if (!me.isAdministrator) return [h('div', { class: 'card' }, h('h2', {}, 'Your access'), h('p', {}, me.departments.length ? `You act as: ${me.departments.map(deptName).join(', ')}.` : `You have no ${unit()} yet.`), h('p', { class: 'muted small' }, 'Only a Concordia administrator can assign people.')), delegateCard(me)];
    const m = S.members;
    const dept = h('select', { 'aria-label': partyWords('Department') }, ...cfg().departments.map((d) => h('option', { value: d.key }, d.name)));
    const person = personPicker('assign', 'Search people by name', 'Search');
    const watcher = personPicker('watcher', 'Watcher: search by name');
    const admin = personPicker('admin', 'Admin: search by name');
    // Taking someone's access away asks twice, and each button says whose and what.
    const removal = (key, label, name, run) => h('button', { class: 'danger', 'data-fk': key, 'aria-label': S.armed === key ? `Confirm: ${name}` : name, disabled: S.busy, onclick: () => twice(key, `${name}?`, run) }, S.armed === key ? 'Confirm' : label);
    const people = (list, remove, label, empty, what = label) => (list.length ? list.map((x) => h('div', {}, named(who(x.accountId)), ' ', removal(`rm-${remove}-${x.accountId}`, label, `${what} ${who(x.accountId)}`, () => act(remove, { accountId: x.accountId }, `${label} done`)))) : h('span', { class: 'muted' }, empty));
    const approverDept = kept('approver-dept', h('select', { 'aria-label': partyWords('Approver for department') }, ...cfg().departments.map((d) => h('option', { value: d.key }, d.name))));
    const approver = personPicker('approver', 'Approver: search by name');
    const approverRows = (m?.approvers ?? []).map((x) => {
      const gone = x.accountId === 'erased-account';
      const name = gone ? 'Former user' : who(x.accountId);
      return h('div', {}, `${deptName(x.dept)}: `, named(name), x.canAct ? null : h('span', { class: 'bad' }, ' · cannot act '), ' ',
        removal(`rm-approver-${x.dept}-${x.accountId}`, 'Remove', `Remove approver ${name} from ${deptName(x.dept)}`, () => act('removeApprover', { accountId: x.accountId, dept: x.dept }, 'Approver removed')));
    });
    return [
      courseTeam() ? setupCard(m) : null,
      h('div', { class: 'card' }, h('h2', {}, courseTeam() ? 'Give people a role' : 'Assign people to departments'), person.el,
        h('div', { class: 'row', style: 'margin-top:8px' }, dept, h('button', { class: 'primary', disabled: S.busy, onclick: withPerson(person, (id) => act('addMember', { accountId: id, dept: dept.value }, 'Person assigned')) }, 'Assign'))),
      h('div', { class: 'card' }, h('h2', {}, 'Current assignments'), m ? h('div', { class: 'scroll' }, h('table', {}, h('thead', {}, h('tr', {}, h('th', {}, 'Person'), h('th', {}, courseTeam() ? 'Role' : 'Department'), h('th', {}, 'Added'), h('th', {}, h('span', { class: 'sr-only' }, 'Remove')))), h('tbody', {}, m.members.length ? m.members.map((x) => h('tr', {}, h('td', { class: 'small' }, named(who(x.accountId))), h('td', {}, deptName(x.dept), S.board.config.formerRoles?.[x.dept] ? h('span', { class: 'muted small' }, ' (not in this team)') : null), h('td', { class: 'small' }, x.addedAt ? tm(x.addedAt, fmtDay(x.addedAt)) : h('span', { class: 'muted' }, 'not recorded')), h('td', {}, removal(`rm-member-${x.accountId}-${x.dept}`, 'Remove', `Remove ${who(x.accountId)} from ${deptName(x.dept)}`, () => act('removeMember', { accountId: x.accountId, dept: x.dept }, 'Removed'))))) : h('tr', {}, h('td', { colspan: 4, class: 'muted' }, 'Nobody has been given a role by name here yet; the roles above may come from Jira groups.'))))) : h('p', { class: 'muted' }, 'Loading…'),
        h('p', { class: 'small muted' }, courseTeam() ? 'People in the matching Jira groups (for example concordia-director) also get the role.' : 'Jira groups (concordia-eng, …) count too.')),
      drawer('approvers', { class: 'card' }, h('summary', {}, 'Approvers'), h('p', { class: 'small' }, 'Where one is named, only they or their stand-in approve.'),
        m ? h('div', { class: 'small' }, approverRows.length ? approverRows : h('span', { class: 'muted' }, 'None: any member approves.')) : null,
        approver.el, h('div', { class: 'row', style: 'margin-top:6px' }, approverDept, h('button', { disabled: S.busy, onclick: withPerson(approver, (id) => act('addApprover', { accountId: id, dept: approverDept.value }, 'Approver added')) }, 'Add approver'))),
      clockCard(), delegateCard(me),
      teamAssignCard(me),
      drawer('demo', { class: 'card' }, h('summary', {}, 'Try it alone (demo mode)'), h('p', { class: 'small' }, courseTeam() ? 'See each role’s cards on your own. Signing every step alone works only on a sample: take all roles, then press Try sample on a work item with no request. Any other request needs a different person per role.' : 'Take every department to walk through an approval alone.'),
        h('button', { disabled: S.busy, onclick: () => twice('all', courseTeam() ? 'This gives you every role.' : 'This makes you hold every department.', () => act('assignMeAll', {}, courseTeam() ? 'You now have every role' : 'You now hold every department')) }, S.armed === 'all' ? 'Confirm' : courseTeam() ? 'Take all roles' : 'Take all departments'),
        (me.departments?.length ?? 0) > 1 ? [' ', h('button', { class: 'quiet', disabled: S.busy, onclick: () => twice('leave-all', 'This removes every role you hold.', () => act('leaveAllRoles', {}, courseTeam() ? 'You no longer hold a role' : 'You no longer hold a department')) }, S.armed === 'leave-all' ? 'Confirm' : 'Remove all my roles')] : null),
      drawer('watchers', { class: 'card' }, h('summary', {}, 'Release watchers'), h('p', { class: 'small' }, courseTeam() ? `People listed here can see every release but cannot change it. ${deptName('pm_review')} and ${deptName('director')} already see every release.` : 'Read-only on every release. The Support and Marketing teams are watchers by default.'),
        m ? h('div', { class: 'small' }, people(m.watchers || [], 'removeWatcher', 'Remove watcher', 'No one added yet.')) : null,
        watcher.el, h('button', { disabled: S.busy, onclick: withPerson(watcher, (id) => act('addWatcher', { accountId: id }, 'Watcher added')) }, 'Add watcher')),
      drawer('admins', { class: 'card' }, h('summary', {}, 'Administrators'), m ? h('div', { class: 'small' }, people(m.administrators, 'removeAdmin', 'Remove', 'Jira site administrators only.', 'Remove administrator')) : null,
        admin.el, h('button', { disabled: S.busy, onclick: withPerson(admin, (id) => act('addAdmin', { accountId: id }, 'Administrator added')) }, 'Appoint')),
      usageCard(),
    ];
  }

  /** Course team: what has to be in place before the first video, in one place, with the PM deputy set here. */
  function setupCard(m) {
    const roles = cfg().departments;
    const held = (key) => [...new Set([...(S.board?.people?.[key] ?? []), ...(m?.members ?? []).filter((x) => x.dept === key).map((x) => x.accountId)])];
    const filled = roles.filter((r) => held(r.key).length).length;
    const deputy = S.board?.cover?.deputy ?? null;
    return h('div', { class: 'card setup' }, h('h2', {}, 'Course team setup'),
      h('p', { class: 'small', style: 'margin:0 0 6px' }, `${filled} of ${roles.length} roles have a person. PM deputy: `, deputy ? named(who(deputy)) : 'not set', '.'),
      h('ul', { class: 'small', style: 'margin:0 0 6px' }, ...roles.map((r) => {
        const ids = held(r.key);
        return h('li', {}, `${r.name}: `, ids.length ? ids.slice(0, 3).map((id, i) => [i ? ', ' : '', named(who(id))]) : h('span', { class: 'warn' }, 'nobody yet'));
      })),
      h('p', { class: 'small muted', style: 'margin:6px 0 0' }, 'One course team per site: these roles, the PM deputy and leave apply to every video here.'));
  }

  /** What this site has used of the database this month. Read only when the administrator opens it. */
  async function loadUsage() {
    S.usage = { loading: true };
    render(); // the press shows at once
    const u = await call('getUsage', {});
    S.usage = u?.ok === false ? { error: say(u.error) } : u;
    render();
  }

  function usageCard() {
    const u = S.usage;
    const n = (x) => Number(x).toLocaleString('en-US');
    const share = (x, of, what = '') => `${n(x)} of ${n(of)}${what} (${((100 * x) / of).toFixed(x * 100 < of ? 1 : 0)}%)`;
    const rows = !u || u.loading ? h('p', { class: 'small muted' }, 'Loading…')
      : u.error ? h('p', { class: 'small bad' }, u.error)
        : !u.available ? h('p', { class: 'small muted' }, 'No count is available right now.')
          : h('div', { class: 'small' },
            h('p', {}, `Month ${u.month} (UTC)${u.since ? `, counted since ${u.since.slice(0, 10)}` : ''}.`),
            h('p', {}, `Panel board loads: ${n(u.boardLoads)}`),
            h('p', {}, `Database queries: ${share(u.queries, u.free.queries)}`),
            h('p', {}, `Query time: ${share(Math.round(u.querySeconds / 6) / 10, u.free.querySeconds / 60, ' minutes')}`),
            h('p', { class: 'muted' }, 'The free monthly amounts cover the whole app across all its sites; this counts this site only, approximately (loads at the same moment can be missed or counted twice, and database upgrades are not counted). Time is measured by the app and is usually higher than what Atlassian bills. The developer console has the billed figures.'));
    const d = drawer('usage', { class: 'card' }, h('summary', {}, 'Database use this month'), rows,
      h('button', { disabled: Boolean(u?.loading), onclick: loadUsage }, 'Refresh count'));
    d.addEventListener('toggle', () => { if (d.open && !S.usage) loadUsage(); });
    return d;
  }

  // -------- accessibility helpers
  const kidsOf = (n) => (n.children ? [...n.children] : n.kids || []);
  const tagOf = (n) => String(n.tagName || n.tag || '').toLowerCase();
  const isControl = (n) => ['input', 'select', 'textarea'].includes(tagOf(n)) && n.getAttribute?.('type') !== 'hidden';
  const countControls = (n) => (!n || n.nodeType !== 1 ? 0 : isControl(n) ? 1 : kidsOf(n).reduce((a, k) => a + countControls(k), 0));
  const firstControl = (n) => { if (!n || n.nodeType !== 1) return null; if (isControl(n)) return n; for (const k of kidsOf(n)) { const f = firstControl(k); if (f) return f; } return null; };
  let uid = 0;
  /** Give every form control an accessible name: tie each loose <label> to the control after it, else use its placeholder. */
  function nameControls(root) {
    const walkNode = (n) => {
      const kids = kidsOf(n);
      kids.forEach((k, i) => {
        if (k.nodeType !== 1) return;
        if (tagOf(k) === 'label' && !firstControl(k)) {
          const target = kids.slice(i + 1).find((x) => x.nodeType === 1);
          // A label over a group of controls (a list of checkboxes) names the group, not the first box in it.
          if (target && !isControl(target) && countControls(target) > 1) {
            if (!target.getAttribute('role')) target.setAttribute('role', 'group');
            if (!target.getAttribute('aria-label')) target.setAttribute('aria-label', (k.textContent || '').replace(/\s+/g, ' ').trim());
          } else {
            const c = firstControl(target);
            if (c && !c.getAttribute('id')) c.setAttribute('id', `c${++uid}`);
            if (c && !k.getAttribute('for')) k.setAttribute('for', c.getAttribute('id'));
          }
        }
        walkNode(k);
      });
    };
    walkNode(root);
    const used = new Map();
    const each = (n, label = null) => {
      if (n.nodeType !== 1) return;
      if (tagOf(n) === 'label') label = n;
      if (isControl(n)) {
        // A control inside a <label> is named by the label's visible text: an aria-label would hide that text ("Input").
        if (!label && !n.getAttribute('aria-label') && !n.getAttribute('id')) n.setAttribute('aria-label', n.getAttribute('placeholder') || n.getAttribute('title') || (tagOf(n) === 'select' ? 'Choose an option' : tagOf(n) === 'input' && n.getAttribute('type') === 'number' ? 'Number of hours' : 'Input'));
        const name = n.getAttribute('aria-label') || n.getAttribute('id') || (label ? (label.textContent || '').replace(/\s+/g, ' ').trim() : '');
        const key = `${tagOf(n)}|${name}`;
        const k = used.get(key) ?? 0;
        used.set(key, k + 1);
        n.setAttribute('data-fk', `${key}|${k}`);
      }
      const tag = tagOf(n);
      if (['button', 'summary', 'a'].includes(tag) && !n.getAttribute('data-fk')) {
        // A count in a heading changes while the panel is open; the heading is still the same one.
        const key = `${tag}|${(n.textContent || '').replace(/\d+/g, '#').trim()}`;
        const k = used.get(key) ?? 0;
        used.set(key, k + 1);
        n.setAttribute('data-fk', `${key}|${k}`);
      }
      kidsOf(n).forEach((k) => each(k, label));
    };
    each(root);
  }
  /** What had the keyboard focus (and where in a text field) so a redraw can put it back. */
  function focusKey() {
    const a = document.activeElement;
    if (!a || !app.contains?.(a)) return null;
    const key = a.getAttribute?.('data-fk');
    return key ? { key, start: a.selectionStart, end: a.selectionEnd } : null;
  }
  function restoreFocus(f) {
    if (!f) return;
    const find = (n, pred) => { if (n.nodeType !== 1) return null; if (pred(n)) return n; for (const k of kidsOf(n)) { const r = find(k, pred); if (r) return r; } return null; };
    let el = find(app, (n) => n.getAttribute('data-fk') === f.key);
    // The control is gone (answered, or its view was left): the keyboard stays in the view instead of falling to the page.
    if (!el) { el = find(app, (n) => /(^| )view( |$)/.test(n.className ?? '')); el?.setAttribute('tabindex', '-1'); }
    if (!el?.focus) return;
    el.focus();
    if (f.start != null && el.setSelectionRange) { try { el.setSelectionRange(f.start, f.end); } catch { /* not a text field */ } }
  }

  // A board this build cannot draw (unexpected or missing fields) shows a message instead of freezing the panel.
  const teamNames = (me) => (Array.isArray(me?.teams) ? me.teams.map((t) => t?.name).filter((x) => typeof x === 'string' && x) : []);

  // What Jira and Teamwork Graph say about this issue, read once per panel. Also called on a warm start from the tab cache,
  // where an unchanged board never reaches the board update (2026-11-09: the goal line was missing after a deploy).
  function loadIssueContext(b) {
    if (!b?.me || S.issueCtx !== undefined || b.me.departments.length + (b.me.isAdministrator ? 1 : 0) === 0) return;
    S.issueCtx = null;
    call('getIssueContext', { issueKey: b.issueKey }).then((r) => { S.issueCtx = r?.ok === false ? null : r; render(); });
  }

  function render() {
    try {
      renderBoard();
    } catch (e) {
      console.error(`ERROR panel render failed: ${e?.message ?? e}`);
      app.replaceChildren(h('div', { class: 'banner', role: 'alert' }, 'Part of this page could not be shown. Reload the panel; if it keeps happening, tell a Jira administrator.'));
    }
  }


  function renderBoard() {
    const keepScroll = window.scrollY;
    S.w = app.clientWidth || S.w;
    const focus = focusKey();
    app.replaceChildren(header());
    S.targets = null;
    const panel = h('div', { class: 'view', id: `view-${S.tab}`, role: S.tab === 'board' ? null : 'region', 'aria-labelledby': S.tab === 'board' ? null : `nav-${S.tab}` });
    // Only the panel's own bridge hint is for people; a server hint is written for AI agents.
    if (S.error) panel.append(h('div', { class: 'banner error', role: 'alert' }, `${say(S.error)}${S.error.hint && S.error.code === 'E_BRIDGE' ? ` — ${S.error.hint}` : ''} `, h('button', { disabled: S.busy, onclick: () => refresh(true) }, 'Retry')));
    // The sample is made in several calls and the page may reload between them: no half-made form is ever offered.
    else if (S.sampling) panel.append(h('div', { class: 'card', role: 'status' }, h('p', {}, courseTeam() ? 'Preparing the sample… about 40 seconds on a live site.' : 'Preparing the sample… this can take a few seconds.'), S.sampleStep ? h('p', { class: 'small muted' }, S.sampleStep) : null));
    else if (!S.board) panel.append(h('p', { class: 'muted' }, 'Reading this work item…'));
    else panel.append(...(S.tab === 'board' ? boardView() : S.tab === 'upcoming' ? upcomingView() : accessView()).filter(Boolean));
    app.append(panel);
    nameControls(app);
    restoreFocus(focus);
    window.scrollTo(0, keepScroll);
  }

  S.quiet = 0;
  if (typeof ResizeObserver !== 'undefined') {
    const sizeOf = (w) => (w < 560 ? 0 : w < TWO_SIDED_FROM ? 1 : w < 900 ? 2 : 3);
    let bucket = sizeOf(S.w), timer;
    new ResizeObserver(() => { clearTimeout(timer); timer = setTimeout(() => { const w = app.clientWidth; const b = sizeOf(w); if (b !== bucket || Math.abs(w - S.w) > 80) { bucket = b; render(); } }, 150); }).observe(app);
  }
  // Deadlines this panel already asked the server to settle (one full read each; see overdueKeys).
  S.dueTried ??= new Set();
  function untriedOverdue() {
    return overdueKeys(S.board?.proposals, now()).filter((k) => !S.dueTried.has(k));
  }
  function checkDueTriggers() {
    if (preview?.frozen || S.paused || document.hidden || S.busy || !S.board) return;
    const fresh = untriedOverdue();
    if (!fresh.length) return;
    fresh.forEach((k) => S.dueTried.add(k));
    checkNow(true);
  }

  function tick() {
    paintLive();
    document.querySelectorAll?.('[data-due]').forEach((el) => { const iso = el.getAttribute('data-due'); el.textContent = el.getAttribute('data-short') ? left(iso) : rel(iso); });
    document.querySelectorAll?.('[data-left]').forEach((el) => { el.textContent = mmss(el.getAttribute('data-left')); });
    autoChair();
    checkDueTriggers();
  }
  async function loop() {
    const plan = pollPlan({ now: Date.now(), lastInput: S.lastInput, quiet: S.quiet, hidden: document.hidden, pushed: S.pushed });
    if (plan.pause) { S.paused = true; S.looping = false; paintLive(); render(); return; } // nothing is asked until someone is back
    if (plan.ask) {
      const before = S.sig;
      // Ask the cheap question first; read the whole board only if something changed, or every FULL_REFRESH_MS so presence stays fresh.
      const overdue = untriedOverdue();
      overdue.forEach((k) => S.dueTried.add(k));
      const hasOverdue = overdue.length > 0;
      let changed = true;
      if (!hasOverdue && !turned() && S.lastFull && Date.now() - S.lastFull < FULL_REFRESH_MS && S.board) {
        // Sends back the last answer: when nothing changed on the site the server answers from its key-value store, no SQL.
        const v = await call('getBoardVersion', { issueKey: S.board.issueKey, change: S.change, version: S.version });
        if (v?.ok !== false && v?.version) { changed = v.version !== S.version; S.version = v.version; S.change = v.change ?? null; if (!changed) { S.net = 'ok'; S.lastOk = Date.now(); } }
      }
      if (changed) await refresh(false);
      S.quiet = S.sig !== before ? 0 : S.quiet + 1;
    }
    setTimeout(loop, plan.delay);
  }
  /** The moment the board said it changes by the clock alone has come: no version can tell, so it is read whole. */
  const turned = () => { const t = time(S.board?.refreshAt); return t != null && now() > t + 1000; };
  /** Ask whether the board changed (answered from the key-value store when nothing did); load it only if it did. */
  async function checkNow(force = false) {
    const hasOverdue = (S.board?.proposals || []).some((p) => {
      const d = time(p.dueAt || p.collectDueAt || p.signoffDueAt);
      return d != null && now() >= d && (['COLLECTING', 'PENDING_SIGNOFF', 'SCOPE_PENDING'].includes(p.state) || p.open);
    });
    if (force || hasOverdue || turned() || !S.board?.issueKey || !S.version) return refresh(false);
    const v = await call('getBoardVersion', { issueKey: S.board.issueKey, change: S.change, version: S.version });
    if (v?.ok !== false && v?.version === S.version) { S.change = v.change ?? S.change; S.net = 'ok'; S.lastOk = Date.now(); paintLive(); return; }
    await refresh(false);
  }
  // The last board of this issue, kept for this browser tab only (sessionStorage, gone when the tab closes) and for two
  // minutes at most, so a re-created panel does not read the whole board again: it asks "anything new?" first, which costs
  // no Forge SQL time. Keys name the person, so another sign-in never sees it. Any storage error: just load as before.
  const WARM_MS = 120000; // not longer: a saved draft does not move the board version, only a full read shows it
  // The build id keeps a board cached by the previous build from being drawn by a new one after a deploy.
  // eslint-disable-next-line no-undef
  const BUILD = typeof __CONCORDIA_BUILD__ === 'string' ? __CONCORDIA_BUILD__ : 'dev';
  let scope = null; // "person:issue", once known
  const warmKey = async () => {
    const k = await currentIssue?.().catch(() => null);
    if (!k) return null;
    scope = `${(await currentAccount?.().catch(() => '')) || ''}:${k}`;
    return `concordia:board:${BUILD}:${scope}`;
  };
  // "Who owes" and the history, kept the same way: read again only when their key (version, state, open requests) changes
  // or they are five minutes old, even if Jira re-created the panel in between.
  function keepReads() {
    if (!scope) return;
    try {
      const pack = (m) => [...(m ?? new Map())].filter(([, e]) => e.done).map(([id, e]) => [id, e.key, Date.now() - (now() - e.at), e.data]);
      sessionStorage.setItem(`concordia:reads:${BUILD}:${scope}`, JSON.stringify({ blockers: pack(S.blockers), history: pack(S.history) }));
    } catch { /* no storage: fine */ }
  }
  function dropReads() {
    if (!scope) return;
    try { sessionStorage.setItem(`concordia:reads:${BUILD}:${scope}`, 'null'); } catch { /* no storage: fine */ }
  }
  function restoreReads() {
    if (!scope) return;
    try {
      const kept = JSON.parse(sessionStorage.getItem(`concordia:reads:${BUILD}:${scope}`) || 'null');
      const unpack = (rows) => new Map((rows ?? []).filter(([, , at]) => Date.now() - at < READS_MS).map(([id, key, at, data]) => [id, { key, at: now() - (Date.now() - at), data, fresh: true, done: true }]));
      if (kept) { S.blockers = unpack(kept.blockers); S.history = unpack(kept.history); }
    } catch { /* no storage: fine */ }
  }
  async function remember(b) {
    try { const k = await warmKey(); if (k && b?.issueKey && k.endsWith(`:${b.issueKey}`) && b.version) sessionStorage.setItem(k, JSON.stringify({ at: Date.now(), version: b.version, change: b.change ?? null, board: b })); } catch { /* no storage: fine */ }
  }
  async function recall() {
    try {
      const k = await warmKey();
      const w = k ? JSON.parse(sessionStorage.getItem(k) || 'null') : null;
      return w && Date.now() - w.at < WARM_MS && w.board?.issueKey && k.endsWith(`:${w.board.issueKey}`) && w.version ? w : null;
    } catch { return null; }
  }
  // Someone is here again: resume polling at once (a paused panel asks nothing, so it costs no Forge SQL time).
  function wake() {
    S.lastInput = Date.now();
    if (!S.paused) return;
    S.paused = false; S.quiet = 0; S.lastFull = 0;
    refresh(false);
    if (!S.looping && !preview?.frozen) { S.looping = true; setTimeout(loop, 6000); }
  }
  let lastMove = 0;
  for (const ev of ['pointerdown', 'keydown', 'wheel', 'focusin', 'touchstart']) document.addEventListener?.(ev, wake, { passive: true });
  document.addEventListener?.('pointermove', () => { if (Date.now() - lastMove > 5000) { lastMove = Date.now(); wake(); } }, { passive: true });
  // Back to a visible tab: ask whether anything changed (no SQL when nothing did) instead of reloading the board.
  document.addEventListener?.('visibilitychange', () => { if (!document.hidden) { S.quiet = 0; if (S.paused) wake(); else checkNow(); } });
  app.addEventListener?.('focusout', () => setTimeout(() => { if (S.pending && !typing()) { S.pending = false; render(); } }, 50));
  // The app's own address for outside assistants (see connectLink). Best effort: the panel works without it.
  appRef?.().then((id) => { S.connectUrl = connectLink(id); if (S.connectUrl && S.loaded && !typing()) render(); }).catch(() => {});
  (async () => {
    if (PREVIEW) S.users = preview.users;
    // Jira re-creates the panel's frame several times while it lays out an issue (11-04 on development: 3-5 full loads
    // per panel on open). A board this tab read moments ago is shown at once and only the cheap "anything new?" question
    // is asked; the board is read again only if something changed.
    const warm = await recall();
    if (warm) { S.board = warm.board; S.version = warm.version; S.change = warm.change; S.lastFull = warm.at; S.loaded = true; S.lastOk = warm.at; markSeen(warm.board); restoreReads(); render(); loadIssueContext(warm.board); await checkNow(); }
    else { restoreReads(); await refresh(true); }
    setInterval(tick, 1000);
    if (!preview?.frozen) { S.looping = true; setTimeout(loop, 6000); }
    // Forge Realtime: a push means something changed on this issue. Check now (the version question, then the board only
    // if it really changed). While paused for idleness nothing is read; coming back reloads anyway.
    if (subscribe && !preview?.frozen) {
      try {
        await subscribe((payload) => {
          const change = typeof payload === 'object' ? payload?.change : null;
          if (S.paused || document.hidden || S.busy) return;
          if (change && change === S.change) return; // already seen
          if (Date.now() - (S.lastLocalAct || 0) < 5000) return; // our own action, already reloaded
          S.quiet = 0; checkNow();
        });
        S.pushed = true;
      } catch (e) {
        S.pushed = false; // no realtime: polling as before
      }
    }
  })();
}
