/**
 * A fresh course-team app in memory for the permission table: seven people, one Jira project, both ways in (panel and Rovo actions),
 * and a snapshot of every stored row, so that "nothing was written" can be checked.
 */
import { createApp } from '../../src/app.js';
import { createGroupDirectory } from '../../src/adapters/groupDirectory.js';
import { createTeamworkGraph } from '../../src/adapters/teamworkGraph.js';
import { MemoryRepo } from '../../src/adapters/memoryRepo.js';
import { JsArbiter } from '../../src/adapters/jsArbiter.js';
import { teamProfile } from '../../src/core/profiles.js';

export const SITE = 'ari:cloud:jira::site/11111111-1111-4111-8111-111111111111';
export const COMMENT = 'We need a cross review of the final cut before release.';

const COURSE_GROUPS = {
  fa_peer: ['concordia-peer-fa'],
  fa_other: ['concordia-peer-fa'],
  pm_lead: ['concordia-pm-review', 'concordia-pm-final'],
  dir_lead: ['concordia-director'],
  mgr2: ['concordia-manager-two'],
  outsider: [],
  admin1: [],
};
export const COURSE_ALL = 'peer_fa,pm_review,pm_final,director,manager_two';
export const COURSE_SIGNER = { peer_fa: 'fa_peer', pm_review: 'pm_lead', pm_final: 'pm_lead', director: 'dir_lead', manager_two: 'mgr2' };
export const COURSE_SUBMIT = {
  peer_fa: ['submit-required-checks-action', { checks: 'content_review' }],
  pm_review: ['submit-release-window-action', { urgency: 'normal' }],
  pm_final: ['submit-required-checks-action', { checks: 'final_cut_review' }],
  director: ['submit-review-requirement-action', { minReviewHours: 2, preferredReviewHours: 4 }],
  manager_two: ['submit-review-requirement-action', { minReviewHours: 2, preferredReviewHours: 4 }],
};

/** Silence the app's own console lines while a cell runs; keep them for evidence. */
export async function quiet(fn) {
  const keep = [console.log, console.warn, console.error, console.info];
  const lines = [];
  console.log = console.warn = console.error = console.info = (...a) => lines.push(a.map(String).join(' '));
  try { return { value: await fn(), lines }; } finally { [console.log, console.warn, console.error, console.info] = keep; }
}

/** blind: account ids that cannot browse any issue. */
export function world() {
  let now = Date.parse('2026-12-01T10:00:00Z');
  const profile = teamProfile('course');
  const GROUPS = COURSE_GROUPS;
  const repo = new MemoryRepo();
  const admins = new Set(['admin1']);
  const base = createGroupDirectory({
    registry: profile.registry,
    lookupGroups: async (id) => GROUPS[id] ?? [],
    lookupMembers: async (group) => Object.entries(GROUPS).filter(([, gs]) => gs.includes(group)).map(([id]) => id),
  });
  const directory = {
    ...base,
    isAdmin: async (id) => admins.has(id),
    isDecider: async () => false,
    accountExists: async (id) => id in GROUPS,
    displayNames: async (ids) => Object.fromEntries(ids.map((id) => [id, `Name of ${id}`])),
    searchUsers: async () => [],
  };
  directory.groupMembersOf = (dept) => directory.membersOf(dept);
  const blind = new Set();
  const issueAccess = {
    check: async (id) => {
      const seen = !blind.has(id);
      return { browse: seen, comment: seen, create: seen, assign: seen };
    },
  };
  const jiraLog = [];
  const jira = {
    comment: async (k, t) => { jiraLog.push(['comment', k, String(t).slice(0, 80)]); },
    notify: async (k, to, t) => { jiraLog.push(['notify', k, String(t).slice(0, 80)]); },
    onEscalated: async (k) => { jiraLog.push(['escalated', k]); },
    onCommitted: async (k) => { jiraLog.push(['committed', k]); return {}; },
  };
  const twg = createTeamworkGraph({
    request: async (_q, _v, op, headers) => ({
      status: 200,
      json: async () => (op === 'concordia_issueComments' && headers?.['X-Query-Context'] === SITE
        ? { data: { jiraWorkItemComments: { edges: [COMMENT].map((content) => ({ node: { __typename: 'JiraWorkItemComment', content, createdAt: `2026-11-${String(10 + (Number(String(_v?.id ?? '').replace(/\D/g, '').slice(-2)) % 18)).padStart(2, '0')}T10:00:00.000Z` } })) } } }
        : { data: {} }),
    }),
  });
  const context = {
    forIssue: async (key) => {
      return {
        source: 'jira-issue',
        nodes: [{ id: `issue:${key}`, type: 'issue', label: key, metadata: {} }],
        edges: [],
        suggestedDepts: [],
        issueId: `10${key.replace(/\D/g, '').padStart(3, '0')}`,
        parentId: null,
      };
    },
  };
  const app = createApp({ repo, jira, directory, context, issueAccess, teamworkGraph: twg, arbiter: new JsArbiter(), departments: profile.departments, config: profile.config, clock: () => now });
  const ctxOf = (accountId, extra) => ({ accountId, installContext: SITE, ...(extra ?? {}) });
  /** MCP / Rovo channel: exactly what a bound Forge action function does. */
  const act = (key, payload, accountId, extraCtx) => app.handleAction(payload, { ...ctxOf(accountId, extraCtx), moduleKey: key });
  /** Panel channel. */
  const ui = (call, payload, accountId, extraCtx) => app.handleUiResolver({ call, payload, context: ctxOf(accountId, extraCtx) });
  const version = async (id) => (await repo.getProposal(id)).version;

  const open = async (issueKey, { collect = true } = {}) => {
    const made = await act('create-proposal-action', { issueKey, title: `Video ${issueKey}`, requiredDepts: COURSE_ALL, sequential: true }, 'pm_lead');
    if (made.error) throw new Error(`open ${issueKey}: ${JSON.stringify(made.error)}`);
    if (collect) {
      for (const dept of COURSE_ALL.split(',')) {
        const [key, extra] = COURSE_SUBMIT[dept];
        const sent = await act(key, { proposalId: made.proposalId, expectedVersion: await version(made.proposalId), dept, ...extra }, COURSE_SIGNER[dept]);
        if (sent.error) throw new Error(`${key} ${dept}: ${JSON.stringify(sent.error)}`);
      }
    }
    return made.proposalId;
  };
  const solution = async (id) => (await repo.getLatestArbitration(id))?.result?.chosen?.id;
  const signPayload = async (id, dept, extra = {}) => ({ proposalId: id, solutionId: await solution(id), dept, decision: 'ack', expectedVersion: await version(id), ...extra });

  /** Every stored row of every table (every `_` field of the store), as `table -> sorted JSON rows`. */
  async function snapshot() {
    const out = {};
    for (const k of Object.keys(repo)) {
      if (!k.startsWith('_')) continue;
      const v = repo[k];
      let rows;
      if (v instanceof Map) rows = [...v.entries()].flatMap(([key, val]) => (Array.isArray(val) ? val.map((x) => stable([key, x])) : val instanceof Map ? [...val.entries()].map(([k2, x]) => stable([key, k2, x])) : [stable([key, val])]));
      else if (Array.isArray(v)) rows = v.map((x) => stable(x));
      else if (v instanceof Set) rows = [...v].map((x) => stable(x));
      else rows = [stable(v)];
      out[k] = rows.sort();
    }
    return { tables: out, jira: jiraLog.length };
  }

  return { app, repo, blind, act, ui, version, open, solution, signPayload, snapshot, SIGNER: COURSE_SIGNER, tick: (ms) => { now += ms; } };
}

function stable(v) {
  return JSON.stringify(v, (k, x) => {
    if (x instanceof Map) return { __map: [...x.entries()] };
    if (x instanceof Set) return { __set: [...x] };
    if (x && typeof x === 'object' && !Array.isArray(x)) return Object.fromEntries(Object.keys(x).sort().map((kk) => [kk, x[kk]]));
    return x;
  });
}

/** Rows added/removed per table between two snapshots, plus new Jira side effects. */
export function diff(a, b) {
  const changes = [];
  const names = new Set([...Object.keys(a.tables), ...Object.keys(b.tables)]);
  for (const t of names) {
    const A = new Set(a.tables[t] ?? []);
    const B = new Set(b.tables[t] ?? []);
    for (const r of B) if (!A.has(r)) changes.push({ table: t, op: '+', row: r });
    for (const r of A) if (!B.has(r)) changes.push({ table: t, op: '-', row: r });
  }
  if (b.jira !== a.jira) changes.push({ table: 'jira', op: '+', row: `${b.jira - a.jira} call(s)` });
  return changes;
}

/** Settings key of a settings row. */
export function settingKey(change) {
  if (change.table !== '_settings') return null;
  try {
    const r = JSON.parse(change.row);
    return Array.isArray(r) ? r[0] : r.k;
  } catch { return null; }
}
