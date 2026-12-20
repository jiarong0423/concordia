/**
 * What the PERSON (not the app) may do on a Jira issue. Concordia writes to Jira as the app, so without this check a
 * department member could read, or post to, an issue their own Jira permissions hide (Privilege Escalation Prevention).
 * The check runs as the user of the current invocation (asUser), so it answers only for that caller.
 */
const ALLOW_ALL = Object.freeze({ browse: true, comment: true, create: true, assign: true });

import { CALLER } from '../core/service/shared.js';

/** Test and preview default: every issue is visible. Production uses createJiraIssueAccess(). */
export const allowAllIssueAccess = { check: async () => ALLOW_ALL };

export function createJiraIssueAccess({ ttlMs = 60_000, clock = Date.now, request } = {}) {
  const cache = new Map(); // `${accountId}|${issueKey}` -> { at, value }
  const ask = request ?? (async (issueKey) => {
    const { default: api, route } = await import('@forge/api');
    return api.asUser().requestJira(route`/rest/api/3/mypermissions?issueKey=${issueKey}&permissions=BROWSE_PROJECTS,ADD_COMMENTS,CREATE_ISSUES,ASSIGN_ISSUES`, { headers: { Accept: 'application/json' } });
  });
  return {
    async check(accountId, issueKey) {
      // `asUser()` always asks Jira about the current invocation's caller, never another account.
      // Refuse (fail closed, without calling Jira or caching) if asked about someone else.
      const active = CALLER.getStore()?.accountId;
      if (active && active !== accountId) return { browse: false, comment: false, create: false, assign: false };
      const key = `${accountId}|${issueKey}`;
      const hit = cache.get(key);
      if (hit && clock() - hit.at < ttlMs) return hit.value;
      const res = await ask(issueKey);
      if (res.status === 404) return { browse: false, comment: false, create: false, assign: false }; // an issue the person cannot see looks missing to them
      if (res.status < 200 || res.status >= 300) throw new Error(`Jira permission check answered HTTP ${res.status}`);
      const p = (await res.json())?.permissions ?? {};
      const value = {
        browse: p.BROWSE_PROJECTS?.havePermission === true,
        comment: p.ADD_COMMENTS?.havePermission === true,
        // committing creates sub-tasks and assigns them as the app: only on behalf of a person who could do that in Jira
        create: p.CREATE_ISSUES?.havePermission === true,
        assign: p.ASSIGN_ISSUES?.havePermission === true,
      };
      cache.set(key, { at: clock(), value });
      return value;
    },
  };
}
