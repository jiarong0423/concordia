/**
 * One panel press or one assistant call reads the same rows several times: the request, its plan, the settings, the
 * role holders. Measured 2026-12-06 with scripts/measure-sql-per-call.mjs --latency 300 on the shoot flow (the recipe,
 * and why a run without --latency is not a number to quote, is in that script's header): 161 of 913 statements were
 * exact repeats on production 2.3.0, 51 of 807 with this cache and the read-ahead in service.js. At about 300 ms per
 * Forge SQL round trip (Forge's own logs of 2026-12-05, the average per statement of 34 calls: 216 to 492 ms, median 255 ms) a press costs roughly 0.3 s per statement.
 *
 * Inside `withCallCache(fn)` a read the call has already made with the same arguments is answered from memory, until
 * a write touches one of the tables that read depends on:
 *   - every repository method is listed in READ_TABLES (what it reads) or WRITE_TABLES (what it changes);
 *   - a write forgets the reads of its tables when it starts and again when it ends, so a read after a write always
 *     goes to the database, and a read that was in flight while the write ran is not kept;
 *   - settings are tracked by key: writing `chn:x` forgets reads of `chn:x` and of prefixes covering it, not of `clock`;
 *   - a method in neither list, or a write listed as ALL, forgets everything.
 * Outside `withCallCache` every call goes to the repository as before. Nothing is kept between calls, so another
 * instance's writes are seen on the next press. test/callCache.test.js checks both lists against the SQL in
 * adapters/forgeSqlRepo.js, so a new query cannot be cached under the wrong tables.
 */
import { AsyncLocalStorage } from 'node:async_hooks';

const STORE = new AsyncLocalStorage();
export const ALL = '*';
const SETTINGS = 'settings';

/** Read methods and the tables they read. Settings reads are keyed (see settingsScope). */
export const READ_TABLES = Object.freeze({
  getProposal: ['proposals'],
  listProposalsByIssue: ['proposals'],
  listProposalsByState: ['proposals'],
  listProposalsByIssues: ['proposals'],
  listConstraints: ['dept_constraints'],
  getLatestArbitration: ['arbitrations'],
  listSignoffs: ['signoffs'],
  listAudit: ['audit_log'],
  listAuditTail: ['audit_log'],
  boardBundle: ['arbitrations', 'audit_log', 'dept_constraints', 'drafts', 'evidence', 'requests', 'scope_revisions', 'signoffs'],
  upcomingBundle: ['arbitrations', 'audit_log', 'dept_constraints', 'requests', 'signoffs'],
  getRequest: ['requests'],
  listRequests: ['requests'],
  getScopeRevision: ['scope_revisions'],
  listScopeRevisions: ['scope_revisions'],
  listMembers: ['members'],
  listMemberDepts: ['members'],
  accountsForRefs: ['account_refs'],
  isWatcher: ['watchers'],
  listWatchers: ['watchers'],
  listEvidence: ['evidence'],
  getDraft: ['drafts'],
  listDrafts: ['drafts'],
  getSetting: [SETTINGS],
  getSettingRaw: [SETTINGS],
  listSettingsPrefix: [SETTINGS],
  listSettingsPrefixes: [SETTINGS],
  listDelegations: ['delegations'],
  activeDelegatorsOf: ['delegations'],
  activeDelegatesOf: ['delegations'],
  isTableAdmin: ['admins'],
  listAdmins: ['admins'],
  listPresence: ['presence'],
});

/** Write methods and the tables they change. accountRef looks a person's reference up and creates it on first use, so it counts as a write. */
export const WRITE_TABLES = Object.freeze({
  createProposal: ['proposals'],
  updateProposal: ['proposals'],
  moveIssue: ['proposals', SETTINGS],
  upsertConstraints: ['dept_constraints'],
  deleteConstraints: ['dept_constraints'],
  saveArbitration: ['arbitrations'],
  addSignoff: ['signoffs'],
  deleteSignoff: ['signoffs'],
  appendAudit: ['audit_log'],
  createRequestIfAbsent: ['requests'],
  resolveRequest: ['requests'],
  createScopeRevision: ['scope_revisions'],
  setScopeRevisionStatus: ['scope_revisions'],
  addMember: ['members', 'account_refs'],
  removeMember: ['members', 'account_refs'],
  accountRef: ['account_refs'],
  addWatcher: ['watchers'],
  removeWatcher: ['watchers'],
  addEvidence: ['evidence'],
  upsertDraft: ['drafts'],
  deleteDraft: ['drafts'],
  casSetting: [SETTINGS],
  setSetting: [SETTINGS],
  setDelegation: ['delegations'],
  clearDelegation: ['delegations'],
  addAdmin: ['admins'],
  removeAdmin: ['admins'],
  touchPresence: ['presence'],
  prunePresence: ['presence'],
  forgetAccount: [ALL],
  listStoredAccountIds: [ALL], // reads nearly every table: never cached, and treated as a barrier
});

export const withCallCache = (fn) => STORE.run(new Map(), fn);

/** True inside withCallCache: reading ahead only pays off when the later reads can be answered from memory. */
export const inCallCache = () => STORE.getStore() !== undefined;

/**
 * Forget everything this call has read. For a call that waited on work another call in the same instance was doing
 * (an overdue check, a queued trust update): that work's writes went to the other call's memory, not this one's.
 */
export const forgetCallCache = () => { STORE.getStore()?.clear(); };

/**
 * Whether a call has tried to change anything: `ctx.any` turns true at the first write (or side effect) tried inside `fn`, in
 * calls nested in it too. A failed call that never got that far changed nothing (review 2026-12-15, R6).
 */
const WRITES = new AsyncLocalStorage();
export const trackWrites = (ctx, fn) => { ctx.parent = WRITES.getStore() ?? null; return WRITES.run(ctx, fn); };
export const noteWrite = () => { for (let c = WRITES.getStore(); c; c = c.parent) c.any = true; };
/** Not a change to a request: a person's reference is created on first use, and the other one only reads. */
const NO_CHANGE = new Set(['accountRef', 'listStoredAccountIds']);

/** Which settings a read covers: one key, or key prefixes. */
function settingsScope(name, args) {
  if (name === 'getSetting' || name === 'getSettingRaw') return { keys: [String(args[0])] };
  if (name === 'listSettingsPrefix') return { prefixes: [String(args[0])] };
  if (name === 'listSettingsPrefixes') return { prefixes: (args[0] ?? []).map(String) };
  return null;
}
const settingsHit = (scope, key) => (key === null ? true : (scope.keys ?? []).includes(key) || (scope.prefixes ?? []).some((p) => key.startsWith(p)));

/** Repository, method and arguments as a key; a Map or Set argument (rare) is spelled out so two different ones never share a key. */
const keyOf = (id, name, args) => `${id}|${name}|${JSON.stringify(args, (_k, v) => (v instanceof Map ? ['Map', [...v]] : v instanceof Set ? ['Set', [...v]] : v === undefined ? null : v))}`;

const copy = (v) => (v === null || typeof v !== 'object' ? v : structuredClone(v));

/** Marks a wrapped repository, so wrapping it again returns it as it is (a second wrapper would wait for the first one's pending read, which is its own). */
const WRAPPED = Symbol('concordia.cachedRepo');
/** Each repository gets a number, and the key carries it: two repositories used inside one call never answer each other. */
const REPO_IDS = new WeakMap();
let nextRepoId = 0;
const repoId = (target) => { let id = REPO_IDS.get(target); if (id === undefined) { id = ++nextRepoId; REPO_IDS.set(target, id); } return id; };

/** Forget the held reads a write with these tables (and, for settings, this key; null = any key) could change. */
function forget(held, tables, settingsKey) {
  if (tables.includes(ALL)) { held.clear(); return; }
  for (const [k, e] of held) {
    if (!e.tables.some((t) => tables.includes(t))) continue;
    const onlySettings = e.tables.length === 1 && e.tables[0] === SETTINGS && tables.length === 1 && tables[0] === SETTINGS;
    if (onlySettings && e.settings && !settingsHit(e.settings, settingsKey)) continue;
    held.delete(k);
  }
}

export function cachedRepo(repo) {
  if (repo?.[WRAPPED]) return repo;
  return new Proxy(repo, {
    get(target, name) {
      if (name === WRAPPED) return true;
      const value = target[name];
      if (typeof value !== 'function') return value;
      return (...args) => {
        const held = STORE.getStore();
        if (typeof name !== 'string' || (!Object.hasOwn(READ_TABLES, name) && !NO_CHANGE.has(name))) noteWrite();
        if (!held || typeof name !== 'string' || name.startsWith('_')) return value.apply(target, args);
        const reads = Object.hasOwn(READ_TABLES, name) ? READ_TABLES[name] : null;
        if (!reads) {
          const tables = Object.hasOwn(WRITE_TABLES, name) ? WRITE_TABLES[name] : [ALL];
          const settingsKey = tables.length === 1 && tables[0] === SETTINGS && typeof args[0] === 'string' ? args[0] : null;
          forget(held, tables, settingsKey);
          const done = () => forget(held, tables, settingsKey);
          let res;
          try { res = value.apply(target, args); } catch (e) { done(); throw e; }
          return Promise.resolve(res).finally(done);
        }
        const key = keyOf(repoId(target), name, args);
        let entry = held.get(key);
        if (!entry) {
          entry = { tables: reads, settings: settingsScope(name, args), pending: Promise.resolve().then(() => value.apply(target, args)) };
          held.set(key, entry);
          const mine = entry;
          entry.pending.catch(() => { if (held.get(key) === mine) held.delete(key); }); // a failed read is not kept
        }
        return entry.pending.then(copy);
      };
    },
  });
}
