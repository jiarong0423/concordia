/**
 * Current status of the sub-tasks Concordia created, read as the PERSON asking (asUser), so Jira's own permissions
 * decide what is seen. One search over the parent issues first; a key the search did not return (it can lag behind a
 * write, or be refused as a whole) is then read by itself. A key that still cannot be read is simply absent from the
 * answer: the caller reports it as unreadable, never as done or not done.
 */
import { checkJiraPath } from './jiraAdapter.js';
import { STATUS_CATEGORIES } from '../core/outcomes.js';
import { noteJira } from '../core/trace.js';

const KEY = /^[A-Z][A-Z0-9_]{1,20}-\d{1,9}$/;
const FIELDS = 'status,resolutiondate,statuscategorychangedate';
const MAX_KEYS = 100;
const MAX_PAGES = 3;
const MAX_SINGLE = 20;

/** Jira issue JSON -> reading, or null when it says nothing usable. */
export function readingOf(issue) {
  const f = issue?.fields ?? {};
  const category = f.status?.statusCategory?.key;
  if (!STATUS_CATEGORIES.includes(category)) return null;
  const valid = (v) => (typeof v === 'string' && Number.isFinite(Date.parse(v)) ? new Date(Date.parse(v)).toISOString() : null);
  if (category !== 'done') return { category, resolvedAt: null, doneAtFrom: null };
  const resolved = valid(f.resolutiondate);
  // Some workflows finish an issue without a resolution: the time it entered the done category is used, and said so.
  const changed = valid(f.statuscategorychangedate);
  return { category, resolvedAt: resolved ?? changed, doneAtFrom: resolved ? 'resolution' : changed ? 'status_change' : null };
}

export function createSubtaskReader({ request }) {
  const get = async (path) => {
    const res = await request('GET', checkJiraPath(path));
    if (res.status < 200 || res.status >= 300) throw new Error(`HTTP ${res.status}`);
    return res.json();
  };
  return {
    /** @returns {Promise<{ source: 'jira'|'unavailable', items: Record<string, { category: string, resolvedAt: string|null, doneAtFrom: string|null }> }>} */
    async read({ parents = [], keys = [] } = {}) {
      const wanted = [...new Set(keys.filter((k) => KEY.test(k)))].slice(0, MAX_KEYS);
      const items = {};
      if (!wanted.length) return { source: 'jira', items };
      const want = new Set(wanted);
      const keep = (issue) => {
        const reading = want.has(issue?.key) ? readingOf(issue) : null;
        if (reading) items[issue.key] = reading;
      };
      const under = [...new Set(parents.filter((k) => KEY.test(k)))];
      if (under.length) {
        try {
          const jql = encodeURIComponent(`parent in (${under.map((k) => `"${k}"`).join(',')})`);
          let token = null;
          for (let page = 0; page < MAX_PAGES; page++) {
            const body = await get(`/rest/api/3/search/jql?jql=${jql}&fields=${encodeURIComponent(FIELDS)}&maxResults=100${token ? `&nextPageToken=${encodeURIComponent(token)}` : ''}`);
            for (const issue of body?.issues ?? []) keep(issue);
            token = body?.nextPageToken ?? null;
            if (!token || wanted.every((k) => items[k])) break;
          }
        } catch (e) {
          console.error(`ERROR sub-task search failed: ${e?.message ?? e}`);
        }
      }
      const missing = wanted.filter((k) => !items[k]).slice(0, MAX_SINGLE);
      await Promise.all(missing.map(async (k) => {
        try {
          keep(await get(`/rest/api/3/issue/${encodeURIComponent(k)}?fields=${FIELDS}`));
        } catch (e) {
          console.error(`ERROR sub-task status read failed: ${e?.message ?? e}`);
        }
      }));
      return { source: Object.keys(items).length ? 'jira' : 'unavailable', items };
    },
  };
}

/** No reader configured: everything is unreadable. */
export const noSubtaskReader = Object.freeze({ read: async () => ({ source: 'unavailable', items: {} }) });

/** Production request: Forge asUser Jira REST. Lazy import keeps tests free of @forge/api. */
export function forgeUserRequest() {
  return async (method, path) => {
    const { default: api, assumeTrustedRoute } = await import('@forge/api');
    const t0 = Date.now();
    try {
      // assumeTrustedRoute is Forge's API for a path built and checked by the app (see checkJiraPath).
      return await api.asUser().requestJira(assumeTrustedRoute(checkJiraPath(path)), { method, headers: { Accept: 'application/json' } });
    } finally {
      noteJira(Date.now() - t0);
    }
  };
}
