/** Calculating and recalculating the plan, deadlines, target dates, moving a release earlier, and the hourly check. One part of ConcordiaService (service.js puts the parts together); `this` is the service. */
import { AsyncLocalStorage } from 'node:async_hooks';
import { noTeamworkGraph } from '../../adapters/teamworkGraph.js';
import { ConcordiaError, Codes } from '../errors.js';
import { routePeople } from '../approvers.js';
import { humanUtc } from '../humanTime.js';
import { HOT_KEYS } from '../../adapters/hotStore.js';
import { States, assertTransition, OPEN_STATES } from '../stateMachine.js';
import { forgetCallCache } from '../callCache.js';
import { defaultDeptName } from '../departments.js';
import { chainKey as signoffChainKey } from '../chain.js';
import * as S from '../schema.js';
import * as T from '../typedActions.js';
import { asText, iso, MINUTE, SYSTEM, ACTIVE_STATES, CALLER, summarize, partyWords, flagOn, milestoneKey, voidedApprovals } from './shared.js';

/** Proposal ids whose overdue check is on the current call path (so a nested load does not wait for itself). */
export const SETTLING_PATH = new AsyncLocalStorage();
/** At most this many other plans are re-planned in one call; the rest are deferred (Forge's 25 s limit, SQL quota). */
export const REPLAN_BUDGET = 6;

export class Planning {
  /**
   * Issue context is read as the app; a linked or parent issue the person cannot open in Jira is shown by its key only,
   * without its summary or status (Issue Security Minimization: summaries of restricted linked issues were masked).
   */
  /**
   * Company goals this issue supports (Teamwork Graph, read as the caller); an issue without its own goal inherits its
   * parent's. Only fields for people to read: { goals, goalsSource }. Never throws.
   */
  async _goalsOf(caller, ctx) {
    if (!ctx?.issueId) return { goals: [], goalsSource: 'unavailable' };
    const r = await this._twg.goalsFor({ site: caller?.site, issueId: ctx.issueId, parentId: ctx.parentId }).catch(() => null);
    if (this._twg !== noTeamworkGraph) console.log(`INFO teamwork graph goals: ${r?.source === 'teamwork-graph' ? `${r.goals.length} (${r.goals[0]?.via ?? 'none'}) target=${r.goals[0]?.dueDate ?? 'none'} state=${r.goals[0]?.state ?? 'none'} id=${r.goals[0]?.id ? 'yes' : 'no'}` : `unavailable: ${r?.note ?? 'no answer'}`}`);
    return { goals: r?.goals ?? [], goalsSource: r?.source ?? 'unavailable' };
  }

  /**
   * D1 what-if: "what would the plan be if this department asked for this instead?" Read-only: computed with the same
   * arbiter and the same inputs as a real arbitration (including other decisions' hold on shared departments), never
   * stored, never written to Jira or the audit chain. Anyone who can see the proposal may ask it for any of its departments.
   */
  whatIf(caller, raw) {
    return this._run('what_if', caller, raw, async () => {
      const accountId = this._requireCaller(caller);
      const p = await this._load(S.parseProposalRef({ ...raw, expectedVersion: 1 }).proposalId);
      await this._requireViewer(p, accountId);
      const kind = raw?.kind;
      const base = { ...raw, expectedVersion: p.version };
      const built = kind === 'release_window' ? T.buildReleaseWindow(base) : kind === 'required_checks' ? T.buildRequiredChecks(base, this._cfg.checks.map((c) => c.key)) : kind === 'review_requirement' ? T.buildReviewRequirement(base) : null;
      if (!built) throw new ConcordiaError(Codes.SCHEMA, 'kind must be release_window, required_checks or review_requirement');
      // The name is checked as a short string before it is quoted back: a 100 KB or object `dept` was echoed whole (r5 red team, team 6).
      const dept = typeof raw?.dept === 'string' ? raw.dept.trim() : '';
      if (!dept || dept.length > 64) throw new ConcordiaError(Codes.SCHEMA, '`dept` must be the key of a department on this proposal');
      if (!p.requiredDepts.includes(dept)) throw new ConcordiaError(Codes.SCHEMA, `${dept} is not part of this proposal`);
      if (!this._reg.can(dept, built.capability)) throw new ConcordiaError(Codes.SCHEMA, `${dept} cannot set a ${kind.replace('_', ' ')}`);
      const subs = await this._repo.listConstraints(p.id);
      // Parsed as a real submission is: the planner compares times as minutes, and an ISO string binds nothing.
      const merged = [...subs.filter((x) => x.dept !== dept), { dept, constraints: S.parseConstraints(built.constraints) }];
      const input = await this._planInput(p, merged, await this._contextConstraints(p), await this._busyWindows(p, { subs: merged }));
      const result = await this._arbiter.arbitrate(input);
      const current = (await this._repo.getLatestArbitration(p.id))?.result?.chosen ?? null;
      const missing = p.requiredDepts.filter((d) => !merged.some((m) => m.dept === d));
      const at = (m) => (m == null ? null : iso(m * MINUTE));
      return {
        proposalId: p.id,
        whatIf: { dept, kind, constraints: built.constraints },
        stored: false,
        status: result.status,
        plan: result.chosen ? { releaseAt: at(result.chosen.release_at), reviewHours: result.chosen.review_hours, checks: result.chosen.checks } : null,
        currentPlan: current ? { releaseAt: at(current.release_at), reviewHours: current.review_hours, checks: current.checks } : null,
        shiftHours: result.chosen && current ? (result.chosen.release_at - current.release_at) / 60 : null,
        conflicts: result.conflicts ?? [],
        relaxations: result.relaxations ?? [],
        stillWaitingFor: missing,
        explanation: result.explanation ?? result.error ?? '',
      };
    });
  }

  /**
   * Halfway to a deadline, mention the people whose answer is still missing. One reminder per request:
   * the audit chain is the memory, so a sweeper restart or a second sweeper run cannot repeat it.
   */
  async _remind(p, now) {
    const open = (await this._repo.listRequests({ proposalId: p.id, status: 'OPEN' })).filter((r) => ['submit_constraints', 'sign_off', 'clarify', 'scope_ack'].includes(r.kind));
    const due = open.filter((r) => r.dueAt != null && now > r.createdAt + (r.dueAt - r.createdAt) / 2 && now <= r.dueAt);
    if (!due.length) return;
    const done = new Set((await this._repo.listAudit(p.id)).filter((e) => e.tool === 'reminder').map((e) => e.result));
    const routes = due.some((r) => r.kind === 'sign_off' && !done.has(r.id)) ? await this._routes({ depts: p.requiredDepts }) : new Map();
    for (const r of due) {
      if (done.has(r.id)) continue;
      await this._audit(p.id, SYSTEM, 'reminder', r.id, p.version);
      const mins = Math.max(1, Math.round((r.dueAt - now) / MINUTE));
      const route = r.kind === 'sign_off' ? routes.get(r.toDept) : null;
      if (route) {
        // The approvers and their stand-ins; the department too while nothing has been drafted for them yet.
        const drafted = (await this._status(p)).depts[r.toDept] === 'DRAFT';
        const people = [...new Set([...routePeople(route), ...(drafted ? [] : await this._people([r.toDept]))])];
        await this._notify(p, people, `Reminder: ${this._deptNames([r.toDept])} approval of "${p.title}" is still waiting for its approver, before ${humanUtc(r.dueAt)} (about ${mins === 1 ? '1 minute' : `${mins} minutes`} from now). Approve in the Concordia panel on ${p.issueKey}.`);
        continue;
      }
      // What is really missing (a drafted approval needs the person in the panel) and when, as a time (Accurate State Clarification: distinguishes
      // human confirmation from automated sign-off).
      const drafted = r.kind === 'sign_off' && this._reg.humanConfirm(r.toDept) && (await this._status(p)).depts[r.toDept] === 'DRAFT';
      const ASKS = { sign_off: 'approve it or send it back', submit_constraints: 'send your requirements', clarify: 'answer a question', scope_ack: 'answer a team change' };
      const what = drafted ? 'confirm the drafted approval in the Concordia panel' : ASKS[r.kind] ?? r.kind.replaceAll('_', ' ');
      await this._notify(p, await this._people([r.toDept]), `Reminder: ${this._deptNames([r.toDept])}, please ${what} for "${p.title}" before ${humanUtc(r.dueAt)}.`);
    }
  }

  /** Called by the scheduled trigger: escalate everything past its deadline. */
  async sweepTimeouts() {
    const now = this._clock();
    // Nothing was open at the last sweep and nothing changed since: no SQL at all (the common case on a quiet site).
    const change = this._hot ? await this._hot.get(HOT_KEYS.change) : null;
    if (change != null && (await this._hot.get(HOT_KEYS.idle)) === change) return { escalated: 0, scopeExpired: 0, healed: 0, failed: 0, skipped: true };
    await this._repo.prunePresence?.(now - 86_400_000).catch((e) => console.error(`ERROR presence cleanup failed: ${e?.message ?? e}`));
    await this._rerouteTurns(); // the PM's leave may have started or ended today
    let escalated = 0;
    let healed = 0;
    let failed = 0;
    for (const p of await this._repo.listProposalsByState([States.COLLECTING, States.PENDING_SIGNOFF])) {
      try {
        const r = await this._sweepOne(p, now);
        if (r === 'escalated') escalated += 1; else if (r === 'healed') healed += 1;
      } catch (e) {
        if (e?.code === Codes.VERSION_CONFLICT) continue; // someone acted concurrently: fine
        failed += 1;
        console.error(`ERROR sweep failed for ${p.id}: ${e?.message ?? e}`);
      }
    }
    // Scope changes that nobody answered in time (or lost their revision): go back to collecting.
    let scopeExpired = 0;
    for (const p of await this._repo.listProposalsByState([States.SCOPE_PENDING])) {
      // One request that cannot be handled is logged and counted; the others are still handled (red team R4 E09).
      try {
        const revs = await this._repo.listScopeRevisions(p.id);
        // A change marked applied that the proposal never took (the store failed half way through applying it): it waits
        // for its answers again instead of being dropped (r5 fault team scope_ack outage).
        const untaken = revs.find((r) => r.status === 'ACTIVE' && r.rev > (p.scopeRev ?? 0));
        if (untaken && !revs.some((r) => r.status === 'PROPOSED')) {
          await this._repo.setScopeRevisionStatus(untaken.id, 'ACTIVE', 'PROPOSED', { resolvedAt: null });
          untaken.status = 'PROPOSED';
        }
        const rev = revs.find((r) => r.status === 'PROPOSED');
        if (rev && now <= (rev.dueAt ?? Infinity)) continue;
        if (rev) await this._closeScope(p, rev, 'EXPIRED', 'nobody answered in time');
        else {
          assertTransition(p.state, States.COLLECTING);
          await this._repo.updateProposal(p.id, p.version, { state: States.COLLECTING, collectDueAt: now + (await this._windows()).collectMinutes * MINUTE });
          await this._audit(p.id, SYSTEM, 'scope_recovered', 'SCOPE_PENDING without a waiting revision; reopened', p.version + 1);
        }
        scopeExpired += 1;
      } catch (e) {
        if (e?.code === Codes.VERSION_CONFLICT) continue;
        failed += 1;
        console.error(`ERROR sweep failed for scope change on ${p.id}: ${e?.message ?? e}`);
      }
    }
    // Requests still open on a request that has ended (closing them failed when it ended): closed now, so nobody is asked
    // to act on a decision that is over (r5 fault team: COMMITTED or REJECTED with a sign-off request still open).
    try {
      const left = await this._repo.listRequests({ status: 'OPEN' });
      for (const pid of new Set(left.map((r) => r.proposalId))) {
        const ended = await this._repo.getProposal(pid);
        if (ended && !OPEN_STATES.includes(ended.state)) { await this._syncRequests(pid); healed += 1; }
      }
    } catch (e) {
      failed += 1;
      console.error(`ERROR sweep could not close the requests of ended proposals: ${e?.message ?? e}`);
    }
    // Remember a quiet site, so the next sweep can skip SQL until something changes.
    if (change != null && !failed && !(await this._repo.listProposalsByState([...ACTIVE_STATES])).length && (await this._hot.get(HOT_KEYS.change)) === change) await this._hot.set(HOT_KEYS.idle, change);
    return { escalated, scopeExpired, healed, failed };
  }

  async _sweepOne(p, now) {
    // Heal a lost wake-up first: everything is in but nobody ran the next step.
    if (p.state === States.COLLECTING) {
      // A re-opened proposal waits for its window: the departments are changing conditions (Reopen Quorum Window Guard).
      if (p.outcome?.reopened && now <= p.collectDueAt) return null;
      if ((p.scopeRev ?? 0) > 0) await this._healScope(p);
      const have = new Set((await this._repo.listConstraints(p.id)).map((x) => x.dept));
      // The sweeper is not a request, so nothing re-syncs "who is waiting" after it: do it here, or a plan it moved into
      // sign-off has nobody asked to sign (red-team matrix 2026-12-04: a re-opened release past its window).
      if (p.requiredDepts.every((d) => have.has(d))) { await this._arbitrateWhenComplete(p.id); await this._syncAfterSweep(p.id); return 'healed'; }
    } else {
      // No plan on file, or the plan on file is one a department already rejected (the new round's record was not saved):
      // rebuild it from the stored conditions (2026-11-09: a stale, rejected plan used to stay forever).
      const latest = await this._repo.getLatestArbitration(p.id);
      const stale = latest && (await this._repo.listSignoffs(latest.id)).some((x) => x.status === 'final' && x.decision === 'reject');
      if (!latest || stale || p.outcome?.replanPending) return (await this._recoverArbitration(p)) === 'escalated' ? 'escalated' : 'healed';
      if (await this._commitIfReady(p.id)) { await this._syncAfterSweep(p.id); return 'healed'; }
    }
    const due = p.state === States.COLLECTING ? p.collectDueAt : p.signoffDueAt;
    if (due != null && now <= due) await this._remind(p, now);
    if (due == null || now <= due) return null;
    // Only a person's confirmation of a drafted approval is missing: wait one more sign-off window and tell them, once.
    if (p.state === States.PENDING_SIGNOFF && (await this._waitForConfirmation(p, now))) return null;
    await this._escalate(p, SYSTEM, `${p.state === States.COLLECTING ? 'constraint collection' : 'sign-off'} timed out`, { terminalStatus: 'EXPIRED' });
    await this._syncRequests(p.id, { terminalStatus: 'EXPIRED' });
    return 'escalated';
  }

  /** True when an open proposal's collection or sign-off deadline has passed (a field of the row: no query). */
  _overdue(p, now = this._clock()) {
    const due = p.state === States.COLLECTING ? p.collectDueAt : p.state === States.PENDING_SIGNOFF ? p.signoffDueAt : null;
    return due != null && now > due;
  }

  /**
   * On-demand timeout check for a proposal a request just loaded. Costs nothing unless the deadline has passed.
   * A proposal already being checked (by this call or a nested re-plan) is not checked again; a failure is logged and
   * the request goes on with what it loaded.
   */
  async _settleOverdue(p) {
    if (!this._overdue(p)) return p;
    if (SETTLING_PATH.getStore()?.has(p.id)) return p; // re-entered from inside its own check (a nested re-plan): go on with what was loaded
    // Another request in this instance is already settling it: wait for that instead of returning the stale row.
    if (!this._settling.has(p.id)) {
      const path = new Set([...(SETTLING_PATH.getStore() ?? []), p.id]);
      // Settled as nobody: the request that loaded it may not be one of its people, so nothing is read as that person
      // (2026-11-09 red team: a stranger's private goal reached another team's plan and Jira comment).
      const run = SETTLING_PATH.run(path, () => CALLER.run(null, async () => {
        try {
          await this._sweepOne(p, this._clock());
        } catch (e) {
          if (e?.code !== Codes.VERSION_CONFLICT) console.error(`ERROR on-demand timeout check failed for ${p.id}: ${e?.message ?? e}`);
        } finally {
          this._settling.delete(p.id);
        }
      }));
      this._settling.set(p.id, run);
    }
    await this._settling.get(p.id);
    forgetCallCache(); // the check may have run in another call, whose writes this call's read cache does not know
    return (await this._repo.getProposal(p.id)) ?? p;
  }

  /** Run the arbitration once everything is in. If another request got there first, report its result instead. */
  async _arbitrateWhenComplete(proposalId) {
    const fresh = await this._load(proposalId);
    if (fresh.state !== States.COLLECTING) return { accepted: true, proposalId, version: fresh.version, pendingDepts: [], state: fresh.state };
    try {
      const arb = await this._arbitrate(fresh);
      const after = await this._applyPreApprovals(proposalId);
      return { accepted: true, proposalId, version: after?.version ?? arb.version, pendingDepts: [], arbitration: summarize(arb.result), ...(after?.acked?.length ? { autoApproved: after.acked, state: after.state } : {}) };
    } catch (e) {
      if (e?.code !== Codes.VERSION_CONFLICT) throw e;
      const now = await this._load(proposalId); // the other submitter arbitrated first
      const latest = await this._repo.getLatestArbitration(proposalId);
      return { accepted: true, proposalId, version: now.version, pendingDepts: [], ...(latest ? { arbitration: summarize(latest.result) } : {}) };
    }
  }

  /**
   * The state change and the arbitration record are two separate writes (Forge SQL has no multi-statement
   * transactions). The state change goes first because it is the one that decides a single winner under
   * concurrency; this write retries, and if it still fails the sweeper recovers the record (see _recoverArbitration),
   * so a proposal can no longer stay in PENDING_SIGNOFF with nothing to sign off on.
   */
  async _saveArbitration(rec) {
    let last;
    for (let i = 0; i < 3; i++) {
      try {
        await this._repo.saveArbitration(rec);
        return true;
      } catch (e) {
        last = e;
      }
    }
    console.error(`ERROR arbitration record not saved for ${rec.proposalId}; the sweeper will recover it: ${last?.message ?? last}`);
    return false;
  }

  /** A proposal in PENDING_SIGNOFF with no (or only a rejected) arbitration on file: rebuild it from the stored constraints, or escalate. */
  async _recoverArbitration(p) {
    const held = await this._completeSendBack(p);
    const subs = await this._repo.listConstraints(p.id);
    const input = await this._planInput(p, subs, await this._contextConstraints(p), await this._busyWindows(p));
    const result = await this._arbiter.arbitrate(input);
    if (result.status !== 'resolved') {
      await this._escalate(p, SYSTEM, 'the saved plan was lost and could not be rebuilt');
      return 'escalated';
    }
    await this._repo.saveArbitration({ id: this._newId('arb'), proposalId: p.id, version: p.version, input, result, createdAt: this._clock() });
    await this._audit(p.id, SYSTEM, 'arbitration_recovered', `plan record rebuilt from stored constraints${held ? `; the send-back by ${held} on file was carried through` : ''}`, p.version);
    if (p.outcome?.replanPending) {
      const { replanPending, ...rest } = p.outcome;
      await this._repo.updateProposal(p.id, p.version, { outcome: Object.keys(rest).length ? rest : null });
    }
    await this._syncLogged(p.id, 'plan recovery');
    return 'recovered';
  }

  async _arbitrate(p) {
    const subs = await this._repo.listConstraints(p.id);
    const yielded = [];
    const ctx = await this._contextConstraints(p);
    const input = await this._planInput(p, subs, ctx, await this._busyWindows(p, { subs, yielded, deadline: this._deadlineFrom(ctx, subs) }));
    const result = await this._arbiter.arbitrate(input);
    if (result.status === 'invalid') throw new ConcordiaError(Codes.ARBITER, result.error);

    if (result.status === 'conflict') {
      // Not enough shared capacity before the deadline is a priority call between releases: a person decides, and the
      // proposal stays on the board and in Upcoming releases instead of disappearing (Capacity Bottleneck Escalation).
      if ((result.conflicts || []).some((c) => c.busy_with)) {
        const done = await this._escalate(p, SYSTEM, `${partyWords(this._reg, 'not enough department capacity before the deadline')} (${result.explanation.replace(/^No plan fits: /, '')}) — a person must decide which release goes first`);
        await this._saveArbitration({ id: this._newId('arb'), proposalId: p.id, version: done.version, input, result, createdAt: this._clock() });
        return { version: done.version, result };
      }
      // The departments' hard conditions cannot all be met. Not a dead end (Non-Terminal Negotiation Loop: allows re-opening
      // for relaxation instead of unrecoverable rejection): a person can re-open it so a department changes its
      // condition, or reject it.
      const done = await this._escalate(p, SYSTEM, `${partyWords(this._reg, "no plan meets every department's hard conditions:")} ${result.explanation} ${partyWords(this._reg, 'Re-open it so a department can change its condition, or reject it.')}`);
      await this._saveArbitration({ id: this._newId('arb'), proposalId: p.id, version: done.version, input, result, createdAt: this._clock() });
      return { version: done.version, result };
    }

    assertTransition(p.state, States.ARBITRATED);
    assertTransition(States.ARBITRATED, States.PENDING_SIGNOFF);
    // The state change carries the "re-plan pending" mark and only a saved plan record clears it (_saveReplan): if the record
    // cannot be saved, nobody signs or commits on the plan on file from before (it may be the plan of a round that was
    // re-opened, with its approvals still listed), and the sweeper rebuilds it (Fable attack test 2026-12-15, A1).
    const kept = p.outcome?.reopened ? {} : (p.outcome ?? {});
    const done = await this._repo.updateProposal(p.id, p.version, {
      state: States.PENDING_SIGNOFF,
      signoffDueAt: this._signoffDue(result.chosen, (await this._windows()).signoffMinutes, await this._isChain(p.id)),
      outcome: { ...kept, replanPending: true },
    });
    await this._saveReplan(p, done, input, result);
    await this._audit(p.id, SYSTEM, 'transition', `${p.state}→${States.ARBITRATED}→${States.PENDING_SIGNOFF}`, done.version);
    await this._sideEffect(p.id, () => this._jira.comment(p.issueKey, `Concordia proposed a plan. ${result.explanation}`));
    // A sign-off chain tells one role at a time, when its turn comes (_dispatchTurn).
    if (!(await this._isChain(p.id))) await this._notify(p, await this._people(p.requiredDepts), `Action needed: review the proposed plan for "${p.title}" and sign off for your ${partyWords(this._reg, 'department')} before ${humanUtc(done.signoffDueAt ?? this._clock())}.`);
    if (yielded.length) await this._replanYielded({ ...p, version: done.version }, result.chosen, yielded);
    return { version: done.version, result };
  }

  /**
   * A proposal's deadline for ordering decisions that share departments: the Jira due date (what people see), else the
   * outer end of the departments' hard windows, else none. A department asking for an earlier date (e.g. Marketing
   * freezing three days before) is a condition of that plan, not a reason for it to jump the queue (Fair Scheduling & Queue Preservation).
   */
  _deadlineFrom(ctxConstraints, subs) {
    const jira = (ctxConstraints || []).find((k) => k.type === 'release_by' && Number.isFinite(k.latest_minute));
    if (jira) return jira.latest_minute;
    const l = subs.flatMap((s) => s.constraints).filter((k) => k.kind === 'hard' && k.type === 'release_window' && Number.isFinite(k.latest)).map((k) => k.latest);
    return l.length ? Math.max(...l) : Infinity;
  }

  /**
   * For lists: the recorded deadline, or the Jira due date when nothing has been planned yet (one Jira read). `stored`
   * ({ arbitration, constraints }) is what a batched read already holds, so a list reads nothing per row.
   */
  async _listDeadline(p, stored = null) {
    const d = stored ? this._deadlineFrom(stored.arbitration?.input?.context_constraints, stored.constraints) : await this._storedDeadline(p);
    if (Number.isFinite(d)) return d;
    // A short cache: the Upcoming tab refreshes while it is open, and a due date rarely changes within a minute.
    this._dueCache ??= new Map();
    const hit = this._dueCache.get(p.issueKey);
    if (hit && this._clock() - hit.at < 60_000) return hit.d;
    const fresh = this._deadlineFrom(await this._contextConstraints(p, stored ? { arbitration: stored.arbitration } : {}), []);
    this._dueCache.set(p.issueKey, { d: fresh, at: this._clock() });
    return fresh;
  }

  /** The deadline as recorded in the proposal's latest arbitration (no Jira call), for other proposals and re-plans. */
  async _storedDeadline(p, subs = null, arb = undefined) {
    const a = arb !== undefined ? arb : await this._repo.getLatestArbitration(p.id);
    const list = subs ?? a?.input?.submissions ?? (await this._repo.listConstraints(p.id));
    return this._deadlineFrom(a?.input?.context_constraints, list);
  }

  /**
   * Earliest deadline first: a plan still waiting for sign-off whose deadline is later than the one just planned gives
   * way when the two now need the same department at the same time. It is planned again around the new plan (its
   * earlier approvals no longer count, and the people are told why), in deadline order; if it no longer fits, a person
   * decides. Committed plans never move.
   */
  async _replanYielded(winner, chosen, yielded, depth = 0, budget = { left: REPLAN_BUDGET }) {
    // Other proposals are re-planned as nobody: the person whose call displaced them is not one of their people.
    if (CALLER.getStore() != null) return CALLER.run(null, () => this._replanYielded(winner, chosen, yielded, depth, budget));
    if (depth > 20) { console.error(`ERROR re-planning stopped after 20 levels at ${winner.issueKey}`); return; }
    const cap = this._cfg.departmentCapacity || {};
    const winnerSubs = (await this._repo.getLatestArbitration(winner.id))?.input?.submissions ?? (await this._repo.listConstraints(winner.id));
    let winnerPrep = chosen.prep_hours ?? 0;
    if (!winnerPrep) {
      for (const s of winnerSubs || []) {
        if (s.dept === this._policy.taskRoles.prep) {
          for (const c of s.constraints || []) {
            if (c.type === 'prep_after_release') winnerPrep = Math.max(winnerPrep, c.prep_hours ?? c.prepHours ?? 0);
          }
        }
      }
    }
    const clash = (y) => {
      const shared = y.o.requiredDepts.filter((d) => cap[d] && winner.requiredDepts.includes(d));
      if (!shared.length) return false;
      return shared.some((d) => {
        const wFrom = chosen.release_at - chosen.lead_hours * 60;
        const wTo = chosen.release_at + (d === this._policy.taskRoles.prep ? winnerPrep * 60 : 0);
        const yFrom = y.release - y.lead * 60;
        const yTo = y.release + (d === this._policy.taskRoles.prep ? (y.prep || 0) * 60 : 0);
        return wFrom < yTo && wTo > yFrom;
      });
    };
    for (const y of yielded.filter(clash).sort((a, b) => a.deadline - b.deadline || a.o.createdAt - b.o.createdAt)) {
      // The other release is not named in this issue's comment: its readers may not be allowed to see it (Data Minimization & Cross-Project Isolation).
      const why = `a release with an earlier deadline now needs ${this._deptNames(winner.requiredDepts.filter((d) => cap[d] && y.o.requiredDepts.includes(d)))} at that time`;
      // A bounded amount of work per call (Execution Budgeting & Throttling: prevents timeout cascades across cascading re-plans).
      // The rest give their slot back at once and are planned again by the next request that loads them, or the
      // sweeper: a plan that should have moved never keeps a slot it no longer has.
      if (budget.left <= 0) { await this._deferReplan(y.o.id, why); continue; }
      budget.left -= 1;
      // Re-read and retry on a version conflict instead of giving up (Optimistic Concurrency Control & Slot Arbitration Retry: prevents double-booking).
      // committed the same Legal slot).
      let moved = null;
      for (let attempt = 0; attempt < 3 && !moved; attempt++) {
        const o = await this._repo.getProposal(y.o.id);
        if (o?.state !== States.PENDING_SIGNOFF) { moved = 'gone'; break; }
        try {
          const subs = await this._repo.listConstraints(o.id);
          const next = [];
          const octx = await this._contextConstraints(o);
          const windows = await this._windows();
          this._winCache = { at: this._clock(), w: windows };
          const minSignoffWindow = this._replanWindow(windows);
          const input = await this._planInput(o, subs, octx, await this._busyWindows(o, { subs, yielded: next, deadline: this._deadlineFrom(octx, subs) }), { isReplan: true, minSignoffMinutes: minSignoffWindow });
          const result = await this._arbiter.arbitrate(input);
          if (result.status !== 'resolved') {
            await this._escalate(o, SYSTEM, `the plan had to give way (${why}) and no other time fits`);
            moved = 'escalated';
            break;
          }
          const done = await this._repo.updateProposal(o.id, o.version, { signoffDueAt: this._signoffDue(result.chosen, minSignoffWindow, await this._isChain(o.id)), outcome: { ...(o.outcome ?? {}), replanPending: true } });
          await this._saveReplan(o, done, input, result);
          await this._audit(o.id, SYSTEM, 'replanned', `gave way: ${why}; now ${result.chosen.id}`, done.version);
          await this._syncLogged(o.id, 'giving way');
          await this._sideEffect(o.id, () => this._jira.comment(o.issueKey, `Concordia re-planned "${o.title}" because ${why}. New plan ${result.chosen.id}. ${result.explanation}`));
          if (!(await this._isChain(o.id))) await this._notify(o, await this._people(o.requiredDepts), `The plan for "${o.title}" moved because ${why}. Please review and sign off again before ${humanUtc(done.signoffDueAt)}.`);
          moved = 'replanned';
          // Its new time may now collide with plans that have even later deadlines: they give way in turn.
          if (next.length) await this._replanYielded({ ...o, version: done.version }, result.chosen, next, depth + 1, budget);
        } catch (e) {
          if (e?.code !== Codes.VERSION_CONFLICT) throw e;
        }
      }
      if (!moved) await this._deferReplan(y.o.id, why);
    }
  }

  /** Give a pending plan's slot back now and plan it again later: back to collecting, due at once (no plan, no hold). */
  async _deferReplan(id, why) {
    for (let attempt = 0; attempt < 3; attempt++) {
      const o = await this._repo.getProposal(id);
      if (o?.state !== States.PENDING_SIGNOFF) return;
      try {
        assertTransition(o.state, States.COLLECTING);
        const done = await this._repo.updateProposal(o.id, o.version, { state: States.COLLECTING, collectDueAt: this._clock(), outcome: null });
        await this._audit(o.id, SYSTEM, 'replan_deferred', `gave way: ${why}; planned again on the next request`, done.version);
        await this._syncLogged(o.id, 'deferred re-plan');
        await this._notify(o, await this._people(o.requiredDepts), `The plan for "${o.title}" gave way (${why}). Concordia plans it again shortly; earlier approvals no longer count.`);
        return;
      } catch (e) {
        if (e?.code !== Codes.VERSION_CONFLICT) throw e;
      }
    }
    console.error(`ERROR could not defer the re-plan of ${id}: it kept changing`);
  }

  /** Minutes a recalculated plan leaves for approving it again. */
  _replanWindow(windows) {
    return Math.max(windows.signoffMinutes ?? 0, windows.minReplanSignoffMinutes ?? this._cfg.minReplanSignoffMinutes ?? 30);
  }

  /** Plan an unsigned proposal again where it stands (same state), tell everyone why; earlier approvals stop counting. */
  async _replanInPlace(o, why) {
    // Every approval on the old plan is void now, whatever the reason for the new plan: seats that read "done" go back to "seated".
    await this._resetSeatsOnSendBack(o);
    const subs = await this._repo.listConstraints(o.id);
    const ctx = await this._contextConstraints(o);
    const yielded = [];
    const windows = await this._windows();
    this._winCache = { at: this._clock(), w: windows };
    const minSignoffWindow = this._replanWindow(windows);
    const input = await this._planInput(o, subs, ctx, await this._busyWindows(o, { subs, yielded, deadline: this._deadlineFrom(ctx, subs) }), { isReplan: true, minSignoffMinutes: minSignoffWindow });
    const result = await this._arbiter.arbitrate(input);
    if (result.status !== 'resolved') return this._escalate(o, SYSTEM, `${why}, and no other time fits (${result.explanation})`);
    const done = await this._repo.updateProposal(o.id, o.version, { signoffDueAt: this._signoffDue(result.chosen, minSignoffWindow, await this._isChain(o.id)), outcome: { ...(o.outcome ?? {}), replanPending: true } });
    await this._saveReplan(o, done, input, result);
    await this._audit(o.id, SYSTEM, 'replanned', `${why}; now ${result.chosen.id}`, done.version);
    await this._syncLogged(o.id, 're-plan');
    await this._sideEffect(o.id, () => this._jira.comment(o.issueKey, `Concordia re-planned "${o.title}": ${why}. ${result.explanation}`));
    if (!(await this._isChain(o.id))) await this._notify(o, await this._people(o.requiredDepts), `The plan for "${o.title}" changed (${why}). Please review and sign off again before ${humanUtc(done.signoffDueAt)}.`);
    // Plans with later deadlines that this one now overlaps give way in turn (fuzz: otherwise both kept the slot).
    if (yielded.length) await this._replanYielded({ ...o, version: done.version }, result.chosen, yielded);
    return done;
  }

  /**
   * The arbitration input with the current sign-off window: a plan's work (review and checks) may only start once the
   * departments had their sign-off window, otherwise an "as soon as possible" plan left minutes to approve it and timed
   * out (11-04: the sign-off deadline is capped at the plan's start). The window is read once a minute at most.
   */
  async _planInput(p, subs, ctxConstraints = [], busy = [], { isReplan = false, minSignoffMinutes = null } = {}) {
    if (!this._winCache || this._clock() - this._winCache.at > 60_000) this._winCache = { at: this._clock(), w: await this._windows() };
    const baseSignoff = this._winCache.w.signoffMinutes ?? this._cfg.signoffMinutes ?? 15;
    let signoffMinutes = baseSignoff;
    if (minSignoffMinutes != null) {
      signoffMinutes = Math.max(signoffMinutes, minSignoffMinutes);
    } else if (isReplan) {
      signoffMinutes = Math.max(signoffMinutes, this._winCache.w.minReplanSignoffMinutes ?? this._cfg.minReplanSignoffMinutes ?? 30);
    }
    let input = this._arbitrationInput(p, subs, ctxConstraints, busy, signoffMinutes);
    // A sign-off chain gets several windows when a plan still fits that way; a date asked for that leaves less keeps one.
    if (this._cfg.chainWindows > 1 && (await this._isChain(p.id))) {
      const wide = this._arbitrationInput(p, subs, ctxConstraints, busy, signoffMinutes * this._cfg.chainWindows);
      if ((await this._arbiter.arbitrate(wide))?.status === 'resolved') input = wide;
    }
    // Departments added to the registry: the arbiter writes their names, not their keys (the built-in ones it knows).
    const custom = this._reg.keys.filter((d) => this._reg.get(d).name !== defaultDeptName(d));
    return custom.length ? { ...input, dept_names: Object.fromEntries(custom.map((d) => [d, this._reg.get(d).name])) } : input;
  }

  _arbitrationInput(p, subs, ctxConstraints = [], busy = [], signoffMinutes = 0) {
    const nowMin = Math.ceil(this._clock() / MINUTE);
    const step = this._cfg.slotStepHours * 60;
    const first = Math.ceil((nowMin + 1) / 60) * 60; // next full hour
    // Search as far as the latest hard date a department gave (a deadline weeks away is real), within the configured cap.
    const latestHard = Math.max(0, ...subs.flatMap((s) => s.constraints).filter((k) => k.kind === 'hard' && k.type === 'release_window' && Number.isFinite(k.latest)).map((k) => k.latest));
    // Only when departments share capacity (W1): a single decision keeps the default horizon and so its documented plans.
    // A department planning toward the deadline (release_target) needs the search to reach that deadline too.
    const towardDeadline = subs.some((s) => s.constraints.some((k) => k.type === 'release_target'));
    const jiraDeadline = Math.max(0, ...ctxConstraints.filter((k) => k.type === 'release_by').map((k) => k.latest_minute));
    const maxBusy = busy.length ? Math.max(...busy.map((b) => b.to)) : 0;
    const reach = Math.max(latestHard, towardDeadline ? jiraDeadline : 0, maxBusy);
    let horizonHours = Object.keys(this._cfg.departmentCapacity || {}).length || towardDeadline ? Math.min(this._cfg.maxHorizonHours, Math.max(this._cfg.slotHorizonHours, Math.ceil((reach - nowMin) / 60))) : this._cfg.slotHorizonHours;
    // A "not before" date beyond the search would leave no slot at all, whatever else holds: the search then starts there
    // too (2026-12-01 review, P1-6: a date next week could not be planned). Plans that fitted before are unchanged.
    const notBefore = Math.max(0, ...subs.flatMap((s) => s.constraints).filter((k) => k.kind === 'hard' && k.type === 'release_window' && Number.isFinite(k.earliest)).map((k) => k.earliest));
    if (notBefore > nowMin + horizonHours * 60) horizonHours = Math.min(this._cfg.maxHorizonHours, Math.ceil((notBefore - nowMin) / 60) + this._cfg.slotHorizonHours);
    const count = Math.floor(horizonHours / this._cfg.slotStepHours);
    return {
      proposal_id: p.id,
      version: p.version,
      now: nowMin,
      ...(signoffMinutes > 0 ? { signoff_minutes: signoffMinutes, min_signoff_minutes: signoffMinutes } : {}),
      slots: Array.from({ length: count }, (_, i) => first + i * step),
      // The review lengths departments actually asked for are candidates too: 8 h stays 8 h (Requested Review Duration Retention).
      review_options_hours: [...new Set([...this._cfg.reviewOptionsHours, ...subs.flatMap((s) => s.constraints).filter((k) => k.type === 'review_duration').flatMap((k) => [k.min_hours, k.preferred_hours]).filter((h) => Number.isInteger(h) && h > 0 && h <= 24 * 14)])].sort((a, b) => a - b),
      checks: this._cfg.checks,
      submissions: subs.map((s) => ({ dept: s.dept, constraints: s.constraints })),
      org_weights: this._reg.weights(),
      ...(ctxConstraints.length ? { context_constraints: ctxConstraints } : {}),
      ...(busy.length ? { busy, capacity: this._cfg.departmentCapacity } : {}),
    };
  }

  /**
   * W1: the time other decisions already hold. Every proposal with a plan (waiting for sign-off, or committed and not yet
   * released) holds each of its departments for the plan's lead time (review + checks) before its release. Stored in the
   * arbitration input, so a replay gives the same plan. Nothing is read when no capacity is configured.
   */
  async _busyWindows(p, { subs = null, yielded = null, deadline } = {}) {
    const cap = this._cfg.departmentCapacity || {};
    if (!Object.keys(cap).length) return [];
    const nowMin = Math.floor(this._clock() / MINUTE);
    const mine = deadline ?? (await this._storedDeadline(p, subs));
    const others = (await this._repo.listProposalsByState([States.PENDING_SIGNOFF, States.COMMITTED])).filter((o) => o.id !== p.id && o.requiredDepts.some((d) => cap[d]));
    const plans = await Promise.all(others.map(async (o) => {
      const arb = await this._repo.getLatestArbitration(o.id);
      const plan = o.state === States.COMMITTED ? o.outcome?.plan : arb?.result?.chosen;
      if (!plan?.release_at) return null;
      const deadline = o.state === States.COMMITTED ? -Infinity : await this._storedDeadline(o, null, arb);
      // A plan holds its departments for review + checks (fuzz 2026-11-04: counting only the review let another release
      // into a committed plan's 24 h pen test). Older committed plans without lead_hours get it recomputed.
      const lead = plan.lead_hours ?? (plan.review_hours ?? 0) + (plan.checks ?? []).reduce((h, k) => h + (this._cfg.checks.find((c) => c.key === k)?.duration_hours ?? 0), 0);
      let prep = plan.prep_hours ?? plan.prepHours ?? 0;
      if (!prep) {
        const oSubs = arb?.input?.submissions ?? (await this._repo.listConstraints(o.id));
        for (const s of oSubs || []) {
          if (s.dept === this._policy.taskRoles.prep) {
            for (const c of s.constraints || []) {
              if (c.type === 'prep_after_release') {
                prep = Math.max(prep, c.prep_hours ?? c.prepHours ?? 0);
              }
            }
          }
        }
      }
      return { o, release: plan.release_at, lead, prep, deadline };
    }));
    const out = [];
    for (const x of plans.filter(Boolean)) {
      const hasPrep = x.o.requiredDepts.includes(this._policy.taskRoles.prep) && cap[this._policy.taskRoles.prep] && x.prep > 0;
      if (x.release < nowMin && (!hasPrep || x.release + x.prep * 60 <= nowMin)) continue; // already shipped
      // Earliest deadline first: an unsigned plan with a later deadline (ties: opened later) does not hold time against this one.
      if (x.o.state !== States.COMMITTED && (x.deadline > mine || (x.deadline === mine && x.o.createdAt > p.createdAt))) {
        yielded?.push(x);
        continue;
      }
      for (const d of x.o.requiredDepts) {
        if (cap[d] && x.release >= nowMin) {
          out.push({ dept: d, from: x.release - x.lead * 60, to: x.release, issue_key: x.o.issueKey, proposal_id: x.o.id, title: x.o.title });
        }
      }
      if (hasPrep && x.release + x.prep * 60 > nowMin) {
        out.push({ dept: this._policy.taskRoles.prep, from: x.release, to: x.release + x.prep * 60, issue_key: x.o.issueKey, proposal_id: x.o.id, title: x.o.title });
      }
    }
    return out.sort((a, b) => a.from - b.from || a.issue_key.localeCompare(b.issue_key) || a.dept.localeCompare(b.dept));
  }

  /**
   * Facts Jira already holds that the arbiter should weigh: the issue's due date or fix-version release date.
   * Read once per arbitration and stored in the arbitration input, so replaying it gives the same plan.
   * A Jira outage means no extra voice, never a blocked decision.
   */
  async _contextConstraints(p, known = {}) {
    let out = [];
    let ctx = null;
    try {
      ctx = await this._context.forIssue(p.issueKey, { departments: this._reg.keys });
      const hint = ctx?.deadlineHint;
      const latest = hint?.date ? Date.parse(`${hint.date}T23:59:00Z`) : NaN;
      if (Number.isFinite(latest)) {
        // A due date that has already passed cannot be met: it is not used as a deadline (it would block preparation
        // time, make an old issue jump ahead of everything else, and fill the plan text with huge numbers). It is kept as
        // information so the plan says so (2026-11-09).
        out = latest < this._clock()
          ? [{ type: 'deadline_passed', source: 'jira_issue', from: hint.from, date: hint.date }]
          : [{ type: 'release_by', source: 'jira_issue', from: hint.from, date: hint.date, latest_minute: Math.floor(latest / MINUTE), weight: 2 }];
      }
    } catch (e) {
      console.error(`ERROR context constraints failed for ${p.issueKey}: ${e?.message ?? e}`);
    }
    return [...out, ...(await this._goalConstraints(p, ctx, out.some((k) => k.type === 'release_by'), known))];
  }

  /**
   * Teamwork Graph: the goal this work supports. Without a Jira due date that can still be met, the goal's target date is
   * the deadline the plan aims at; a goal its owner reported at risk or off track is said in the plan. Read as the person
   * whose call is running; a re-plan nobody triggered reuses what the last plan recorded (2026-11-09).
   */
  async _goalConstraints(p, ctx, hasJiraDeadline, known = {}) {
    const caller = CALLER.getStore();
    let goals = null;
    if (caller?.site && ctx?.issueId && (await this._mayReadGoalsFor(p, caller))) {
      const r = await this._twg.goalsFor({ site: caller.site, issueId: ctx.issueId, parentId: ctx.parentId }).catch(() => null);
      if (r?.source === 'teamwork-graph') goals = r.goals;
    }
    if (!goals) {
      const last = known.arbitration !== undefined ? known.arbitration : await this._repo.getLatestArbitration(p.id).catch(() => null);
      const prev = last?.input?.context_constraints ?? [];
      // A goal date that has passed is no deadline any more (like a passed Jira due date): it is dropped (2026-11-09 red team).
      const nowMin = this._clock();
      return prev.filter((k) => k.source === 'goal' && (k.type !== 'release_by' || (!hasJiraDeadline && Number.isFinite(k.latest_minute) && k.latest_minute * MINUTE > nowMin)));
    }
    const out = [];
    const now = this._clock();
    const due = goals
      .map((g) => ({ g, at: g.dueDate ? Date.parse(`${g.dueDate}T23:59:00Z`) : NaN }))
      .filter((x) => Number.isFinite(x.at) && x.at > now)
      .sort((a, b) => a.at - b.at)[0];
    if (due && !hasJiraDeadline) out.push({ type: 'release_by', source: 'goal', goal: due.g.name.slice(0, 120), date: due.g.dueDate, latest_minute: Math.floor(due.at / MINUTE), weight: 1 });
    const risky = goals.find((g) => g.state === 'AT_RISK' || g.state === 'OFF_TRACK');
    if (risky) out.push({ type: 'goal_status', source: 'goal', goal: risky.name.slice(0, 120), state: risky.state });
    return out;
  }

  /**
   * The first target date each step missed: it was still ahead when it was saved, and passed before the step was approved. An
   * approval given in time and voided later (a send-back, a new version, a re-open) met its date, so that step may be dated
   * again; it counts only for the date that was set when it was given (review 2026-12-15, R12). `setAt` keeps when each date
   * was set; rows from before it use the row's own time. A read that fails refuses the save, so a missed date is never lost quietly.
   */
  async _missedDates(p, row, now) {
    const out = { ...(row?.missed ?? {}) };
    if (!row?.milestones) return out;
    const arb = await this._repo.getLatestArbitration(p.id);
    const standing = (arb ? await this._repo.listSignoffs(arb.id) : []).filter((x) => x.status === 'final' && x.decision === 'ack').map((x) => [x.dept, Number(x.createdAt)]);
    // Every approval ever given, standing or not, is on the record with its time.
    const given = (await this._repo.listAudit(p.id)).filter((e) => e.tool === 'sign_off' && !/ \(draft\)$/.test(String(e.result ?? '')))
      .map((e) => [String(e.result ?? '').match(/^ok · ([a-z0-9_]+) ack(?::|$)/)?.[1], Number(e.at)]).filter(([d]) => d);
    for (const [dept, date] of Object.entries(row.milestones)) {
      const due = Date.parse(date);
      const setAt = Number(row.setAt?.[dept] ?? row.updatedAt);
      if (out[dept] || !(now > due) || !(due > setAt)) continue;
      if (!standing.some(([d, at]) => d === dept && at <= due) && !given.some(([d, at]) => d === dept && at >= setAt && at <= due)) out[dept] = date;
    }
    return out;
  }

  /** Set objective target dates per signing step (used to compute real Ahead / On track / Behind with zero guessing). */
  setStepMilestones(caller, raw) {
    return this._run('set_step_milestones', caller, raw, async () => {
      const accountId = this._requireCaller(caller);
      this._requirePanel(caller, 'a person sets step milestones in the Concordia panel');
      const { proposalId } = S.parseProposalRef(raw);
      const p = await this._load(proposalId);
      await this._requireIssue(accountId, p.issueKey);
      if (!OPEN_STATES.includes(p.state)) throw new ConcordiaError(Codes.STATE_INVALID, 'cannot change milestones on a closed proposal');
      await this._requireScheduler(accountId, p);
      const now = this._clock();
      const clear = flagOn(raw?.clear);
      // A date that passed while its step was unsigned stays what the step is measured against, whatever is saved after it.
      const before = await this._repo.getSetting(milestoneKey(p));
      const missed = await this._missedDates(p, before?.proposalId === p.id ? before : null, now);
      const keep = Object.keys(missed).length ? { missed } : {};
      if (clear) {
        await this._repo.setSetting(milestoneKey(p), keep.missed ? { proposalId: p.id, milestones: {}, ...keep, updatedBy: accountId, updatedAt: now } : null, accountId, now);
        this._boardCache?.clear();
        return { proposalId: p.id, cleared: true, milestones: {}, ...keep };
      }
      if (!raw?.milestones || typeof raw.milestones !== 'object' || Array.isArray(raw.milestones)) {
        throw new ConcordiaError(Codes.SCHEMA, '`milestones` must be an object mapping role keys to ISO-8601 dates');
      }
      const cleaned = {};
      for (const [dept, val] of Object.entries(raw.milestones)) {
        if (!p.requiredDepts.includes(dept)) throw new ConcordiaError(Codes.SCHEMA, `unknown role in milestones: ${dept}`);
        if (val == null || String(val).trim() === '') continue;
        const ms = Date.parse(String(val));
        if (!Number.isFinite(ms)) throw new ConcordiaError(Codes.SCHEMA, `invalid milestone date for ${dept}`);
        // A target is set ahead of time: a date already past is taken only when it is the one on file (the form sends every date).
        if (iso(ms).slice(0, 10) < iso(now).slice(0, 10) && before?.milestones?.[dept] !== iso(ms)) {
          throw new ConcordiaError(Codes.SCHEMA, `the target date for ${this._deptNames([dept])} has already passed: choose today (UTC) or later`);
        }
        cleaned[dept] = iso(ms);
      }
      if (!Object.keys(cleaned).length) throw new ConcordiaError(Codes.SCHEMA, 'provide at least one valid step target date');
      const prior = before?.proposalId === p.id ? before : null;
      const setAt = Object.fromEntries(Object.entries(cleaned).map(([d, v]) => [d, prior?.milestones?.[d] === v ? Number(prior.setAt?.[d] ?? prior.updatedAt) : now]));
      await this._repo.setSetting(milestoneKey(p), { proposalId: p.id, milestones: cleaned, setAt, ...keep, updatedBy: accountId, updatedAt: now }, accountId, now);
      this._boardCache?.clear();
      return { proposalId: p.id, milestones: cleaned, count: Object.keys(cleaned).length, ...keep, updatedAt: iso(now) };
    });
  }

  /**
   * Work out what moving a pending release earlier by at most `earlierHours` would do, without writing anything.
   * The release may not land earlier than (planned time - earlierHours), nor before another role's hard earliest time.
   * The PM's own earliest time is the thing being moved, so it is replaced (and reported); the PM's own latest time,
   * checks, review lengths and every other role's conditions stay. The Jira due date is not turned into a hard latest time
   * (only the PM's own latest time stays), so a later send-back or a slow approval can still plan a later time instead of failing.
   */
  async _planEarlier(p, raw) {
    this._requireState(p, States.PENDING_SIGNOFF);
    if (p.outcome?.replanPending) throw new ConcordiaError(Codes.STATE_INVALID, 'the plan is being recalculated: try again in a minute');
    const arb = await this._repo.getLatestArbitration(p.id);
    if (!arb?.result?.chosen) throw new ConcordiaError(Codes.STATE_INVALID, 'no current plan to move earlier');
    const earlierHours = raw?.earlierHours != null ? Number(asText(raw.earlierHours, 'earlierHours')) : 12;
    if (!Number.isInteger(earlierHours) || earlierHours < 1 || earlierHours > 168) {
      throw new ConcordiaError(Codes.SCHEMA, '`earlierHours` must be a whole number between 1 and 168');
    }
    const timingDept = this._policy.coordinators.find((d) => p.requiredDepts.includes(d) && this._reg.get(d)?.can?.includes('release_window'))
      ?? p.requiredDepts.find((d) => this._reg.get(d)?.can?.includes('release_window'));
    if (!timingDept) throw new ConcordiaError(Codes.STATE_INVALID, 'no timing role on this proposal');

    const prevReleaseMin = arb.result.chosen.release_at;
    const now = this._clock();
    const nowMin = Math.ceil(now / MINUTE);
    const onFile = await this._repo.listConstraints(p.id);
    const existing = onFile.find((x) => x.dept === timingDept)?.constraints ?? [];
    const otherEarliest = onFile
      .filter((x) => x.dept !== timingDept)
      .flatMap((x) => x.constraints ?? [])
      .filter((c) => c.kind === 'hard' && c.type === 'release_window' && Number.isFinite(c.earliest))
      .reduce((acc, c) => Math.max(acc, c.earliest), 0);
    const earliest = Math.max(nowMin, otherEarliest, prevReleaseMin - earlierHours * 60);
    if (earliest >= prevReleaseMin) {
      return { arb, p, earlierHours, timingDept, prevReleaseMin, newReleaseMin: prevReleaseMin, movedHours: 0, note: 'already at the earliest time the other roles allow', revised: null };
    }
    const ownWindows = existing.filter((c) => c.kind === 'hard' && c.type === 'release_window');
    const ownLatest = ownWindows.map((c) => c.latest).filter(Number.isFinite);
    const ctx = await this._contextConstraints(p);
    const jiraDeadline = this._deadlineFrom(ctx, []);
    // The PM's own latest time stays. Without one, the Jira due date is NOT turned into a hard latest time (a later send-back or a
    // moved due date could then fail or escalate); the one exception is PM preparation time after the release, which counts back
    // from a deadline and would otherwise stop applying.
    const keepsPrep = existing.some((c) => c.type === 'prep_after_release' && c.kind === 'hard');
    const dueAsLatest = !ownLatest.length && keepsPrep && Number.isFinite(jiraDeadline);
    const latest = ownLatest.length ? Math.min(...ownLatest) : dueAsLatest ? jiraDeadline : prevReleaseMin + 14 * 24 * 60;
    if (latest <= earliest) throw new ConcordiaError(Codes.HARD_CONFLICT, dueAsLatest ? 'the Jira due date (needed for the PM’s preparation time) leaves no room to move earlier' : 'the PM’s own latest time leaves no room to move earlier');
    const replacedEarliest = ownWindows.map((c) => c.earliest).filter(Number.isFinite).reduce((a, b) => Math.max(a, b), 0);
    // A planned release aims for the deadline minus a buffer (release_target); asking to move earlier replaces that aim with
    // "as early as allowed", otherwise the aim pulls the plan straight back to the old time.
    const dropsTarget = existing.some((c) => c.type === 'release_target');
    const kept = existing.filter((c) => c.type !== 'release_asap' && c.type !== 'release_window' && c.type !== 'release_target');
    const revised = [
      ...kept,
      { type: 'release_window', kind: 'hard', earliest, latest },
      { type: 'release_asap', kind: 'soft', horizon_hours: 6 },
    ];
    const windows = await this._windows();
    const minSignoffWindow = this._replanWindow(windows);
    const candidateSubs = [...onFile.filter((x) => x.dept !== timingDept), { dept: timingDept, constraints: revised }];
    const busy = await this._busyWindows(p, { subs: candidateSubs, deadline: this._deadlineFrom(ctx, candidateSubs) });
    const pre = await this._arbiter.arbitrate(await this._planInput(p, candidateSubs, ctx, busy, { isReplan: true, minSignoffMinutes: minSignoffWindow }));
    if (pre.status === 'invalid') throw new ConcordiaError(Codes.SCHEMA, pre.error);
    if (pre.status === 'conflict') {
      throw new ConcordiaError(Codes.HARD_CONFLICT, `hard gates hold: cannot move release up to ${earlierHours}h earlier (${pre.explanation})`, { conflicts: pre.conflicts });
    }
    const newReleaseMin = pre.chosen.release_at;
    if (newReleaseMin >= prevReleaseMin) {
      return { arb, p, earlierHours, timingDept, prevReleaseMin, newReleaseMin: prevReleaseMin, movedHours: 0, note: 'no earlier time in that range plans better with every role’s requirements', revised: null };
    }
    return {
      arb, p, earlierHours, timingDept, prevReleaseMin, newReleaseMin, revised, ownEarliestReplaced: replacedEarliest > earliest ? replacedEarliest : null, replacesTarget: dropsTarget, dueAsLatest,
      movedHours: Math.round((prevReleaseMin - newReleaseMin) / 60),
    };
  }

  /** What "move earlier" would do, shown before the person confirms. Reads only: nothing is written. */
  previewRescheduleEarlier(caller, raw) {
    return this._run('preview_reschedule_earlier', caller, raw, async () => {
      const accountId = this._requireCaller(caller);
      this._requirePanel(caller, 'a person moves a release earlier in the Concordia panel');
      const { proposalId } = S.parseProposalRef(raw);
      const p = await this._load(proposalId);
      await this._requireIssue(accountId, p.issueKey);
      await this._requireScheduler(accountId, p);
      let plan;
      try {
        plan = await this._planEarlier(p, raw);
      } catch (e) {
        if (e?.code === Codes.HARD_CONFLICT) return { proposalId: p.id, version: p.version, feasible: false, movedHours: 0, message: this.words(e.message) };
        throw e;
      }
      const signed = (await this._repo.listSignoffs(plan.arb.id)).filter((x) => x.status === 'final' && x.decision === 'ack').length;
      return {
        proposalId: p.id,
        version: p.version,
        feasible: plan.movedHours > 0,
        movedHours: plan.movedHours,
        previousReleaseAt: iso(plan.prevReleaseMin * MINUTE),
        newReleaseAt: iso(plan.newReleaseMin * MINUTE),
        willVoid: signed,
        replacesPmEarliest: plan.ownEarliestReplaced != null ? iso(plan.ownEarliestReplaced * MINUTE) : null,
        replacesPmTarget: Boolean(plan.replacesTarget),
        ...(plan.dueAsLatest ? { dueDateIsLatest: true } : {}),
        sequential: Boolean((await this._repo.getSetting(signoffChainKey(p.id)).catch(() => null))?.sequential),
        ...(plan.note ? { message: plan.note } : {}),
      };
    });
  }

  /**
   * PM early reschedule: move the planned release earlier by at most `earlierHours` (see _planEarlier for what stays).
   * On sequential chains, voids prior sign-offs, resets seats, and dispatches step 1 again.
   */
  rescheduleEarlier(caller, raw) {
    return this._run('reschedule_earlier', caller, raw, async () => {
      const accountId = this._requireCaller(caller);
      this._requirePanel(caller, 'a person moves a release earlier in the Concordia panel');
      const { proposalId } = S.parseProposalRef(raw);
      const p = await this._load(proposalId);
      await this._requireIssue(accountId, p.issueKey);
      await this._requireScheduler(accountId, p);
      this._requireState(p, States.PENDING_SIGNOFF);
      if (raw?.expectedVersion != null && Number(asText(raw.expectedVersion, 'expectedVersion')) !== p.version) {
        throw new ConcordiaError(Codes.VERSION_CONFLICT, 'the proposal changed before your reschedule landed; refresh and try again');
      }
      const plan = await this._planEarlier(p, raw);
      const { arb, timingDept, prevReleaseMin, earlierHours } = plan;
      if (!plan.revised) {
        return { proposalId: p.id, version: p.version, movedHours: 0, previousReleaseAt: iso(prevReleaseMin * MINUTE), newReleaseAt: iso(prevReleaseMin * MINUTE), note: plan.note, message: `Not moved: ${plan.note}.` };
      }
      const now = this._clock();
      // Lock proposal, keep the voided sign-offs on sequential chains, reset seats, replan, and re-dispatch step 1
      // Everything is read before the first write; sign-off closes with the lock and stays closed until the new plan
      // is stored. If neither write below succeeds, nothing moved and it is opened again.
      const onFileSignoffs = await this._repo.listSignoffs(arb.id);
      const priorAcks = onFileSignoffs.filter((x) => x.status === 'final' && x.decision === 'ack');
      const chainCfg = await this._repo.getSetting(signoffChainKey(p.id));
      const locked = await this._repo.updateProposal(p.id, p.version, { outcome: { ...(p.outcome ?? {}), replanPending: true } });
      try {
        if (chainCfg?.sequential) {
          const voidedEntries = voidedApprovals(priorAcks, p.round, chainCfg.versions, { by: 'reschedule_earlier', reason: 'Release moved earlier by PM', at: iso(now) });
          const nextChain = {
            ...chainCfg,
            versions: {},
            voided: [...(chainCfg.voided ?? []), ...voidedEntries],
            lastSendBack: { by: 'reschedule_earlier', reason: 'Release moved earlier by PM', at: iso(now) },
          };
          await this._repo.setSetting(signoffChainKey(p.id), nextChain, accountId, now);
        }
        await this._repo.upsertConstraints({
          proposalId: p.id,
          dept: timingDept,
          constraints: plan.revised,
          rationale: `PM moved delivery up to ${earlierHours}h earlier`,
          submittedBy: accountId,
          version: locked.version,
        });
      } catch (e) {
        await this._reopenAfterFailure(p, locked, chainCfg ? () => this._repo.setSetting(signoffChainKey(p.id), chainCfg, accountId, now) : null);
        throw e;
      }
      const replanned = await this._replanInPlace(locked, `PM moved release earlier by up to ${earlierHours}h`);
      const freshArb = await this._repo.getLatestArbitration(p.id);
      if (chainCfg?.sequential && replanned?.state === States.PENDING_SIGNOFF && freshArb) {
        await this._ensureTurn(replanned, chainCfg, freshArb.id);
      }
      const newMin = freshArb?.result?.chosen?.release_at ?? plan.newReleaseMin;
      const movedHours = Math.max(0, Math.round((prevReleaseMin - newMin) / 60));
      this._boardCache?.clear();
      return {
        proposalId: p.id,
        version: replanned?.version ?? locked.version,
        movedHours,
        voidedCount: priorAcks.length,
        previousReleaseAt: iso(prevReleaseMin * MINUTE),
        newReleaseAt: iso(newMin * MINUTE),
        message: `Release moved ${movedHours}h earlier, to ${humanUtc(newMin * MINUTE)}. ${priorAcks.length} sign-off(s) voided; ${chainCfg?.sequential ? 'the chain restarts at step 1' : 'approvals are asked for again'}.`,
      };
    });
  }

  /**
   * Saves a re-plan's record and clears the "re-plan pending" mark set with the version bump. If the record cannot be saved
   * the mark stays: nobody can sign off or commit the plan the proposal gave up, and the sweeper rebuilds it (red team 2026-11-09).
   */
  async _saveReplan(o, done, input, result) {
    const saved = await this._saveArbitration({ id: this._newId('arb'), proposalId: o.id, version: done.version, input, result, createdAt: this._clock() });
    if (!saved) return done; // the mark stays; the sweeper rebuilds the plan
    const { replanPending, ...rest } = done.outcome ?? {};
    const cleared = await this._repo.updateProposal(o.id, done.version, { outcome: Object.keys(rest).length ? rest : null });
    done.version = cleared.version;
    done.outcome = cleared.outcome;
    return done;
  }
}
