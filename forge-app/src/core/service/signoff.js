/** Approvals, send-backs, the fixed chain and its rules, decisions by a person, and the release gate Jira asks. One part of ConcordiaService (service.js puts the parts together); `this` is the service. */
import { detectSod, buildTasks } from '../tasks.js';
import { humanUtc } from '../humanTime.js';
import { States, assertTransition, OPEN_STATES } from '../stateMachine.js';
import { ConcordiaError, Codes } from '../errors.js';
import { chainKey as signoffChainKey, activeChainDept, turnFor, turnKey, turnFacts } from '../chain.js';
import { mayApprove, RECEIPT_TOOL, receiptNote, routePeople } from '../approvers.js';
import { forgetCallCache } from '../callCache.js';
import { RESULTS, RESULT_NOTE_MAX } from '../outcomes.js';
import { admitFreeText, detect } from '../admission.js';
import * as S from '../schema.js';
import { asText, MINUTE, MAX_NOTIFY, decidedKey, isSample, sampleMark, ERASED, SIGNED_VERSION_TOOL, onBehalfKey, SYSTEM, iso, summarize, partyWords, flagOn, resultKey, GAP_HIDES_NO_WORK, auditResult, deliverableVersionKey, recordedSignings, TYPES_BY_CAPABILITY, VER_LABEL_MAX, voidedApprovals } from './shared.js';

// Whose authority each stand-in approval used: sign-off id -> the person handed over from.
/** In the same map, under `openedFor`: who handed over the role a request was opened with, when its opener held no role of their own. */
export const openersOf = (onBehalf) => (Array.isArray(onBehalf?.openedFor) ? onBehalf.openedFor : []);
// An approval the PM's deputy gave while covering the PM's leave is the PM role's, not the deputy's own (kept as "cover:<role>" in the on-behalf record, so a holder of that role cannot also sign another role.
export const COVER_PREFIX = 'cover:';
export const MAX_STORED_SUBTASKS = 60;
/** The commit as the system writes it, and nothing else: a reason typed by a person may contain the same words. */
export const COMMIT_ENTRY_RE = /^(PENDING_SIGNOFF|ESCALATED)→COMMITTED$/;
export const isCommitEntry = (e) => e?.tool === 'transition' && e.actor === 'system' && COMMIT_ENTRY_RE.test(String(e.result ?? ''));
/** Something a person said about a request without sending a requirement: a question, a reminder, an open point. A draft is not sent to anyone, so it is not one. */
export const SAID_TOOLS = ['ask_department', 'send_reminder', 'settle_open_point'];
/** Work done on a request: after any of these a withdrawn request no longer counts as "opened by mistake". */
export const WORK_TOOLS = new Set(['submit_constraints', 'submit_release_window', 'submit_required_checks', 'submit_review_requirement', 'submit_draft', 'sign_off', 'draft_signoff', 'request_escalation', 'resolve_escalation', 'propose_scope', 'scope_propose', 'ack_scope', 'scope_ack', 'attach_evidence', 'set_deliverable_version', 'proxy_signature', 'proxy_send_back', 'signed_version', 'answer_request', 'adopt_suggestion', 'keep_requirements', 'record_result', ...SAID_TOOLS]);
/** Stating one's own requirements: the person who opened a request may take these back with it, as long as nobody else worked on it. */
export const OWN_STATEMENT_TOOLS = new Set(['submit_constraints', 'submit_release_window', 'submit_required_checks', 'submit_review_requirement', 'submit_draft', 'adopt_suggestion', ...SAID_TOOLS]);
/**
 * What the chosen plan had to fit, from the record of that arbitration: the approval window, each check's hours and who
 * required it, the review and who required it, date limits and preparation. Only stored facts; nothing for a conflict.
 */
export function ledgerBasis(arb) {
  const input = arb?.input, chosen = arb?.result?.chosen;
  if (!input || !chosen || arb.result.status !== 'resolved') return {};
  const rows = (input.submissions ?? []).flatMap((s) => (s.constraints ?? []).map((c) => ({ ...c, dept: s.dept })));
  const hours = new Map((input.checks ?? []).map((x) => [x.key, x.duration_hours]));
  const at = (minute) => new Date(minute * MINUTE).toISOString();
  const dates = [];
  for (const c of rows) {
    if (c.type !== 'release_window' || c.kind !== 'hard') continue;
    if (Number.isFinite(c.earliest) && c.earliest > input.now) dates.push({ kind: 'not_before', dept: c.dept, at: at(c.earliest) });
    if (Number.isFinite(c.latest)) dates.push({ kind: 'not_after', dept: c.dept, at: at(c.latest) });
  }
  for (const c of input.context_constraints ?? []) if (c.type === 'release_by' && c.date) dates.push({ kind: c.source === 'goal' ? 'goal' : 'due', date: c.date });
  const prep = Math.max(0, ...rows.filter((c) => c.type === 'prep_after_release').map((c) => c.prep_hours ?? c.prepHours ?? 0));
  return {
    basis: {
      signoffMinutes: input.signoff_minutes ?? null,
      reviewBy: [...new Set(rows.filter((c) => c.type === 'review_duration' && c.kind === 'hard' && (c.min_hours || 0) > 0).map((c) => c.dept))],
      checks: (chosen.checks ?? []).map((key) => ({ key, hours: hours.get(key) ?? null, depts: [...new Set(rows.filter((c) => c.type === 'required_check' && c.key === key).map((c) => c.dept))] })),
      dates,
      prepHours: prep > 0 ? prep : null,
    },
  };
}

export class Signoff {
  /** The one-person-two-steps note and a receipt, in this team's words (each has this one way out). */
  _detectSod(approvals) {
    return detectSod(approvals, (t) => this.words(t));
  }

  /** Goals for a decision being committed (best effort; a commit nobody triggered has no person to read as). */
  async _goalsForCommit(caller, issueKey) {
    if (!caller?.site) return [];
    try {
      const ctx = await this._context.forIssue(issueKey, { departments: this._reg.keys });
      return (await this._goalsOf(caller, ctx)).goals;
    } catch {
      return [];
    }
  }

  /**
   * Tell Jira about a committed decision and remember what is needed to follow it up. A failure is audited as
   * jira_side_effect like every Jira write; the sub-tasks that were created are kept even when another step failed.
   */
  async _writeBackDecision(caller, p, plan, explanation) {
    const at = this._clock();
    await this._sideEffect(p.id, async () => {
      plan.goals = await this._goalsForCommit(caller, p.issueKey);
      let made = [];
      try {
        made = (await this._jira.onCommitted(p.issueKey, plan, explanation, await this._writeBackRights(caller, p.issueKey)))?.subtasks ?? [];
        if (await this._isChain(p.id)) {
          const publisher = (plan.tasks ?? []).find((t) => t.kind === 'release' && t.dept === this._policy.taskRoles.publisher)?.ownerAccountId ?? null;
          const told = [...new Set([...(publisher ? [publisher] : await this._people([this._policy.taskRoles.publisher])), ...(await this._issuePeople(p.issueKey))])].filter((a) => a && a !== caller?.accountId);
          await this._notify(p, told.slice(0, MAX_NOTIFY), `"${p.title}" is approved for release ${humanUtc(plan.release_at * MINUTE)}. Next: publish the video, then record the result in the Concordia panel on ${p.issueKey}.`);
        }
      } catch (e) {
        made = e?.subtasks ?? [];
        throw e;
      } finally {
        await this._rememberDecision(p, { at, goals: plan.goals, subtasks: made });
      }
    });
  }

  /** Best effort: a record that cannot be saved is logged, and the panel then says no sub-task is on record. */
  async _rememberDecision(p, { at, goals, subtasks }) {
    const cut = (v, n) => (typeof v === 'string' && v ? v.slice(0, n) : null);
    const record = {
      proposalId: p.id,
      at,
      goals: (goals ?? []).slice(0, 3).map((g) => ({ id: cut(g.id, 200), key: cut(g.key, 40), name: cut(g.name, 120), state: cut(g.state, 20), dueDate: cut(g.dueDate, 10) })).filter((g) => g.name),
      subtasks: (subtasks ?? []).filter((x) => typeof x?.taskId === 'string' && typeof x?.key === 'string').slice(0, MAX_STORED_SUBTASKS).map((x) => ({ taskId: x.taskId.slice(0, 160), key: x.key.slice(0, 32) })),
    };
    try {
      await this._repo.setSetting(decidedKey(p.id), record, 'system', this._clock());
    } catch (e) {
      console.error(`ERROR decision follow-up record could not be saved for ${p.id}: ${e?.message ?? e}`);
    }
  }

  signOff(caller, raw) {
    const kept = {}; // set once an approval is stored and checked: from then on a failure is about what follows it
    return this._run('sign_off', caller, raw, () => this._finishKept(caller, kept, async () => {
      const accountId = this._requireCaller(caller);
      const input = S.parseSignOff(raw, this._reg.keys);
      // An approval reads the person's roles afresh, not from the 30 s cache: a stand-in whose delegation ran out a second
      // ago, or someone just taken out of the Jira group, must not sign on a remembered role.
      await this._requireDept(accountId, input.dept, { fresh: true });
      const p = await this._load(input.proposalId);
      this._requireState(p, States.PENDING_SIGNOFF);
      this._requirePartOf(p, input.dept);
      if (p.outcome?.replanPending) throw new ConcordiaError(Codes.STATE_INVALID, 'the plan is being recalculated: sign off again in a minute');
      const arb = await this._repo.getLatestArbitration(p.id);
      if (!arb) throw new ConcordiaError(Codes.STATE_INVALID, 'no arbitration result to sign off');
      const currentId = arb.result.chosen.id;
      if (input.solutionId !== currentId) {
        throw new ConcordiaError(Codes.STATE_INVALID, 'solutionId is stale', { currentSolutionId: currentId });
      }

      const verBefore = input.decision === 'ack' ? await this._boundVersion(p) : null;
      // In fixedChain setups, sequential order and cross-review always follow configuration rather than per-proposal chain settings.
      const rawChainCfg = await this._repo.getSetting(signoffChainKey(p.id));
      const isSequential = Boolean(this._cfg.fixedChain || rawChainCfg?.sequential);
      if (this._cfg.fixedChain && !rawChainCfg && (p.round ?? 0) > 0) {
        throw new ConcordiaError(Codes.STATE_INVALID, 'sign-off order state is unavailable; refresh and try again');
      }
      // A request from before every role had to take part cannot be finished: said at the first press, with the way out, instead
      // of at the step of a role that is not on it.
      const absent = this._rolesMissing(p);
      if (absent.length) throw new ConcordiaError(Codes.STATE_INVALID, `this request was opened without ${this._deptNames(absent)}, and every role signs now: withdraw it and open a new request`);
      const chainOrder = this._cfg.fixedChain ? this._reg.keys : (rawChainCfg?.order ?? []);
      const chainCfg = rawChainCfg ?? (this._cfg.fixedChain ? { sequential: true, order: this._reg.keys, voided: [] } : null);
      const onFileForChain = isSequential ? await this._repo.listSignoffs(arb.id) : null;
      if (isSequential && chainCfg?.rework) {
        throw new ConcordiaError(Codes.STATE_INVALID, `sent back by ${this._deptNames([chainCfg.rework.by])}: approvals wait for a new video version, or for someone to press Ready for review`);
      }
      // the first step is the cross-review by the OTHER instructor, as long as there is another one. holding
      // every role does not lift it; only an administrator's own marked sample request (sampleMark) does (fail-closed).
      // A stand-in signing with the role of the person who handed over signs as that person.
      const signer = isSequential && input.decision === 'ack' ? await this._signingAs(accountId, input.dept) : { as: new Set([accountId]), forWhom: null, mine: () => false };
      // Who gave each approval already on file, kept when it was given; unreadable refuses the approval.
      let onBehalf = {};
      if (this._cfg.fixedChain && input.decision === 'ack') {
        try { onBehalf = await this._onBehalfOf(p.id); } catch (e) {
          console.error(`ERROR stand-in record read failed for ${p.id}: ${e?.message ?? e}`);
          throw new ConcordiaError(Codes.INTERNAL, 'could not check who gave the approvals on file; try again');
        }
      }
      const effective = signer.forWhom ?? accountId;
      const personOf = (x) => onBehalf[x.id] ?? x.accountId;
      // Signing while covering the PM's leave, and the roles the caller holds themselves (to match approvals given in cover).
      let deputyCover = null;
      let ownRoles = new Set();
      if (this._cfg.fixedChain && input.decision === 'ack') {
        const coverNow = (await this._covering()).get(input.dept);
        if (coverNow?.accountId === accountId && !(await this._directory.deptsOf(accountId)).has(input.dept)) deputyCover = `${COVER_PREFIX}${input.dept}`;
        ownRoles = new Set(await (this._directory.ownDeptsOf ? this._directory.ownDeptsOf(accountId) : this._directory.deptsOf(accountId)));
        // Signing for someone else: their roles count as well, so a PM whose steps the deputy signed cannot sign another role
        // through a stand-in either.
        if (signer.forWhom) for (const d of await (this._directory.ownDeptsOf ? this._directory.ownDeptsOf(signer.forWhom) : this._directory.deptsOf(signer.forWhom))) ownRoles.add(d);
      }
      // An administrator's own marked sample stays walkable with a deputy: its opener plays every role, so cover does not tie
      // the opener's approvals and the deputy's together there (a sample never counts for the release gate). Unreadable: no exemption.
      const ownSample = this._cfg.fixedChain && input.decision === 'ack' && isSample(p) && Boolean(await this._repo.getSetting(sampleMark(p.id)).catch(() => null)) && Boolean(await this._directory.isAdmin?.(p.createdBy));
      // The other order: a holder of the covered role already approved as another role, and the deputy now signs that role for them.
      const coveredPeople = new Set();
      if (deputyCover) {
        // Both the person an approval stands for and the one who pressed: a PM who signed another role as a stand-in is covered too.
        for (const who of new Set((onFileForChain ?? []).filter((x) => x.status === 'final' && x.decision === 'ack').flatMap((x) => [personOf(x), x.accountId]))) {
          if (who === ERASED || String(who).startsWith(COVER_PREFIX) || (ownSample && who === p.createdBy)) continue;
          const held = await (this._directory.ownDeptsOf ? this._directory.ownDeptsOf(who) : this._directory.deptsOf(who));
          if (held.has(input.dept)) coveredPeople.add(who);
        }
      }
      const inMyCover = (x) => coveredPeople.has(personOf(x)) || coveredPeople.has(x.accountId) || (!(ownSample && accountId === p.createdBy) && String(personOf(x)).startsWith(COVER_PREFIX) && ownRoles.has(String(personOf(x)).slice(COVER_PREFIX.length)));
      if (isSequential && input.decision === 'ack' && this._policy.isCrossReview(input.dept) && signer.as.has(p.createdBy)) {
        const isMarkedSample = Boolean(await this._repo.getSetting(sampleMark(p.id)));
        const sampleAdmin = isMarkedSample && isSample(p) && p.createdBy === accountId && Boolean(await this._directory.isAdmin?.(accountId));
        // A course request: never the opener, because the production directory cannot list a Jira group's members and so
        // cannot prove nobody else holds the role.
        if (!sampleAdmin && (this._cfg.fixedChain || (await this._hasOtherHolder(input.dept, accountId)))) {
          throw new ConcordiaError(Codes.FORBIDDEN, `you opened this request: the cross-review is done by another ${this._deptNames([input.dept])} (an administrator can add one under People & access)`);
        }
      }
      // Opened by a stand-in with a role handed over to them: whoever handed it over counts as the opener too.
      if (this._cfg.fixedChain && input.decision === 'ack' && this._policy.isCrossReview(input.dept) && openersOf(onBehalf).some((x) => signer.as.has(x))) {
        throw new ConcordiaError(Codes.FORBIDDEN, `this request was opened with the role you handed over: the cross-review is done by another ${this._deptNames([input.dept])}`);
      }
      // Separation of duties: in a course request one person signs the steps of one role only (the
      // PM's two steps are one role), whatever groups or cover they hold. Only an administrator's own sample is exempt.
      if (this._cfg.fixedChain && input.decision === 'ack') {
        const party = (d) => this._partyOf(d);
        const mineElsewhere = (onFileForChain ?? []).filter((x) => x.status === 'final' && x.decision === 'ack' && (signer.mine(x) || personOf(x) === effective || signer.as.has(personOf(x)) || inMyCover(x)) && party(x.dept) !== party(input.dept));
        if (mineElsewhere.length) {
          // Only the administrator who opened the sample may play every role on it; another administrator may not.
          const isMarkedSample = isSample(p) && p.createdBy === accountId && mineElsewhere.every((x) => x.accountId === accountId) && Boolean(await this._repo.getSetting(sampleMark(p.id)).catch(() => null));
          const sampleAdmin = isMarkedSample && Boolean(await this._directory.isAdmin?.(accountId));
          if (!sampleAdmin) throw new ConcordiaError(Codes.FORBIDDEN, `one person signs one role's steps: ${deputyCover && !mineElsewhere.some((x) => x.accountId === accountId) ? 'a holder of the role you are covering' : 'you'} already signed as ${this._deptNames([...new Set(mineElsewhere.map((x) => x.dept))])} on this request`);
        }
      }
      if (isSequential) {
        const expected = activeChainDept(chainOrder, onFileForChain);
        if (expected && input.dept !== expected) {
          throw new ConcordiaError(Codes.STATE_INVALID, `out of turn: waiting for ${this._deptNames([expected])} before ${this._deptNames([input.dept])} can sign`, { expectedDept: expected, gotDept: input.dept });
        }
      }

      const needsHuman = this._reg.humanConfirm(input.dept) && caller.channel !== 'ui';
      if (input.decision === 'reject' && needsHuman) {
        throw new ConcordiaError(Codes.FORBIDDEN, `${input.dept} must reject in the Concordia panel: it needs a person, an agent may only draft an approval`);
      }
      // A department with a named approver: only that person (or their stand-in), pressing in the panel, makes an approval
      // count. Everyone else's, and every agent's, is kept as a draft and sent to the approver. This only adds a condition:
      // the department membership above and Legal's in-person rule still apply.
      const route = input.decision === 'ack' ? await this._routeFor(input.dept) : null;
      const notTheApprover = Boolean(route) && !(caller.channel === 'ui' && caller.via !== 'approved-in-advance' && mayApprove(route, accountId));
      if (input.decision === 'ack' && (needsHuman || notTheApprover)) {
        // A draft names the version it was made for like any approval: a stale or made-up version is refused, not kept as a
        // draft of a plan that has moved on.
        if (input.expectedVersion !== p.version) throw new ConcordiaError(Codes.VERSION_CONFLICT, 'the request changed since you loaded it; refresh and try again', { version: p.version });
        const onFile = await this._repo.listSignoffs(arb.id);
        if (route && onFile.some((x) => x.dept === input.dept && x.status === 'final' && x.decision === 'ack')) throw new ConcordiaError(Codes.STATE_INVALID, `${input.dept} has already approved this plan`);
        const already = onFile.some((x) => x.dept === input.dept && x.status === 'draft');
        if (!already) await this._repo.addSignoff(this._signoffRecord(arb, input, accountId, 'draft'));
        await this._syncSeatState(p, input.dept, 'draft_ready');
        const handed = route ? await this._handOver(caller, p, arb, input.dept, accountId, route) : null;
        return {
          proposalId: p.id,
          drafted: true,
          version: p.version,
          message: handed?.message ?? `${input.dept} sign-off drafted. A human must confirm it in the Concordia panel on ${p.issueKey}.`,
          ...(handed ? { sentTo: handed.sentTo } : {}),
        };
      }

      // A course request names the file under review before anyone approves it: an approval with no file chosen is refused
      // (a draft by an assistant, a send-back and an administrator's own marked sample are not approvals of a file). The
      // file label is read once above and checked again after the approval is stored, so one set or cleared meanwhile is caught.
      if (this._cfg.fixedChain && input.decision === 'ack' && !verBefore && !ownSample) {
        throw new ConcordiaError(Codes.STATE_INVALID, `choose the file to review first: in the Concordia panel on ${p.issueKey}, open "Choose the file to review" under "Who signs off", type its label and save it, then approve`);
      }

      // A reject carries revised constraints. Check them BEFORE anything is written: a revision that makes the
      // proposal impossible is refused here, instead of ending the proposal after the reject is on file.
      let revised = null;
      let priorRow = null; // the rejecting department's conditions before this send-back, to put back if it is undone
      if (input.decision === 'reject') {
        const onFile = await this._repo.listConstraints(p.id);
        priorRow = onFile.find((x) => x.dept === input.dept) ?? null;
        this._assertAllowed(input.dept, input.newConstraints, { relax: true });
        revised = this._mergeRevision(onFile.find((x) => x.dept === input.dept)?.constraints ?? [], input.newConstraints);
        // With the Jira due date, like the full plan (Due Date Constraint Validation: a revision that only failed against the due date is caught).
        const pre = await this._arbiter.arbitrate(await this._planInput(p, [...onFile.filter((x) => x.dept !== input.dept), { dept: input.dept, constraints: revised }], await this._contextConstraints(p)));
        if (pre.status === 'invalid') throw new ConcordiaError(Codes.SCHEMA, pre.error);
        if (pre.status === 'conflict') throw new ConcordiaError(Codes.HARD_CONFLICT, `those revised constraints leave no feasible plan: ${pre.explanation}`, { conflicts: pre.conflicts });
      }
      const locked = await this._repo.updateProposal(p.id, input.expectedVersion, {});
      // Its time is taken before its record entries are written: the record counts for an approval only from that moment on, so
      // a time taken after them left the version it was given for out of the decision ("0 of 5").
      const sigRec = this._signoffRecord(arb, input, accountId, 'final');
      // The approval or send-back is written to the record before it is stored: one that cannot be recorded is not given.
      await this._auditFirst(p.id, caller, 'sign_off', raw, locked.version);
      // So is the version an approval was given for.
      const signedFor = input.decision === 'ack' ? await this._boundVersion(p) : null;
      if (signedFor) await this._auditWrite(p.id, caller, SIGNED_VERSION_TOOL, `${input.dept} ${signedFor.label}`, locked.version);
      // A stand-in's approval with the handed-over role is kept as that person's before it is stored: if this cannot be
      // kept, the approval is not given (clearing the hand-over afterwards let one person sign two roles).
      if (this._cfg.fixedChain && input.decision === 'ack' && (signer.forWhom || deputyCover)) {
        await this._repo.setSetting(onBehalfKey(p.id), { ...onBehalf, [sigRec.id]: signer.forWhom ?? deputyCover }, SYSTEM.accountId, this._clock());
      }
      await this._repo.addSignoff(sigRec);
      // A send-back stores its revised conditions and holds the chain right after it is on file, before anything else
      // that can fail: whatever fails later, the sweeper carries it through with the NEW conditions (before this,
      // a later read failed and the send-back went through with the old ones). If one of these two writes
      // fails, the whole send-back is undone so it can be sent again. Another department signing at the same moment
      // never stores its (absent) conditions in place of the rejecter's.
      if (input.decision === 'reject') {
        let stored = false;
        try {
          await this._repo.upsertConstraints({ proposalId: p.id, dept: input.dept, constraints: revised, rationale: input.reason, submittedBy: accountId, version: locked.version });
          stored = true;
          if (chainCfg?.sequential) {
            const at = this._clock();
            await this._repo.setSetting(signoffChainKey(p.id), { ...chainCfg, rework: { by: input.dept, reason: input.reason ?? '', at: iso(at) } }, accountId, at);
          }
        } catch (e) {
          console.error(`ERROR send-back of ${p.id} could not be stored; undone: ${e?.message ?? e}`);
          await this._takeBackSignoff(p.id, sigRec.id);
          if (stored && priorRow) await this._repo.upsertConstraints({ ...priorRow, proposalId: p.id, dept: input.dept }).catch((e2) => console.error(`ERROR earlier conditions could not be put back after an undone send-back: ${e2?.message ?? e2}`));
          if (rawChainCfg) await this._repo.setSetting(signoffChainKey(p.id), rawChainCfg, accountId, this._clock()).catch((e2) => console.error(`ERROR chain could not be restored after an undone send-back: ${e2?.message ?? e2}`));
          throw new ConcordiaError(Codes.INTERNAL, 'the revised conditions could not be stored, so nothing was sent back; try again');
        }
      }
      // Check-then-act guard: bypass per-call cache for acks and verify proposal state, arbitration, and bound deliverable did not race during addSignoff.
      if (input.decision === 'ack') {
        forgetCallCache();
        // A check that cannot be read counts as changed: the approval is taken back.
        let changed = true;
        try {
          const [afterP, afterVer, latestArb] = await Promise.all([
            this._repo.getProposal(p.id),
            this._boundVersion(p),
            this._repo.getLatestArbitration(p.id),
          ]);
          const versionDrifted = (verBefore?.label ?? null) !== (afterVer?.label ?? null) || (verBefore?.url ?? null) !== (afterVer?.url ?? null);
          const stateInvalidated = Boolean(afterP && afterP.state !== States.PENDING_SIGNOFF && afterP.state !== States.COMMITTED);
          changed = Boolean(!afterP || stateInvalidated || afterP?.outcome?.replanPending || latestArb?.id !== arb.id || versionDrifted);
        } catch (e) {
          console.error(`ERROR sign-off check failed for ${p.id}: ${e?.message ?? e}`);
        }
        if (changed) {
          await this._takeBackSignoff(p.id, sigRec.id);
          throw new ConcordiaError(Codes.VERSION_CONFLICT, 'the deliverable version or request changed while signing; refresh and try again');
        }
        Object.assign(kept, { proposalId: p.id, arbitrationId: arb.id, signoffId: sigRec.id, version: locked.version });
      }
      // The chain is held as soon as the send-back is stored: a failure in what follows cannot reopen step 1.
      // A send-back is written first: the status changes, new plan and notices that follow are its effects.
      if (input.decision === 'ack') await this._syncSeatState(p, input.dept, 'done');
      // The version this approval was given for goes into the hash-chained record, not only into a setting someone could edit.
      // A signature given for someone else says so in this request's own record (the chain card marks it "Proxy" too).
      const cover = (await this._covering()).get(input.dept);
      const asDeputy = cover?.accountId === accountId && !(await this._directory.deptsOf(accountId)).has(input.dept);
      if (chainCfg?.sequential && input.decision === 'ack') {
        const boundVer = signedFor;
        // The first step has approved again: why the chain restarted is history now and must not return after a later re-plan.
        if (input.dept === chainCfg.order[0] && chainCfg.lastSendBack) {
          const kept = (await this._repo.getSetting(signoffChainKey(p.id))) ?? chainCfg;
          await this._repo.setSetting(signoffChainKey(p.id), { ...kept, lastSendBack: null }, accountId, this._clock()).catch((e) => console.error(`ERROR restart reason could not be cleared: ${e?.message ?? e}`));
          chainCfg.lastSendBack = null;
        }
        if (boundVer?.label) {
          const fresh = (await this._repo.getSetting(signoffChainKey(p.id))) ?? chainCfg;
          const versions = { ...(fresh.versions ?? {}), [input.dept]: boundVer.label };
          await this._repo.setSetting(signoffChainKey(p.id), { ...fresh, versions }, accountId, this._clock()).catch((e) => console.error(`ERROR signed version could not be kept on the chain record: ${e?.message ?? e}`));
          chainCfg.versions = versions;
        }
      }
      // A signature (ack) and a send-back (reject) by a deputy or stand-in are different things in the record.
      const proxyTool = input.decision === 'ack' ? 'proxy_signature' : 'proxy_send_back';
      if (asDeputy) {
        await this._audit(p.id, caller, proxyTool, `${input.dept} deputy ${cover.from} to ${cover.to}; leave noted by ${cover.notedBy}; deputy named by ${cover.namedBy}`, locked.version, [cover.notedBy, cover.namedBy]);
      } else {
        const named = input.decision === 'ack' ? route : await this._routeFor(input.dept);
        if (named && !named.approvers.includes(accountId) && named.standIns.includes(accountId)) await this._audit(p.id, caller, proxyTool, `${input.dept} stand-in`, locked.version);
      }
      // The receipt is the record's own entry for this approval: its chain hash is what the receipt shows.
      if (route) await this._audit(p.id, caller, RECEIPT_TOOL, receiptNote(input.dept, arb.version, currentId), locked.version);
      const stored = await this._repo.listSignoffs(arb.id);
      // Two holders of one role pressing together (the second with the version the first one's lock made): both pass every
      // check above, and each approval would count. The one stored second is taken back; storage order is the same for both.
      // (Read here, with the step after the approval, so a failed read keeps the approval as before.)
      if (input.decision === 'ack') {
        const mine = stored.findIndex((x) => x.id === sigRec.id);
        if (mine > 0 && stored.slice(0, mine).some((x) => x.status === 'final' && x.decision === 'ack' && x.dept === input.dept)) {
          await this._takeBackSignoff(p.id, sigRec.id);
          delete kept.signoffId; // taken back: nothing is stored, so the step-after-approval recovery has nothing to finish
          throw new ConcordiaError(Codes.VERSION_CONFLICT, 'another approval for this role was stored at the same moment; refresh and try again');
        }
      }
      const signoffs = stored
        .filter((s) => s.status === 'final')
        .map((s) => ({ dept: s.dept, solution_id: s.solutionId, decision: s.decision, account_id: s.accountId, reason: s.reason }));

      const adv = await this._arbiter.advance({ arbitration: arb.input, signoffs });
      switch (adv.stage) {
        case 'awaiting_signoffs': {
          // Another department may have signed at the same moment: look again before reporting "still waiting".
          const settled = await this._commitIfReady(p.id, caller);
          if (settled) return settled;
          return { proposalId: p.id, state: States.PENDING_SIGNOFF, version: locked.version, acked: adv.acked, missing: adv.missing };
        }

        case 'ready_to_commit': {
          if (adv.plan.solution_id !== currentId) {
            throw new ConcordiaError(Codes.ARBITER, 'determinism violation: replayed arbitration chose a different solution');
          }
          const c = arb.result.chosen;
          if ((c.release_at - (c.lead_hours ?? 0) * 60) * MINUTE < this._clock()) {
            // The last sign-off came after the work had to start (a plan committed at 10:00 whose work had to start at 09:00). Plan again,
            // as _commitIfReady does for the sweeper path.
            await this._replanInPlace({ ...p, version: locked.version }, 'the approvals came after the work had to start for the agreed time');
            const now = await this._load(p.id);
            return { proposalId: p.id, state: now.state, version: now.version, replanned: true };
          }
          // The rules are checked on the approvals as stored, not only as each was given.
          const ruleBroken = await this._commitRuleBroken(p, arb);
          if (ruleBroken) {
            const esc = await this._escalate({ ...p, version: locked.version }, SYSTEM, `the approvals break the sign-off rules: ${ruleBroken}`);
            return { proposalId: p.id, state: States.ESCALATED, version: esc.version, error: Codes.FORBIDDEN };
          }
          return await this._commitPlan(caller, p, adv.plan, { approvals: signoffs, version: locked.version, explanation: arb.result.explanation });
        }

        case 'rejected': {
          await this._resetSeatsOnSendBack(p);
          if (chainCfg?.sequential && onFileForChain) {
            const nowMs = this._clock();
            const priorAcks = voidedApprovals(onFileForChain, p.round, chainCfg.versions, { by: input.dept, reason: input.reason ?? '', at: iso(nowMs) });
            const nextVoided = [...(chainCfg.voided ?? []), ...priorAcks];
            const back = { by: input.dept, reason: input.reason ?? '', at: iso(nowMs) };
            // the chain waits for rework; a failed write here must not let step 1 sign the same video again.
            await this._repo.setSetting(signoffChainKey(p.id), { ...chainCfg, versions: {}, voided: nextVoided, lastSendBack: back, rework: back }, accountId, nowMs);
            const told = [...new Set([p.createdBy, ...priorAcks.map((x) => x.accountId), ...(await this._issuePeople(p.issueKey)), ...(await this._people(this._policy.lead ? [this._policy.lead] : []))])].filter((a) => a && a !== accountId);
            // Always on the issue, even when nobody else is left to tell (one person holding every role): the reason belongs
            // to the issue's record at the moment it is sent back (live check 2026-12-05).
            await this._sideEffect(p.id, () => this._jira.notify?.(p.issueKey, told.slice(0, MAX_NOTIFY), `"${p.title}" was sent back by ${this._deptNames([input.dept])}: ${input.reason ?? ''} Approvals wait for the new version: in the Concordia panel on ${p.issueKey}, add it as the deliverable under "Who signs off", or press Ready for review. The chain then starts again at step 1; earlier signatures are kept as voided.`));
          }
          const round = p.round + 1;
          if (round > this._cfg.roundLimit) {
            const esc = await this._escalate({ ...p, version: locked.version }, SYSTEM, `round limit (${this._cfg.roundLimit}) reached; last reject by ${adv.by}: ${adv.reason}`);
            return { proposalId: p.id, state: States.ESCALATED, version: esc.version, error: Codes.ROUND_LIMIT };
          }
          assertTransition(p.state, States.COLLECTING);
          const reopened = await this._repo.updateProposal(p.id, locked.version, {
            state: States.COLLECTING,
            round,
            signoffDueAt: null,
            collectDueAt: this._clock() + (await this._windows()).collectMinutes * MINUTE,
          });
          await this._audit(p.id, SYSTEM, 'transition', `${p.state}→${States.COLLECTING} (round ${round})`, reopened.version);
          // The rejecter's revised conditions were stored by the rejecting call (above); nothing is written here.
          // Every department already has constraints on file → re-arbitrate immediately.
          const next = await this._arbitrate(reopened);
          return { proposalId: p.id, rejectedBy: adv.by, round, version: next.version, arbitration: summarize(next.result) };
        }

        default:
          throw new ConcordiaError(Codes.ARBITER, `unexpected arbiter stage ${adv.stage}`);
      }
    }));
  }

  /**
   * An approval that is stored counts, so a failure in the steps after it is not reported as "not saved" (the person was told it failed, and the sweeper committed on it later). What follows is tried once more; if that fails
   * too, the answer says the approval is kept and the sweeper finishes it. An approval that no longer stands keeps its error.
   */
  async _finishKept(caller, kept, fn) {
    try {
      return await fn();
    } catch (e) {
      if (!kept.signoffId || e?.code === Codes.ARBITER) throw e;
      console.error(`ERROR approval ${kept.signoffId} of ${kept.proposalId} is stored, a step after it failed: ${e?.message ?? e}`);
      let version = kept.version;
      try {
        forgetCallCache();
        const [p, latest, onFile] = await Promise.all([this._repo.getProposal(kept.proposalId), this._repo.getLatestArbitration(kept.proposalId), this._repo.listSignoffs(kept.arbitrationId)]);
        const stands = latest?.id === kept.arbitrationId && onFile.some((x) => x.id === kept.signoffId);
        if (!p || !stands || ![States.PENDING_SIGNOFF, States.COMMITTED].includes(p.state)) throw Object.assign(new Error('the approval no longer stands'), { gone: true });
        version = p.version;
        if (p.state === States.COMMITTED) return { proposalId: p.id, state: p.state, version, plan: p.outcome?.plan ?? null };
        const settled = await this._commitIfReady(p.id, caller);
        if (settled) return settled;
      } catch (e2) {
        if (e2?.gone) throw e;
        console.error(`ERROR the step after approval ${kept.signoffId} failed again; the hourly check finishes it: ${e2?.message ?? e2}`);
      }
      return { proposalId: kept.proposalId, state: States.PENDING_SIGNOFF, version, finishing: true, message: 'Your approval is saved. The step after it did not finish; Concordia tries again by itself.' };
    }
  }

  /** Removes a sign-off that must not count; tried three times. One that cannot be removed marks the record incomplete. */
  async _takeBackSignoff(proposalId, signoffId) {
    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        if (await this._repo.deleteSignoff(signoffId)) return true;
        const still = (await this._repo.getLatestArbitration(proposalId).then((a) => (a ? this._repo.listSignoffs(a.id) : [])).catch(() => null))?.some((x) => x.id === signoffId);
        if (still === false) return true;
      } catch (e) {
        console.error(`ERROR sign-off ${signoffId} could not be taken back (try ${attempt + 1}): ${e?.message ?? e}`);
      }
    }
    await this._audit(proposalId, SYSTEM, 'signoff_not_taken_back', signoffId);
    // The same marking as every other gap: a mark that cannot be read is added to, never replaced, and a database outage
    // falls back to the key-value store.
    await this._markGap(proposalId, 'signoff_not_taken_back');
    return false;
  }

  /** Deterministic pre-flight check for a role's sub-agent: deliverable bound, required check evidence attached, no unanswered questions waiting on this role. */
  async _preflightVerify(p, dept) {
    const [dv, rows, evidence, openReqs] = await Promise.all([
      this._boundVersion(p),
      this._repo.listConstraints(p.id),
      this._repo.listEvidence(p.id),
      this._repo.listRequests({ proposalId: p.id, status: 'OPEN', kind: 'clarify' }),
    ]);
    const myChecks = rows.filter((r) => r.dept === dept)
      .flatMap((r) => r.constraints.filter((c) => c.type === 'required_check').map((c) => c.key));
    const deptEvidence = evidence.filter((e) => e.dept === dept);
    const covered = new Set(deptEvidence.map((e) => e.check));
    const missingChecks = myChecks.filter((k) => !covered.has(k));
    const openForMe = openReqs.filter((r) => r.toDept === dept);
    const missing = [];
    if (!dv?.label) missing.push('Deliverable version is not set (a person adds it in the Concordia panel, under "Who signs off"; no tool can)');
    for (const k of missingChecks) missing.push(`Missing evidence link for check: ${k}`);
    if (openForMe.length) missing.push(`${openForMe.length} unanswered question${openForMe.length === 1 ? '' : 's'} waiting on ${this._deptNames([dept])}`);
    const verified = missing.length === 0;
    return {
      verified,
      deliverable: { ok: Boolean(dv?.label), label: dv?.label ?? null, url: dv?.url ?? null },
      requiredChecks: { total: myChecks.length, attached: myChecks.length - missingChecks.length, missing: missingChecks },
      evidenceCount: deptEvidence.length,
      evidenceLinks: deptEvidence.map((e) => ({ check: e.check, url: e.url, note: e.note ?? null })),
      openQuestions: openForMe.map((r) => ({ requestId: r.id, from: r.fromDept, question: r.body })),
      missing,
      privateToCaller: !verified,
    };
  }

  /** Agent of a human-confirmation department (e.g. legal): verify prerequisites deterministically and store an ACK as a draft only. */
  draftSignOff(caller, raw) {
    return this._run('draft_signoff', caller, raw, async () => {
      const accountId = this._requireCaller(caller);
      // A draft is always an approval for the person to confirm. A "reject" here used to become an approval draft that
      // the person could confirm without noticing (Human Confirmation Integrity Guard); a rejection is made by the person in the panel.
      const asked = asText(raw?.decision ?? 'ack', 'decision').trim().toLowerCase();
      if (asked && asked !== 'ack' && asked !== 'approve') throw new ConcordiaError(Codes.SCHEMA, 'a draft can only be an approval; to reject, the person must do it in the Concordia panel on this work item');
      const dept = await this._actingDept(accountId, raw?.dept, (d) => this._reg.humanConfirm(d), partyWords(this._reg, 'draft a sign-off (other departments sign directly)'));
      const p = raw?.proposalId ? await this._repo.getProposal(String(raw.proposalId).trim()).catch(() => null) : null;
      // Only a department on the request is told how its own checks stand (verifyOnly answered a
      // department that was not on the request with the deliverable and its evidence).
      if (p && !p.requiredDepts.includes(dept)) throw new ConcordiaError(Codes.STATE_INVALID, partyWords(this._reg, `${dept} is not a participant of this request`));
      const verification = p ? await this._preflightVerify(p, dept) : null;
      // Strict / verify-only mode: if deterministic checks fail, return missing items privately to the caller without writing a draft or commenting on Jira.
      // verifyOnly never drafts, even when everything passes. Nothing was written, so the record gets no "Drafted an approval"
      // line either: the report goes to the caller alone (after the 2026-12-05 change).
      if (verification && (flagOn(raw?.verifyOnly) || (!verification.verified && flagOn(raw?.requireVerified)))) {
        if (raw && typeof raw === 'object') this._auditedEarly.add(raw);
        return { proposalId: p.id, dept, drafted: false, verified: verification.verified, privateToCaller: true, verification };
      }
      const draftCaller = { ...caller, channel: 'api' }; // never 'ui': the agent can only draft
      const drafted = await this.signOff(draftCaller, {
        proposalId: raw?.proposalId,
        solutionId: raw?.solutionId,
        dept,
        decision: 'ack',
        expectedVersion: raw?.expectedVersion,
        reason: raw?.reason,
      });
      if (p && verification) {
        await this._syncSeatState(p, dept, 'draft_ready', { verified: verification.verified, evidenceCount: verification.evidenceCount });
      }
      // The approval draft is already on the record ("Drafted an approval — <role> (a person still confirms)"); the tool
      // call itself would add a second, bare "Drafted an approval" line. A failure is still recorded.
      if (raw && typeof raw === 'object') this._auditedEarly.add(raw);
      const wantReport = Boolean(flagOn(raw?.requireVerified) || flagOn(raw?.verifyOnly) || (p && await this._isChain(p.id)));
      return wantReport && verification ? { ...drafted, verified: verification.verified, verification } : drafted;
    });
  }

  /** Whose turn it is in a sign-off chain, when they were told and whether they marked it received. Null without a chain. */
  async _chainTurn(p) {
    const cfg = await this._repo.getSetting(signoffChainKey(p.id)).catch(() => null);
    if (!cfg?.sequential) return null;
    const arb = p.state === States.PENDING_SIGNOFF && !cfg.rework ? await this._repo.getLatestArbitration(p.id) : null;
    const dept = await this._waitingStep(cfg, arb);
    const turn = dept ? turnFor(await this._repo.getSetting(turnKey(p.id)).catch(() => null), dept, arb.id) : null;
    return { order: cfg.order, currentDept: dept, step: dept ? cfg.order.indexOf(dept) + 1 : null, total: cfg.order.length, ...turnFacts(turn) };
  }

  /** A person in the role whose turn it is says "Got it". It signs nothing; only the panel records it. */
  acknowledgeTurn(caller, raw) {
    return this._run('acknowledge_turn', caller, raw, async () => {
      const accountId = this._requireCaller(caller);
      this._requirePanel(caller, 'a person marks their turn as received in the Concordia panel');
      const { proposalId } = S.parseProposalRef(raw);
      const p = await this._load(proposalId);
      await this._requireIssue(accountId, p.issueKey);
      this._requireState(p, States.PENDING_SIGNOFF);
      const cfg = await this._repo.getSetting(signoffChainKey(p.id)).catch(() => null);
      if (!cfg?.sequential) throw new ConcordiaError(Codes.STATE_INVALID, 'this request has no sign-off order');
      const arb = await this._repo.getLatestArbitration(p.id);
      const dept = await this._waitingStep(cfg, arb);
      if (!dept) throw new ConcordiaError(Codes.STATE_INVALID, 'nobody is waited for in this chain');
      const route = await this._routeFor(dept);
      const may = route ? mayApprove(route, accountId) : (await this._deptsOf(accountId)).has(dept);
      if (!may) throw new ConcordiaError(Codes.FORBIDDEN, `only ${this._deptNames([dept])} can mark this turn as received`);
      const now = this._clock();
      const on = turnFor(await this._repo.getSetting(turnKey(p.id)), dept, arb.id) ?? { arb: arb.id, dept, step: cfg.order.indexOf(dept) + 1, notifiedAt: null, sent: false, note: null };
      if (!on.seenAt) await this._repo.setSetting(turnKey(p.id), { ...on, seenBy: accountId, seenAt: now }, accountId, now);
      return { proposalId: p.id, dept, received: true, seenAt: iso(on.seenAt ?? now) };
    });
  }

  /** For decisions committed before the follow-up record existed: the time of the commit in the audit chain. */
  async _committedAt(proposalId) {
    const events = await this._repo.listAuditTail(proposalId, 200);
    return events.filter((e) => isCommitEntry(e) || (e.tool === 'resolve_escalation' && String(e.result).startsWith('ok · approve'))).at(0)?.at ?? null;
  }

  /** A person records how the release went. Only from the panel, only once the release time has come; the latest counts. */
  recordResult(caller, raw) {
    return this._run('record_result', caller, raw, async () => {
      const accountId = this._requireCaller(caller);
      this._requirePanel(caller, 'a person records the release result in the Concordia panel');
      const { proposalId } = S.parseProposalRef(raw);
      const result = S.str(raw, 'result', { max: 20 });
      if (!RESULTS.includes(result)) throw new ConcordiaError(Codes.SCHEMA, `\`result\` must be one of ${RESULTS.join(', ')}`);
      const note = S.str(raw, 'note', { required: false, max: RESULT_NOTE_MAX, free: true }) ?? '';
      const p = await this._load(proposalId);
      await this._requireIssue(accountId, p.issueKey);
      if (!(await this._mayRecordResult(p, accountId))) throw new ConcordiaError(Codes.NOT_PARTICIPANT, partyWords(this._reg, 'only a decision-maker, the person who opened the request or a member of its departments records the result'));
      this._requireState(p, States.COMMITTED);
      const release = p.outcome?.plan?.release_at;
      const now = this._clock();
      if (!Number.isFinite(release)) throw new ConcordiaError(Codes.STATE_INVALID, 'this decision has no release time');
      // a video can go out before the planned time, and the record must be able to say so. It cannot be late yet.
      const early = now < release * MINUTE;
      if (early && result === 'late') throw new ConcordiaError(Codes.STATE_INVALID, `the release time (${humanUtc(release * MINUTE)}) has not come yet, so it cannot be late`);
      await this._repo.setSetting(resultKey(p.id), { result, note, by: accountId, at: now, ...(early ? { early: true } : {}) }, accountId, now);
      return { proposalId: p.id, recorded: result, note, recordedAt: iso(now), ...(early ? { early: true } : {}) };
    });
  }

  requestEscalation(caller, raw) {
    return this._run('request_escalation', caller, raw, async () => {
      const accountId = this._requireCaller(caller);
      const input = S.parseEscalation(raw);
      const p = await this._load(input.proposalId);
      await this._requireParticipant(p, accountId);
      // As for withdrawing: left open, the waiting team change blocked every later one on this request.
      if (p.state === States.SCOPE_PENDING) throw new ConcordiaError(Codes.STATE_INVALID, 'a scope change is waiting for an answer: let it be answered or expire, then ask a person to decide');
      const done = await this._escalate(p, caller, input.reason);
      return { proposalId: p.id, state: States.ESCALATED, version: done.version };
    });
  }

  /**
   * The person who opened a proposal (or an administrator) withdraws it, for example when it was opened by mistake.
   * Without this, an abandoned proposal would keep a workflow gate shut until it timed out and a decision-maker rejected it.
   */
  withdrawProposal(caller, raw) {
    return this._run('withdraw_proposal', caller, raw, async () => {
      const accountId = this._requireCaller(caller);
      this._requirePanel(caller, 'a request can only be withdrawn by a person in the panel', Codes.NOT_DEPT_MEMBER);
      const input = S.parseWithdraw(raw);
      const p = await this._load(input.proposalId);
      const asPm = p.requiredDepts.includes(this._policy.lead) && (await this._deptsOf(accountId)).has(this._policy.lead);
      if (p.createdBy !== accountId && !asPm && !(await this._directory.isAdmin?.(accountId))) throw new ConcordiaError(Codes.NOT_DEPT_MEMBER, 'only the person who opened the request, the PM or an administrator can withdraw it');
      if (asPm) await this._requireIssue(accountId, p.issueKey);
      if (p.state === States.SCOPE_PENDING) throw new ConcordiaError(Codes.STATE_INVALID, 'a scope change is waiting for an answer: let it be answered or expire, then withdraw');
      if (![States.COLLECTING, States.PENDING_SIGNOFF, States.ESCALATED].includes(p.state)) throw new ConcordiaError(Codes.STATE_INVALID, `request is ${p.state} and cannot be withdrawn`, { state: p.state });
      assertTransition(p.state, States.REJECTED);
      // Recorded before it happens: a withdrawal that cannot be recorded does not happen (before this, an unrecorded
      // withdrawal let an older decision open the gate again).
      const locked = await this._repo.updateProposal(p.id, p.version, {});
      await this._auditFirst(p.id, caller, 'withdraw_proposal', raw, locked.version);
      const done = await this._repo.updateProposal(p.id, locked.version, { state: States.REJECTED, outcome: { withdrawn: true, withdrawnBy: accountId, reason: input.reason } });
      await this._audit(p.id, caller, 'transition', `${p.state}→${States.REJECTED}: withdrawn: ${input.reason.slice(0, 160)}`, done.version);
      await this._sideEffect(p.id, () => this._jira.comment(p.issueKey, `Concordia request "${p.title}" was withdrawn: ${input.reason}`));
      await this._notify(p, await this._people(p.requiredDepts, { exclude: [accountId] }), `"${p.title}" was withdrawn: ${input.reason}`);
      return { proposalId: p.id, state: States.REJECTED, version: done.version, withdrawn: true };
    });
  }

  /**
   * How the release gate counts one request: 'sample' (left out), 'withdrawn' (left out: opened by mistake), 'discarded'
   * (left out: refused as over the open-request limit the moment it was stored) or 'real'.
   * Throws when what decides it cannot be read, so the gate closes.
   */
  async _gateKind(p) {
    const marked = isSample(p) && Boolean(await this._repo.getSetting(sampleMark(p.id)));
    const withdrawn = p.state === States.REJECTED && p.outcome?.withdrawn === true && p.outcome?.withdrawnBy === p.createdBy;
    // Only the open-limit recount writes `discarded`; its opener was told the request failed and nobody can withdraw it, so
    // counting it would hold the gate shut until a new full approval.
    const discarded = p.state === States.REJECTED && p.outcome?.discarded === true;
    if (!marked && !withdrawn && !discarded) return 'real';
    const events = await this._repo.listAudit(p.id);
    if (marked) {
      if (events.some((e) => e.tool === 'seed_sample_suggestions' && String(e.result ?? '').startsWith('ok'))) return 'sample';
      return 'real';
    }
    // Withdrawn by its own opener (or discarded), recorded, with no work done on it. A gap in its record counts only when an
    // entry that could be work went missing: the state change or anchor not being written hides no work (fault test).
    const gap = await this._readGap(p.id, p.issueKey);
    const explained = Boolean(gap?.count) && Array.isArray(gap.tools) && gap.tools.length > 0 && gap.tools.every((t) => GAP_HIDES_NO_WORK.has(t));
    if (gap?.count && !explained) return 'real';
    if (discarded) {
      // Someone may have acted on it in the moment before the recount: work on it keeps it counted.
      const touched = events.some((e) => WORK_TOOLS.has(e.tool) || (e.tool === 'transition' && !/→REJECTED: discarded/.test(String(e.result ?? ''))));
      return touched ? 'real' : 'discarded';
    }
    if (!events.some((e) => e.tool === 'withdraw_proposal' && String(e.result ?? '').startsWith('ok'))) return 'real';
    // The withdrawal's own state change is on the record, or its absence is explained by the gap marker: a withdrawal whose
    // state change left no trace at all (the store was down) does not open the gate (fault test, withdraw_newer).
    if (!explained && !events.some((e) => e.tool === 'transition' && /→REJECTED: withdrawn/.test(String(e.result ?? '')))) return 'real';
    // The opener's own requirements are taken back with the request (one stray request, withdrawn
    // by its own opener, held the gate of a finished decision shut). Anything by somebody else, a question included, and any plan, approval, request for a decision or new version still counts. People are compared by the reference in the record, which stays apart
    // for two people whose accounts were both erased.
    const okBy = (tool) => events.find((e) => e.tool === tool && String(e.result ?? '').startsWith('ok'))?.actor;
    const opener = okBy('withdraw_proposal');
    const openedBy = okBy('create_proposal');
    if (openedBy && openedBy !== opener) return 'real';
    const ownStatement = (e) => (OWN_STATEMENT_TOOLS.has(e.tool) && e.actor === opener) || (SAID_TOOLS.includes(e.tool) && e.actor === 'system');
    const worked = events.some((e) => (WORK_TOOLS.has(e.tool) && !ownStatement(e)) || (e.tool === 'transition' && !/→REJECTED: withdrawn/.test(String(e.result ?? ''))));
    return worked ? 'real' : 'withdrawn';
  }

  /**
   * The course chain's rules on the approvals as stored: one person signs the steps of one role only (the PM's two steps
   * are one role) and the person who opened the request never gives the cross-review. Returns what is broken, or null.
   */
  async _commitRuleBroken(p, arb) {
    if (!this._cfg.fixedChain) return null;
    // An administrator's own marked sample is the one exemption (one person may play every role to try it); a mark that
    // cannot be read is no exemption.
    const marked = isSample(p) && Boolean(await this._repo.getSetting(sampleMark(p.id)).catch(() => null));
    const sampleOwner = marked && (await this._directory.isAdmin?.(p.createdBy)) ? p.createdBy : null;
    const finals = (await this._repo.listSignoffs(arb.id)).filter((x) => x.status === 'final' && x.decision === 'ack');
    return this._chainRuleBroken(p, finals, { sampleOwner, onBehalf: await this._onBehalfOf(p.id) });
  }

  /**
   * Who a sign-off is really by. `as`: the caller, plus each person who handed over to them and holds the role being
   * signed (the caller signs in their place). `mine(x)`: an approval on file is the caller's own, or was given by one of
   * the caller's stand-ins with a role the caller holds. A stand-in signing with a role of their own stays a separate
   * person. A failed read refuses the sign-off rather than letting it through.
   */
  async _signingAs(accountId, dept) {
    try {
      const dels = await this._repo.listDelegations(this._clock());
      const as = new Set([accountId]);
      const ownOf = (id) => (this._directory.ownDeptsOf ? this._directory.ownDeptsOf(id) : this._directory.deptsOf(id));
      for (const d of dels.filter((x) => x.toAccount === accountId)) if ((await ownOf(d.fromAccount)).has(dept)) as.add(d.fromAccount);
      const myStandIns = new Set(dels.filter((x) => x.fromAccount === accountId).map((x) => x.toAccount));
      const own = await ownOf(accountId);
      // Whose authority this approval uses: the caller's own role, or else the one person who handed it over. Kept with
      // the approval, so it still counts as that person's after the hand-over is cleared or runs out.
      const handedOver = [...as].filter((x) => x !== accountId);
      if (!own.has(dept) && handedOver.length > 1) throw new ConcordiaError(Codes.FORBIDDEN, 'you stand in for more than one person who holds this role: ask an administrator to keep one hand-over');
      const forWhom = !own.has(dept) && handedOver.length === 1 ? handedOver[0] : null;
      return { as, forWhom, mine: (x) => as.has(x.accountId) || (myStandIns.has(x.accountId) && own.has(x.dept)) };
    } catch (e) {
      if (e instanceof ConcordiaError) throw e;
      console.error(`ERROR stand-in lookup failed: ${e?.message ?? e}`);
      throw new ConcordiaError(Codes.INTERNAL, 'could not check who you stand in for; try again');
    }
  }

  /** The PM's two steps are one role: whoever does one may do the other. */
  _partyOf(dept) {
    return this._policy.coordinators.includes(dept) ? 'coordinator' : dept;
  }

  /**
   * Course team: why this viewer cannot sign the step whose turn it is although they hold its role, so the panel says so
   * instead of offering a button that is always refused. signOff decides; this only explains.
   */
  _whyNotYou(p, dept, signoffs, { accountId, sample }) {
    if (!this._cfg.fixedChain || sample) return null;
    if (this._policy.isCrossReview(dept) && p.createdBy === accountId) return { dept, why: 'opener' };
    const party = (d) => this._partyOf(d);
    const signedAs = signoffs.find((x) => x.status === 'final' && x.decision === 'ack' && x.accountId === accountId && party(x.dept) !== party(dept))?.dept;
    return signedAs ? { dept, why: 'signed', signedAs } : null;
  }

  /** Course team: the roles a request was opened without (only possible before every role was required). */
  _rolesMissing(p) {
    return this._cfg.fixedChain ? this._reg.keys.filter((k) => !p.requiredDepts.includes(k)) : [];
  }

  /** Who each approval on a proposal was really given by (sign-off id -> person). A read that fails throws: no rule is checked blind. */
  async _onBehalfOf(proposalId) {
    const map = await this._repo.getSetting(onBehalfKey(proposalId));
    return map && typeof map === 'object' ? map : {};
  }

  /** The sign-off rules a course request's approvals must keep. `sampleOwner`: the administrator whose own sample this is (only their approvals are exempt). */
  _chainRuleBroken(p, finals, { sampleOwner = null, onBehalf = {} } = {}) {
    if (!this._cfg.fixedChain) return null;
    const party = (d) => this._partyOf(d);
    // An approval a stand-in gave with the role of the person who handed over is that person's.
    const person = (x) => onBehalf[x.id] ?? x.accountId;
    const roles = new Map();
    for (const x of finals) {
      if (x.decision !== 'ack' || person(x) === ERASED || (sampleOwner && x.accountId === sampleOwner && person(x) === sampleOwner)) continue;
      roles.set(person(x), (roles.get(person(x)) ?? new Set()).add(party(x.dept)));
    }
    if ([...roles.values()].some((r) => r.size > 1)) return 'one person signed the steps of more than one role';
    // Two erased accounts share one placeholder, so they prove nothing about each other; the rule was
    // checked with the real accounts when the approval was given.
    const opened = (id) => id !== ERASED && ((id === p.createdBy && id !== sampleOwner) || openersOf(onBehalf).includes(id));
    if (finals.some((x) => x.decision === 'ack' && this._policy.isCrossReview(x.dept) && opened(person(x)))) return 'the person who opened the request gave the cross-review';
    return null;
  }

  /**
   * The question a Jira workflow validator asks before an issue moves (for example to Done):
   *   'no_open'   - nothing about this issue is still being decided
   *   'committed' - the newest request on the issue is committed, its record is complete and unchanged, and (course
   *                 team) every role's approval is on the record and keeps the sign-off rules
   * Left out of 'committed': real samples, and requests withdrawn by their own opener before anybody else worked on them.
   * Anything else newer (sent back, expired, withdrawn after work) keeps the gate closed; anything unreadable closes it.
   * A rejected or withdrawn proposal does not block 'no_open'. Not a tool: it takes no caller and writes nothing.
   * @returns {{ result: boolean, errorMessage: string }}
   */
  async gateForIssue(issueKey, mode, issueId = null) {
    await this.followIssue(issueId, issueKey, { fresh: true });
    // Same creation time: the uncommitted request counts as the newer one, whatever order the store returns.
    const all = (await this._repo.listProposalsByIssue(issueKey)).sort((a, b) => (a.createdAt - b.createdAt) || ((a.state === States.COMMITTED ? 0 : 1) - (b.state === States.COMMITTED ? 0 : 1)));
    // Best effort: a request that only agents have touched gets its note here; the answer below does not depend on it.
    if (all.length) await this.rememberIssueId(issueId, issueKey).catch((e) => console.error(`ERROR the issue id note failed for ${issueKey}: ${e?.message ?? e}`));
    const open = all.filter((p) => OPEN_STATES.includes(p.state));
    const nm = (d) => this._reg.get(d)?.name ?? d;
    const STATE = { COLLECTING: 'collecting conditions', PENDING_SIGNOFF: 'waiting for sign-off', ESCALATED: 'waiting for a person to decide', SCOPE_PENDING: 'waiting for a scope answer' };
    if (open.length) {
      const parts = [];
      for (const p of open.slice(0, 3)) {
        const st = await this._status(p).catch(() => null);
        const waiting = st ? Object.entries(st.depts).filter(([, v]) => (p.state === States.COLLECTING ? v === 'WAITING' : v !== 'ACK')).map(([d]) => nm(d)) : [];
        parts.push(`"${p.title.slice(0, 60)}" is ${STATE[p.state] ?? p.state}${waiting.length ? ` (waiting for ${waiting.join(', ')})` : ''}`);
      }
      return { result: false, errorMessage: `Concordia: ${parts.join('; ')}${open.length > 3 ? ` and ${open.length - 3} more` : ''}. Finish or withdraw it in the Concordia panel on this work item before moving the work item on.` };
    }
    if (mode === 'committed') {
      const closed = (why) => ({ result: false, errorMessage: `Concordia: ${why}` });
      const unread = closed('the decision record could not be read just now; try again in a moment.');
      let real;
      let kindsHere = [];
      try {
        // A sample (the Try sample button) never counts, and only a real sample is left out: its mark, its title and its
        // own record entry by the administrator who seeded it (a mark written into the store alone hid a
        // newer request). A mark that cannot be read closes the gate (it used to count as a sample).
        const kinds = await Promise.all(all.map((p) => this._gateKind(p)));
        kindsHere = kinds;
        real = all.filter((p, i) => kinds[i] === 'real');
      } catch (e) {
        console.error(`ERROR gate could not sort the requests on ${issueKey}: ${e?.message ?? e}`);
        return unread;
      }
      const committedAll = real.filter((p) => p.state === States.COMMITTED);
      if (!committedAll.length) {
        return closed(`this work item has no committed sign-off decision${kindsHere.includes('sample') ? ' (a sample does not count)' : ''}. Open a request in the Concordia panel on this work item and get it approved before moving the work item on.`);
      }
      // Only the newest decision on the issue counts, and only when nothing newer was tried after it.
      const last = committedAll.at(-1);
      if (real.at(-1).id !== last.id) {
        return closed('a newer request on this work item was not approved, so the earlier decision no longer covers it. Get the newer request approved in the Concordia panel before moving the work item on.');
      }
      let events;
      let chain;
      let finals = [];
      try {
        events = await this._repo.listAudit(last.id);
        chain = await this._chainStatus(last.id, events, { issueKey: last.issueKey, gate: true });
        if (this._cfg.fixedChain) {
          const arb = await this._repo.getLatestArbitration(last.id);
          finals = arb ? (await this._repo.listSignoffs(arb.id)).filter((x) => x.status === 'final' && x.decision === 'ack') : [];
        }
      } catch (e) {
        console.error(`ERROR gate could not read the record for ${last.id}: ${e?.message ?? e}`);
        return unread;
      }
      if (this._cfg.fixedChain) {
        const signed = new Set(finals.map((x) => x.dept));
        if (!this._reg.keys.every((k) => last.requiredDepts.includes(k) && signed.has(k))) {
          return closed('the committed decision does not have all five role sign-offs on record. Open a full five-role request in the Concordia panel on this work item and complete every sign-off before moving the work item on.');
        }
        // The rules are checked again on what is stored, not only when each person signed: requests from before a rule
        // existed, restores and direct writes are all covered.
        const broken = this._chainRuleBroken(last, finals, { onBehalf: await this._onBehalfOf(last.id) });
        if (broken) return closed(`the committed decision breaks the sign-off rules (${broken}). Open a new request and have each role signed by its own person before moving the work item on.`);
        // A course request is about a video: a decision that names no video version does not let the issue move on (a test
        // covers it). The commit itself still stands as a record of who approved what.
        if (!last.outcome?.plan?.deliverable?.label && !(await this._boundVersion(last))) return closed('the committed decision names no video version. Bind the video version in the Concordia panel on a new request and get it approved before moving the work item on.');
        let people = events;
        try { people = await this._deref(events); } catch (e) { console.error(`ERROR gate could not read who signed ${last.id}: ${e?.message ?? e}`); return unread; }
        // Every approval counted has its own entry in the record, by the same person (rows alone opened it).
        // A draft's entry ends in " (draft)". In 2.6.0 an approval whose own reason ended that way read the same: it is told
        // apart by the reason stored with the approval. auditResult now writes "(draft)." for those.
        const ownWords = (x, e) => `${e.result}.` === `ok · ${auditResult('sign_off', { dept: x.dept, decision: 'ack', reason: x.reason }, null).replace(/^ok · /, '')}`;
        const onRecord = (x) => people.some((e) => e.tool === 'sign_off' && e.actor === x.accountId && new RegExp(`^ok · ${x.dept} ack(:|$)`).test(String(e.result ?? '')) && (!/ \(draft\)$/.test(String(e.result ?? '')) || ownWords(x, e)));
        const missing = finals.filter((x) => this._reg.keys.includes(x.dept) && !onRecord(x));
        if (missing.length) return closed(`the record has no entry for the approval by ${this._deptNames([...new Set(missing.map((x) => x.dept))])}. Ask an administrator to check the Concordia record before moving the work item on.`);
      }
      if (!chain.valid || !events.some(isCommitEntry)) {
        return closed('the record of the committed decision is incomplete or was changed (an entry could not be written, or does not match). Ask an administrator to check the Concordia record before moving the work item on.');
      }
    }
    return { result: true, errorMessage: '' };
  }

  /** Decision-maker resolves an ESCALATED proposal. Only callable from the UI channel. */
  resolveEscalation(caller, raw) {
    return this._run('resolve_escalation', caller, raw, async () => {
      const accountId = this._requireCaller(caller);
      this._requirePanel(caller, 'escalations can only be resolved by a human in the UI', Codes.NOT_DEPT_MEMBER);
      const input = S.parseEscalationDecision(raw);
      const p = await this._load(input.proposalId);
      this._requireState(p, States.ESCALATED);
      // Who may decide: a Concordia decision-maker, the person who opened the proposal, or someone who holds every
      // department it needs (a one-person team; Autonomous Sole-Owner Resolution: single-person teams holding all departments can decide).
      const mine = await this._deptsOf(accountId);
      const ownDepts = new Set(await this._directory.deptsOf(accountId));
      const decider = Boolean(await this._directory.isDecider(accountId));
      const holdsAll = p.requiredDepts.every((d) => ownDepts.has(d));
      // the PM owns the release, so the PM (or the deputy covering their leave) may re-open or reject, never approve over.
      const pmCloses = input.decision !== 'approve' && p.requiredDepts.includes(this._policy.lead) && mine.has(this._policy.lead);
      const may = decider || p.createdBy === accountId || holdsAll || pmCloses;
      if (!may) throw new ConcordiaError(Codes.NOT_DEPT_MEMBER, 'only a decision-maker, the person who opened the request, or someone holding all its departments can decide');
      if (input.decision === 'approve') {
        // Approving overrides the departments, so the person who opened the proposal cannot do it (Separation of Duties / SoD Guard: preventing
        // self-escalation and approval with no departmental sign-off). And a department whose approval must come
        // from a person (Legal) is never overridden by someone outside it: re-open instead so that person can confirm.
        if (!decider && !holdsAll) throw new ConcordiaError(Codes.NOT_DEPT_MEMBER, partyWords(this._reg, 'approving overrides every department, so only a decision-maker (or someone holding all its departments) can do it; you can re-open or reject it'));
        if (this._cfg.fixedChain) {
          throw new ConcordiaError(Codes.FORBIDDEN, 'this team has a fixed five-role sign-off order: escalated requests cannot be approved over the plan — re-open or reject instead');
        }
        const personal = p.requiredDepts.filter((d) => this._reg.humanConfirm(d) && !ownDepts.has(d));
        if (personal.length) throw new ConcordiaError(Codes.FORBIDDEN, `${this._deptNames(personal)} must approve in person and cannot be overridden by someone outside it: re-open it so ${this._deptNames(personal)} can confirm, or have a decision-maker who is in ${this._deptNames(personal)} decide`);
        if (!decider) {
          const around = [...(await this._routes({ depts: p.requiredDepts }))].filter(([, r]) => !mayApprove(r, accountId)).map(([d]) => d);
          if (around.length) throw new ConcordiaError(Codes.FORBIDDEN, `${this._deptNames(around)} has a named approver, so only a decision-maker can approve over the plan: re-open it so the approver can approve it`);
        }
      }
      if (input.decision === 'reject') {
        assertTransition(p.state, States.REJECTED);
        const heldVersion = await this._holdAndRecord(p, caller, 'resolve_escalation', raw);
        const done = await this._repo.updateProposal(p.id, heldVersion, { state: States.REJECTED, outcome: { ...p.outcome, decidedBy: accountId, decision: input.reason } });
        await this._audit(p.id, SYSTEM, 'transition', `${p.state}→${States.REJECTED}`, done.version);
        await this._sideEffect(p.id, () => this._jira.comment(p.issueKey, `Concordia: "${p.title}" was rejected by a decision-maker${input.reason ? `: ${input.reason}` : ''}.`));
        await this._notify(p, await this._people(p.requiredDepts, { exclude: [accountId] }), `"${p.title}" was rejected by a decision-maker${input.reason ? `: ${input.reason}` : ''}. Nothing will be released for it.`);
        return { proposalId: p.id, state: States.REJECTED, version: done.version };
      }
      if (input.decision === 'reopen') {
        // Back to collecting with every department's conditions kept: whoever must change a condition submits it again.
        assertTransition(p.state, States.COLLECTING);
        const heldVersion = await this._holdAndRecord(p, caller, 'resolve_escalation', raw);
        // `reopened` holds the automatic re-plan back until the collection window ends, so departments really get the time
        // to change a condition (Collection Window Grace Period: prevents immediate premature re-planning with stale conditions).
        // Why a person was needed and why it was re-opened stay with the request, so the departments asked again can read
        // them; `answered` lists those that have since sent or kept their requirements .
        const reopenedOutcome = { reopened: true, reopenedBy: accountId, reopenedAt: this._clock(), reopenReason: input.reason, ...(p.outcome?.reason ? { escalation: p.outcome.reason, ...(p.outcome.reasonByPerson ? { escalationByPerson: true } : {}) } : {}), answered: [] };
        const done = await this._repo.updateProposal(p.id, heldVersion, { state: States.COLLECTING, round: p.round + 1, collectDueAt: this._clock() + (await this._windows()).collectMinutes * MINUTE, outcome: reopenedOutcome });
        await this._audit(p.id, caller, 'transition', `${States.ESCALATED}→${States.COLLECTING} (re-opened: ${input.reason || 'change conditions'})`, done.version);
        await this._syncLogged(p.id, 're-open');
        await this._sideEffect(p.id, () => this._jira.comment(p.issueKey, `Concordia re-opened "${p.title}" so ${partyWords(this._reg, 'departments')} can change their conditions${input.reason ? `: ${input.reason}` : ''}.`));
        await this._notify(p, await this._people(p.requiredDepts, { exclude: [accountId] }), `"${p.title}" was re-opened${input.reason ? ` (${input.reason})` : ''}. Keep or change your ${partyWords(this._reg, 'department')}'s requirements in the Concordia panel before ${humanUtc(done.collectDueAt)}; what is on file is used if nothing changes.`);
        return { proposalId: p.id, state: States.COLLECTING, version: done.version };
      }
      // Approving re-plans first against what other decisions hold now: the stored plan may sit on a slot that another
      // decision has taken since (Optimistic Locking & Capacity Re-arbitration: prevents committing a slot held by another release).
      const subs = await this._repo.listConstraints(p.id);
      // A department that never put its conditions on file would be planned with defaults (fuzz-decisions seed 1006:
      // Legal's 83 h review was never filed and an approval committed a 4 h review). Re-open it instead.
      const unheard = p.requiredDepts.filter((d) => !subs.some((s) => s.dept === d));
      if (unheard.length) throw new ConcordiaError(Codes.STATE_INVALID, `Cannot approve: ${this._deptNames(unheard)} never submitted conditions, so a plan would ignore them. Re-open it so they can submit, or reject it.`);
      const ctx = await this._contextConstraints(p);
      const yielded = [];
      const freshInput = await this._planInput(p, subs, ctx, await this._busyWindows(p, { subs, yielded, deadline: this._deadlineFrom(ctx, subs) }));
      const fresh = await this._arbiter.arbitrate(freshInput);
      if (fresh.status !== 'resolved') {
        throw new ConcordiaError(Codes.HARD_CONFLICT, `No plan fits now: ${fresh.explanation} ${partyWords(this._reg, 'Reject it, or re-open it so a department can change its condition.')}`, { conflicts: fresh.conflicts ?? [], relaxations: fresh.relaxations ?? [] });
      }
      const earlier = await this._earlierApprovers(p); // before the new plan is saved (it has no sign-offs yet)
      const arb = { id: this._newId('arb'), proposalId: p.id, version: p.version, input: null, result: fresh, createdAt: this._clock() };
      // The input actually used, busy windows included, so replaying it gives the same plan (Deterministic Arbitration & Audit Reproducibility).
      await this._saveArbitration({ ...arb, input: freshInput });
      const c = fresh.chosen;
      const plan = {
        proposal_id: p.id,
        version: arb.version,
        solution_id: c.id,
        release_at: c.release_at,
        review_hours: c.review_hours,
        checks: c.checks,
        lead_hours: c.lead_hours,
        // Task owners: whoever approved for each department before the escalation (Department Task Ownership Preservation: prevents orphaned tasks);
        // the departments are told below either way.
        approvals: { ...earlier, override: accountId },
        override: true,
        reason: input.reason,
      };
      const committed = await this._commitPlan(caller, p, plan, { approvals: plan.approvals, version: () => this._holdAndRecord(p, caller, 'resolve_escalation', raw), explanation: `Human override: ${input.reason}` });
      await this._notify(p, await this._people(p.requiredDepts, { exclude: [accountId] }), `"${p.title}" was approved by a decision-maker${input.reason ? ` (${input.reason})` : ''}: release ${humanUtc(c.release_at * MINUTE)}. Your ${partyWords(this._reg, 'department')}'s task is on the work item.`);
      // Plans with a later deadline that this approval displaced re-plan around it (fuzz-decisions seed 1010: an
      // approved escalation and a pending plan then committed the same Legal slot).
      if (yielded.length) await this._replanYielded({ ...p, version: committed.version }, c, yielded);
      return committed;
    });
  }

  /**
   * Departments whose person approved in advance (submitTyped autoApprove) sign off the plan just calculated for this
   * round, as that person, through the normal sign-off (same checks, same audit). Each advance approval is used once; a
   * re-plan asks again. A failure leaves the department to approve by hand.
   */
  async _applyPreApprovals(proposalId) {
    const acked = [];
    try {
      let p = await this._load(proposalId);
      if (p.state !== States.PENDING_SIGNOFF) return { version: p.version, state: p.state, acked };
      const chainCfg = await this._repo.getSetting(signoffChainKey(p.id)).catch(() => null);
      if (chainCfg?.sequential) return { version: p.version, state: p.state, acked };
      const eligible = p.requiredDepts.filter((d) => !this._reg.humanConfirm(d));
      if (!eligible.length) return { version: p.version, state: p.state, acked };
      const prefix = `preapprove:${p.id}:`;
      const preRows = this._repo.listSettingsPrefix ? await this._repo.listSettingsPrefix(prefix) : null;
      const preMap = preRows instanceof Map ? preRows : Array.isArray(preRows) ? new Map(preRows.map((r) => [r.k ?? r.key, r.v ?? r.value])) : null;
      if (preMap && preMap.size === 0) return { version: p.version, state: p.state, acked };
      const arb = await this._repo.getLatestArbitration(p.id);
      const solutionId = arb?.result?.chosen?.id;
      if (!solutionId) return { version: p.version, state: p.state, acked };
      let changed = false;
      for (const dept of eligible) {
        const key = `${prefix}${dept}`;
        const pre = preMap ? preMap.get(key) : await this._repo.getSetting(key);
        if (!pre?.accountId || pre.round !== p.round) continue;
        await this._repo.setSetting(key, null, 'system', this._clock());
        if (await this._routeFor(dept)) continue; // an approver was named since: that person approves each plan themselves
        p = await this._load(proposalId);
        if (p.state !== States.PENDING_SIGNOFF) break;
        try {
          await this.signOff({ accountId: pre.accountId, via: 'approved-in-advance', channel: 'ui', site: null }, { proposalId: p.id, solutionId, dept, decision: 'ack', expectedVersion: p.version, reason: partyWords(this._reg, 'approved in advance: the plan meets this department\'s conditions') });
          acked.push(dept);
          changed = true;
        } catch (e) {
          console.warn(`WARN advance approval for ${dept} not applied: ${e?.code ?? e?.message ?? e}`);
        }
      }
      if (changed) p = await this._load(proposalId);
      return { version: p.version, state: p.state, acked };
    } catch (e) {
      console.error(`ERROR advance approvals failed for ${proposalId}: ${e?.message ?? e}`);
      return null;
    }
  }

  /** The deliverable version a person bound to this request (label and https link), or null. */
  async _boundVersion(p) {
    const row = await this._repo.getSetting(deliverableVersionKey(p)).catch(() => null);
    return row?.proposalId === p.id && row.label ? { label: row.label, url: row.url ?? null } : null;
  }

  /** The version each current approval was given for, as the record says (empty if none named one). */
  async _recordedVersions(p) {
    const arb = await this._repo.getLatestArbitration(p.id);
    if (!arb) return {};
    const [signoffs, events] = await Promise.all([this._repo.listSignoffs(arb.id), this._repo.listAudit(p.id)]);
    return recordedSignings(events, signoffs.filter((x) => x.status === 'final'), arb.id).versions;
  }

  /** Expand a committed plan into per-department tasks. Never blocks the commit: on failure the plan is stored without tasks. */
  async _withTasks(p, plan) {
    try {
      const rows = await this._repo.listConstraints(p.id);
      const bound = await this._boundVersion(p);
      // How many of the approvals were given for this very version: approvals given before it was bound did not name one, and the
      // decision record must not claim they did. Known only for a chain (it keeps the version each step was signed for).
      // Read from the hash-chained record of each approval, not from a setting.
      const chainOn = Boolean(this._cfg.fixedChain || (await this._repo.getSetting(signoffChainKey(p.id)).catch(() => null))?.sequential);
      const versions = chainOn ? await this._recordedVersions(p) : null;
      const deliverable = bound ? { ...bound, ...(versions ? { approvedFor: p.requiredDepts.filter((d) => versions[d] === bound.label).length, of: p.requiredDepts.length } : {}) } : null;
      // a role that approved in a chain has done its check; only a decision-maker's override leaves checks to do.
      const signed = chainOn ? Object.entries(plan.approvals ?? {}).filter(([d, a]) => d !== 'override' && a && a !== SYSTEM.accountId).map(([d]) => d) : [];
      const tasks = buildTasks(plan, p.requiredDepts, rows, { proposalId: p.id, signed, roles: this._policy.taskRoles });
      // the PM is on leave when the decision completes: the publish task goes to the deputy who can do it.
      const cover = chainOn ? (await this._covering()).get(this._policy.taskRoles.publisher) : null;
      for (const t of tasks) if (cover && t.dept === this._policy.taskRoles.publisher && t.kind === 'release') t.ownerAccountId = cover.accountId;
      return { ...plan, tasks, ...(deliverable ? { deliverable } : {}) };
    } catch (e) {
      console.error(`ERROR task expansion failed for ${p.id}: ${e?.message ?? e}`);
      return plan;
    }
  }

  /** Version taken first, then recorded, then changed: a conflict is found before the record says it happened. Returns the version held. */
  async _holdAndRecord(p, caller, tool, raw) {
    const held = await this._repo.updateProposal(p.id, p.version, {});
    await this._auditFirst(p.id, caller, tool, raw, held.version);
    return held.version;
  }

  /**
   * The one place a request becomes COMMITTED: tasks, the one-person-several-steps note, the change of state, its entries in
   * the record and the decision on the Jira issue. `version` is the version it must still have, or a call that takes it.
   */
  async _commitPlan(caller, p, plan, { approvals, version, explanation }) {
    assertTransition(p.state, States.COMMITTED);
    const full = await this._withTasks(p, plan);
    const sod = this._detectSod(approvals);
    full.sod_warning = sod.sod_warning;
    full.sod_notice = sod.sod_notice;
    const done = await this._repo.updateProposal(p.id, typeof version === 'function' ? await version() : version, { state: States.COMMITTED, outcome: { plan: full } });
    await this._audit(p.id, SYSTEM, 'transition', `${p.state}→${States.COMMITTED}`, done.version);
    // An override approves without the departments' signatures, but the version it covers goes into the record all the same.
    if (plan.override && full.deliverable) await this._audit(p.id, caller, SIGNED_VERSION_TOOL, `override ${full.deliverable.label}`, done.version);
    if (sod.sod_warning) {
      await this._audit(p.id, SYSTEM, 'sod_warning', sod.sod_notice, done.version, (sod.conflicts ?? []).map((c) => c.accountId));
    }
    await this._writeBackDecision(caller, p, full, explanation);
    return { proposalId: p.id, state: States.COMMITTED, version: done.version, plan: full, sod_warning: sod.sod_warning, sod_notice: sod.sod_notice };
  }

  /** Commit if every department's final approval is on file. Safe to call from anywhere; only one caller wins the write. */
  async _commitIfReady(proposalId, caller = null) {
    const p = await this._load(proposalId);
    if (p.state !== States.PENDING_SIGNOFF || p.outcome?.replanPending) return null;
    const arb = await this._repo.getLatestArbitration(p.id);
    if (!arb?.result?.chosen) return null;
    const signoffs = (await this._repo.listSignoffs(arb.id))
      .filter((x) => x.status === 'final')
      .map((x) => ({ dept: x.dept, solution_id: x.solutionId, decision: x.decision, account_id: x.accountId, reason: x.reason }));
    const adv = await this._arbiter.advance({ arbitration: arb.input, signoffs });
    if (adv.stage !== 'ready_to_commit') return null;
    if (adv.plan.solution_id !== arb.result.chosen.id) throw new ConcordiaError(Codes.ARBITER, 'determinism violation: replayed arbitration chose a different solution');
    const c = arb.result.chosen;
    if ((c.release_at - (c.lead_hours ?? 0) * 60) * MINUTE < this._clock()) {
      // Everyone agreed, but too late: the review and checks can no longer finish before that release. Plan again.
      await this._replanInPlace(p, `the approvals came after the work had to start for the agreed time`);
      return null;
    }
    try {
      // The sweeper commits too: the same rules on the approvals as stored.
      const ruleBroken = await this._commitRuleBroken(p, arb);
      if (ruleBroken) {
        const esc = await this._escalate(p, SYSTEM, `the approvals break the sign-off rules: ${ruleBroken}`);
        return { proposalId: p.id, state: States.ESCALATED, version: esc.version, error: Codes.FORBIDDEN };
      }
      return await this._commitPlan(caller, p, adv.plan, { approvals: signoffs, version: p.version, explanation: arb.result.explanation });
    } catch (e) {
      if (e?.code === Codes.VERSION_CONFLICT) return null; // someone else committed or changed it
      throw e;
    }
  }

  /**
   * A send-back is on file but the chain does not say so (a write failed on the way): hold the chain and list the
   * approvals it voids. No fallback: if this cannot be written, nothing is rebuilt and the next sweep tries again.
   */
  async _completeSendBack(p) {
    const arb = await this._repo.getLatestArbitration(p.id);
    const rows = arb ? await this._repo.listSignoffs(arb.id) : [];
    const sent = rows.find((x) => x.status === 'final' && x.decision === 'reject');
    if (!sent) return null;
    const cfg = await this._repo.getSetting(signoffChainKey(p.id));
    if (!cfg?.sequential || (cfg.lastSendBack?.by === sent.dept && Date.parse(cfg.lastSendBack.at) >= sent.createdAt)) return null;
    const now = this._clock();
    const back = { by: sent.dept, reason: sent.reason ?? '', at: iso(now) };
    const voided = voidedApprovals(rows, p.round, cfg.versions, { by: sent.dept, reason: back.reason, at: back.at });
    await this._repo.setSetting(signoffChainKey(p.id), { ...cfg, versions: {}, voided: [...(cfg.voided ?? []), ...voided], lastSendBack: back, rework: back }, SYSTEM.accountId, now);
    return sent.dept;
  }

  /** dept -> the person whose final approval is on file for this proposal (any earlier plan), for task owners. */
  async _earlierApprovers(p) {
    const out = {};
    try {
      const arb = await this._repo.getLatestArbitration(p.id);
      for (const sg of arb ? await this._repo.listSignoffs(arb.id) : []) if (sg.status === 'final' && sg.decision === 'ack' && p.requiredDepts.includes(sg.dept)) out[sg.dept] = sg.accountId;
    } catch (e) {
      console.error(`ERROR reading earlier approvers of ${p.id}: ${e?.message ?? e}`);
    }
    return out;
  }

  /**
   * When every department has approved except those whose drafted approval needs a person, the deadline is extended
   * once by one sign-off window and those people are @mentioned. Returns true when it waited (Human Confirmation Grace Period).
   */
  /**
   * Sign-off is due after one window, but never after the moment the plan's work must start (release − lead time).
   * A sign-off chain is several people one after another: it stays open until that moment, however far away it is.
   */
  _signoffDue(chosen, windowMinutes, chain = false) {
    const start = chosen?.release_at != null ? (chosen.release_at - (chosen.lead_hours ?? 0) * 60) * MINUTE : Infinity;
    if (chain && Number.isFinite(start)) return Math.max(this._clock(), start);
    return Math.max(this._clock(), Math.min(this._clock() + windowMinutes * MINUTE, start));
  }

  async _waitForConfirmation(p, now) {
    const chosen = (await this._repo.getLatestArbitration(p.id))?.result?.chosen;
    const st = await this._status(p);
    const open = p.requiredDepts.filter((d) => st.depts[d] !== 'ACK');
    if (!open.length || !open.every((d) => st.depts[d] === 'DRAFT' && this._reg.humanConfirm(d))) return false;
    const events = await this._repo.listAuditTail(p.id, 80);
    if (events.some((e) => e.tool === 'confirm_wait')) return false; // waited once for this proposal already: a person decides
    // The plan's work can no longer start on time: give the person time by planning a later slot once (Lead-Time Feasibility Protection: re-plans when execution window lapses).
    if (chosen && (chosen.release_at - (chosen.lead_hours ?? 0) * 60) * MINUTE <= now) {
      await this._audit(p.id, SYSTEM, 'confirm_wait', `waiting for a person to confirm ${open.join(', ')}: planned again later`, p.version);
      const done = await this._replanInPlace(p, `only ${this._deptNames(open)}'s confirmation by a person was missing when the work had to start`);
      return Boolean(done);
    }
    const done = await this._repo.updateProposal(p.id, p.version, { signoffDueAt: this._signoffDue(chosen, (await this._windows()).signoffMinutes, await this._isChain(p.id)) });
    await this._audit(p.id, SYSTEM, 'confirm_wait', `waiting for a person to confirm: ${open.join(', ')}`, p.version);
    const routes = await this._routes({ depts: open });
    const named = [...routes.values()].flatMap(routePeople);
    const others = await this._people(open.filter((d) => !routes.has(d)));
    await this._notify(p, [...new Set([...others, ...named])], `Only your confirmation is missing for "${p.title}": an approval for ${this._deptNames(open)} was drafted. Please confirm it in the Concordia panel on ${p.issueKey} before ${humanUtc(done.signoffDueAt)}.`);
    return true;
  }

  async _escalate(p, caller, reason, { terminalStatus = 'CANCELLED' } = {}) {
    assertTransition(p.state, States.ESCALATED);
    const done = await this._repo.updateProposal(p.id, p.version, {
      state: States.ESCALATED,
      outcome: { escalatedBy: caller.accountId, reason, ...(caller.accountId === SYSTEM.accountId ? {} : { reasonByPerson: true }) },
    });
    await this._audit(p.id, caller, 'transition', `${p.state}→${States.ESCALATED}: ${reason}`, done.version);
    await this._sideEffect(p.id, () => this._jira.onEscalated(p.issueKey, reason));
    await this._syncLogged(p.id, 'escalation', { terminalStatus }); // Request State Reconciliation: clears stale SIGN_OFF items after escalation
    const deciders = await this._people([], { deciders: true, exclude: [caller.accountId] });
    // No decision-maker on the site: the person who opened it decides (Escalation Fallback Routing: ensures notification delivery).
    await this._notify(p, deciders.length ? deciders : [p.createdBy].filter((a) => a && a !== caller.accountId), `Decision needed: "${p.title}" was escalated (${reason}). In the Concordia panel on ${p.issueKey}: re-open it so a ${partyWords(this._reg, 'department')} can change its condition and approvals start again, or reject it.${deciders.length ? ' As a decision-maker you can also approve over the plan.' : ''}`);
    return done;
  }

  async _status(p, onSignoffs = null) {
    const [subs, arb] = await Promise.all([this._repo.listConstraints(p.id), this._repo.getLatestArbitration(p.id)]);
    const sigs = arb ? await this._repo.listSignoffs(arb.id) : [];
    onSignoffs?.(sigs);
    return this._statusFrom(p, subs, arb, sigs);
  }

  _statusFrom(p, subs, arb, sigs) {
    const depts = {};
    for (const d of p.requiredDepts) {
      const mine = sigs.filter((s) => s.dept === d && s.solutionId === arb?.result?.chosen?.id);
      const final = mine.filter((s) => s.status === 'final');
      if (final.some((s) => s.decision === 'reject')) depts[d] = 'REJECT';
      else if (final.length) depts[d] = 'ACK';
      else if (mine.length) depts[d] = 'DRAFT';
      else if (subs.some((s) => s.dept === d)) depts[d] = 'SUBMITTED';
      else depts[d] = 'WAITING';
    }
    // Which kinds of condition each department has on file, so a department with two kinds is still offered the other one.
    const sent = {};
    for (const s of subs) {
      sent[s.dept] = (this._reg.get(s.dept)?.can ?? []).filter((k) => (s.constraints ?? []).some((c) => TYPES_BY_CAPABILITY[k]?.includes(c.type)));
    }
    return {
      proposalId: p.id,
      issueKey: p.issueKey,
      createdBy: p.createdBy,
      title: p.title,
      state: p.state,
      version: p.version,
      round: p.round,
      requiredDepts: p.requiredDepts,
      depts,
      sent,
      dueAt: iso(p.state === States.COLLECTING ? p.collectDueAt : p.signoffDueAt),
      arbitration: arb ? { ...summarize(arb.result), ...ledgerBasis(arb) } : null,
      outcome: p.outcome,
      open: OPEN_STATES.includes(p.state),
    };
  }

  _signoffRecord(arb, input, accountId, status) {
    return {
      id: this._newId('sig'),
      arbitrationId: arb.id,
      proposalId: arb.proposalId,
      dept: input.dept,
      solutionId: input.solutionId,
      decision: input.decision,
      accountId,
      reason: input.reason,
      status,
      createdAt: this._clock(),
    };
  }

  /** The send-back is answered: step 1's turn starts and its people are told. Returns the request's new version. */
  async _endRework(caller, proposalId, why) {
    const p = await this._repo.getProposal(proposalId);
    const cfg = p ? await this._repo.getSetting(signoffChainKey(p.id)) : null;
    if (!cfg?.rework || p.state !== States.PENDING_SIGNOFF) return null;
    const bumped = await this._repo.updateProposal(p.id, p.version, {});
    await this._repo.setSetting(signoffChainKey(p.id), { ...cfg, rework: null }, caller.accountId, this._clock());
    await this._audit(p.id, caller, 'ready_for_review', why, bumped.version);
    // Stored from here on: a failure to open step 1's request is logged, not reported as a failed call, and the next sweep
    // or panel load opens it (fault test: E_INTERNAL with the change stored).
    await this._syncRequests(p.id).catch((e) => console.error(`ERROR step 1's request could not be opened for ${p.id} after it was marked ready; the next sweep opens it: ${e?.message ?? e}`));
    this._boardCache?.clear();
    return bumped.version;
  }

  /** A person says the video sent back is ready to be reviewed again (without adding a new version). */
  readyForReview(caller, raw) {
    return this._run('ready_for_review', caller, raw, async () => {
      const accountId = this._requireCaller(caller);
      this._requirePanel(caller, 'a person marks the video ready in the Concordia panel');
      const { proposalId } = S.parseProposalRef(raw);
      const p = await this._load(proposalId);
      await this._requireIssue(accountId, p.issueKey);
      this._requireState(p, States.PENDING_SIGNOFF);
      const cfg = await this._repo.getSetting(signoffChainKey(p.id));
      if (!cfg?.rework) throw new ConcordiaError(Codes.STATE_INVALID, 'this request is not waiting for a new version');
      if (!(await this._mayEndRework(p, cfg.rework.by, accountId))) {
        throw new ConcordiaError(Codes.FORBIDDEN, `only the person who opened the request, ${this._deptNames([cfg.rework.by])}, the PM or an administrator can say it is ready`);
      }
      const version = await this._endRework(caller, p.id, 'marked ready for review');
      if (version && raw && typeof raw === 'object') this._auditedEarly.add(raw); // its own entry is written: no second line for the same press
      return { proposalId: p.id, version };
    });
  }

  /**
   * Bind a deliverable version label (and optional https link) to an open proposal.
   * When an already bound version is changed (label or link) during sign-off and any prior sign-offs or drafts exist, all prior-version
   * approvals/drafts are voided, seats reset to seated, and the chain restarts at step 1 with notification.
   */
  setDeliverableVersion(caller, raw) {
    return this._run('set_deliverable_version', caller, raw, async () => {
      const accountId = this._requireCaller(caller);
      this._requirePanel(caller, 'a person updates the deliverable version in the Concordia panel');
      const { proposalId } = S.parseProposalRef(raw);
      const p = await this._load(proposalId);
      await this._requireIssue(accountId, p.issueKey);
      if (!OPEN_STATES.includes(p.state)) throw new ConcordiaError(Codes.STATE_INVALID, 'cannot change deliverable version on a closed request');
      if (p.state === States.ESCALATED) throw new ConcordiaError(Codes.STATE_INVALID, 'a person has to decide this request first: the deliverable version stays as it is until it is re-opened');
      if (p.outcome?.replanPending) throw new ConcordiaError(Codes.STATE_INVALID, 'the plan is being recalculated: try again in a minute');
      if (raw?.expectedVersion != null && Number(asText(raw.expectedVersion, 'expectedVersion')) !== p.version) {
        throw new ConcordiaError(Codes.VERSION_CONFLICT, 'the request changed before your update landed; refresh and try again');
      }
      const isAdmin = Boolean(await this._directory.isAdmin?.(accountId));
      const mine = await this._freshDeptsOf(accountId);
      const isParticipant = p.requiredDepts.some((d) => mine.has(d));
      if (!isAdmin && !isParticipant) {
        throw new ConcordiaError(Codes.FORBIDDEN, 'only a participant of this request or an administrator can update the deliverable version');
      }
      const label = this._admitLabel(raw?.label, 'label', VER_LABEL_MAX);
      // while sent back, a new version restarts step 1, so only those who may say "Ready for review" can add it.
      // Read without a fallback: if the chain cannot be read, nothing is written.
      const hold = p.state === States.PENDING_SIGNOFF ? await this._repo.getSetting(signoffChainKey(p.id)) : null;
      if (hold?.rework && !(await this._mayEndRework(p, hold.rework.by, accountId))) {
        throw new ConcordiaError(Codes.FORBIDDEN, `sent back: only the person who opened the request, ${this._deptNames([hold.rework.by])}, the PM or an administrator can add the new version`);
      }
      // binding a first version after approvals OR replacing the video takes everyone's approval away: only the opener, the PM or an administrator may do it.
      if (!isAdmin && p.createdBy !== accountId && p.requiredDepts.includes(this._policy.lead) && !this._policy.coordinators.some((d) => mine.has(d)) && p.state === States.PENDING_SIGNOFF) {
        const arb = await this._repo.getLatestArbitration(p.id);
        const acks = arb ? (await this._repo.listSignoffs(arb.id)).filter((x) => x.status === 'final' && x.decision === 'ack') : [];
        const had = await this._repo.getSetting(deliverableVersionKey(p)).catch(() => null);
        if (acks.length && (!had?.label || had.label !== label || (had.url ?? '') !== asText(raw?.url, 'url').trim())) {
          throw new ConcordiaError(Codes.FORBIDDEN, `a new version removes ${acks.length} approval(s): only the person who opened the request, the PM or an administrator can add it now`);
        }
      }
      let url = null;
      if (asText(raw?.url, 'url').trim() !== '') {
        const u = asText(raw.url, 'url').trim();
        if (u.length > 400 || /\s/.test(u)) throw new ConcordiaError(Codes.SCHEMA, 'The link must be a valid https link without spaces');
        let parsed;
        try { parsed = new URL(u); } catch { throw new ConcordiaError(Codes.SCHEMA, 'The link must be a valid https link'); }
        if (parsed.protocol !== 'https:' || parsed.username || parsed.password) {
          throw new ConcordiaError(Codes.SCHEMA, '`url` must be a public https link without credentials');
        }
        url = parsed.toString();
        // Screened as written and as decoded. A long number in a link is an id far more often than a card number, and
        // "name@2x.png" is a file, not an address.
        let decoded = url;
        try { decoded = decodeURIComponent(url); } catch { decoded = url; }
        for (const form of new Set([url, decoded.normalize('NFKC').replace(/[\u00ad\u034f]/g, '')])) {
          admitFreeText(form, 'url'); // throws on a secret or an instruction
          if (detect(form).some((x) => x.cls === 'pii' && x.kind !== 'payment_card' && !/\.(?:png|jpe?g|gif|webp|svg)$/i.test(form.slice(x.start, x.end)))) {
            throw new ConcordiaError(Codes.ADMISSION, '`url` was refused: it contains personal data');
          }
        }
      }
      const now = this._clock();
      const key = deliverableVersionKey(p);
      const prev = await this._repo.getSetting(key);
      const labelChanged = Boolean(prev?.label && prev.label !== label);
      const linkChanged = Boolean(prev?.label && (prev.url ?? null) !== url);
      const changed = labelChanged || linkChanged;
      const inSignoff = p.state === States.PENDING_SIGNOFF && (changed || !prev?.label);
      // What changed, in words for the record and the notices: the link itself is never copied into them.
      const what = labelChanged ? `from ${prev.label} to ${label}${linkChanged ? ' (link also changed)' : ''}` : linkChanged ? `link changed (still ${label})` : label;
      // Acquire optimistic lock with replanPending BEFORE mutating settings while in PENDING_SIGNOFF so a concurrent signOff sees it and backs out cleanly.
      const locked = await this._repo.updateProposal(p.id, p.version, inSignoff ? { outcome: { ...(p.outcome ?? {}), replanPending: true } } : {});
      const entry = { proposalId: p.id, label, url, updatedBy: accountId, updatedAt: now, previous: prev?.label ?? null };
      try {
        await this._repo.setSetting(key, entry, accountId, now);
      } catch (e) {
        if (inSignoff) await this._reopenAfterFailure(p, locked);
        throw e;
      }

      let voidedCount = 0;
      let voidedDrafts = 0;
      let version = locked.version;
      // re-read sign-offs inside the lock after mutating ver:. First-time binding AND later changes void any prior approvals/drafts so all 5 cover the bound file.
      // The version is stored from here on. If voiding or re-planning fails half way, the "re-plan pending" mark stays: no
      // approval counts and the sweeper rebuilds the plan, so the call reports the stored version instead of a failure
      // (fault test: E_INTERNAL with the version bound and approvals voided).
      let finishing = false;
      if (inSignoff) try {
        forgetCallCache();
        const arb = await this._repo.getLatestArbitration(p.id);
        const onFile = arb ? await this._repo.listSignoffs(arb.id) : [];
        const priorAcks = onFile.filter((x) => x.status === 'final' && x.decision === 'ack');
        const priorDrafts = onFile.filter((x) => x.status === 'draft');
        if (priorAcks.length > 0 || priorDrafts.length > 0) {
          voidedCount = priorAcks.length;
          voidedDrafts = priorDrafts.length;
          const chainCfg = await this._repo.getSetting(signoffChainKey(p.id));
          if (chainCfg?.sequential || this._cfg.fixedChain) {
            const baseCfg = chainCfg ?? { sequential: true, order: this._reg.keys, voided: [] };
            const voidedEntries = voidedApprovals(priorAcks, p.round, baseCfg.versions, { by: 'version_update', reason: `File updated ${what}`, at: iso(now) });
            const nextChain = {
              ...baseCfg,
              versions: {},
              voided: [...(baseCfg.voided ?? []), ...voidedEntries],
              lastSendBack: { by: 'version_update', reason: `File updated ${what}`, at: iso(now) },
            };
            await this._repo.setSetting(signoffChainKey(p.id), nextChain, accountId, now);
          }
          const replanned = await this._replanInPlace(locked, `deliverable updated ${what}; ${voidedCount} prior sign-off(s) and ${voidedDrafts} draft(s) voided`);
          version = replanned?.version ?? version;
          if ((chainCfg?.sequential || this._cfg.fixedChain) && replanned?.state === States.PENDING_SIGNOFF) {
            const freshArb = await this._repo.getLatestArbitration(p.id);
            const activeCfg = (await this._repo.getSetting(signoffChainKey(p.id))) ?? { sequential: true, order: this._reg.keys };
            if (freshArb) await this._ensureTurn(replanned, activeCfg, freshArb.id);
          }
        } else {
          const cleanOutcome = { ...(locked.outcome ?? {}) };
          delete cleanOutcome.replanPending;
          const cleared = await this._repo.updateProposal(p.id, locked.version, { outcome: Object.keys(cleanOutcome).length ? cleanOutcome : null });
          version = cleared.version;
        }
      } catch (e) {
        finishing = true;
        console.error(`ERROR version ${label} was bound to ${p.id} but voiding or re-planning failed; the sweeper finishes it: ${e?.message ?? e}`);
      }
      // a new version answers a send-back, so step 1 can review it.
      const sentBack = p.state === States.PENDING_SIGNOFF && (changed || !prev?.label) ? await this._repo.getSetting(signoffChainKey(p.id)).catch(() => null) : null;
      if (sentBack?.rework) version = (await this._endRework(caller, p.id, `new version ${label}`)) ?? version;
      this._boardCache?.clear();
      return { proposalId: p.id, version, label, url, previous: prev?.label ?? null, labelChanged, linkChanged, voidedCount, voidedDrafts, updatedAt: iso(now), ...(finishing ? { finishing: true } : {}) };
    });
  }

  async _isChain(proposalId) {
    if (this._cfg.fixedChain) return true;
    return Boolean((await this._repo.getSetting(signoffChainKey(proposalId)).catch(() => null))?.sequential);
  }

  /**
   * A write failed after sign-off was closed but before anything of substance was stored: open it again, so the person
   * can retry at once instead of waiting for the sweeper. Best effort; if this fails too, the sweeper plans it again.
   */
  async _reopenAfterFailure(p, locked, undo = null) {
    try {
      if (undo) await undo();
      await this._repo.updateProposal(p.id, locked.version, { outcome: p.outcome ?? null });
    } catch (e) {
      console.error(`ERROR could not reopen ${p.id} after a failed write: ${e?.message ?? e}`);
    }
  }
}
