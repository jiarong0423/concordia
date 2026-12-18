/**
 * In-memory repository with optimistic locking.
 * Used for unit testing and local development simulation before Forge SQL deployment.
 */
import { ConcordiaError, Codes } from '../core/errors.js';
import { GENESIS, chainHash } from '../core/auditChain.js';
import { randomBytes } from 'node:crypto';

export class MemoryRepo {
  _proposals = new Map();
  _constraints = new Map(); // proposalId -> Map(dept -> data)
  _arbitrations = new Map(); // id -> data, proposalId -> list
  _signoffs = new Map(); // arbitrationId -> list
  _audit = new Map(); // proposalId -> list
  _requests = new Map(); // id -> request
  _scopeRevs = new Map(); // id -> scope revision
  _members = []; // { accountId, dept, addedBy, addedAt }
  _watchers = new Map();
  _evidence = [];
  _drafts = new Map(); // `${proposalId}|${dept}|${kind}` -> draft
  _settings = new Map(); // key -> { value, updatedBy, updatedAt }
  _delegations = new Map(); // fromAccount -> { fromAccount, toAccount, untilAt, setBy, createdAt }
  _admins = new Map(); // accountId -> { accountId, addedBy, addedAt }
  _presence = new Map(); // `${issueKey}|${accountId}` -> { issueKey, accountId, depts, seenAt }
  _accountRefs = new Map(); // accountId -> { ref, createdAt }

  async createProposal(p) {
    if (this._proposals.has(p.id)) {
      throw new ConcordiaError(Codes.STATE_INVALID, `Proposal ${p.id} already exists`);
    }
    this._proposals.set(p.id, { ...p });
    return { ...p };
  }

  async getProposal(id) {
    const p = this._proposals.get(id);
    return p ? { ...p } : null;
  }

  async moveIssue(from, to, prefixes) {
    for (const [k, v] of [...this._settings]) {
      if (!prefixes.some((x) => k.startsWith(`${x}${from}:`))) continue;
      this._settings.delete(k);
      this._settings.set(k.replace(`:${from}:`, `:${to}:`), v);
    }
    for (const [id, p] of this._proposals) if (p.issueKey === from) this._proposals.set(id, { ...p, issueKey: to });
  }

  async updateProposal(id, expectedVersion, updates) {
    const p = this._proposals.get(id);
    if (!p) throw new ConcordiaError(Codes.NOT_FOUND, `Proposal ${id} not found`);
    if (p.version !== expectedVersion) {
      throw new ConcordiaError(Codes.VERSION_CONFLICT, `Version conflict on ${id}: current=${p.version}, expected=${expectedVersion}`);
    }
    const next = {
      ...p,
      ...updates,
      version: p.version + 1,
    };
    this._proposals.set(id, next);
    return { ...next };
  }

  async listProposalsByIssue(issueKey) {
    return [...this._proposals.values()].filter((p) => p.issueKey === issueKey).sort((a, b) => a.createdAt - b.createdAt).map((p) => ({ ...p }));
  }

  async listProposalsByState(states) {
    const stateSet = new Set(states);
    const results = [];
    for (const p of this._proposals.values()) {
      if (stateSet.has(p.state)) {
        results.push({ ...p });
      }
    }
    return results;
  }

  /** Same contract as ForgeSqlRepo.listProposalsByIssues. */
  async listProposalsByIssues(issueKeys, states) {
    const keys = new Set(issueKeys ?? []);
    const wanted = new Set(states ?? []);
    return [...this._proposals.values()].filter((p) => keys.has(p.issueKey) && wanted.has(p.state)).sort((a, b) => b.createdAt - a.createdAt || a.id.localeCompare(b.id)).map((p) => ({ ...p }));
  }

  /** Same contract as ForgeSqlRepo.upcomingBundle. */
  async upcomingBundle(ids, { escalatedIds = [] } = {}) {
    const out = new Map(ids.map((id) => [id, { constraints: [], arbitration: null, signoffs: [], requests: [], escalatedAt: null }]));
    for (const [id, b] of out) {
      b.constraints = [...(this._constraints.get(id)?.values() ?? [])].map((c) => ({ ...c })).sort((x, y) => x.dept.localeCompare(y.dept));
      const arbs = this._arbitrations.get(`prop_${id}`) ?? [];
      b.arbitration = arbs.length ? { ...arbs.at(-1) } : null;
      b.signoffs = b.arbitration ? (this._signoffs.get(b.arbitration.id) ?? []).map((s) => ({ ...s })) : [];
    }
    for (const r of this._requests.values()) if (r.status === 'OPEN') out.get(r.proposalId)?.requests.push({ ...r });
    for (const id of escalatedIds) {
      const when = (this._audit.get(id) ?? []).filter((e) => e.tool === 'transition' && String(e.result).includes('→ESCALATED')).at(-1)?.at;
      if (out.has(id)) out.get(id).escalatedAt = when ?? null;
    }
    return out;
  }

  async upsertConstraints({ proposalId, dept, constraints, rationale, submittedBy, version }) {
    if (!Array.isArray(constraints)) throw new Error(`refusing to store non-list constraints for ${dept}`); // a department's conditions are never blanked by another call
    if (!this._constraints.has(proposalId)) {
      this._constraints.set(proposalId, new Map());
    }
    this._constraints.get(proposalId).set(dept, {
      proposalId,
      dept,
      constraints,
      rationale,
      submittedBy,
      version,
    });
  }

  async listConstraints(proposalId) {
    const map = this._constraints.get(proposalId);
    if (!map) return [];
    return Array.from(map.values()).map((c) => ({ ...c }));
  }

  async saveArbitration(arb) {
    this._arbitrations.set(arb.id, { ...arb });
    let list = this._arbitrations.get(`prop_${arb.proposalId}`);
    if (!list) {
      list = [];
      this._arbitrations.set(`prop_${arb.proposalId}`, list);
    }
    list.push({ ...arb });
  }

  async getLatestArbitration(proposalId) {
    const list = this._arbitrations.get(`prop_${proposalId}`);
    if (!list || list.length === 0) return null;
    return { ...list[list.length - 1] };
  }

  async addSignoff(signoff) {
    let list = this._signoffs.get(signoff.arbitrationId);
    if (!list) {
      list = [];
      this._signoffs.set(signoff.arbitrationId, list);
    }
    list.push({ ...signoff });
  }

  async listSignoffs(arbitrationId) {
    const list = this._signoffs.get(arbitrationId);
    if (!list) return [];
    return list.map((s) => ({ ...s }));
  }

  async deleteSignoff(signoffId) {
    for (const list of this._signoffs.values()) {
      const i = list.findIndex((s) => s.id === signoffId);
      if (i !== -1) {
        list.splice(i, 1);
        return true;
      }
    }
    return false;
  }

  async appendAudit(event) {
    const key = event.proposalId ?? '_none';
    let list = this._audit.get(key);
    if (!list) {
      list = [];
      this._audit.set(key, list);
    }
    const prevHash = list.length ? list[list.length - 1].hash : GENESIS;
    const hash = chainHash(prevHash, event);
    list.push({ ...event, prevHash, hash });
    return { id: event.id, hash };
  }

  async listAudit(proposalId) {
    const list = this._audit.get(proposalId ?? '_none');
    if (!list) return [];
    return list.map((e) => ({ ...e }));
  }

  async listAuditTail(proposalId, n) {
    const list = this._audit.get(proposalId ?? '_none') ?? [];
    return list.slice(-n).map((e) => ({ ...e }));
  }

  async createRequestIfAbsent(r) {
    if (this._requests.has(r.id)) return false;
    this._requests.set(r.id, { ...r });
    return true;
  }

  async getRequest(id) {
    const r = this._requests.get(id);
    return r ? { ...r } : null;
  }

  async listRequests({ proposalId, toDept, fromDept, status, kind } = {}) {
    return [...this._requests.values()]
      .filter((r) => (!proposalId || r.proposalId === proposalId) && (!toDept || r.toDept === toDept) && (!fromDept || r.fromDept === fromDept) && (!status || r.status === status) && (!kind || r.kind === kind))
      .map((r) => ({ ...r }));
  }

  /** Close an OPEN request. Returns false when it was not OPEN (someone else closed it first). */
  async resolveRequest(id, { status, answer = null, resolvedBy = null, resolvedAt }) {
    const r = this._requests.get(id);
    if (!r || r.status !== 'OPEN') return false;
    Object.assign(r, { status, answer, resolvedBy, resolvedAt });
    return true;
  }

  async deleteConstraints(proposalId, dept) {
    this._constraints.get(proposalId)?.delete(dept);
  }

  async createScopeRevision(r) {
    this._scopeRevs.set(r.id, { ...r, payload: structuredClone(r.payload) });
  }

  async getScopeRevision(id) {
    const r = this._scopeRevs.get(id);
    return r ? { ...r, payload: structuredClone(r.payload) } : null;
  }

  async listScopeRevisions(proposalId) {
    return [...this._scopeRevs.values()].filter((r) => r.proposalId === proposalId).map((r) => ({ ...r, payload: structuredClone(r.payload) }));
  }

  /** Move a revision from one status to another. Returns false if it was not in `from` (someone else got there first). */
  async setScopeRevisionStatus(id, from, to, patch = {}) {
    const r = this._scopeRevs.get(id);
    if (!r || r.status !== from) return false;
    Object.assign(r, { status: to }, patch);
    return true;
  }

  /** Returns false when the person already holds that department. */
  async addMember(m) {
    if (this._members.some((x) => x.accountId === m.accountId && x.dept === m.dept)) return false;
    this._members.push({ ...m });
    return true;
  }

  async removeMember(accountId, dept) {
    const i = this._members.findIndex((x) => x.accountId === accountId && x.dept === dept);
    if (i < 0) return false;
    this._members.splice(i, 1);
    return true;
  }

  async listMembers({ dept } = {}) {
    return this._members.filter((m) => !dept || m.dept === dept).map((m) => ({ ...m }));
  }

  async listMemberDepts(accountId) {
    return this._members.filter((m) => m.accountId === accountId).map((m) => m.dept);
  }

  // ----------------------------------------------------- personal data (account references, reporting, erasure)

  async accountRef(accountId, at = Date.now()) {
    const hit = this._accountRefs.get(accountId);
    if (hit) return hit.ref;
    const ref = `u_${randomBytes(10).toString('hex')}`;
    this._accountRefs.set(accountId, { ref, createdAt: at });
    return ref;
  }

  async accountsForRefs(refs) {
    const want = new Set(refs);
    const out = {};
    for (const [accountId, { ref }] of this._accountRefs) if (want.has(ref)) out[ref] = accountId;
    return out;
  }

  async listStoredAccountIds() {
    const ids = new Set(this._accountRefs.keys());
    const walk = (v, key = '') => {
      if (typeof v === 'string') { if (/account|by$|^from|^to|owner|actor|approvals/i.test(key)) ids.add(v); return; }
      if (Array.isArray(v)) { v.forEach((x) => walk(x, key)); return; }
      if (v && typeof v === 'object') for (const [k, x] of Object.entries(v)) walk(x, /approvals/i.test(key) ? 'approvals' : k);
    };
    for (const store of this._personalStores()) walk(store);
    return [...ids].filter((x) => typeof x === 'string' && x && !['system', 'unknown'].includes(x));
  }

  /** Same contract as ForgeSqlRepo.forgetAccount: audit entries are never edited. */
  async forgetAccount(accountId, placeholder) {
    const id = accountId;
    this._accountRefs.delete(id);
    this._members = this._members.filter((m) => m.accountId !== id);
    this._admins.delete(id);
    this._watchers.delete(id);
    for (const [k, v] of this._presence) if (v.accountId === id) this._presence.delete(k);
    for (const [k, v] of this._delegations) if (v.fromAccount === id || v.toAccount === id) this._delegations.delete(k);
    const scrub = (v) => {
      // Whole values, or the id as a whole token inside text ("… for 712020:abc"); never part of a longer word or id.
      if (typeof v === 'string') return v === id ? placeholder : v.includes(id) ? v.replace(new RegExp(`(?:(?<=[Aa]ccount[Ii]d:)|(?<![A-Za-z0-9:_-]))${id.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![A-Za-z0-9:_-])`, 'g'), placeholder) : v;
      if (Array.isArray(v)) return v.map(scrub);
      if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, scrub(x)]));
      return v;
    };
    const scrubMap = (m) => { for (const [k, v] of m) m.set(k, scrub(v)); };
    scrubMap(this._proposals);
    for (const [, byDept] of this._constraints) if (byDept instanceof Map) scrubMap(byDept);
    scrubMap(this._arbitrations);
    scrubMap(this._signoffs);
    scrubMap(this._requests);
    scrubMap(this._scopeRevs);
    scrubMap(this._drafts);
    scrubMap(this._settings);
    scrubMap(this._admins);
    scrubMap(this._watchers);
    scrubMap(this._delegations);
    this._members = scrub(this._members);
    this._evidence = scrub(this._evidence);
    let legacyAuditRows = 0;
    for (const [, list] of this._audit) legacyAuditRows += (list ?? []).filter((e) => e.actor === id).length;
    return { legacyAuditRows };
  }

  _personalStores() {
    const vals = (m) => [...m.values()].map((v) => (v instanceof Map ? [...v.values()] : v));
    return [vals(this._proposals), vals(this._constraints), vals(this._arbitrations), vals(this._signoffs), vals(this._requests), vals(this._scopeRevs),
      this._members, vals(this._watchers), this._evidence, vals(this._drafts), vals(this._settings), vals(this._delegations), vals(this._admins), vals(this._presence)];
  }

  async addWatcher(w) {
    if (this._watchers.has(w.accountId)) return false;
    this._watchers.set(w.accountId, { ...w });
    return true;
  }

  async removeWatcher(accountId) {
    return this._watchers.delete(accountId);
  }

  async isWatcher(accountId) {
    return this._watchers.has(accountId);
  }

  async listWatchers() {
    return [...this._watchers.values()].map((w) => ({ ...w }));
  }

  async addEvidence(e) {
    // The id is unique, as in Forge SQL (PRIMARY KEY): a second link with the same id is refused.
    if (this._evidence.some((x) => x.id === e.id)) throw new Error(`duplicate evidence id ${e.id}`);
    this._evidence.push({ ...e });
  }

  async listEvidence(proposalId) {
    return this._evidence.filter((e) => e.proposalId === proposalId).sort((a, b) => a.addedAt - b.addedAt).map((e) => ({ ...e }));
  }

  /** Drafts: work in progress that a department keeps before it submits. One per (proposal, department, kind). */
  async upsertDraft(d) {
    this._drafts.set(`${d.proposalId}|${d.dept}|${d.kind}`, structuredClone(d));
  }

  async getDraft(proposalId, dept, kind) {
    const d = this._drafts.get(`${proposalId}|${dept}|${kind}`);
    return d ? structuredClone(d) : null;
  }

  async listDrafts(proposalId, depts) {
    return [...this._drafts.values()].filter((d) => d.proposalId === proposalId && (!depts || depts.includes(d.dept))).map((d) => structuredClone(d));
  }

  async deleteDraft(proposalId, dept, kind) {
    return this._drafts.delete(`${proposalId}|${dept}|${kind}`);
  }

  async getSetting(key) {
    return this._settings.has(key) ? structuredClone(this._settings.get(key).value) : null;
  }

  async listSettingsPrefix(prefix) {
    return new Map([...this._settings].filter(([k]) => k.startsWith(prefix)).map(([k, v]) => [k, structuredClone(v.value)]));
  }

  async listSettingsPrefixes(prefixes) {
    return new Map([...this._settings].filter(([k]) => prefixes.some((x) => k.startsWith(x))).map(([k, v]) => [k, structuredClone(v.value)]));
  }

  async getSettingRaw(key) {
    return this._settings.has(key) ? JSON.stringify(this._settings.get(key).value) : null;
  }

  /** Same contract as ForgeSqlRepo.casSetting. The check and the write run without an await between them. */
  async casSetting(key, expectedRaw, value, updatedBy, updatedAt) {
    const now = this._settings.has(key) ? JSON.stringify(this._settings.get(key).value) : null;
    if (now !== expectedRaw) return false;
    this._settings.set(key, { value: structuredClone(value), updatedBy, updatedAt });
    return true;
  }

  async setSetting(key, value, updatedBy, updatedAt) {
    this._settings.set(key, { value: structuredClone(value), updatedBy, updatedAt });
  }

  async setDelegation(d) {
    this._delegations.set(d.fromAccount, { ...d });
  }

  async clearDelegation(fromAccount) {
    return this._delegations.delete(fromAccount);
  }

  async listDelegations(now) {
    return [...this._delegations.values()].filter((d) => d.untilAt > now).map((d) => ({ ...d }));
  }

  /** People who handed their role to `toAccount` and are still away. */
  async activeDelegatorsOf(toAccount, now) {
    return (await this.listDelegations(now)).filter((d) => d.toAccount === toAccount).map((d) => d.fromAccount);
  }

  async activeDelegatesOf(fromAccounts, now) {
    const set = new Set(fromAccounts);
    return (await this.listDelegations(now)).filter((d) => set.has(d.fromAccount)).map((d) => d.toAccount);
  }

  async addAdmin(a) {
    if (this._admins.has(a.accountId)) return false;
    this._admins.set(a.accountId, { ...a });
    return true;
  }

  async removeAdmin(accountId) {
    return this._admins.delete(accountId);
  }

  async isTableAdmin(accountId) {
    return this._admins.has(accountId);
  }

  async listAdmins() {
    return [...this._admins.values()].map((a) => ({ ...a }));
  }

  /** Who has the panel open on an issue. Rows older than a day are dropped as we go. */
  async touchPresence({ issueKey, accountId, depts, seenAt }) {
    this._presence.set(`${issueKey}|${accountId}`, { issueKey, accountId, depts: [...depts], seenAt });
  }

  async prunePresence(beforeMs) {
    for (const [k, v] of this._presence) if (v.seenAt < beforeMs) this._presence.delete(k);
  }

  async listPresence(issueKey, sinceMs) {
    return [...this._presence.values()].filter((p) => p.issueKey === issueKey && p.seenAt >= sinceMs).map((p) => ({ ...p, depts: [...p.depts] }));
  }
}
