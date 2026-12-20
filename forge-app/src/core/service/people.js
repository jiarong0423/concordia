/** Members, administrators, watchers, approvers, stand-ins, leave, names, and who is told when a turn comes. One part of ConcordiaService (service.js puts the parts together); `this` is the service. */
import { DEFAULT_DEPARTMENTS, COURSE_TEAM_DEPARTMENTS, COURSE_CHAIN_LABELS } from '../departments.js';
import { noTeamworkGraph } from '../../adapters/teamworkGraph.js';
import { routePeople, mayApprove, APPROVER_PREFIX, MAX_APPROVERS, approverKey, handoffKey, SENT_TOOL, standInAdminKey } from '../approvers.js';
import { humanUtc } from '../humanTime.js';
import { turnKey, turnFor, chainKey as signoffChainKey, activeChainDept } from '../chain.js';
import { usageKey } from '../../adapters/hotStore.js';
import { ConcordiaError, Codes } from '../errors.js';
import { States, OPEN_STATES } from '../stateMachine.js';
import { admitFreeText } from '../admission.js';
import * as S from '../schema.js';
import { asText, MAX_NOTIFY, SYSTEM, CALLER, iso, ERASED, partyWords, MAX_PER_DEPT, flagOn, LEAVE_DATE, DUTY_PREFIX, transitionStates, MINUTE, DEPUTY_KEY, NOT_A_PERSON } from './shared.js';

/** A record left by the other team setup can still be removed (it could not be: the key is not one of this team's). */
export const removableRoles = (reg) => [...new Set([...reg.keys, ...DEFAULT_DEPARTMENTS.map((d) => d.key), ...COURSE_TEAM_DEPARTMENTS.map((d) => d.key)])];
export const MAX_MEMBERS = 500;
/** Tools that only read: they are not audit events (a poll every few seconds would drown the chain). */
// Forge SQL's free monthly allowance per app, all sites and environments together (Atlassian pricing page, 2026-12-03).
export const FREE_QUERIES = 100_000;
export const FREE_QUERY_SECONDS = 3600;
export const MAX_LEAVE_DAYS = 120;
export const MAX_REROUTES = 25;
export const REF_RE = /^u_[0-9a-f]{20}$/;
export const REF_IN_TEXT = /@(u_[0-9a-f]{20})/g;

export class People {
  /** The Atlassian teams a person is in (Teamwork Graph), cached ten minutes per person. */
  async _teamsOf(caller) {
    if (!caller?.site || !caller?.accountId) { if (this._twg !== noTeamworkGraph) console.log('INFO teamwork graph teams unavailable: no site context in the call'); return []; }
    this._teamCache ??= new Map();
    const hit = this._teamCache.get(caller.accountId);
    if (hit && this._clock() - hit.at < 600_000) return hit.teams;
    const r = await this._twg.teamsFor({ site: caller.site, accountId: caller.accountId }).catch(() => null);
    const teams = r?.source === 'teamwork-graph' ? r.teams : [];
    if (r?.source !== 'teamwork-graph') console.log(`INFO teamwork graph teams unavailable: ${r?.note ?? 'no answer'}`);
    else console.log(`INFO teamwork graph teams: ${teams.length}`);
    this._teamCache.set(caller.accountId, { at: this._clock(), teams });
    return teams;
  }

  /**
   * The step has just become this role's: tell its people on the issue (an @mention comment, which Jira turns into their
   * notification) and record whether it went out. Called once per step and plan. Failures are audited, never thrown.
   */
  async _dispatchTurn(p, chain, dept, arbitrationId) {
    try {
      if (chain.rework) return; // sent back and not yet ready again: nobody's turn
      const cover = (await this._covering()).get(dept) ?? null;
      const route = cover ? null : await this._routeFor(dept);
      const to = (cover ? [cover.accountId] : route ? routePeople(route) : await this._turnPeople(dept)).slice(0, MAX_NOTIFY);
      const step = chain.order.indexOf(dept) + 1, now = this._clock();
      const label = COURSE_CHAIN_LABELS[dept] ?? this._deptNames([dept]);
      // Only the step the chain restarts at says why it restarted, and only in words a person can read: the reason came from a
      // role's send-back, a changed deliverable version or an earlier release time.
      const sb = dept === chain.order[0] ? chain.lastSendBack : null;
      const back = sb ? (this._reg.has(sb.by) ? ` It was sent back by ${this._deptNames([sb.by])}: ${sb.reason}` : ` The chain restarted: ${sb.reason}`) : '';
      const due = p.signoffDueAt ? ` before ${humanUtc(p.signoffDueAt)}` : '';
      const covered = cover ? ` You are covering: the PM is on leave until ${cover.to}.` : '';
      let sent = false, note = null;
      if (!to.length) note = 'nobody is listed for this role';
      else if (!this._jira.notify) note = 'no Jira connection to notify through';
      else {
        try {
          await this._jira.notify(p.issueKey, to, `Your turn on "${p.title}": step ${step} of ${chain.order.length}, ${label}. Open the Concordia panel on ${p.issueKey}, press "Got it", then press "Approve plan" or "Send back"${due}.${covered}${back}`);
          sent = true;
        } catch (e) {
          note = 'Jira did not take the notification';
          await this._audit(p.id, SYSTEM, 'jira_side_effect', `failed: ${e?.message ?? e}`);
        }
      }
      await this._repo.setSetting(turnKey(p.id), { arb: arbitrationId, dept, step, notifiedAt: now, sent, note, seenBy: null, seenAt: null, covering: cover?.accountId ?? null }, 'system', now);
      await this._audit(p.id, SYSTEM, 'turn_dispatched', `step ${step} ${dept}: ${sent ? `${to.length} notified` : note}${cover ? ` (the PM's deputy; PM on leave until ${cover.to})` : ''}`, p.version, to);
    } catch (e) {
      console.error(`ERROR turn dispatch failed for ${p.id}: ${e?.message ?? e}`);
    }
  }

  /** The people of a role, and whoever is standing in for one of them right now. */
  async _turnPeople(dept) {
    const out = await this._people([dept]);
    for (const d of await this._repo.listDelegations(this._clock()).catch(() => [])) {
      if (!out.includes(d.toAccount) && (await this._deptsOf(d.toAccount).catch(() => new Set())).has(dept)) out.push(d.toAccount);
    }
    return out;
  }

  /** Tell the first role it is its turn again, unless planning the new round has already told it (it does when it opens the sign-off request). */
  async _ensureTurn(p, chainCfg, arbId) {
    const dept = chainCfg.order[0];
    const existing = turnFor(await this._repo.getSetting(turnKey(p.id)).catch(() => null), dept, arbId);
    const fresh = (await this._repo.getSetting(signoffChainKey(p.id)).catch(() => null)) ?? chainCfg; // with the restart reason just written
    if (!existing) await this._dispatchTurn(p, fresh, dept, arbId);
  }

  /** People who can act for a department, or null when that cannot be looked up (never reported as "nobody"). */
  async _membersOrNull(dept) {
    try {
      await this._repo.listMembers({ dept }); // the directory swallows a failed table read and answers "none": ask first
      const cover = (await this._covering()).get(dept);
      // While the PM is on leave the deputy comes first: that is who can act today.
      return [...new Set([...(cover ? [cover.accountId] : []), ...((await this._directory.membersOf?.(dept)) ?? [])])];
    } catch (e) {
      console.error(`ERROR people lookup failed: ${e?.message ?? e}`);
      return null;
    }
  }

  /**
   * Who can act on a request that waits for a person, by the rules of resolveEscalation: re-open or reject (a
   * decision-maker, the opener, or someone holding all its departments) and approve over the plan (a decision-maker or
   * holder of all departments who is also in every department that confirms in person, and only when every department
   * has sent something). For showing and reminding only; resolveEscalation checks the person who presses. Whether the
   * viewer decides is asked for the viewer; other people count from the decider group, the administrators table and the
   * site administrators seen, because Jira answers "is a site administrator" only for the person asking.
   */
  async _decisionPeople(p, viewer) {
    const [viewerDecides, viewerDepts, listed, helpers, subs, members] = await Promise.all([
      this._directory.isDecider(viewer), this._deptsOf(viewer), this._directory.decidersOf?.() ?? [], this._helperIds(), this._repo.listConstraints(p.id),
      Promise.all(p.requiredDepts.map(async (d) => [d, (await this._membersOrNull(d)) ?? []])).then((rows) => new Map(rows)),
    ]);
    const deciders = new Set([...(listed ?? []), ...helpers]);
    if (viewerDecides) deciders.add(viewer); else deciders.delete(viewer);
    const inDept = (a, d) => (a === viewer ? viewerDepts.has(d) : members.get(d).includes(a));
    const holdsAll = (a) => p.requiredDepts.every((d) => inDept(a, d));
    const may = (a) => a === p.createdBy || deciders.has(a) || holdsAll(a) || (p.requiredDepts.includes(this._policy.lead) && inDept(a, this._policy.lead));
    const closers = [...new Set([p.createdBy, ...deciders, ...[...members.values()].flat(), viewer])].filter(may);
    const unheard = p.requiredDepts.filter((d) => !subs.some((s) => s.dept === d));
    const personal = p.requiredDepts.filter((d) => this._reg.humanConfirm(d));
    // Without being a decision-maker, approving over the plan also needs to be the approver wherever one is named.
    const routes = [...(await this._routes({ depts: p.requiredDepts })).values()];
    const approvers = unheard.length ? [] : closers.filter((a) => (deciders.has(a) || (holdsAll(a) && routes.every((r) => mayApprove(r, a)))) && personal.every((d) => inDept(a, d)));
    return { closers, approvers, unheard };
  }

  /** Department display names for text people read (stored data and structured results keep the keys). */
  _deptNames(keys, joiner = ', ') {
    return keys.map((d) => this._reg.get(d)?.name ?? d).join(joiner);
  }

  /** Add one run's database work to this month's total (key-value storage, so counting costs no database query). */
  async noteUsage({ boardLoads, queries, queryMs }) {
    if (!this._hot?.add || (!queries && !boardLoads)) return;
    const now = this._clock();
    await this._hot.add(usageKey(now), { boardLoads, queries, queryMs }, now);
  }

  /** This month's database use on this site, for the administrator who pays for it. */
  getUsage(caller, raw) {
    return this._run('get_usage', caller, raw, async () => {
      await this._requireAdmin(caller);
      const now = this._clock();
      const month = new Date(now).toISOString().slice(0, 7);
      if (!this._hot?.read) return { month, available: false };
      let total;
      try { total = await this._hot.read(usageKey(now)); } catch (e) {
        console.error(`ERROR usage total could not be read: ${e?.message ?? e}`);
        return { month, available: false };
      }
      return {
        month,
        available: true,
        since: total?.since ? iso(total.since) : null,
        boardLoads: total?.boardLoads ?? 0,
        queries: total?.queries ?? 0,
        querySeconds: Math.round((total?.queryMs ?? 0) / 1000),
        free: { queries: FREE_QUERIES, querySeconds: FREE_QUERY_SECONDS },
      };
    });
  }

  /** What the caller can do here. Safe for agents: it lets them learn which `dept` to pass. */
  whoAmI(caller, raw) {
    return this._run('who_am_i', caller, raw, async () => {
      const accountId = this._requireCaller(caller);
      const mine = [...(await this._deptsOf(accountId))].filter((d) => this._reg.has(d));
      return {
        accountId,
        departments: this._reg.sortKeys(mine),
        isAdministrator: Boolean(await this._directory.isAdmin?.(accountId)),
        isDecider: Boolean(await this._directory.isDecider?.(accountId)),
        isWatcher: await this._isObserver(accountId),
        availableDepartments: this._reg.keys.map((k) => ({ key: k, name: this._reg.get(k).name, humanConfirm: this._reg.humanConfirm(k) })),
      };
    });
  }

  listMembers(caller, raw) {
    return this._run('list_members', caller, raw, async () => {
      await this._requireAdmin(caller);
      const members = await this._repo.listMembers();
      const admins = await this._repo.listAdmins();
      const watchers = await this._repo.listWatchers();
      const named = [...(await this._repo.listSettingsPrefix(APPROVER_PREFIX))].flatMap(([k, v]) => (v?.ids ?? []).map((accountId) => ({ dept: k.slice(APPROVER_PREFIX.length), accountId })));
      const routes = named.length ? await this._routes() : new Map();
      const approvers = named.map((a) => ({ ...a, canAct: Boolean(routes.get(a.dept)?.approvers.includes(a.accountId)) }));
      const names = await this._names([...[...members, ...admins, ...watchers].flatMap((m) => [m.accountId, m.addedBy]), ...approvers.map((a) => a.accountId)]);
      return {
        names,
        ...(approvers.length ? { approvers } : {}),
        watchers: watchers.map((w) => ({ accountId: w.accountId, addedBy: w.addedBy, addedAt: iso(w.addedAt) })),
        members: members.map((m) => ({ accountId: m.accountId, dept: m.dept, addedBy: m.addedBy, addedAt: iso(m.addedAt) })),
        administrators: (await this._repo.listAdmins()).map((a) => ({ accountId: a.accountId, addedBy: a.addedBy, addedAt: iso(a.addedAt) })),
      };
    });
  }

  addMember(caller, raw) {
    return this._run('add_member', caller, raw, async () => {
      const admin = await this._requireAdmin(caller);
      const input = S.parseMember(raw, this._reg.keys);
      if (input.accountId.toLowerCase() === ERASED) throw new ConcordiaError(Codes.SCHEMA, '`accountId` cannot be a reserved system account or placeholder');
      const granted = await this._grant(admin, caller, input.accountId, input.dept);
      if (granted.added) await this._redispatchTurns([input.dept]);
      return granted;
    });
  }

  /** Name an approver for a department (an administrator, in the panel). The person must already hold the department. */
  addApprover(caller, raw) {
    return this._run('add_approver', caller, raw, async () => {
      const admin = await this._requireAdmin(caller);
      const { accountId, dept } = S.parseMember(raw, this._reg.keys);
      if (accountId.toLowerCase() === ERASED) throw new ConcordiaError(Codes.SCHEMA, '`accountId` cannot be a reserved system account or placeholder');
      // Naming never hands out a department: add the person to it first.
      this._deptCache.delete(accountId);
      if (!(await this._deptsOf(accountId)).has(dept)) throw new ConcordiaError(Codes.STATE_INVALID, `add this person to ${this._deptNames([dept])} first, then name them as its approver`);
      const added = await this._editApprovers(dept, admin, (ids) => {
        if (ids.includes(accountId)) return null;
        if (ids.length >= MAX_APPROVERS) throw new ConcordiaError(Codes.STATE_INVALID, partyWords(this._reg, `a department can have at most ${MAX_APPROVERS} approvers`));
        return [...ids, accountId];
      });
      if (added) await this._audit(null, caller, 'approver_add', `${accountId}:${dept}`, null, [accountId]);
      if (added) await this._redispatchTurns([dept]);
      return { accountId, dept, added };
    });
  }

  removeApprover(caller, raw) {
    return this._run('remove_approver', caller, raw, async () => {
      const admin = await this._requireAdmin(caller);
      // The placeholder of an erased account can be taken off the list like anyone else.
      const input = raw?.accountId === ERASED ? { accountId: ERASED, dept: S.parseMember({ ...raw, accountId: admin }, removableRoles(this._reg)).dept } : S.parseMember(raw, removableRoles(this._reg));
      const removed = await this._editApprovers(input.dept, admin, (ids) => (ids.includes(input.accountId) ? ids.filter((x) => x !== input.accountId) : null));
      if (removed) await this._audit(null, caller, 'approver_remove', `${input.accountId}:${input.dept}`, null, [input.accountId]);
      if (removed) await this._redispatchTurns([input.dept]);
      return { accountId: input.accountId, dept: input.dept, removed };
    });
  }

  /** Compare-and-set on one department's list; `change` returns the new list, or null for nothing to do. */
  async _editApprovers(dept, by, change) {
    const key = approverKey(dept);
    for (let attempt = 0; attempt < 5; attempt += 1) {
      const raw = await this._repo.getSettingRaw(key);
      const next = change((raw === null ? null : JSON.parse(raw))?.ids ?? []);
      if (next === null) return false;
      if (await this._repo.casSetting(key, raw, next.length ? { ids: next } : null, by, this._clock())) return true;
    }
    throw new ConcordiaError(Codes.INTERNAL, 'the approver list changed too often at once; try again');
  }

  /**
   * Teamwork Graph: give every member of one of the administrator's own Atlassian teams a department in one step
   * (at most 25 people; people who already hold it are skipped). Who decides then follows the organisation's real teams.
   */
  assignTeam(caller, raw) {
    return this._run('assign_team', caller, raw, async () => {
      const admin = await this._requireAdmin(caller);
      const dept = typeof raw?.dept === 'string' && this._reg.has(raw.dept) ? raw.dept : null;
      if (!dept) throw new ConcordiaError(Codes.SCHEMA, `\`dept\` must be one of ${this._reg.keys.join(', ')}`);
      const teamId = typeof raw?.teamId === 'string' ? raw.teamId : '';
      const mine = await this._teamsOf(caller);
      const team = mine.find((t) => t.id && t.id === teamId);
      if (!team) throw new ConcordiaError(Codes.FORBIDDEN, 'pick one of your own Atlassian teams (shown under "Assign from your teams")');
      const r = await this._twg.teamMembers({ site: caller.site, teamId });
      if (r?.source !== 'teamwork-graph') throw new ConcordiaError(Codes.STATE_INVALID, 'Teamwork Graph did not return the team\'s members; try again or assign people one by one');
      // Every id is checked the way addMember checks one, and
      // the limits are checked for the whole team before anything is written: a team that does not fit adds nobody.
      const all = await this._repo.listMembers();
      const held = new Set(all.filter((m) => m.dept === dept).map((m) => m.accountId));
      const toAdd = [];
      let skipped = 0;
      let already = 0;
      for (const m of r.members ?? []) {
        let id;
        try { id = S.validateAccountId(m?.accountId, 'accountId'); } catch { skipped += 1; continue; }
        if (id.toLowerCase() === ERASED) { skipped += 1; continue; } // the marker that replaces erased people
        if (held.has(id)) { already += 1; continue; }
        if (toAdd.includes(id)) continue;
        toAdd.push(id);
      }
      if (all.length + toAdd.length > MAX_MEMBERS) throw new ConcordiaError(Codes.STATE_INVALID, `at most ${MAX_MEMBERS} department assignments: adding ${toAdd.length} people would exceed it`);
      if (held.size + toAdd.length > MAX_PER_DEPT) throw new ConcordiaError(Codes.STATE_INVALID, `${dept} can have at most ${MAX_PER_DEPT} members: adding ${toAdd.length} people would exceed it`);
      const added = [];
      let failure = null;
      try {
        for (const id of toAdd) {
          const g = await this._grant(admin, caller, id, dept);
          if (g.added) added.push(id); else already += 1;
        }
      } catch (e) {
        failure = e; // a parallel change filled the department: what was added so far is still recorded below
      } finally {
        await this._audit(null, caller, 'team_assign', `${team.name} -> ${dept}: ${added.length} added, ${already} already there, ${skipped} skipped${failure ? ', stopped early' : ''}`, null, added);
        if (added.length) await this._redispatchTurns([dept]);
      }
      // Nothing added: the refusal stands. Some added before a parallel change filled the department: say so instead of
      // reporting a failure for people who now hold the department.
      if (failure && !added.length) throw failure;
      return { team: team.name, dept, added: added.length, alreadyThere: already, skipped, ...(failure ? { stoppedEarly: true, notice: `Added ${added.length}; stopped because ${this.words(failure.message)}` } : {}) };
    });
  }

  removeMember(caller, raw) {
    return this._run('remove_member', caller, raw, async () => {
      await this._requireAdmin(caller);
      const input = S.parseMember(raw, removableRoles(this._reg));
      const removed = await this._repo.removeMember(input.accountId, input.dept);
      // Clear everyone, not only this person: whoever stands in for them held the department through them.
      this._deptCache.clear();
      if (removed) await this._audit(null, caller, 'member_remove', `${input.accountId}:${input.dept}`, null, [input.accountId]);
      if (removed) await this._redispatchTurns([input.dept]);
      return { accountId: input.accountId, dept: input.dept, removed };
    });
  }

  /** One press to leave demo mode: the administrator gives up every role they hold themself. */
  leaveAllRoles(caller) {
    return this._run('leave_all_roles', caller, {}, async () => {
      const admin = await this._requireAdmin(caller);
      const held = (await this._repo.listMembers()).filter((m) => m.accountId === admin);
      const removed = [];
      for (const m of held) if (await this._repo.removeMember(admin, m.dept)) removed.push(m.dept);
      this._deptCache.clear();
      if (removed.length) {
        await this._audit(null, caller, 'member_remove', `${admin}:${removed.join(',')}`, null, [admin]);
        await this._redispatchTurns(removed);
      }
      return { accountId: admin, removed };
    });
  }

  /** Demo mode: the administrator takes every department, so one person can walk the whole flow. */
  assignMeAll(caller, raw) {
    return this._run('assign_me_all', caller, raw, async () => {
      const admin = await this._requireAdmin(caller);
      const added = [];
      const all = await this._repo.listMembers(); // read once for all roles; each role given is added to it for the next limit check
      for (const dept of this._reg.keys) if ((await this._grant(admin, caller, admin, dept, all)).added) added.push(dept);
      await this._audit(null, caller, 'demo_roles', partyWords(this._reg, `${admin} holds ${this._reg.keys.length} departments (demo mode)`), null, [admin]);
      const isCourse = this._policy.speaksOfRoles;
      return { accountId: admin, departments: this._reg.keys, added, notice: isCourse ? 'Demo mode: you now have every role. In real use, give each role to its own person.' : 'Demo mode: one person now holds every department. In real use, assign each department to its own people.' };
    });
  }

  addWatcher(caller, raw) {
    return this._run('add_watcher', caller, raw, async () => {
      const admin = await this._requireAdmin(caller);
      const input = S.parseAccount(raw);
      const added = await this._repo.addWatcher({ accountId: input.accountId, addedBy: admin, addedAt: this._clock() });
      if (added) await this._audit(null, caller, 'watcher_add', input.accountId, null, [input.accountId]);
      return { accountId: input.accountId, added };
    });
  }

  removeWatcher(caller, raw) {
    return this._run('remove_watcher', caller, raw, async () => {
      await this._requireAdmin(caller);
      const input = S.parseAccount(raw);
      const removed = await this._repo.removeWatcher(input.accountId);
      if (removed) await this._audit(null, caller, 'watcher_remove', input.accountId, null, [input.accountId]);
      return { accountId: input.accountId, removed };
    });
  }

  /**
   * Which departments have at least one person to ask, from one read of the member table plus the Jira groups. Null when
   * the table cannot be read: nobody is then reported as "nobody listed".
   */
  async _staffedDepts() {
    try {
      const members = await this._repo.listMembers();
      const listed = new Set(members.map((m) => m.dept));
      const out = new Map();
      for (const d of this._reg.keys) {
        if (listed.has(d)) { out.set(d, true); continue; }
        const lookup = this._directory.groupMembersOf ? this._directory.groupMembersOf(d) : this._directory.membersOf?.(d);
        out.set(d, ((await lookup) ?? []).length > 0);
      }
      return out;
    } catch (e) {
      console.error(`ERROR people lookup failed: ${e?.message ?? e}`);
      return null;
    }
  }

  addAdmin(caller, raw) {
    return this._run('add_admin', caller, raw, async () => {
      const admin = await this._requireAdmin(caller);
      const input = S.parseAccount(raw);
      const added = await this._repo.addAdmin({ accountId: input.accountId, addedBy: admin, addedAt: this._clock() });
      if (added) await this._audit(null, caller, 'admin_add', input.accountId, null, [input.accountId]);
      return { accountId: input.accountId, added };
    });
  }

  removeAdmin(caller, raw) {
    return this._run('remove_admin', caller, raw, async () => {
      await this._requireAdmin(caller);
      const input = S.parseAccount(raw);
      const removed = await this._repo.removeAdmin(input.accountId);
      if (removed) await this._audit(null, caller, 'admin_remove', input.accountId, null, [input.accountId]);
      return { accountId: input.accountId, removed };
    });
  }

  searchUsers(caller, raw) {
    return this._run('search_users', caller, raw, async () => {
      const who = this._requireCaller(caller);
      if ((await this._deptsOf(who)).size === 0) await this._requireAdmin(caller); // people with a department may look someone up (stand-ins); others must be administrators
      const { query } = S.parseUserQuery(raw);
      if (!this._directory.searchUsers) throw new ConcordiaError(Codes.INTERNAL, 'user search is not available');
      return { users: await this._directory.searchUsers(query) };
    });
  }

  async _grant(admin, caller, accountId, dept, known = null) {
    const all = known ?? await this._repo.listMembers();
    if (all.length >= MAX_MEMBERS) throw new ConcordiaError(Codes.STATE_INVALID, `at most ${MAX_MEMBERS} department assignments`);
    if (all.filter((m) => m.dept === dept).length >= MAX_PER_DEPT) throw new ConcordiaError(Codes.STATE_INVALID, `${dept} already has ${MAX_PER_DEPT} members`);
    const added = await this._repo.addMember({ accountId, dept, addedBy: admin, addedAt: this._clock() });
    this._deptCache.delete(accountId);
    if (added) {
      known?.push({ accountId, dept });
      await this._audit(null, caller, 'member_add', `${accountId}:${dept}`, null, [accountId]);
    }
    return { accountId, dept, added };
  }

  /**
   * Leave announced in advance for a role: by someone in that role, by the PM who arranges cover, or an administrator,
   * in the panel. `clear: true` removes it. Only what a person entered is stored; it names no stand-in and changes no sign-off.
   */
  setRoleDuty(caller, raw) {
    return this._run('set_role_duty', caller, raw, async () => {
      const accountId = this._requireCaller(caller);
      this._requirePanel(caller, 'a person notes leave in the Concordia panel');
      const clear = flagOn(raw?.clear);
      const now = this._clock();
      let from = null, to = null;
      if (!clear) {
        [from, to] = [asText(raw?.from, 'from').trim(), asText(raw?.to ?? raw?.from, 'to').trim()];
        const day = (d) => (LEAVE_DATE.test(d) && new Date(`${d}T00:00:00Z`).toISOString().slice(0, 10) === d ? Date.parse(`${d}T00:00:00Z`) : NaN);
        let a = NaN, b = NaN;
        try { [a, b] = [day(from), day(to)]; } catch { /* an impossible date such as 2026-13-40 */ }
        if (!Number.isFinite(a) || !Number.isFinite(b)) throw new ConcordiaError(Codes.SCHEMA, '`from` and `to` must be dates (YYYY-MM-DD)');
        if (b < a) throw new ConcordiaError(Codes.SCHEMA, '`to` must not be before `from`');
        if (to < iso(now).slice(0, 10)) throw new ConcordiaError(Codes.SCHEMA, 'that leave has already ended (leave days are UTC dates)');
        if ((b - a) / 86400_000 >= MAX_LEAVE_DAYS) throw new ConcordiaError(Codes.SCHEMA, `a leave period is at most ${MAX_LEAVE_DAYS} days`);
      }
      const role = await this._requireOfficeRow(accountId, raw?.role, { scheduling: true });
      const roles = this._policy.coordinators.includes(role) ? this._policy.coordinators.filter((d) => this._reg.has(d)) : [role];
      for (const r of roles) await this._repo.setSetting(`${DUTY_PREFIX}${r}`, clear ? null : { from, to, updatedBy: accountId, updatedAt: now }, accountId, now);
      this._boardCache?.clear();
      await this._noteOnOpen(caller, roles, clear ? 'leave_removed' : 'leave_noted', clear ? roles.join(',') : `${roles.join(',')} ${from} to ${to}`);
      const rerouted = roles.some((r) => this._policy.coordinators.includes(r)) ? await this._rerouteTurns() : 0;
      return clear ? { role, cleared: true, rerouted } : { role, from, to, rerouted, updatedAt: iso(now) };
    });
  }

  /** Who a person without a department can ask: Concordia administrators plus the Jira site administrators seen so far. */
  async _helperIds() {
    const [table, seen] = await Promise.all([this._repo.listAdmins().catch(() => []), this._repo.getSetting('site-admins').catch(() => null)]);
    return [...new Set([...table.map((a) => a.accountId), ...(Array.isArray(seen) ? seen : [])])].slice(0, 10);
  }

  /** A human-readable feed, newest first, built only from stored facts (requests and system events). */
  _activity(p, reqs, events) {
    const nm = (d) => this._reg.get(d)?.name ?? d;
    const out = [{ at: p.createdAt, kind: 'opened', text: `Request opened for ${p.requiredDepts.map(nm).join(', ')}` }];
    for (const r of reqs) {
      if (r.kind === 'clarify') {
        out.push({ at: r.createdAt, kind: 'question', text: `${nm(r.fromDept)} asked ${nm(r.toDept)}: “${r.body}”` });
        if (r.status === 'DONE') out.push({ at: r.resolvedAt, kind: 'answer', text: `${nm(r.toDept)} answered ${nm(r.fromDept)}: “${r.answer}”` });
      } else if (r.kind === 'scope_ack') {
        out.push({ at: r.createdAt, kind: 'scope', text: `${nm(r.fromDept)} proposed a scope change affecting ${nm(r.toDept)}: ${r.body}` });
        if (r.status === 'DONE') out.push({ at: r.resolvedAt, kind: 'scope', text: `${nm(r.toDept)} ${r.answer === 'ack' ? 'accepted' : 'refused'} the scope change` });
      } else if (r.status === 'DONE' && r.kind === 'submit_constraints') out.push({ at: r.resolvedAt, kind: 'submitted', text: `${nm(r.toDept)} submitted its constraints` });
      else if (r.status === 'DONE' && r.kind === 'sign_off') out.push(r.answer === 'reject' ? { at: r.resolvedAt, kind: 'rejected', text: `${nm(r.toDept)} rejected the plan` } : { at: r.resolvedAt, kind: 'approved', text: `${nm(r.toDept)} approved the plan` });
    }
    for (const e of events) {
      // Where the transition ends up: "PENDING_SIGNOFF→COMMITTED" is the commit, not a second plan.
      const to = e.tool === 'transition' ? transitionStates(e.result)?.to : null;
      if (to === States.PENDING_SIGNOFF) out.push({ at: e.at, kind: 'plan', text: 'A plan was calculated and sent for sign-off' });
      else if (to === States.COMMITTED) out.push({ at: e.at, kind: 'committed', text: 'Everyone approved: the plan is committed' });
      else if (to === States.ESCALATED) out.push({ at: e.at, kind: 'escalated', text: 'Escalated to a decision-maker' });
      else if (e.tool === 'scope_apply') out.push({ at: e.at, kind: 'scope', text: `Scope changed: ${e.result.replace(/^rev \d+: /, '')}` });
      else if (e.tool === 'scope_rejected' || e.tool === 'scope_expired') out.push({ at: e.at, kind: 'scope', text: `Scope change ${e.tool === 'scope_expired' ? 'expired' : 'was refused'}` });
    }
    return out.sort((a, b) => b.at - a.at).slice(0, 40).map((x) => ({ ...x, at: iso(x.at) }));
  }

  /**
   * Departments with a named approver, and who may approve for each now. Empty when none is named, and then nothing else
   * is read. A named approver counts while they hold the department; their active stand-in counts too, and for a
   * department a person must confirm only a stand-in an administrator set (the rule that hands that department over).
   * Reads: the settings and delegations (unless passed in) and the member table; never one read per release.
   */
  async _routes({ settings = null, dels = null, depts = null } = {}) {
    const stored = settings ?? await this._repo.listSettingsPrefix(APPROVER_PREFIX);
    const named = [...stored]
      .filter(([k, v]) => k.startsWith(APPROVER_PREFIX) && Array.isArray(v?.ids) && v.ids.length)
      .map(([k, v]) => [k.slice(APPROVER_PREFIX.length), v.ids])
      .filter(([d]) => this._reg.has(d) && (!depts || depts.includes(d)));
    const out = new Map();
    if (!named.length) return out;
    const [members, delegations] = await Promise.all([this._repo.listMembers(), dels ?? this._repo.listDelegations(this._clock())]);
    for (const [dept, listed] of named) {
      const group = new Set((await this._directory.groupMembersOf?.(dept)) ?? []);
      const approvers = [];
      for (const a of listed) {
        if (a !== ERASED && (members.some((m) => m.accountId === a && m.dept === dept) || group.has(a) || (await this._deptsOf(a)).has(dept))) approvers.push(a);
      }
      const standIns = [];
      for (const d of delegations) {
        if (!approvers.includes(d.fromAccount) || approvers.includes(d.toAccount) || standIns.includes(d.toAccount)) continue;
        const byAdmin = () => (this._directory.setByAdmin ? this._directory.setByAdmin(d) : Boolean(d.setBy) && this._directory.isAdmin?.(d.setBy));
        if (this._reg.humanConfirm(dept) && !(await byAdmin())) continue;
        standIns.push(d.toAccount);
      }
      const cover = (await this._covering()).get(dept)?.accountId;
      if (cover && !approvers.includes(cover) && !standIns.includes(cover)) standIns.push(cover);
      out.set(dept, { listed, approvers, standIns });
    }
    return out;
  }

  /** One department's route, or null when it has no named approver. A failed read refuses the call (never opens it). */
  async _routeFor(dept) {
    return (await this._routes({ depts: [dept] })).get(dept) ?? null;
  }

  /**
   * A drafted approval goes to the department's approvers at once: an @mention on the issue and a line in the record.
   * Once per plan version and department (claimed before sending, so two drafts at once send one); a new plan voids the
   * old draft and its own draft is sent again. The sender is never mentioned. Returns what the caller is told.
   */
  async _handOver(caller, p, arb, dept, accountId, route) {
    const name = this._deptNames([dept]);
    const where = `the Concordia panel on ${p.issueKey}`;
    const to = route.approvers.filter((a) => a !== accountId).slice(0, MAX_NOTIFY);
    const self = !to.length && route.approvers.includes(accountId);
    if (!to.length && !self) return { sentTo: [], message: `${name} approval drafted, but no approver of ${name} can act now. An administrator can name one under People & access; at the deadline a person decides.` };
    const names = await this._names([accountId, ...to]);
    const listed = to.map((a) => names[a] ?? 'the approver').join(', ');
    const key = handoffKey(p.id, dept);
    const before = await this._repo.getSettingRaw(key);
    const last = before === null ? null : JSON.parse(before);
    const now = this._clock();
    const again = { sentTo: to, message: `${name} approval drafted. It was already sent for this plan version and waits in ${where}.` };
    if (last?.arb === arb.id) return again;
    if (!(await this._repo.casSetting(key, before, { arb: arb.id, at: now, by: accountId, to }, accountId, now))) return again;
    if (to.length) {
      const from = names[accountId] ?? partyWords(this._reg, 'a department member');
      const release = arb.result?.chosen?.release_at != null ? `, release ${humanUtc(arb.result.chosen.release_at * MINUTE)}` : '';
      try {
        await this._jira.notify?.(p.issueKey, to, `Approval needed for ${name}: "${p.title}" (${p.issueKey}), plan version ${arb.version}${release}. Sent by ${caller?.channel === 'ui' ? from : `an assistant for ${from}`}. Approve before ${humanUtc(p.signoffDueAt)} in ${where}.`);
      } catch (e) {
        await this._repo.setSetting(key, last, accountId, now); // not sent: the next draft tries again
        await this._audit(p.id, SYSTEM, 'jira_side_effect', `failed: ${e?.message ?? e}`);
        return { sentTo: [], message: `${name} approval drafted, but Jira did not take the mention. Remind ${listed} from ${where}.` };
      }
    }
    const note = to.length ? `${dept} plan version ${arb.version} sent to ${to.join(', ')}` : `${dept} plan version ${arb.version} kept for ${accountId} (the sender is its only approver; no mention)`;
    await this._audit(p.id, caller, SENT_TOOL, note, p.version, [accountId, ...to]);
    return { sentTo: to, message: to.length ? `${name} approval drafted. Sent to ${listed} to confirm in ${where}.` : `${name} approval drafted. You are its approver: confirm it in ${where}.` };
  }

  /** Membership is re-read after 30 s so a warm instance never serves stale permissions. */
  /** Response windows: the site setting (set by an administrator) wins over the built-in defaults. */
  async _windows() {
    let set = null;
    try {
      set = await this._repo.getSetting('clock');
    } catch (e) {
      console.error(`ERROR clock setting read failed: ${e?.message ?? e}`);
    }
    return {
      collectMinutes: set?.collectMinutes ?? this._cfg.collectMinutes,
      signoffMinutes: set?.signoffMinutes ?? this._cfg.signoffMinutes,
      scopeMinutes: set?.scopeMinutes ?? this._cfg.scopeMinutes,
      minReplanSignoffMinutes: set?.minReplanSignoffMinutes ?? this._cfg.minReplanSignoffMinutes ?? 30,
      preset: set?.preset ?? 'default',
    };
  }

  setClock(caller, raw) {
    return this._run('set_clock', caller, raw, async () => {
      const admin = await this._requireAdmin(caller);
      const w = S.parseClock(raw);
      await this._repo.setSetting('clock', w, admin, this._clock());
      await this._audit(null, caller, 'clock_set', `${w.preset}: collect ${w.collectMinutes} min, sign-off ${w.signoffMinutes} min, scope ${w.scopeMinutes} min`);
      return { ...w, notice: 'Applies to deadlines set from now on; requests already open keep their deadlines.' };
    });
  }

  /** Hand my departments to someone else for a while (or, as an administrator, for another person). */
  setDelegate(caller, raw) {
    return this._run('set_delegate', caller, raw, async () => {
      const me = this._requireCaller(caller);
      const input = (S.parseSetDelegate ?? S.parseDelegate)(raw);
      if (!input.toAccountId || typeof input.toAccountId !== 'string') {
        throw new ConcordiaError(Codes.SCHEMA, 'toAccountId is required');
      }
      const from = input.fromAccountId ?? me;
      if (from !== me) await this._requireAdmin(caller);
      if (input.toAccountId === from) throw new ConcordiaError(Codes.SCHEMA, 'you cannot delegate to yourself');
      // The stand-in must be a real Jira user: a well-formed but mistyped id would otherwise hold a department nobody
      // can act for. When Jira cannot be asked, the format check above stands and the gap is logged.
      if (this._directory.accountExists) {
        const exists = await this._directory.accountExists(input.toAccountId);
        if (exists === false) throw new ConcordiaError(Codes.SCHEMA, 'there is no Jira user with that account id: pick the person from the search in the panel');
        if (exists === null) console.error(`ERROR stand-in lookup failed for ${String(input.toAccountId).slice(0, 12)}…: set without checking the account exists`);
      }
      const held = await this._deptsOf(from);
      if (held.size === 0) throw new ConcordiaError(Codes.STATE_INVALID, 'that person holds no department, so there is nothing to hand over');
      // A department whose approval must come from a person (Legal) is not handed over on one's own say-so (Separation of Duties Delegation Guard:
      // prevents unauthorized delegation of human-confirmed authority).
      const personal = [...held].filter((d) => this._reg.humanConfirm(d));
      // An administrator in Legal may hand over their own Legal: they can already assign anyone to Legal directly, so refusing
      // it adds no protection (reviewed 2026-11-09).
      if (personal.length && from === me && !(await this._directory.isAdmin?.(me))) {
        throw new ConcordiaError(Codes.FORBIDDEN, `${personal.join(', ')} approvals must come from a person in ${personal.join(', ')}: a stand-in for it is set by a Concordia administrator in the panel`);
      }
      const now = this._clock();
      const untilAt = now + input.hours * 3_600_000;
      await this._repo.setDelegation({ fromAccount: from, toAccount: input.toAccountId, untilAt, setBy: me, createdAt: now });
      // A Jira site administrator can only be recognised while they are the caller, so it is noted now for later reads.
      const site = (await this._directory.isSiteAdmin?.(me)) === true;
      // Only the setter is in the note (listed and erased with their other traces); the time ties it to this very stand-in.
      if (site) await this._repo.setSetting(standInAdminKey(from), { setBy: me, createdAt: now }, me, now);
      this._deptCache.delete(input.toAccountId);
      await this._audit(null, caller, 'delegate_set', `${from} -> ${input.toAccountId} until ${iso(untilAt)}`, null, [from, input.toAccountId]);
      await this._redispatchTurns([...held]); // the stand-in hears about a step already waiting
      return { fromAccountId: from, toAccountId: input.toAccountId, until: iso(untilAt) };
    });
  }

  clearDelegate(caller, raw) {
    return this._run('clear_delegate', caller, raw, async () => {
      const me = this._requireCaller(caller);
      const input = { accountId: raw?.fromAccountId ? S.parseAccount({ accountId: raw.fromAccountId }).accountId : me };
      if (input.accountId !== me) await this._requireAdmin(caller);
      const cur = (await this._repo.listDelegations(this._clock())).find((d) => d.fromAccount === input.accountId);
      const removed = await this._repo.clearDelegation(input.accountId);
      if (cur) this._deptCache.delete(cur.toAccount);
      if (removed) {
        await this._audit(null, caller, 'delegate_clear', input.accountId, null, [input.accountId]);
        await this._redispatchTurns([...(await this._deptsOf(input.accountId))]);
      }
      return { fromAccountId: input.accountId, removed };
    });
  }

  /** { accountId: displayName } for ids shown on screen. Best effort: an unknown id is simply shown shortened by the panel. */
  async _names(ids) {
    try {
      const raw = (await this._directory.displayNames?.([...new Set(ids.filter((x) => typeof x === 'string' && x && x !== ERASED))].slice(0, 200))) ?? {};
      // A Jira display name is text anyone can set on their own profile: it passes the same gate as typed text before it
      // reaches a panel or an assistant.
      const out = {};
      for (const [id, name] of Object.entries(raw)) {
        if (typeof name !== 'string') continue;
        try { out[id] = admitFreeText(name.slice(0, 200), 'displayName').text; } catch { out[id] = '(name withheld)'; }
      }
      return out;
    } catch (e) {
      console.error(`ERROR display names failed: ${e?.message ?? e}`);
      return {};
    }
  }

  /** The step of the chain that is waited for on this plan, or null. */
  async _waitingStep(cfg, arb) {
    return arb ? activeChainDept(cfg.order, await this._repo.listSignoffs(arb.id)) : null;
  }

  /**
   * A chain step already waiting moves to the deputy when the PM's leave starts (and back when it ends): the new person
   * is told on the issue. Run after leave or the deputy changes, and by the hourly sweep for date changes.
   */
  async _rerouteTurns() {
    if (!this._cfg.autoCover) return 0;
    this._coverCache = null;
    this._deptCache.clear();
    let moved = 0;
    try {
      const covering = await this._covering();
      await this._vacateStalePmSeats(covering);
      for (const p of this._capped(await this._repo.listProposalsByState([States.PENDING_SIGNOFF]), 'rerouting waiting steps')) {
        const cfg = await this._repo.getSetting(signoffChainKey(p.id));
        if (!cfg?.sequential) continue;
        const arb = await this._repo.getLatestArbitration(p.id);
        const dept = await this._waitingStep(cfg, arb);
        if (!dept || !this._policy.coordinators.includes(dept)) continue;
        const turn = turnFor(await this._repo.getSetting(turnKey(p.id)), dept, arb.id);
        if (!turn || (turn.covering ?? null) === (covering.get(dept)?.accountId ?? null)) continue;
        const actor = CALLER.getStore()?.accountId;
        if (actor && actor !== 'system') {
          const perm = await this._issueAccess.check(actor, p.issueKey).catch(() => null);
          if (!perm?.browse || !perm?.comment) continue;
        }
        await this._dispatchTurn(p, cfg, dept, arb.id);
        moved += 1;
      }
    } catch (e) {
      console.error(`ERROR rerouting turns failed: ${e?.message ?? e}`);
    }
    return moved;
  }

  /** Who holds a waiting step changed: tell the people who hold it now (their "Got it" starts again). Never throws. */
  async _redispatchTurns(depts) {
    try {
      this._deptCache.clear();
      const actor = CALLER.getStore()?.accountId;
      for (const p of this._capped(await this._repo.listProposalsByState([States.PENDING_SIGNOFF]), 'telling new role holders')) {
        const cfg = await this._repo.getSetting(signoffChainKey(p.id));
        if (!cfg?.sequential || cfg.rework) continue;
        const arb = await this._repo.getLatestArbitration(p.id);
        const dept = await this._waitingStep(cfg, arb);
        if (!dept || !depts.includes(dept)) continue;
        if (actor && actor !== 'system') {
          const perm = await this._issueAccess.check(actor, p.issueKey).catch(() => null);
          if (!perm?.browse || !perm?.comment) {
            const cur = turnFor(await this._repo.getSetting(turnKey(p.id)).catch(() => null), dept, arb.id);
            if (cur && !cur.pendingRedispatch) await this._repo.setSetting(turnKey(p.id), { ...cur, pendingRedispatch: true }, 'system', this._clock());
            continue;
          }
        }
        await this._dispatchTurn(p, cfg, dept, arb.id);
      }
    } catch (e) {
      console.error(`ERROR telling new role holders failed: ${e?.message ?? e}`);
    }
  }

  /** Hourly sweeper: deliver turn notifications that were deferred when a caller lacked Jira ADD_COMMENTS. Never throws. */
  async _flushPendingRedispatches() {
    let sent = 0;
    try {
      this._deptCache.clear();
      for (const p of this._capped(await this._repo.listProposalsByState([States.PENDING_SIGNOFF]), 'flushing deferred turn notifications')) {
        const cfg = await this._repo.getSetting(signoffChainKey(p.id));
        if (!cfg?.sequential || cfg.rework) continue;
        const arb = await this._repo.getLatestArbitration(p.id);
        const dept = await this._waitingStep(cfg, arb);
        if (!dept) continue;
        const cur = turnFor(await this._repo.getSetting(turnKey(p.id)).catch(() => null), dept, arb.id);
        if (!cur?.pendingRedispatch) continue;
        await this._dispatchTurn(p, cfg, dept, arb.id);
        sent += 1;
      }
    } catch (e) {
      console.error(`ERROR flushing deferred turn notifications failed: ${e?.message ?? e}`);
    }
    return sent;
  }

  /** The Jira reporter and assignee of an issue (the people who make the video). Empty when Jira cannot say. */
  async _issuePeople(issueKey) {
    try {
      this._issuePeopleCache ??= new Map();
      const hit = this._issuePeopleCache.get(issueKey);
      if (hit && this._clock() - hit.at < 60_000) return hit.ids;
      const ids = (await this._context.peopleOn?.(issueKey)) ?? [];
      if (this._issuePeopleCache.size > 500) this._issuePeopleCache.clear();
      this._issuePeopleCache.set(issueKey, { at: this._clock(), ids });
      return ids;
    } catch (e) {
      console.error(`ERROR issue people lookup failed for ${issueKey}: ${e?.message ?? e}`);
      return [];
    }
  }

  /** At most MAX_REROUTES open requests are handled in one go: the rest are not, and that is logged, never silent. */
  _capped(list, what) {
    if (list.length > MAX_REROUTES) console.error(`ERROR ${list.length} open requests while ${what}: only the first ${MAX_REROUTES} are handled`);
    return list.slice(0, MAX_REROUTES);
  }

  /** Write who changed leave or the deputy into the record of each open request that has one of these roles. */
  async _noteOnOpen(caller, roles, tool, text, ids = []) {
    try {
      // Only requests that really have one of these roles (an office role such as author_fa or video_editor counts through the
      // roles that look after it), and only ones the person can see in Jira: a note on a request they cannot open would
      // otherwise put their name into a record they have no right to read.
      const keepers = (r) => (this._reg.has(r) ? [r] : this._policy.knownSupply(r)?.keepers ?? []);
      const admin = caller?.accountId ? Boolean(await this._directory.isAdmin?.(caller.accountId)) : false;
      for (const p of this._capped(await this._repo.listProposalsByState(OPEN_STATES), `writing ${tool} into the record`)) {
        if (!roles.some((r) => keepers(r).some((k) => p.requiredDepts.includes(k)))) continue;
        if (!admin && caller?.accountId && caller.accountId !== SYSTEM.accountId) {
          try { await this._requireIssue(caller.accountId, p.issueKey); } catch { continue; }
        }
        await this._audit(p.id, caller, tool, text, p.version, ids);
      }
    } catch (e) {
      console.error(`ERROR ${tool} could not be written to the open requests: ${e?.message ?? e}`);
    }
  }

  /** The PM's deputy, set once by an administrator in the panel; it takes effect only during the PM's announced leave. */
  setPmDeputy(caller, raw) {
    return this._run('set_pm_deputy', caller, raw, async () => {
      this._requirePanel(caller, 'a person sets the deputy in the Concordia panel');
      const admin = await this._requireAdmin(caller);
      if (!this._cfg.autoCover) throw new ConcordiaError(Codes.STATE_INVALID, 'this team has no automatic cover');
      const clear = flagOn(raw?.clear);
      let accountId = null;
      if (!clear) {
        accountId = S.parseAccount({ accountId: raw?.accountId }).accountId;
        if (accountId.toLowerCase() === ERASED) throw new ConcordiaError(Codes.SCHEMA, '`accountId` cannot be a reserved system account or placeholder');
        if (this._directory.accountExists && (await this._directory.accountExists(accountId)) === false) throw new ConcordiaError(Codes.SCHEMA, 'there is no Jira user with that account id: pick the person from the search in the panel');
      }
      const now = this._clock();
      const before = clear ? (await this._repo.getSetting(DEPUTY_KEY).catch(() => null))?.accountId ?? null : null;
      await this._repo.setSetting(DEPUTY_KEY, clear ? null : { accountId, setBy: admin, at: now }, admin, now);
      await this._audit(null, caller, clear ? 'pm_deputy_clear' : 'pm_deputy_set', clear ? 'cleared' : accountId, null, accountId ? [accountId] : []);
      this._boardCache?.clear();
      // Removing someone else's deputy says whose it was (never an account id on screen: the record keeps a reference).
      const shownId = before && before !== ERASED ? before : null;
      await this._noteOnOpen(caller, this._policy.coordinators, clear ? 'deputy_removed' : 'deputy_named', clear ? (shownId ? `removed ${shownId}` : 'removed') : accountId, accountId ? [accountId] : shownId ? [shownId] : []);
      const moved = await this._rerouteTurns();
      return { deputy: accountId, rerouted: moved };
    });
  }

  /** Audit is best effort for the caller: a failure to append is logged loudly but never undoes or masks the action. */
  /** The stored reference for a person (system/unknown pass through; a repo without references keeps the id). */
  async _refFor(accountId) {
    if (NOT_A_PERSON.has(accountId) || !this._repo.accountRef) return accountId;
    this._refCache ??= new Map();
    if (this._refCache.has(accountId)) return this._refCache.get(accountId);
    const ref = await this._repo.accountRef(accountId, this._clock());
    this._refCache.set(accountId, ref);
    return ref;
  }

  /**
   * Audit entries for people to read: references back to account ids, or ERASED for a person whose account was closed.
   * Only for display — the chain is always checked on the stored entries.
   */
  async _deref(events, { actors = true } = {}) {
    if (!this._repo.accountsForRefs) return events;
    const refs = new Set();
    for (const e of events) {
      if (actors && REF_RE.test(e.actor)) refs.add(e.actor);
      for (const m of String(e.result ?? '').matchAll(REF_IN_TEXT)) refs.add(m[1]);
    }
    if (!refs.size) return events;
    const map = await this._repo.accountsForRefs([...refs]);
    const back = (ref) => map[ref] ?? ERASED;
    return events.map((e) => ({
      ...e,
      actor: REF_RE.test(e.actor) ? back(e.actor) : e.actor,
      result: String(e.result ?? '').replace(REF_IN_TEXT, (_, r) => back(r)),
    }));
  }

  /**
   * Atlassian personal data reporting (weekly scheduled trigger). Reports every account id Concordia keeps; for a closed
   * account its reference is deleted and the id is removed everywhere else. Audit entries are never edited, so the
   * chain stays valid and the record shows "former user". `report` is privacy.reportPersonalData in production.
   */
  async reportPersonalData({ report }) {
    const ids = (await this._repo.listStoredAccountIds()).filter((x) => !NOT_A_PERSON.has(x) && x !== ERASED);
    if (!ids.length) return { reported: 0, closed: 0 };
    const updatedAt = new Date(this._clock()).toISOString();
    const updates = await report(ids.map((accountId) => ({ accountId, updatedAt })));
    let closed = 0;
    let legacy = 0;
    for (const u of updates ?? []) {
      if (u?.status !== 'closed' || typeof u.accountId !== 'string') continue;
      const r = await this._repo.forgetAccount(u.accountId, ERASED);
      this._refCache?.delete(u.accountId);
      this._deptCache?.delete?.(u.accountId);
      closed += 1;
      legacy += r?.legacyAuditRows ?? 0;
    }
    if (closed) { this._coverCache = null; this._boardCache?.clear(); } // a closed account may be the deputy: no cached cover or board keeps its id
    if (legacy) console.error(`ERROR personal data: ${legacy} audit entries written before account references still name a closed account`);
    if (closed) await this._audit(null, SYSTEM, 'personal_data', `${closed} closed account(s) erased`);
    return { reported: ids.length, closed };
  }

  /** Jira writes are best-effort: Concordia state is the source of truth. */
  /** Account ids to tell about something (department members, or the deciders), minus the actor. Never throws. */
  async _people(depts, { exclude = [], deciders = false } = {}) {
    const out = new Set();
    try {
      if (deciders) for (const a of (await this._directory.decidersOf?.()) ?? []) out.add(a);
      // One role that cannot be looked up is logged; the people of the others are still told.
      const lists = await Promise.all(depts.map(async (d) => { try { return (await this._directory.membersOf?.(d)) ?? []; } catch (e) { console.error(`ERROR people lookup failed: ${e?.message ?? e}`); return []; } }));
      for (const a of lists.flat()) out.add(a);
      if (depts.some((d) => this._policy.coordinators.includes(d))) for (const [d, c] of await this._covering()) if (depts.includes(d)) out.add(c.accountId);
    } catch (e) {
      console.error(`ERROR people lookup failed: ${e?.message ?? e}`);
    }
    for (const a of exclude) out.delete(a);
    return [...out].sort().slice(0, MAX_NOTIFY);
  }

  /** Strict check for whether another account holds a role (propagates directory/SQL errors instead of failing open). */
  async _hasOtherHolder(dept, accountId) {
    const out = this._directory.strictMembersOf
      ? new Set(await this._directory.strictMembersOf(dept))
      : new Set((await this._directory.membersOf?.(dept)) ?? []);
    if (this._policy.coordinators.includes(dept)) {
      for (const [d, c] of await this._covering()) if (d === dept) out.add(c.accountId);
    }
    return [...out].some((a) => a !== accountId);
  }

  /** Tell people on the Jira issue itself (an @mention comment: Jira turns it into their notification). Failures are audited, never thrown. */
  async _notify(p, people, text) {
    if (!people.length) return false;
    return this._sideEffect(p.id, () => this._jira.notify?.(p.issueKey, people, text));
  }
}
