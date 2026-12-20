/** Who the caller is, which roles they hold and what they may touch. Every shared permission check and every limit on how much one person may add lives here. One part of ConcordiaService (service.js puts the parts together); `this` is the service. */
import { ConcordiaError, Codes } from '../errors.js';
import { admitFreeText } from '../admission.js';
import { allowAllIssueAccess } from '../../adapters/issueAccess.js';
import { PROGRESS_PREFIX, SEAT_PREFIX, MEETING_PREFIX, VER_PREFIX, MS_PREFIX, SUGGEST_PREFIX, TYPES_BY_CAPABILITY, SYSTEM, DUTY_PREFIX, DEPUTY_PREFIX, DEPUTY_KEY, ERASED, iso } from './shared.js';

/** How long a claimed place under an open-proposal limit counts before the stored proposals are the count again. */
export const OPEN_CLAIM_MS = 60_000;
/** Failed calls by one person for one tool recorded in the audit log per ten minutes; more are only logged. */
export const MAX_FAILED_AUDITS = 10;
export const COVER_CACHE_MS = 30_000;
/** Settings whose key starts with the issue's key: they move with the issue (followIssue). Handed-out comment refs do not: they are handed out again. */
export const ISSUE_PREFIXES = [PROGRESS_PREFIX, SEAT_PREFIX, MEETING_PREFIX, VER_PREFIX, MS_PREFIX, SUGGEST_PREFIX];
export const ISSUE_ID = /^\d{1,18}$/;
export const ISSUE_KEY = /^[A-Z][A-Z0-9_]+-\d+$/;
export const issueIdKey = (issueId) => `iid:${issueId}`;
/** A limit counter as stored, or null when it is missing or damaged (not JSON, not an object, no number). */
export const slotValue = (raw) => {
  if (raw === null || raw === undefined) return null;
  try { const v = JSON.parse(raw); return v && typeof v === 'object' && Number.isFinite(v.count) && v.count >= 0 ? { count: v.count, at: Number(v.at) || 0 } : null; } catch { return null; }
};
/** Tools whose effect includes Concordia posting on the Jira issue (comment or @mention notification). */
// Every call that can end in Concordia posting on the issue: questions, evidence, scope, and the submissions and sign-offs that
// trigger the plan comment, the @mentions and the decision comment.
export const COMMENTING_TOOLS = new Set(['ask_department', 'answer_request', 'attach_evidence', 'request_escalation', 'withdraw_proposal', 'propose_scope', 'ack_scope', 'submit_constraints', 'submit_release_window', 'submit_required_checks', 'submit_review_requirement', 'submit_draft', 'sign_off', 'draft_signoff', 'resolve_escalation', 'send_reminder', 'keep_requirements', 'set_deliverable_version', 'reschedule_earlier', 'open_meeting', 'close_meeting', 'ready_for_review']);

export class Access {
  /** Something only a person in the Concordia panel may do: a call from an agent, the API or the system is refused. */
  _requirePanel(caller, why, code = Codes.FORBIDDEN) {
    if (caller?.channel !== 'ui') throw new ConcordiaError(code, why);
  }

  /** The role must be one this request needs. */
  _requirePartOf(p, dept) {
    if (!p.requiredDepts.includes(dept)) throw new ConcordiaError(Codes.STATE_INVALID, `${dept} is not a participant of this request`);
  }

  async _visibleContext(accountId, ctx) {
    if (!ctx?.nodes?.length) return ctx;
    const keys = ctx.nodes.filter((n) => n.type === 'issue').map((n) => n.id.slice('issue:'.length));
    if (!keys.length) return ctx;
    const seen = new Set((await Promise.all(keys.map(async (k) => ((await this._issueAccess.check(accountId, k).catch(() => null))?.browse ? k : null)))).filter(Boolean));
    return { ...ctx, nodes: ctx.nodes.map((n) => (n.type === 'issue' && !seen.has(n.id.slice('issue:'.length)) ? { id: n.id, type: n.type, label: n.id.slice('issue:'.length), restricted: true } : n)) };
  }

  /**
   * Which of the caller's departments acts here. An explicit `dept` must be one of theirs;
   * otherwise it is inferred when exactly one of their departments qualifies.
   */
  async _actingDept(accountId, requested, qualifies, what) {
    let mine = await this._deptsOf(accountId);
    const asked = typeof requested === 'string' ? requested.trim().toLowerCase() : '';
    if (asked ? this._reg.has(asked) && !mine.has(asked) : ![...mine].some((d) => this._reg.has(d) && qualifies(d))) mine = await this._freshDeptsOf(accountId);
    if (requested !== undefined && requested !== null && requested !== '') {
      if (typeof requested !== 'string') throw new ConcordiaError(Codes.SCHEMA, '`dept` must be a string');
      const d = requested.trim().toLowerCase();
      if (!this._reg.has(d)) throw new ConcordiaError(Codes.SCHEMA, `\`dept\` must be one of ${this._reg.keys.join(', ')}`);
      if (!mine.has(d)) throw new ConcordiaError(Codes.NOT_DEPT_MEMBER, `caller is not a member of ${d}`);
      if (!qualifies(d)) throw new ConcordiaError(Codes.NOT_DEPT_MEMBER, `${d} may not ${what}`);
      return d;
    }
    const candidates = [...mine].filter((d) => this._reg.has(d) && qualifies(d));
    if (candidates.length === 1) return candidates[0];
    if (candidates.length === 0) throw new ConcordiaError(Codes.NOT_DEPT_MEMBER, `none of the caller's departments may ${what}`);
    throw new ConcordiaError(Codes.SCHEMA, `caller belongs to several departments that may ${what}; pass \`dept\` (${candidates.join(', ')})`);
  }

  /**
   * Takes one place under a per-proposal limit with compare-and-set, so calls made at the same moment cannot all pass a
   * "count, then write" check. `floor` is what is already stored (the counter never claims fewer than that).
   */
  async _claimSlot(key, floor, max, by, message, countsForMs = Infinity) {
    for (let attempt = 0; attempt < 20; attempt++) {
      const before = await this._repo.getSettingRaw(key);
      const prev = slotValue(before); // a damaged counter reads as 0: the rows read (floor) still count
      const stored = prev && this._clock() - (prev.at ?? 0) < countsForMs ? prev.count : 0;
      const cur = Math.max(floor, stored);
      if (cur >= max) throw new ConcordiaError(Codes.STATE_INVALID, message);
      if (await this._repo.casSetting(key, before, { count: cur + 1, at: this._clock() }, by, this._clock())) return cur + 1;
    }
    throw new ConcordiaError(Codes.STATE_INVALID, `${message} (busy; try again)`);
  }

  /**
   * A place under a limit on things that are still open: the count read now (`floor`) plus the places claimed by calls
   * still being made. A claim counts for OPEN_CLAIM_MS only, the time one call takes: after that the stored rows are the count.
   */
  _claimOpenSlot(key, floor, max, by, message) {
    return this._claimSlot(key, floor, max, by, message, OPEN_CLAIM_MS);
  }

  /**
   * Claims one thing (a link, a sentence) for the time one call takes, so calls by different people at the same moment
   * store it once. The same person may claim it again when no call of theirs that holds it is still running here: their
   * retry after a failed call is not refused because the failed call could not give the claim back (fault test: a store
   * outage left the link unattachable), while their own calls made at the same moment still store it once.
   * The caller ends its hold with _endClaimOnce(key) when the call ends.
   */
  async _claimOnce(key, by, message) {
    this._claimsHeld ??= new Set();
    for (let attempt = 0; attempt < 20; attempt++) {
      const before = await this._repo.getSettingRaw(key);
      let prev = null;
      try { prev = before === null ? null : JSON.parse(before); } catch { prev = null; }
      const live = prev && typeof prev === 'object' && (prev.count ?? 1) > 0 && this._clock() - (Number(prev.at) || 0) < OPEN_CLAIM_MS && (prev.by !== by || this._claimsHeld.has(key));
      if (live) throw new ConcordiaError(Codes.STATE_INVALID, message);
      if (this._claimsHeld.has(key)) throw new ConcordiaError(Codes.STATE_INVALID, message);
      this._claimsHeld.add(key);
      let won = false;
      try { won = await this._repo.casSetting(key, before, { count: 1, at: this._clock(), by }, by, this._clock()); } finally { if (!won) this._claimsHeld.delete(key); }
      if (won) return;
    }
    throw new ConcordiaError(Codes.STATE_INVALID, `${message} (busy; try again)`);
  }

  /** The call that made a _claimOnce claim has ended (the stored claim itself stays for its time). */
  _endClaimOnce(key) { this._claimsHeld?.delete(key); }

  /** Gives a claimed place back (compare-and-set, never an overwrite of what others claimed meanwhile). */
  async _releaseSlot(key, by) {
    // A failed read or write is tried again (three failures at most): one store hiccup used to keep the place taken for
    // good.
    let failures = 0;
    for (let attempt = 0; attempt < 20; attempt++) {
      let before;
      try { before = await this._repo.getSettingRaw(key); } catch (e) {
        console.error(`ERROR limit counter ${key} could not be read to give a place back: ${e?.message ?? e}`);
        if (++failures >= 3) return false;
        continue;
      }
      if (before === null) return true;
      const cur = slotValue(before)?.count ?? 0;
      try {
        if (await this._repo.casSetting(key, before, { count: Math.max(0, cur - 1), at: this._clock() }, by, this._clock())) return true;
      } catch (e) {
        console.error(`ERROR limit counter ${key} could not give a place back: ${e?.message ?? e}`);
        if (++failures >= 3) return false;
      }
    }
    console.error(`ERROR limit counter ${key} stayed busy; a place was not given back`);
    return false;
  }

  async _mayRecordResult(p, accountId) {
    if (p.createdBy === accountId) return true;
    const mine = await this._deptsOf(accountId);
    if (p.requiredDepts.some((d) => mine.has(d))) return true;
    return Boolean(await this._directory.isDecider(accountId));
  }

  // Membership changes are made by a person in the Concordia panel, never by an agent.
  async _requireAdmin(caller) {
    const accountId = this._requireCaller(caller);
    this._requirePanel(caller, 'membership can only be changed by a person in the Concordia panel');
    if (!(await this._directory.isAdmin?.(accountId))) throw new ConcordiaError(Codes.FORBIDDEN, 'caller is not a Concordia administrator');
    return accountId;
  }

  /** An office row this person may write: their own role, a row their role looks after, or any row for an administrator
   * (for leave, also for the roles that arrange cover). */
  async _requireOfficeRow(accountId, raw, { scheduling = false } = {}) {
    const role = typeof raw === 'string' ? raw.trim().toLowerCase() : '';
    const keepers = this._policy.supply(role)?.keepers ?? null;
    if (!keepers && !this._reg.has(role)) throw new ConcordiaError(Codes.SCHEMA, '`role` must be a role of this team');
    if (await this._directory.isAdmin?.(accountId)) return role;
    const allowed = [...new Set([...(keepers ?? [role]), ...(scheduling ? this._policy.coordinators.filter((d) => this._reg.has(d)) : [])])];
    // Leave is noted by the people who really hold the role. A deputy who covers the PM for a while holds the PM's signing
    // turns, not the right to change the PM's leave (that would let cover prolong itself) or anyone else's. The same goes for
    // a stand-in an administrator set: one who was also the PM's deputy could turn an hour into weeks (2026-12-16).
    this._deptCache.delete(accountId);
    const mine = new Set(await (scheduling && this._directory.ownDeptsOf ? this._directory.ownDeptsOf(accountId) : this._directory.deptsOf(accountId)));
    if (!allowed.some((d) => mine.has(d))) throw new ConcordiaError(Codes.FORBIDDEN, `only ${this._deptNames(allowed)} or an administrator can note this row`);
    return role;
  }

  /** Remember a Jira site administrator who opened the panel (at most once per instance; at most 10 kept). */
  async _rememberSiteAdmin(accountId) {
    this._seenAdmins ??= new Set();
    if (this._seenAdmins.has(accountId)) return;
    this._seenAdmins.add(accountId);
    const known = (await this._repo.getSetting('site-admins')) ?? [];
    if (Array.isArray(known) && known.includes(accountId)) return;
    await this._repo.setSetting('site-admins', [...(Array.isArray(known) ? known : []), accountId].slice(-10), 'system', this._clock());
    await this._markChanged('site-admins'); // a kept board lists who to ask: it must not stay without this person
  }

  // ================================================================ internals

  /** A department may only set the kinds of constraint its role allows; relaxing timing is open to everyone. */
  _assertAllowed(dept, constraints, { relax = false } = {}) {
    const allowed = new Set((this._reg.get(dept)?.can ?? []).flatMap((c) => TYPES_BY_CAPABILITY[c] ?? []));
    for (const c of constraints) {
      if (allowed.has(c.type)) continue;
      if (relax && (c.type === 'release_asap' || c.type === 'release_target') && c.kind === 'soft') continue;
      throw new ConcordiaError(Codes.NOT_DEPT_MEMBER, `${dept} may not set ${c.type} constraints`);
    }
  }

  /** Teamwork Graph is read as a person only for a proposal that person is on (creator or one of its departments) and can see in Jira. */
  async _mayReadGoalsFor(p, caller) {
    const id = caller?.accountId;
    if (!id || id === SYSTEM.accountId) return false;
    try {
      if (p.createdBy !== id) {
        const mine = await this._deptsOf(id);
        if (!p.requiredDepts.some((d) => mine.has(d))) return false;
      }
      return Boolean((await this._issueAccess.check(id, p.issueKey))?.browse);
    } catch (e) {
      console.error(`ERROR goal read permission check failed for ${p.issueKey}: ${e?.message ?? e}`);
      return false;
    }
  }

  _requireCaller(caller) {
    if (!caller?.accountId) throw new ConcordiaError(Codes.UNAUTHENTICATED, 'caller identity is missing');
    return caller.accountId;
  }

  /** Something changed on the site, perhaps through another instance: what this one remembers about people is read again. */
  _seeChange(change) {
    if (change == null || change === this._seenChange) return;
    this._seenChange = change;
    this._deptCache.clear();
    this._coverCache = null;
  }

  /**
   * Access a person holds outside this app's own records, so taking it away moves no change marker: watching or deciding
   * through a Jira group, and being a Jira site administrator. No database query.
   */
  async _unrecordedAccess(accountId, askSite) {
    const group = Boolean(await this._directory.isGroupWatcher?.(accountId));
    const decider = Boolean(await this._directory.isGroupDecider?.(accountId));
    const site = askSite ? Boolean(await this._directory.isSiteAdmin?.(accountId)) : false;
    return { site, key: `${group}|${decider}|${site}` };
  }

  async _deptsOf(accountId) {
    const now = this._clock();
    const hit = this._deptCache.get(accountId);
    if (hit && now - hit.at < 30_000) return hit.depts;
    const depts = new Set(await this._directory.deptsOf(accountId));
    for (const [role, c] of await this._covering()) if (c.accountId === accountId) depts.add(role);
    this._deptCache.set(accountId, { at: this._clock(), depts });
    return depts;
  }

  /**
   * Read again before refusing: the membership may have been granted through another function instance while this one
   * still holds an older answer (seen live on 2026-12-01: "Try sample" lost two requirements this way). A refusal is the
   * only case that pays the extra read, with an approval: it must not count on a Jira group the person has just left, so the
   * directory's own group cache is dropped too.
   */
  async _freshDeptsOf(accountId) {
    this._directory.forgetGroups?.();
    this._deptCache.delete(accountId);
    this._coverCache = null;
    return this._deptsOf(accountId);
  }

  /**
   * Roles being covered today: role -> { accountId (the deputy), from, to }. Empty unless the team routes automatically,
   * a deputy is set and the PM's announced leave includes today (UTC). It ends by itself the day after the leave.
   */
  async _covering() {
    if (!this._cfg.autoCover) return new Map();
    const now = this._clock();
    if (this._coverCache && now - this._coverCache.at < COVER_CACHE_MS) return this._coverCache.map;
    const map = new Map();
    try {
      const rows = this._repo.listSettingsPrefixes ? await this._repo.listSettingsPrefixes([DUTY_PREFIX, DEPUTY_PREFIX]) : new Map();
      const deputy = rows.get(DEPUTY_KEY)?.accountId;
      if (deputy && deputy !== ERASED) {
        const today = iso(now).slice(0, 10);
        for (const role of this._policy.coordinators) {
          const leave = rows.get(`${DUTY_PREFIX}${role}`);
          if (this._reg.has(role) && leave?.from <= today && today <= leave?.to) map.set(role, { accountId: deputy, from: leave.from, to: leave.to, notedBy: leave.updatedBy, namedBy: rows.get(DEPUTY_KEY).setBy });
        }
      }
    } catch (e) {
      console.error(`ERROR cover lookup failed: ${e?.message ?? e}`); // fail closed: nobody gains a role from an unread note
    }
    this._coverCache = { at: now, map };
    return map;
  }

  async _mayEndRework(p, by, accountId) {
    if (p.createdBy === accountId || (await this._directory.isAdmin?.(accountId))) return true;
    const mine = await this._freshDeptsOf(accountId);
    return mine.has(by) || this._policy.coordinators.some((d) => mine.has(d));
  }

  /** Admit a short user/agent label through the same admission gate as free text (blocks prompt injection, secrets, PII). */
  _admitLabel(raw, field, max) {
    const cleaned = typeof raw === 'string' ? raw.replace(/[\r\n\t\x00-\x1f\x7f]+/g, ' ').trim() : '';
    if (!cleaned || cleaned.length > max) {
      throw new ConcordiaError(Codes.SCHEMA, `\`${field}\` must be 1 to ${max} characters`);
    }
    const admitted = admitFreeText(cleaned, field).text.trim();
    if (!admitted || admitted.length > max) {
      throw new ConcordiaError(Codes.SCHEMA, `\`${field}\` must be 1 to ${max} safe characters`);
    }
    return admitted;
  }

  async _requireScheduler(accountId, p) {
    if (await this._directory.isAdmin?.(accountId)) return;
    const mine = await this._freshDeptsOf(accountId);
    const schedulers = this._policy.coordinators.filter((d) => p.requiredDepts.includes(d));
    const timingRoles = p.requiredDepts.filter((d) => this._reg.get(d)?.can?.includes('release_window'));
    const allowed = schedulers.length ? schedulers : timingRoles;
    if (!allowed.some((d) => mine.has(d))) {
      throw new ConcordiaError(Codes.FORBIDDEN, 'only the PM / scheduling role on this request or an administrator can manage milestones or move a release earlier');
    }
  }

  async _requireDept(accountId, dept, { fresh = false } = {}) {
    if (fresh ? !(await this._freshDeptsOf(accountId)).has(dept) : (!(await this._deptsOf(accountId)).has(dept) && !(await this._freshDeptsOf(accountId)).has(dept))) {
      throw new ConcordiaError(Codes.NOT_DEPT_MEMBER, `caller is not a member of ${dept}`);
    }
  }

  /** May this person follow every release read-only? Administrators, watchers, and departments whose job is to know what ships. */
  async _isObserver(accountId) {
    const [admin, watcher, depts] = await Promise.all([this._directory.isAdmin?.(accountId), this._directory.isWatcher?.(accountId), this._deptsOf(accountId)]);
    return Boolean(admin) || Boolean(watcher) || [...depts].some((d) => this._reg.watchAll(d));
  }

  /** Reading is open to participants and observers; acting never is (every write checks the department). */
  async _requireViewer(p, accountId) {
    try {
      await this._requireParticipant(p, accountId);
    } catch (e) {
      if (e?.code !== Codes.NOT_PARTICIPANT) throw e;
      if (!(await this._isObserver(accountId)) && !(await this._issuePeople(p.issueKey)).includes(accountId)) throw e;
      await this._requireIssue(accountId, p.issueKey); // an observer or issue person still only sees what their Jira permissions show
    }
  }

  async _requireParticipant(p, accountId) {
    if (p.createdBy !== accountId) {
      const mine = await this._deptsOf(accountId);
      if (!p.requiredDepts.some((d) => mine.has(d))) {
        throw new ConcordiaError(Codes.NOT_PARTICIPANT, 'caller is not a participant of this request');
      }
    }
    await this._requireIssue(accountId, p.issueKey);
  }

  /**
   * What the app may do in Jira on behalf of the person whose action completed the decision. Committing creates
   * sub-tasks and assigns them as the app, so it only does that when this person could create (and assign) issues
   * themselves; otherwise the decision is still recorded and commented, without sub-tasks.
   * A commit nobody triggered (the sweeper) has no person to check: comment only.
   */
  async _writeBackRights(caller, issueKey) {
    if (this._issueAccess === allowAllIssueAccess) return { subtasks: true, assign: true };
    if (!caller?.accountId || caller.accountId === SYSTEM.accountId) return { subtasks: false, assign: false, why: 'no person completed the decision' };
    try {
      const can = await this._issueAccess.check(caller.accountId, issueKey);
      return { subtasks: can?.create === true, assign: can?.assign === true, ...(can?.create === true ? {} : { why: 'the person who completed the decision cannot create work items in this project' }) };
    } catch (e) {
      console.error(`ERROR write-back permission check failed for ${issueKey}: ${e?.message ?? e}`);
      return { subtasks: false, assign: false, why: 'Jira could not confirm the permission to create work items' };
    }
  }

  /**
   * The person's own Jira permission on the issue. Every Jira read and write runs as the app, so without this a member
   * could reach issues their Jira permissions hide. Fails closed: if Jira cannot confirm, the call is refused.
   */
  async _requireIssue(accountId, issueKey, { comment = false } = {}) {
    let can;
    try {
      can = await this._issueAccess.check(accountId, issueKey);
    } catch (e) {
      console.error(`ERROR issue permission check failed for ${issueKey}: ${e?.message ?? e}`);
      throw new ConcordiaError(Codes.NO_ISSUE_ACCESS, 'could not confirm your Jira permission on this work item; try again');
    }
    if (!can?.browse) throw new ConcordiaError(Codes.NO_ISSUE_ACCESS, 'your Jira permissions do not let you see this work item'); // the key is not named: the caller may only hold a proposal id
    if (comment && !can.comment) throw new ConcordiaError(Codes.NO_ISSUE_ACCESS, `your Jira permissions do not let you comment on ${issueKey}`, { issueKey });
  }

  _requireState(p, state) {
    if (p.state !== state) {
      throw new ConcordiaError(Codes.STATE_INVALID, `request is ${p.state}, expected ${state}`, { state: p.state, version: p.version });
    }
  }

  async _load(id) {
    const p = await this._repo.getProposal(id);
    if (!p) throw new ConcordiaError(Codes.NOT_FOUND, `request ${id} not found`);
    this._rememberIssue(p);
    return this._settleOverdue(p);
  }

  /** The key of the issue a proposal is on (followIssue changes it when the issue moves): kept per instance, so a gap mark can reach the issue while the database is down. */
  _rememberIssue(p) {
    if (!p?.id || !p.issueKey) return;
    this._issueOf ??= new Map();
    this._issueOf.set(p.id, p.issueKey);
  }

  /** May this caller's failed action be recorded on that proposal's chain? Only real participants. */
  async _mayAuditOn(proposalId, accountId) {
    if (typeof proposalId !== 'string' || !/^prp_[A-Za-z0-9-]{6,64}$/.test(proposalId)) return false;
    const p = await this._repo.getProposal(proposalId);
    if (!p) return false;
    const mine = await this._deptsOf(accountId);
    if (p.createdBy === accountId || p.requiredDepts.some((d) => mine.has(d))) return true;
    return (await this._repo.listRequests({ proposalId, kind: 'scope_ack', status: 'OPEN' })).some((r) => mine.has(r.toDept));
  }

  /**
   * Any call that names a proposal is first checked against the caller's own Jira permission on that proposal's issue
   * (reads and writes alike; the system sweeper is exempt). The issue key of a proposal is remembered; it
   * changes only when the issue moves to another project, so a refusal on a remembered key is checked once more against the store.
   */
  async _gateIssueOf(caller, raw, tool = null) {
    for (const key of ['proposalId', 'requestId']) {
      if (raw?.[key] !== undefined && raw[key] !== null && typeof raw[key] !== 'string') throw new ConcordiaError(Codes.SCHEMA, `\`${key}\` must be a string`);
    }
    // An answer is about the question it names: that question's request is checked, whatever else was sent.
    let proposalId = typeof raw?.proposalId === 'string' && tool !== 'answer_request' ? raw.proposalId.trim() : null;
    if (!proposalId && typeof raw?.requestId === 'string' && this._issueAccess !== allowAllIssueAccess) proposalId = (await this._repo.getRequest?.(raw.requestId.trim()))?.proposalId ?? null; // answers name a request, not a proposal
    // The built-in AI delegate (channel === 'auto', internal to autoChair.js) runs during another caller's invocation;
    // the absent member already passed _gateIssueOf when submitting their handover in sendMyAssistant.
    if (!proposalId || !caller?.accountId || caller.accountId === SYSTEM.accountId || (caller.channel === 'auto' && tool === 'speak_in_meeting') || this._issueAccess === allowAllIssueAccess) return;
    this._issueOf ??= new Map();
    let issueKey = this._issueOf.get(proposalId);
    const remembered = Boolean(issueKey);
    if (!issueKey) {
      issueKey = (await this._repo.getProposal(proposalId))?.issueKey;
      if (!issueKey) return; // unknown proposal: the tool itself answers NOT_FOUND
      this._issueOf.set(proposalId, issueKey);
    }
    // Calls that make Concordia post on the issue (a comment, an @mention) need the person's own right to comment there:
    // otherwise someone who may only read could make the app write for them (2026-11-09).
    const need = { comment: COMMENTING_TOOLS.has(tool) };
    try {
      await this._requireIssue(caller.accountId, issueKey, need);
    } catch (e) {
      const now = remembered ? (await this._repo.getProposal(proposalId))?.issueKey : issueKey;
      if (!now || now === issueKey) throw e;
      this._issueOf.set(proposalId, now);
      await this._requireIssue(caller.accountId, now, need);
    }
  }

  /**
   * Jira gives an issue a new key when it moves to another project or the project's key changes; its id stays. Requests are
   * stored by key, so a moved issue looked as if it had none: the "No open Concordia decision" validator let it through
   * while a sign-off was still running. The id -> key note written by rememberIssueId
   * tells that the issue has moved, and everything stored under the old key follows. `fresh` (the gate) always reads the note.
   */
  async followIssue(issueId, issueKey, { fresh = false } = {}) {
    if (!ISSUE_ID.test(String(issueId ?? '')) || !ISSUE_KEY.test(String(issueKey ?? ''))) return;
    this._issueIds ??= new Map(); // issue id -> { key, stored }
    if (!fresh && this._issueIds.get(String(issueId))?.key === issueKey) return;
    const note = await this._repo.getSetting(issueIdKey(issueId));
    if (note?.key && note.key !== issueKey) {
      await this._repo.moveIssue(note.key, issueKey, ISSUE_PREFIXES);
      // Written last: if the move above stops half way, the next call finds the old note and finishes it.
      await this._repo.setSetting(issueIdKey(issueId), { key: issueKey }, 'system', this._clock());
      this._issueOf?.clear();
      console.log(`INFO issue ${note.key} is now ${issueKey}; its requests follow it`);
      await this._markChanged('issue-moved');
    }
    if (this._issueIds.size > 1000) this._issueIds.clear();
    this._issueIds.set(String(issueId), { key: issueKey, stored: Boolean(note?.key) });
  }

  /** Notes which key an issue with requests has now (once per instance). Best effort: the next panel load tries again. */
  async rememberIssueId(issueId, issueKey) {
    if (!ISSUE_ID.test(String(issueId ?? '')) || !ISSUE_KEY.test(String(issueKey ?? ''))) return;
    this._issueIds ??= new Map();
    const known = this._issueIds.get(String(issueId));
    if (known?.key === issueKey && known.stored) return;
    await this._repo.setSetting(issueIdKey(issueId), { key: issueKey }, 'system', this._clock());
    this._issueIds.set(String(issueId), { key: issueKey, stored: true });
  }

  /** True once this person has failed MAX_FAILED_AUDITS calls in the last ten minutes, any tool (counts the call). Per person,
   * not per tool: one typed submission runs two tools, and a flood could otherwise rotate across tools. */
  _failedAuditFull(accountId, tool) {
    this._failedAudits ??= new Map();
    const key = String(accountId ?? 'unknown');
    const now = this._clock();
    const recent = (this._failedAudits.get(key) ?? []).filter((t) => now - t < 600_000);
    recent.push(now);
    this._failedAudits.set(key, recent);
    if (this._failedAudits.size > 5000) this._failedAudits.clear(); // bounded memory
    return recent.length > MAX_FAILED_AUDITS;
  }
}
