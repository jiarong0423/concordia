/**
 * Atlassian Teamwork Graph (Forge Preview): which company goals a Jira issue supports, and which teams a person is in.
 * Read-only, as the person (asUser), so it only returns what that person may see. Uses Atlassian's curated queries
 * jiraWorkItemGoals and atlassianUserInTeams (no Cypher, nothing to register).
 *
 * Verified on a live site (2026-11-09): the gateway needs an operation name of the shape `company_operation` and the
 * header X-Query-Context set to the site ARI (`ari:cloud:jira::site/<cloudId>`, which Forge passes to every function as
 * installContext). An issue is `ari:cloud:jira:<cloudId>:issue/<issueId>`, a person `ari:cloud:identity::user/<accountId>`.
 *
 * Never throws: without the graph scopes, on a site without the data, or when the API changes, it answers
 * { source: 'unavailable' } and Concordia carries on without goals and teams.
 */

import { createHash } from 'node:crypto';
import { detect } from '../core/admission.js';

export const GOALS_QUERY = `query concordia_issueGoals($id: ID!) {
  jiraWorkItemGoals(id: $id, first: 5) { edges { node { __typename ... on AtlassianGoal { id name key url dueDateEndedAt archived } } } }
}`;
// The goal's latest update: its state (on track, at risk, ...) as the goal owner last reported it.
export const GOAL_STATUS_QUERY = `query concordia_goalStatus($g: ID!) {
  atlassianGoalUpdates(goalId: $g, first: 1) { edges { node { __typename ... on AtlassianGoalUpdate { newState createdAt } } } }
}`;
// Comments on the issue in the last 30 days: conditions people wrote down but nobody turned into a department yet.
export const COMMENTS_QUERY = `query concordia_issueComments($id: ID!) {
  jiraWorkItemComments(id: $id, since: "P30D", first: 25) { edges { node { __typename ... on JiraWorkItemComment { content createdAt deleted } } } }
}`;
export const TEAMS_QUERY = `query concordia_userTeams($u: ID!) {
  atlassianUserInTeams(userId: $u, first: 10) { edges { node { __typename ... on AtlassianTeam { id displayName profileUrl } } } }
}`;
// The people in a team (account id and name only; never e-mail), so an administrator can hand a whole team a department.
export const TEAM_MEMBERS_QUERY = `query concordia_teamMembers($t: ID!) {
  atlassianTeamMembers(teamAri: $t, first: 25) { edges { node { __typename ... on AtlassianUser { accountId name } } } }
}`;

const SITE_ARI = /^ari:cloud:jira::site\/([0-9a-f-]{20,})$/i;
const ISSUE_ID = /^\d{1,18}$/;
const ACCOUNT = /^[A-Za-z0-9:_-]{1,128}$/;
const TEAM_ARI = /^ari:cloud:identity::team\/[0-9a-f-]{20,}$/i;
const GOAL_ARI = /^ari:cloud:townsquare:[0-9a-f-]{20,}:goal\/[0-9a-f-]{20,}$/i;
const GOAL_STATES = new Set(['PENDING', 'ON_TRACK', 'AT_RISK', 'OFF_TRACK', 'DONE', 'PAUSED', 'CANCELLED', 'ARCHIVED']);
// A calendar day that exists (2026-02-31 is refused: Date.parse would roll it over to March).
const isoDay = (v) => {
  if (typeof v !== 'string' || !/^\d{4}-\d\d-\d\dT/.test(v)) return null;
  const day = v.slice(0, 10);
  const t = Date.parse(`${day}T00:00:00Z`);
  return Number.isFinite(t) && new Date(t).toISOString().slice(0, 10) === day ? day : null;
};
const UNAVAILABLE = (note) => ({ source: 'unavailable', goals: [], teams: [], note });

/** The cloud id inside a Forge installContext, or null. */
export function cloudIdOf(site) {
  return typeof site === 'string' ? (site.match(SITE_ARI)?.[1] ?? null) : null;
}

// Goal and team names come from other people's content: the same gate as a Jira summary (secrets or instructions → withheld).
/** The same normalisation as clean, without the cut: used to tell whether a comment was cut (red team R3 A P1-2: the cut
 * was decided on the raw text while the text itself was cut after NFKC, which can make "…" three characters). */
// Text in a comment that looks like a Concordia comment ref is replaced with "[ref]" before anyone sees or checks it, so a
// comment cannot hand an assistant a ref to copy that was never given out (red team R11 L67 F3: copying one cost −3).
const REF_LOOKALIKE = /c\s*[-\u2010-\u2015\u2212]?\s*(?:\d{8}|undated)\s*[-\u2010-\u2015\u2212]?\s*[0-9a-f]{10}/giu;
const normal = (s) => s.normalize('NFKC').replace(/[\u200B-\u200F\u202A-\u202E\u2066-\u2069]/g, '').replace(REF_LOOKALIKE, '[ref]').replace(/\s+/g, ' ').trim();
const clean = (s, n = 200) => {
  if (typeof s !== 'string') return null;
  const t = normal(s).slice(0, n);
  if (!t) return null;
  // Scanned as written too: collapsing white space first turned "token\nrest" into two words the patterns miss (red team R4).
  const bad = (x) => detect(x).some((y) => y.cls === 'secret' || y.cls === 'injection');
  return bad(t) || bad(s.slice(0, n * 2 + 64).replace(/\p{Cf}/gu, '')) ? '[withheld]' : t; // invisible characters alone are removed, as above
};
/**
 * A stable reference to one comment that does not depend on a comment id (the graph's comment fields are not all
 * documented): its day plus a hash of its cleaned text. Re-reading the issue gives the same reference for the same
 * comment, so a quote can be checked against exactly that comment later (C19, 2026-11-22).
 */
/** How much of a comment Concordia reads (and an assistant can quote); service.js uses the same limit. */
export const COMMENT_CHARS = 1000;
export const commentRef = (text, at) => `c-${at ? at.replaceAll('-', '') : 'undated'}-${createHash('sha256').update(String(text)).digest('hex').slice(0, 10)}`;
const webUrl = (u) => (typeof u === 'string' && /^https:\/\/[^\s]+$/i.test(u) ? u : null);

/**
 * @param {{ request: (query: string, variables: object, operationName: string, headers: object) => Promise<{ ok?: boolean, status?: number, json: () => Promise<any> }> }} deps
 */
export function createTeamworkGraph({ request, clock = Date.now }) {
  const now = clock;
  async function ask(site, query, variables, operationName) {
    const res = await request(query, variables, operationName, { 'X-Query-Context': site });
    if (res?.status && (res.status < 200 || res.status >= 300)) throw new Error(`Teamwork Graph answered HTTP ${res.status}`);
    const body = await res.json();
    // An answer that carries errors and nothing usable (a partial failure or a rate limit) is "could not be read", never
    // "there are none": it would hide a goal from the panel and be remembered for five minutes (2026-12-01).
    const empty = (v) => v == null || (Array.isArray(v.edges) && !v.edges.some((e) => e?.node));
    if (Array.isArray(body?.errors) && body.errors.length && (!body.data || Object.values(body.data).every(empty))) throw new Error(clean(body.errors[0]?.message, 160) ?? 'Teamwork Graph error');
    return body?.data ?? {};
  }
  const goalsOf = async (site, cloudId, issueId) => {
    const data = await ask(site, GOALS_QUERY, { id: `ari:cloud:jira:${cloudId}:issue/${issueId}` }, 'concordia_issueGoals');
    return (data?.jiraWorkItemGoals?.edges ?? [])
      .map((e) => e?.node)
      .filter((n) => n?.__typename === 'AtlassianGoal' && clean(n.name) && n.archived !== true)
      .map((n) => ({ name: clean(n.name), key: clean(n.key, 40), url: webUrl(n.url), id: typeof n.id === 'string' && GOAL_ARI.test(n.id) ? n.id : null, dueDate: isoDay(n.dueDateEndedAt) }));
  };
  // Adds each goal's latest reported state; a goal whose state cannot be read simply has none. Remembered for five
  // minutes per goal: a panel load would otherwise ask once per goal every time (sponsor review, 2026-11-09).
  const stateCache = new Map();
  const withStatus = async (site, goals) => Promise.all(goals.slice(0, 3).map(async (g) => {
    if (!g.id) return { ...g, state: null };
    const hit = stateCache.get(g.id);
    if (hit && now() - hit.at < 300_000) return { ...g, state: hit.state };
    try {
      const data = await ask(site, GOAL_STATUS_QUERY, { g: g.id }, 'concordia_goalStatus');
      const n = data?.atlassianGoalUpdates?.edges?.[0]?.node;
      const state = GOAL_STATES.has(n?.newState) ? n.newState : null;
      stateCache.set(g.id, { at: now(), state });
      if (stateCache.size > 500) stateCache.clear();
      return { ...g, state };
    } catch {
      return { ...g, state: null };
    }
  }));

  return {
    /** Members of one team (at most 25): { accountId, name }. */
    async teamMembers({ site, teamId } = {}) {
      if (!cloudIdOf(site)) return { ...UNAVAILABLE('no site context'), members: [] };
      if (!TEAM_ARI.test(String(teamId ?? ''))) return { ...UNAVAILABLE('no team id'), members: [] };
      try {
        const data = await ask(site, TEAM_MEMBERS_QUERY, { t: teamId }, 'concordia_teamMembers');
        const members = (data?.atlassianTeamMembers?.edges ?? [])
          .map((e) => e?.node)
          .filter((n) => n?.__typename === 'AtlassianUser' && ACCOUNT.test(String(n.accountId ?? '')))
          .map((n) => ({ accountId: n.accountId, name: clean(n.name, 80) }));
        return { source: 'teamwork-graph', members };
      } catch (e) {
        console.error(`ERROR Teamwork Graph team members failed: ${e?.message ?? e}`);
        return { ...UNAVAILABLE('Teamwork Graph did not answer'), members: [] };
      }
    },

    /**
     * Comments on the issue from the last 30 days, as text the person may read. Comments Concordia wrote itself, deleted
     * ones and any that carry secrets or instructions are left out.
     * @returns {Promise<{ source: 'teamwork-graph' | 'unavailable', comments: { ref: string, text: string, at: string|null }[] }>}
     */
    async recentComments({ site, issueId } = {}) {
      const cloudId = cloudIdOf(site);
      if (!cloudId) return { ...UNAVAILABLE('no site context'), comments: [] };
      if (!ISSUE_ID.test(String(issueId ?? ''))) return { ...UNAVAILABLE('no issue id'), comments: [] };
      try {
        const data = await ask(site, COMMENTS_QUERY, { id: `ari:cloud:jira:${cloudId}:issue/${issueId}` }, 'concordia_issueComments');
        const comments = (data?.jiraWorkItemComments?.edges ?? [])
          .map((e) => e?.node)
          .filter((n) => n?.__typename === 'JiraWorkItemComment' && n.deleted !== true)
          .map((n) => ({ text: clean(n.content, COMMENT_CHARS), at: isoDay(n.createdAt), truncated: typeof n.content === 'string' && normal(n.content).length > COMMENT_CHARS }))
          .filter((c) => c.text && c.text !== '[withheld]' && !/^Concordia\b/.test(c.text))
          .map((c) => ({ ref: commentRef(c.text, c.at), ...c }));
        return { source: 'teamwork-graph', comments };
      } catch (e) {
        console.error(`ERROR Teamwork Graph comments failed: ${e?.message ?? e}`);
        return { ...UNAVAILABLE('Teamwork Graph did not answer'), comments: [] };
      }
    },

    /**
     * Goals linked to the issue; when it has none, the goals of its parent (a campaign task inherits its epic's goal).
     * @returns {Promise<{ source: 'teamwork-graph' | 'unavailable', goals: { name: string, key: string|null, url: string|null, via: 'issue'|'parent' }[], note?: string }>}
     */
    async goalsFor({ site, issueId, parentId } = {}) {
      const cloudId = cloudIdOf(site);
      if (!cloudId) return UNAVAILABLE('no site context');
      if (!ISSUE_ID.test(String(issueId ?? ''))) return UNAVAILABLE('no issue id');
      try {
        const own = await goalsOf(site, cloudId, issueId);
        if (own.length) return { source: 'teamwork-graph', goals: await withStatus(site, own.map((g) => ({ ...g, via: 'issue' }))) };
        if (ISSUE_ID.test(String(parentId ?? ''))) {
          const inherited = await goalsOf(site, cloudId, parentId);
          return { source: 'teamwork-graph', goals: await withStatus(site, inherited.map((g) => ({ ...g, via: 'parent' }))) };
        }
        return { source: 'teamwork-graph', goals: [] };
      } catch (e) {
        console.error(`ERROR Teamwork Graph goals failed: ${e?.message ?? e}`);
        return UNAVAILABLE('Teamwork Graph did not answer');
      }
    },

    /** Teams the person belongs to (most recently updated first). */
    async teamsFor({ site, accountId } = {}) {
      if (!cloudIdOf(site)) return UNAVAILABLE('no site context');
      if (!ACCOUNT.test(String(accountId ?? ''))) return UNAVAILABLE('no account');
      try {
        const data = await ask(site, TEAMS_QUERY, { u: `ari:cloud:identity::user/${accountId}` }, 'concordia_userTeams');
        const teams = (data?.atlassianUserInTeams?.edges ?? [])
          .map((e) => e?.node)
          .filter((n) => n?.__typename === 'AtlassianTeam' && clean(n.displayName))
          .map((n) => ({ id: typeof n.id === 'string' && TEAM_ARI.test(n.id) ? n.id : null, name: clean(n.displayName, 80), url: webUrl(n.profileUrl) }));
        return { source: 'teamwork-graph', teams };
      } catch (e) {
        console.error(`ERROR Teamwork Graph teams failed: ${e?.message ?? e}`);
        return UNAVAILABLE('Teamwork Graph did not answer');
      }
    },
  };
}

/** Tests and preview: no graph. */
export const noTeamworkGraph = {
  goalsFor: async () => UNAVAILABLE('not configured'),
  recentComments: async () => ({ ...UNAVAILABLE('not configured'), comments: [] }),
  teamMembers: async () => ({ ...UNAVAILABLE('not configured'), members: [] }),
  teamsFor: async () => UNAVAILABLE('not configured'),
};

/** Production: @forge/api asUser().requestTeamworkGraph (lazy import keeps tests free of @forge/api). */
export function createForgeTeamworkGraph() {
  return createTeamworkGraph({
    request: async (query, variables, operationName, headers) => {
      const { default: api } = await import('@forge/api');
      return api.asUser().requestTeamworkGraph(query, variables, operationName, undefined, headers);
    },
  });
}
