/**
 * Jira write-back. Runs as the app (asApp) so it never depends on who clicked.
 * Every step is independent: one failing step does not stop the others, and all failures are
 * thrown together at the end so the service records them in the audit chain (jira_side_effect).
 * `request` is injected so tests can run the real sequence without a Jira site.
 */
import { noteJira } from '../core/trace.js';
import { describeCommitted, detectSod, MENTION_RE } from '../core/tasks.js';
import { defaultDeptName } from '../core/departments.js';

/**
 * Atlassian document. `{{mention:<accountId>}}` placeholders become inline @mentions (Jira shows the display name and
 * notifies the person) ONLY for account ids the caller passes in `mentions`, i.e. people Concordia itself chose to
 * mention. The same text carries user input (titles, reasons, notes): a placeholder typed by a user for anyone else
 * stays plain text and notifies nobody (red-team finding 2026-11-09). `mentions` not already mentioned inline are
 * added in a last paragraph.
 */
const lineContent = (line, seen, allowed) => {
  const out = [];
  let last = 0;
  for (const m of line.matchAll(MENTION_RE)) {
    if (!allowed.has(m[1])) continue; // not chosen by Concordia: left in the surrounding text, as typed
    if (m.index > last) out.push({ type: 'text', text: line.slice(last, m.index) });
    out.push({ type: 'mention', attrs: { id: m[1], text: '@user' } });
    seen.add(m[1]);
    last = m.index + m[0].length;
  }
  if (last < line.length) out.push({ type: 'text', text: line.slice(last) });
  return out;
};
export const adf = (text, mentions = []) => {
  const allowed = new Set(mentions.filter((id) => typeof id === 'string' && id));
  const seen = new Set();
  const paragraphs = String(text).split('\n').map((line) => ({ type: 'paragraph', content: line ? lineContent(line, seen, allowed) : [] }));
  const rest = [...allowed].filter((id) => !seen.has(id));
  return {
    type: 'doc',
    version: 1,
    content: [
      ...paragraphs,
      ...(rest.length
        ? [{ type: 'paragraph', content: rest.flatMap((id) => [{ type: 'mention', attrs: { id, text: '@user' } }, { type: 'text', text: ' ' }]) }]
        : []),
    ],
  };
};

export function createJiraAdapter({ request }) {
  const call = async (method, path, body) => {
    const res = await request(method, path, body);
    if (res.status < 200 || res.status >= 300) throw new Error(`${method} ${path} -> HTTP ${res.status}`);
    return res;
  };
  const issuePath = (issueKey) => `/rest/api/3/issue/${encodeURIComponent(issueKey)}`;
  const comment = (issueKey, text, mentions = []) => call('POST', `${issuePath(issueKey)}/comment`, { body: adf(text, mentions) });

  async function subtaskTarget(issueKey) {
    const issue = await (await call('GET', `${issuePath(issueKey)}?fields=project,issuetype`)).json();
    if (issue.fields?.issuetype?.subtask) return null; // a sub-task cannot have sub-tasks
    const projectId = issue.fields?.project?.id;
    const types = await (await call('GET', `/rest/api/3/issuetype/project?projectId=${encodeURIComponent(projectId)}`)).json();
    const sub = (Array.isArray(types) ? types : []).find((t) => t.subtask);
    return sub ? { projectId, issueTypeId: sub.id } : null;
  }

  return {
    comment,
    /** An @mention comment: the only notification channel a Forge app has on Jira Cloud. */
    notify: (issueKey, accountIds, text) => comment(issueKey, `Concordia: ${text}`, accountIds),
    /** External audit anchor: the newest chain entry stored on the Jira issue, outside Concordia's own database. */
    async anchor(issueKey, proposalId, a) {
      await call('PUT', `${issuePath(issueKey)}/properties/concordia.anchor.${encodeURIComponent(proposalId)}`, { eventId: a.eventId, hash: a.hash, at: a.at });
    },
    async readAnchor(issueKey, proposalId) {
      const res = await request('GET', `${issuePath(issueKey)}/properties/concordia.anchor.${encodeURIComponent(proposalId)}`);
      if (res.status === 404) return null;
      if (res.status < 200 || res.status >= 300) throw new Error(`anchor read -> HTTP ${res.status}`);
      const body = await res.json();
      return body?.value ?? null;
    },
    /**
     * The mark that a proposal's record has a gap, kept on the Jira issue when both Concordia's database and its key-value
     * store refused it (the third place; owner 2026-12-15). Holds a count, tool names, a time and entry hashes; nothing about a person.
     */
    async gapMark(issueKey, proposalId, mark) {
      await call('PUT', `${issuePath(issueKey)}/properties/concordia.gap.${encodeURIComponent(proposalId)}`, { count: mark.count, tools: mark.tools, at: mark.at, ...(mark.unanchored?.length ? { unanchored: mark.unanchored } : {}) });
    },
    async readGapMark(issueKey, proposalId) {
      const res = await request('GET', `${issuePath(issueKey)}/properties/concordia.gap.${encodeURIComponent(proposalId)}`);
      if (res.status === 404) return null;
      if (res.status < 200 || res.status >= 300) throw new Error(`gap mark read -> HTTP ${res.status}`);
      const body = await res.json();
      return body?.value ?? null;
    },
    async onEscalated(issueKey, reason) {
      await comment(issueKey, `Concordia escalated this decision to a person: ${reason}`);
    },
    /**
     * `rights` says what the app may do for the person who completed the decision: sub-tasks are created only with
     * `subtasks`, and assigned only with `assign`; without them the comment says why no sub-tasks were made.
     * Returns `{ subtasks: [{ taskId, key }] }` for the ones created; when a step fails, the thrown error carries the
     * same list (`error.subtasks`), so the ones that do exist can still be followed.
     */
    async onCommitted(issueKey, plan, explanation, rights = { subtasks: true, assign: true }) {
      const tasks = plan.tasks ?? [];
      const makeSubtasks = rights?.subtasks === true;
      const assign = rights?.assign === true;
      const errors = [];
      const made = new Map(); // taskId -> key of the sub-task Jira created
      const createSubtask = async (taskId, fields) => {
        const res = await call('POST', '/rest/api/3/issue', { fields });
        // The sub-task exists from here on: an unreadable answer is logged, never turned into a retry or a second one.
        let key = null;
        try { key = (await res.json?.())?.key ?? null; } catch { key = null; }
        if (typeof key === 'string' && /^[A-Z][A-Z0-9_]{1,20}-\d{1,9}$/.test(key)) made.set(taskId, key);
        else console.warn(`WARN sub-task ${taskId} created but Jira returned no key: its status cannot be followed`);
      };
      const step = async (name, fn) => {
        try {
          return await fn();
        } catch (e) {
          errors.push(`${name}: ${e?.message ?? e}`);
          return undefined;
        }
      };
      const releaseIso = new Date(plan.release_at * 60000).toISOString();
      const sod = plan.sod_warning !== undefined
        ? { sod_warning: Boolean(plan.sod_warning), sod_notice: plan.sod_notice ?? null }
        : detectSod(plan.approvals);
      if (sod.sod_warning) {
        plan.sod_warning = true;
        plan.sod_notice = sod.sod_notice;
      }
      // The independent write-backs run together (each Jira call is ~0.2-1 s; one after another they added up to many seconds).
      // The issue's own due date is the team's deadline and is never overwritten: the release date goes into the decision
      // property and the comment (committing once replaced the team's deadline with the release date).
      const [, , target] = await Promise.all([
      step('comment', () => comment(issueKey, describeCommitted(plan, tasks, explanation) + (makeSubtasks || !tasks.length ? '' : `\nSub-tasks were not created: ${rights?.why ?? 'not permitted'}. The follow-up tasks above are the plan.`), [...new Set([...tasks.map((t) => t.ownerAccountId), ...(plan.approvals ? detectSod(plan.approvals).conflicts.map((c) => c.accountId) : [])].filter(Boolean))])),
      // One property per proposal, like the audit anchor: two proposals on one issue each keep their own decision (Multi-Proposal Isolation & Idempotency:
      // the second commit overwrote the first one's).
      step('property', () =>
        call('PUT', `${issuePath(issueKey)}/properties/concordia.decision.${encodeURIComponent(plan.proposal_id)}`, {
          proposalId: plan.proposal_id,
          solutionId: plan.solution_id,
          releaseAt: releaseIso,
          ...(plan.deliverable?.label ? { deliverable: plan.deliverable.label, ...(plan.deliverable.of != null ? { deliverableApprovedFor: plan.deliverable.approvedFor, deliverableOf: plan.deliverable.of } : {}) } : {}),
          tasks: tasks.map((t) => ({ id: t.id, dept: t.dept, owner: t.ownerAccountId, dueAt: t.dueAt })),
          sod_warning: Boolean(plan.sod_warning),
          ...(plan.sod_notice ? { sod_notice: plan.sod_notice } : {}),
        }),
      ),
      tasks.length && makeSubtasks ? step('subtask-lookup', () => subtaskTarget(issueKey)) : null,
      ]);
      if (target) {
        await Promise.all(tasks.map((t) =>
          step(`subtask ${t.id}`, async () => {
            const fields = {
              project: { id: target.projectId },
              parent: { key: issueKey },
              issuetype: { id: target.issueTypeId },
              summary: `[${defaultDeptName(t.dept)}] ${t.title}`.slice(0, 250),
              duedate: t.dueAt.slice(0, 10),
            };
            if (!t.ownerAccountId || !assign) return createSubtask(t.id, fields);
            try {
              return await createSubtask(t.id, { ...fields, assignee: { accountId: t.ownerAccountId } });
            } catch (e) {
              // Assignee not allowed on this project: create it unassigned, and say so in the log (it used to be silent).
              console.warn(`WARN sub-task ${t.id} created unassigned: ${e?.message ?? e}`);
              return createSubtask(t.id, fields);
            }
          })));
      }
      const subtasks = tasks.filter((t) => made.has(t.id)).map((t) => ({ taskId: t.id, key: made.get(t.id) }));
      if (errors.length) throw Object.assign(new Error(errors.join('; ')), { subtasks });
      return { subtasks };
    },
  };
}

/**
 * Paths this adapter builds itself: a Jira REST v3 path whose variable parts were already encoded
 * (encodeURIComponent for issue keys, server-generated ids for property keys). Anything else is refused before it
 * reaches Forge, so a value can never walk to another endpoint.
 */
export function checkJiraPath(path) {
  // Encoded dots and slashes in the path part (before ?) are refused too: %2e%2e would otherwise walk out of /rest/api/3/.
  if (typeof path !== 'string' || !path.startsWith('/rest/api/3/') || /\.\.|\/\/|[\s#\\]/.test(path) || /%2e|%2f|%5c/i.test(path.split('?')[0])) {
    throw new Error(`refused Jira path: ${String(path).slice(0, 80)}`);
  }
  return path;
}

/** Production request function: Forge asApp Jira REST. Lazy import keeps tests free of @forge/api. */
export function forgeRequest() {
  return async (method, path, body) => {
    const { default: api, assumeTrustedRoute } = await import('@forge/api');
    const t0 = Date.now();
    try {
      // assumeTrustedRoute is Forge's API for a path built and checked by the app (see checkJiraPath).
      return await api.asApp().requestJira(assumeTrustedRoute(checkJiraPath(path)), {
        method,
        headers: { Accept: 'application/json', ...(body ? { 'Content-Type': 'application/json' } : {}) },
        ...(body ? { body: JSON.stringify(body) } : {}),
      });
    } finally {
      const ms = Date.now() - t0;
      noteJira(ms);
      if (ms >= 700) console.warn(`WARN slow jira ${ms}ms ${method} ${String(path).split('?')[0].replace(/[A-Z][A-Z0-9]+-\d+/g, 'KEY')}`);
    }
  };
}
