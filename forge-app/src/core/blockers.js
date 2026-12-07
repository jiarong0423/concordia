/**
 * Where a proposal is stuck, from stored facts only: who still owes an answer, how long, who can act, how long is left
 * before the release time moves, and what to do about it. Pure and deterministic (no repository, clock passed in).
 */
import { humanUtc } from './humanTime.js';

const HOUR = 3_600_000;
const WHAT = Object.freeze({
  conditions: 'conditions',
  signoff: 'approval of the plan',
  confirm: 'confirmation of a drafted approval',
  answer: 'answer to a question',
  scope: 'answer to a scope change',
  decision: 'decision',
  rework: 'a new video version, or "Ready for review"',
});

export const blockerKind = (requestKind, drafted) =>
  ({ submit_constraints: 'conditions', sign_off: drafted ? 'confirm' : 'signoff', clarify: 'answer', scope_ack: 'scope' })[requestKind] ?? null;

export const hoursText = (h) => (h < 1 ? 'less than an hour' : h < 48 ? `${Math.floor(h)} h` : `${Math.floor(h / 24)} days`);

/**
 * How long the departments still owing have before the release time moves. `releaseMs` is the planned (or, while
 * conditions are missing, provisional) release and `leadHours` the review and check work that must fit before it.
 * `dueMs` is when the current step (collection or sign-off) closes: the time to answer by is never later than that.
 */
export function releaseHold({ releaseMs = null, leadHours = 0, signoffMinutes = 0, provisional = false, conflict = false, dueMs = null }, now) {
  if (conflict) return { releaseAt: null, actBy: null, provisional, conflict: true, hoursLeft: null, lateHours: null };
  if (!Number.isFinite(releaseMs)) return { releaseAt: null, actBy: null, provisional, conflict: false, hoursLeft: null, lateHours: null };
  const workStarts = releaseMs - leadHours * HOUR - signoffMinutes * 60_000;
  const actBy = Number.isFinite(dueMs) ? Math.min(workStarts, dueMs) : workStarts;
  return {
    releaseAt: new Date(releaseMs).toISOString(),
    actBy: new Date(actBy).toISOString(),
    provisional,
    conflict: false,
    hoursLeft: actBy > now ? (actBy - now) / HOUR : 0,
    lateHours: actBy > now ? 0 : (now - actBy) / HOUR,
  };
}

/** The first words of a reminder: facts only. A person reads it, may change it, and is the one who sends it. */
export function reminderDraft({ deptName, title, kind, waitedHours, hold, question = null, noOne = false, approverOnly = false }) {
  if (noOne && approverOnly) return `No approver of ${deptName} can act on "${title}" now. Please name one under People & access, or set a stand-in.`;
  if (noOne) return `Nobody is listed for ${deptName} in Concordia, so "${title}" has no one to ask for its ${WHAT[kind]}. Please add a person to ${deptName} under People & access, or set a stand-in.`;
  const asked = question ? ` The question: "${String(question).slice(0, 160)}".` : '';
  const left = hold?.actBy
    ? hold.lateHours > 0
      ? ` The time to keep the release of ${humanUtc(Date.parse(hold.releaseAt))} has passed, so the release is likely to move.`
      : ` Answering by ${humanUtc(Date.parse(hold.actBy))} keeps the ${hold.provisional ? 'earliest possible' : 'planned'} release of ${humanUtc(Date.parse(hold.releaseAt))}.`
    : '';
  return `"${title}" is waiting for ${deptName}'s ${WHAT[kind]} (${hoursText(waitedHours)} so far).${asked}${left}`;
}

/** What could unblock it when reminding is not enough. */
export function proposeHelp({ noOne, deptName, since, dueAt, approverOnly = false }, now) {
  if (noOne && approverOnly) return { type: 'assign', text: `No approver of ${deptName} can act. Name one under People & access, or set a stand-in.` };
  // "Listed": people who belong only through a Jira group cannot be listed, so this never claims nobody exists.
  if (noOne) return { type: 'assign', text: `Concordia has nobody listed for ${deptName}. Add a person under People & access (people who belong only through a Jira group are not listed here).` };
  if (Number.isFinite(dueAt) && now >= since + (dueAt - since) / 2) {
    return { type: 'standin', text: `More than half of the answering time has passed. If nobody in ${deptName} is available, name a stand-in.` };
  }
  return null;
}

/** Nobody listed to act first, then what one click finishes (a drafted approval), then the longest wait. */
export function orderBlockers(list) {
  const rank = (b) => (b.noOne ? 0 : b.kind === 'confirm' ? 1 : 2);
  return [...list].sort((a, b) => rank(a) - rank(b) || b.waitedHours - a.waitedHours || String(a.dept).localeCompare(String(b.dept)) || String(a.kind).localeCompare(String(b.kind)));
}

export const blockerWhat = (kind) => WHAT[kind] ?? kind;
