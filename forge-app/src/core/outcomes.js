/**
 * What happened after a decision (2026-12-01). Pure and deterministic: the follow-up tasks of the committed plan, the
 * sub-task keys Concordia stored when it created them, what Jira says about each one now, and the clock.
 *
 * A status that could not be read is its own answer: it is never counted as done or as not done. The baseline for
 * "late" is the due time in the decision, not the sub-task's due date, which anyone may change afterwards.
 */
export const RESULTS = Object.freeze(['as_planned', 'late', 'rolled_back']);
export const RESULT_LABELS = Object.freeze({ as_planned: 'released as planned', late: 'released late', rolled_back: 'rolled back' });
/** The words for a recorded result, the same on the board and in the record: one recorded before its planned time went out early. */
export const resultLabel = (result, early) => (early && result === 'as_planned' ? 'published early' : RESULT_LABELS[result] ?? '');
export const RESULT_NOTE_MAX = 200;
export const HISTORY_LIMIT = 5;

/** Jira's status categories. Anything else (including "No Category") is treated as not readable. */
export const STATUS_CATEGORIES = Object.freeze(['new', 'indeterminate', 'done']);

const iso = (ms) => (Number.isFinite(ms) ? new Date(ms).toISOString() : null);

/**
 * One follow-up task as it stands.
 * @param {{ id: string, dept: string, title: string, dueAt: string }} task from the committed plan
 * @param {string|null} subtaskKey the Jira sub-task Concordia created for it, or null when none is on record
 * @param {{ category: string, resolvedAt?: string|null, doneAtFrom?: string|null }|null} reading null = could not be read
 * @returns state: 'done' | 'done_late' | 'open' | 'overdue' | 'unreadable' | 'no_subtask'
 */
export function taskOutcome(task, subtaskKey, reading, now) {
  const due = Date.parse(task?.dueAt ?? '');
  const base = { id: task.id, dept: task.dept, title: task.title, dueAt: iso(due), subtaskKey: subtaskKey ?? null, doneAt: null, doneAtFrom: null };
  if (!subtaskKey) return { ...base, state: 'no_subtask' };
  if (!reading || !STATUS_CATEGORIES.includes(reading.category)) return { ...base, state: 'unreadable' };
  if (reading.category !== 'done') return { ...base, state: Number.isFinite(due) && now > due ? 'overdue' : 'open' };
  const doneAt = Date.parse(reading.resolvedAt ?? '');
  const known = Number.isFinite(doneAt);
  return {
    ...base,
    state: known && Number.isFinite(due) && doneAt > due ? 'done_late' : 'done',
    doneAt: iso(doneAt),
    doneAtFrom: known ? reading.doneAtFrom ?? 'resolution' : null,
  };
}

/**
 * Was everything that had to be ready by the release done before it? Tasks due after the release (preparation that
 * follows it) are not part of the question.
 *   'yes' | 'no' | 'not_yet' (release time not reached, some still open) | 'unknown' | 'none' (nothing was due by then)
 */
export function beforeRelease(items, releaseMs, now) {
  if (!Number.isFinite(releaseMs)) return 'unknown';
  const due = items.filter((x) => { const t = Date.parse(x.dueAt ?? ''); return !Number.isFinite(t) || t <= releaseMs; });
  if (!due.length) return 'none';
  const done = (x) => x.state === 'done' || x.state === 'done_late';
  const open = (x) => x.state === 'open' || x.state === 'overdue';
  const at = (x) => Date.parse(x.doneAt ?? '');
  // Done while the release time is still ahead is done before it, even when Jira kept no time for it.
  const inTime = (x) => done(x) && (now <= releaseMs || (Number.isFinite(at(x)) && at(x) <= releaseMs));
  if (due.some((x) => (open(x) && now > releaseMs) || (done(x) && Number.isFinite(at(x)) && at(x) > releaseMs))) return 'no';
  if (due.every(inTime)) return 'yes';
  if (due.some((x) => !open(x) && !inTime(x))) return 'unknown';
  return 'not_yet';
}

export function summarizeTasks(items, releaseMs, now) {
  const count = (state) => items.filter((x) => x.state === state).length;
  const s = {
    total: items.length,
    done: count('done'),
    doneLate: count('done_late'),
    open: count('open'),
    overdue: count('overdue'),
    unreadable: count('unreadable'),
    noSubtask: count('no_subtask'),
  };
  return { ...s, readable: s.done + s.doneLate + s.open + s.overdue, beforeRelease: beforeRelease(items, releaseMs, now) };
}

/**
 * The issues whose decisions are worth showing on this one: itself, its parent and its directly linked issues, taken
 * from the issue context. Only keys and a fixed wording for the relation are kept (no Jira free text).
 */
export function relatedIssues(issueKey, context) {
  const out = new Map([[issueKey, 'same work item']]);
  for (const e of context?.edges ?? []) {
    if (e?.from !== `issue:${issueKey}` || !String(e.to ?? '').startsWith('issue:')) continue;
    const key = e.to.slice('issue:'.length);
    const relation = e.rel === 'child_of' ? 'parent work item' : 'linked work item';
    if (!out.has(key) || relation === 'parent work item') out.set(key, key === issueKey ? 'same work item' : relation);
  }
  return out;
}

/** The goals recorded with the decision next to what the person asking can read about them now. */
export function compareGoals(recorded, current, readable) {
  return (recorded ?? []).map((g) => {
    const same = (x) => (g.id && x.id ? x.id === g.id : g.key && x.key ? x.key === g.key : x.name === g.name);
    const found = readable ? (current ?? []).find(same) ?? null : null;
    return {
      name: g.name,
      atDecision: { state: g.state ?? null, dueDate: g.dueDate ?? null },
      now: found ? { state: found.state ?? null, dueDate: found.dueDate ?? null } : null,
      nowStatus: !readable ? 'unavailable' : found ? 'read' : 'not_linked',
    };
  });
}
