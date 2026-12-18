/**
 * Who may act, and as which department.
 *
 *   departments = Jira groups (registry.group)  ∪  members the app administrator assigned
 *   administrator = Jira site administrator  ∪  accounts in the app's admin table
 *   decider (may resolve escalations) = members of the decider group  ∪  administrators
 *
 * Assigning members in the app means a fresh site (for example a judge's) works without
 * anyone first creating Jira groups. Everything fails closed: a failed lookup grants nothing.
 */
import { DEFAULT_REGISTRY } from '../core/departments.js';
import { createGroupDirectory } from './groupDirectory.js';
import { cachedRepo } from '../core/callCache.js';
import { standInAdminKey } from '../core/approvers.js';

/** One of the two reads below, as the invoking user. */
async function askAsCaller(what) {
  const { default: api, route } = await import('@forge/api');
  return api.asUser().requestJira(what === 'myself' ? route`/rest/api/3/myself` : route`/rest/api/3/mypermissions?permissions=ADMINISTER`);
}

/**
 * Is this account a Jira site administrator? Jira answers `asUser` only about the person who made the current call, so for
 * anyone else the answer is null ("cannot be asked"), never the caller's own permission under another name.
 */
export function createJiraSiteAdminLookup(ask = askAsCaller) {
  return async (accountId) => {
    const me = await ask('myself');
    if (!me.ok) throw new Error(`caller lookup failed: HTTP ${me.status}`);
    if ((await me.json())?.accountId !== accountId) return null;
    const res = await ask('permissions');
    if (!res.ok) throw new Error(`permission lookup failed: HTTP ${res.status}`);
    return (await res.json())?.permissions?.ADMINISTER?.havePermission === true;
  };
}

export const jiraSiteAdminLookup = createJiraSiteAdminLookup();

/** People picker for the admin panel: [{ accountId, displayName }]. Runs as the invoking user. */
export async function jiraUserSearch(query) {
  const { default: api, route } = await import('@forge/api');
  const res = await api.asUser().requestJira(route`/rest/api/3/user/search?query=${query}&maxResults=10`);
  if (!res.ok) throw new Error(`user search failed: HTTP ${res.status}`);
  const body = await res.json();
  return (Array.isArray(body) ? body : []).filter((u) => u?.accountType === 'atlassian' && u.active !== false).map((u) => ({ accountId: u.accountId, displayName: u.displayName }));
}

/** Display names for account ids (one bulk call, up to 50 per request). Missing or inactive users are simply absent. */
export async function jiraDisplayNames(ids) {
  const { default: api, assumeTrustedRoute } = await import('@forge/api');
  const out = {};
  for (let i = 0; i < ids.length; i += 50) {
    const qs = ids.slice(i, i + 50).map((id) => `accountId=${encodeURIComponent(id)}`).join('&');
    // every id is encodeURIComponent-ed above, so the built path is trusted
    const res = await api.asApp().requestJira(assumeTrustedRoute(`/rest/api/3/user/bulk?${qs}&maxResults=50`));
    if (!res.ok) throw new Error(`display names failed: HTTP ${res.status}`);
    const body = await res.json();
    for (const u of body?.values ?? []) if (u?.accountId && u.displayName) out[u.accountId] = u.displayName;
  }
  return out;
}

export function createAccessDirectory({
  repo,
  registry = DEFAULT_REGISTRY,
  lookupGroups,
  siteAdmin = jiraSiteAdminLookup,
  searchUsers = jiraUserSearch,
  lookupNames = jiraDisplayNames,
  ttlMs = 30_000,
  clock = Date.now,
  onError = (e) => console.error(`ERROR access lookup failed: ${e?.message ?? e}`),
  ...groupOptions
} = {}) {
  // Role, stand-in and admin reads repeat within one press; inside the panel's call cache they are read once (callCache.js).
  repo = cachedRepo(repo);
  const groups = createGroupDirectory({ registry, ...(lookupGroups ? { lookupGroups } : {}), ttlMs, clock, onError, ...groupOptions });
  const adminCache = new Map(); // accountId -> { at, value }
  const nameCache = new Map(); // accountId -> { at, name }
  // Identical lookups that are in flight at the same moment share one answer (never cached once finished, so nothing goes stale).
  const inflight = new Map();
  const shared = (key, fn) => {
    if (!inflight.has(key)) inflight.set(key, fn().finally(() => inflight.delete(key)));
    return inflight.get(key);
  };

  async function ownDepts(accountId) {
    if (typeof accountId !== 'string' || !accountId.trim()) return new Set();
    const out = new Set(await groups.deptsOf(accountId));
    try {
      for (const d of await repo.listMemberDepts(accountId)) if (registry.has(d)) out.add(d);
    } catch (e) {
      onError(e); // fail closed for the table part; group part still counts
    }
    return out;
  }

  const dir = {
    /** Drop the remembered Jira groups (an approval reads them again). */
    forgetGroups: () => groups.forget(),
    /** Own departments plus those handed over to this person while the delegator is away (one level, never chained). */
    deptsOf: (accountId) => shared(`depts:${accountId}`, async () => {
      if (typeof accountId !== 'string' || !accountId.trim()) return new Set();
      const [out, rows] = await Promise.all([
        ownDepts(accountId),
        Promise.resolve().then(() => repo.listDelegations(clock())).then((all) => all.filter((d) => d.toAccount === accountId)).catch((e) => { onError(e); return []; }),
      ]);
      try {
        // A department whose approval must come from a person (Legal) reaches a stand-in only when an administrator set the
        // stand-in. Worked out on every call: the delegator may have joined Legal after handing over (red team 2026-11-09).
        const sets = await Promise.all(rows.map(async (d) => {
          const depts = await ownDepts(d.fromAccount);
          return { depts, byAdmin: [...depts].some((x) => registry.humanConfirm?.(x)) && (await dir.setByAdmin(d)) };
        }));
        for (const { depts, byAdmin } of sets) for (const d of depts) if (byAdmin || !registry.humanConfirm?.(d)) out.add(d);
      } catch (e) {
        onError(e);
      }
      return out;
    }),
    /** Own departments only (Jira groups and assigned members), without what was handed over to this person. */
    ownDeptsOf: (accountId) => shared(`own:${accountId}`, () => ownDepts(accountId)),
    isAdmin: (accountId) => shared(`admin:${accountId}`, async () => {
      if (typeof accountId !== 'string' || accountId === '') return false;
      try {
        if (await repo.isTableAdmin(accountId)) return true;
      } catch (e) {
        onError(e);
      }
      return dir.isSiteAdmin(accountId);
    }),
    /** The Jira half of isAdmin. True only about the person calling, or from their own recent call. */
    async isSiteAdmin(accountId) {
      if (typeof accountId !== 'string' || accountId === '') return false;
      const hit = adminCache.get(accountId);
      if (hit && clock() - hit.at < ttlMs) return hit.value;
      try {
        const answer = await siteAdmin(accountId);
        if (answer === null) return false; // not the caller: Jira cannot be asked, and nothing is remembered about them
        adminCache.set(accountId, { at: clock(), value: answer === true });
        return answer === true;
      } catch (e) {
        onError(e);
        return false;
      }
    },
    /**
     * Did an administrator set this stand-in? An app administrator is looked up in the app's own table. A Jira site
     * administrator can only be recognised while they are calling, so setDelegate wrote a note then; it counts for that
     * very stand-in only. A closed account's note counts for nothing.
     */
    async setByAdmin(d) {
      if (!d?.setBy || d.setBy === 'erased-account') return false;
      try {
        if (await repo.isTableAdmin(d.setBy)) return true;
        const note = await repo.getSetting(standInAdminKey(d.fromAccount));
        return note?.setBy === d.setBy && note.createdAt === d.createdAt;
      } catch (e) {
        onError(e);
        return false;
      }
    },
    /** Watching through the Jira group alone: it can be taken away in Jira, which writes nothing here. */
    isGroupWatcher: async (accountId) => groups.isWatcher(accountId),
    isGroupDecider: async (accountId) => groups.isDecider(accountId),
    async isDecider(accountId) {
      return (await groups.isDecider(accountId)) || (await dir.isAdmin(accountId));
    },
    /** Read-only followers of every release: assigned in the app, or in the Jira group concordia-watchers. */
    async isWatcher(accountId) {
      if (await groups.isWatcher(accountId)) return true;
      try {
        return await repo.isWatcher(accountId);
      } catch (e) {
        onError(e);
        return false;
      }
    },
    /** People of a department known from its Jira group alone (no SQL), for reads that already hold the member table. */
    groupMembersOf: (dept) => groups.membersOf(dept),
    async membersOf(dept) {
      const out = new Set(await groups.membersOf(dept));
      try {
        for (const m of await repo.listMembers({ dept })) out.add(m.accountId);
      } catch (e) {
        onError(e);
      }
      try {
        for (const to of await repo.activeDelegatesOf([...out], clock())) out.add(to);
      } catch (e) {
        onError(e);
      }
      return [...out];
    },
    /** Strict member lookup that propagates storage errors instead of returning empty (S5 fail-closed cross-review). */
    async strictMembersOf(dept) {
      const out = new Set(await (groups.strictMembersOf ? groups.strictMembersOf(dept) : groups.membersOf(dept)));
      for (const m of await repo.listMembers({ dept })) out.add(m.accountId);
      for (const to of await repo.activeDelegatesOf([...out], clock())) out.add(to);
      return [...out];
    },
    async decidersOf() {
      const out = new Set(await groups.decidersOf());
      try {
        for (const a of await repo.listAdmins()) out.add(a.accountId);
      } catch (e) {
        onError(e);
      }
      return [...out];
    },
    searchUsers: async (query) => searchUsers(query),
    /**
     * Whether a Jira user with this account id exists: true, false, or null when Jira could not be asked (the caller
     * decides what an unknown answer means). Used before a stand-in is set, so a mistyped id is refused.
     */
    async accountExists(id) {
      if (typeof id !== 'string' || !id) return false;
      try {
        const got = await lookupNames([id]);
        return Boolean(got?.[id]);
      } catch (e) {
        onError(e);
        return null;
      }
    },
    /** { accountId: displayName } for the ids that can be resolved; cached for ten minutes; never throws. */
    async displayNames(ids) {
      const now = clock();
      const out = {};
      const need = [];
      for (const id of new Set(ids.filter(Boolean))) {
        const hit = nameCache.get(id);
        if (hit && now - hit.at < 600_000) { if (hit.name) out[id] = hit.name; } else need.push(id);
      }
      if (need.length) {
        try {
          const got = await lookupNames(need);
          for (const id of need) { nameCache.set(id, { at: now, name: got[id] ?? null }); if (got[id]) out[id] = got[id]; }
        } catch (e) {
          onError(e);
        }
      }
      return out;
    },
  };
  return dir;
}
