/**
 * Sequential sign-off chain helpers (MIN_SPEC_CHAIN_20261201.md).
 * Stored in the existing `settings` table under `chn:<16-char hash>` (VARCHAR(64) safe, no schema migration).
 * Pure helpers so both backend service and UI panel share exact rules.
 */
import { createHash } from 'node:crypto';
import { COURSE_CHAIN_LABELS } from './departments.js';

export const CHAIN_PREFIX = 'chn:';
export const chainKey = (proposalId) => `${CHAIN_PREFIX}${createHash('sha256').update(String(proposalId)).digest('hex').slice(0, 16)}`;
/** The current turn: who was told, when, and who marked it received. Same prefix, so the board reads it in one batch. */
export const turnKey = (proposalId) => `${chainKey(proposalId)}:t`;
/** A stored turn record counts only for the step and the plan it was written for. */
export const turnFor = (turn, dept, arbitrationId = null) => (turn && turn.dept === dept && (!arbitrationId || turn.arb === arbitrationId) ? turn : null);

/**
 * First department in `order` that has not finalized an `ack` sign-off in the current arbitration round.
 * Returns `null` once every step in `order` has signed `ack`.
 */
export function activeChainDept(order, finalSignoffs = []) {
  if (!Array.isArray(order) || order.length === 0) return null;
  const acked = new Set(finalSignoffs.filter((s) => s.status === 'final' && s.decision === 'ack').map((s) => s.dept));
  for (const dept of order) {
    if (!acked.has(dept)) return dept;
  }
  return null;
}

/** What the current step's record says, for the panel and for agents. */
export const turnFacts = (t) => (t ? {
  notifiedAt: t.notifiedAt ? new Date(t.notifiedAt).toISOString() : null,
  notified: Boolean(t.sent),
  notifyNote: t.sent ? null : t.note ?? null,
  seenBy: t.seenBy ?? null,
  covering: t.covering ?? null,
  seenAt: t.seenAt ? new Date(t.seenAt).toISOString() : null,
} : {});

/**
 * The signing order after the team on a request changed. Those who stay keep their places; a new one goes before the
 * first who comes later in the team's own list (`listed`), else last.
 */
export function chainOrderAfter(order, depts, listed) {
  const next = order.filter((d) => depts.includes(d));
  for (const d of depts.filter((x) => !next.includes(x)).sort((a, b) => listed.indexOf(a) - listed.indexOf(b))) {
    const at = next.findIndex((x) => listed.indexOf(x) > listed.indexOf(d));
    next.splice(at < 0 ? next.length : at, 0, d);
  }
  return next;
}

/**
 * Build the read-only Chain panel view for one sequential proposal.
 * A step is 'signed' only with its own sign-off: 'signed' | 'draft' | 'your_turn' | 'waiting' | 'sent_back' | 'unsigned'
 * (decided without it). The last step is the publish record: Concordia does not publish and never marks it by itself,
 * so it is 'to_record' until a person records the release result (the panel reads that record).
 */
export function buildChainView({
  order = [],
  state,
  signoffs = [],
  voided = [],
  routes = new Map(),
  receipts = [],
  registry = null,
  includePublishStep = false,
  turn = null,
  arbitrationId = null,
  proxies = [],
}) {
  const finals = signoffs.filter((s) => s.status === 'final');
  const drafts = signoffs.filter((s) => s.status === 'draft');
  const active = state === 'PENDING_SIGNOFF' ? activeChainDept(order, finals) : null;
  const receiptByDept = new Map();
  for (const r of receipts) if (!r.voided) receiptByDept.set(r.department, r);

  const steps = order.map((dept, idx) => {
    const finalAck = finals.find((s) => s.dept === dept && s.decision === 'ack');
    const finalRej = finals.find((s) => s.dept === dept && s.decision === 'reject');
    const draft = drafts.find((s) => s.dept === dept);
    const route = routes.get(dept) ?? null;
    // A receipt is shown only for an approval on the current plan: after a version change, an early move, a send-back or an
    // override, an older receipt must not make a waiting step look signed.
    const receipt = finalAck ? receiptByDept.get(dept) ?? null : null;
    // Signed by a deputy: on the department's route now, or recorded as covering when the signature was given.
    const isStandIn = Boolean(finalAck && ((route && !route.approvers.includes(finalAck.accountId) && route.standIns.includes(finalAck.accountId))
      || proxies.some((x) => x.dept === dept && x.accountId === finalAck.accountId && (!arbitrationId || x.arb === arbitrationId))));

    let status = 'waiting';
    if (finalAck) status = 'signed';
    else if (finalRej) status = 'sent_back';
    else if (state === 'COMMITTED') status = 'unsigned';
    else if (dept === active) status = draft ? 'draft' : 'your_turn';

    return {
      step: idx + 1,
      dept,
      name: registry?.get(dept)?.name ?? dept,
      stepLabel: COURSE_CHAIN_LABELS[dept] ?? registry?.get(dept)?.name ?? dept,
      status,
      active: dept === active,
      approvers: route ? [...route.approvers] : [],
      standIns: route ? [...route.standIns] : [],
      signedBy: finalAck?.accountId ?? receipt?.approver ?? null,
      viaStandIn: isStandIn,
      signedAt: finalAck?.createdAt ? new Date(finalAck.createdAt).toISOString() : receipt?.approvedAt ?? null,
      receiptHash: receipt?.recordHash ?? null,
      reason: finalRej?.reason ?? null,
      ...(dept === active ? turnFacts(turnFor(turn, dept, arbitrationId)) : {}),
    };
  });

  if (includePublishStep) {
    steps.push({
      step: steps.length + 1,
      dept: 'publish',
      name: 'PM',
      stepLabel: COURSE_CHAIN_LABELS.publish,
      status: state === 'COMMITTED' ? 'to_record' : 'waiting',
      active: false,
      approvers: [],
      standIns: [],
      signedBy: null,
      viaStandIn: false,
      signedAt: null,
      receiptHash: null,
      reason: null,
    });
  }

  return {
    sequential: true,
    order: [...order],
    currentDept: active,
    currentStep: active ? order.indexOf(active) + 1 : null,
    steps,
    voided: Array.isArray(voided) ? voided.map((v) => ({ ...v, voided: true })) : [],
  };
}

/**
 * Aggregate "Waiting on" counts and longest wait per role across open releases.
 * Computed strictly from live item data—never hardcodes which role is the hub.
 */
export function aggregateWaitingByRole(items = [], registry = null, nowMs = Date.now()) {
  const map = new Map();
  for (const it of items) {
    if (it.decided) continue;
    const owedList = it.oldestOwed?.dept
      ? [{ dept: it.oldestOwed.dept, since: it.oldestOwed.since }]
      : Array.isArray(it.deptStates)
        ? it.deptStates.filter((x) => x.state === 'owed' || x.state === 'draft' || x.state === 'nobody').map((x) => ({ dept: x.dept, since: null }))
        : [];
    for (const entry of owedList) {
      const d = entry.dept;
      const sinceMs = entry.since ? Date.parse(entry.since) : NaN;
      const waitHours = Number.isFinite(sinceMs) && nowMs > sinceMs ? (nowMs - sinceMs) / 3600_000 : 0;
      const cur = map.get(d) ?? { dept: d, name: registry?.get(d)?.name ?? d, count: 0, longestWaitHours: 0, issueKeys: [] };
      cur.count += 1;
      if (waitHours > cur.longestWaitHours) cur.longestWaitHours = waitHours;
      if (it.issueKey && !cur.issueKeys.includes(it.issueKey)) cur.issueKeys.push(it.issueKey);
      map.set(d, cur);
    }
  }
  return [...map.values()].sort((a, b) => b.count - a.count || b.longestWaitHours - a.longestWaitHours || a.dept.localeCompare(b.dept));
}
