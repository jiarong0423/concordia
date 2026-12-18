/**
 * Directory port backed by Jira group membership.
 *
 * Fail-closed: a missing account, a lookup error, or an unknown group never
 * grants a department. Results are cached briefly so a warm Forge instance
 * does not keep stale membership forever.
 */
import { DEFAULT_REGISTRY } from '../core/departments.js';

export const DEFAULT_GROUP_MAP = Object.freeze(DEFAULT_REGISTRY.groupMap());

export const DEFAULT_DECIDER_GROUP = 'concordia-deciders';
export const DEFAULT_WATCHER_GROUP = 'concordia-watchers';

/**
 * Production lookup: Jira groups of a user. `@forge/api` is imported lazily so
 * unit tests (and environments without the package) never load it.
 */
export async function jiraGroupLookup(accountId) {
  const { default: api, route } = await import('@forge/api');
  const res = await api.asApp().requestJira(route`/rest/api/3/user/groups?accountId=${accountId}`);
  if (!res.ok) throw new Error(`jira group lookup failed: HTTP ${res.status}`);
  const body = await res.json();
  return Array.isArray(body) ? body.map((g) => g?.name).filter(Boolean) : [];
}

/**
 * Members of a Jira group cannot be listed with this app's scopes: the Jira endpoint for it needs the broad
 * "manage:jira-configuration" scope, which a decision tool must not ask for. So by default nobody is looked up
 * from groups for notifications; people assigned inside the app are notified, and group membership still
 * decides roles (a person's own groups are read with read:jira-user). Tests inject `lookupMembers`.
 */
const noGroupMembers = async () => [];

export function createGroupDirectory({
  registry = DEFAULT_REGISTRY,
  lookupGroups = jiraGroupLookup,
  lookupMembers = noGroupMembers,
  groupMap = registry.groupMap(),
  deciderGroup = DEFAULT_DECIDER_GROUP,
  watcherGroup = DEFAULT_WATCHER_GROUP,
  ttlMs = 30_000,
  clock = Date.now,
  onError = (e) => console.error(`ERROR group lookup failed: ${e?.message ?? e}`),
} = {}) {
  const cache = new Map(); // accountId -> { at, groups }

  async function groupsOf(accountId) {
    if (typeof accountId !== 'string' || accountId.trim() === '') return [];
    const hit = cache.get(accountId);
    if (hit && clock() - hit.at < ttlMs) return hit.groups;
    try {
      const groups = await lookupGroups(accountId);
      cache.set(accountId, { at: clock(), groups });
      return groups;
    } catch (e) {
      onError(e);
      return []; // fail closed; not cached so the next call retries
    }
  }

  return {
    /** Drop every remembered answer, so the next read asks Jira. A whole reset: a stand-in's roles come from someone else's groups. */
    forget() {
      cache.clear();
    },
    async deptsOf(accountId) {
      const groups = await groupsOf(accountId);
      return new Set(groups.map((g) => groupMap[g]).filter((d) => registry.has(d)));
    },
    async isDecider(accountId) {
      return (await groupsOf(accountId)).includes(deciderGroup);
    },
    async isWatcher(accountId) {
      return (await groupsOf(accountId)).includes(watcherGroup);
    },
    /** People to notify for a department (by its Jira group). Never throws: a failed lookup means nobody is notified. */
    async membersOf(dept) {
      const group = Object.keys(groupMap).find((g) => groupMap[g] === dept);
      if (!group) return [];
      try {
        return await lookupMembers(group);
      } catch (e) {
        onError(e);
        return [];
      }
    },
    /** Like membersOf, but a failed lookup throws instead of answering "nobody" (red team R4 S5: that lifted a block). */
    async strictMembersOf(dept) {
      const group = Object.keys(groupMap).find((g) => groupMap[g] === dept);
      if (!group) return [];
      return lookupMembers(group);
    },
    /** Same answer as membersOf here: this directory knows groups only. */
    async groupMembersOf(dept) {
      return this.membersOf(dept);
    },
    async decidersOf() {
      try {
        return await lookupMembers(deciderGroup);
      } catch (e) {
        onError(e);
        return [];
      }
    },
  };
}
