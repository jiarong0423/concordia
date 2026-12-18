/** Opening a request, requirements and drafts, questions, evidence, reminders and changes to who takes part. One part of ConcordiaService (service.js puts the parts together); `this` is the service. */
import { createHash } from 'node:crypto';
import { ConcordiaError, Codes } from '../errors.js';
import { OPEN_STATES, States, assertTransition } from '../stateMachine.js';
import { chainKey as signoffChainKey, chainOrderAfter, activeChainDept } from '../chain.js';
import { humanUtc } from '../humanTime.js';
import { admitFreeText } from '../admission.js';
import { describeScope, planScope, applyToConstraints } from '../scope.js';
import { findOpenPoints } from '../openPoints.js';
import { SAMPLE_OPEN_POINTS } from '../sampleData.js';
import { blockerKind } from '../blockers.js';
import { routePeople } from '../approvers.js';
import { forgetCallCache } from '../callCache.js';
import * as S from '../schema.js';
import * as T from '../typedActions.js';
import { TYPES_BY_CAPABILITY, shortId, MINUTE, onBehalfKey, SYSTEM, partyWords, MAX_PER_DEPT, iso, ACTIVE_STATES, flagOn, TRUST, evidenceOf, CALLER, sentencesOf, sampleMark, openPointKey, DECISION, MAX_NOTIFY, nudgeKey, NUDGE_GAP_MS, TYPED_SENDS, summarize, formFields, lastReqKey, together } from './shared.js';

export const MAX_OPEN_QUESTIONS = 5;
/** The answer stored on a question withdrawn at once for being over the open limit: it never counts toward the total. */
export const QUESTION_WITHDRAWN = '(withdrawn: too many open questions)';
export const MAX_TOTAL_QUESTIONS = 25;
export const MAX_SCOPE_ATTEMPTS = 12;
export const MAX_REMINDERS_PER_PROPOSAL = 20;
export const MAX_OPEN_PER_CREATOR = 5;
export const MAX_OPEN_PER_ISSUE = 20;
/** Open proposals one person may have across the whole site (each one costs Forge SQL time and Jira comments). */
export const MAX_OPEN_PER_CREATOR_SITE = 15;
export const identity = (c) => `${c.type}:${c.type === 'required_check' ? c.key : ''}`;
/** A re-opened outcome with one more department that has sent or kept its requirements since. */
export const answeredBy = (outcome, dept) => ({ ...outcome, answered: [...new Set([...(outcome.answered ?? []), dept])] });
/** The same value whatever order its keys were stored in. */
export const stable = (v) => (Array.isArray(v) ? `[${v.map(stable).sort().join(',')}]` : v && typeof v === 'object' ? `{${Object.keys(v).sort().map((k) => `${k}:${stable(v[k])}`).join(',')}}` : JSON.stringify(v));
/** Whether a draft holds exactly what the department already has on file for that kind (and no other reason). */
export function sameAsSent(onFile, constraints, kind, rationale) {
  const types = TYPES_BY_CAPABILITY[kind] ?? [];
  const sent = (onFile.constraints ?? []).filter((c) => types.includes(c.type));
  const draft = S.parseConstraints(JSON.stringify(constraints));
  const reason = S.str({ rationale }, 'rationale', { required: false, max: 1000, free: true }) ?? '';
  return sent.length > 0 && stable(sent) === stable(draft) && (!reason || reason === (onFile.rationale ?? ''));
}
export const totalNudgeKey = (proposalId) => `nudgeTotal:${shortId(proposalId)}`;
export const evdCountKey = (proposalId) => `evdCount:${shortId(proposalId)}`;
/** One evidence link's id: the same proposal, check and link always give the same id (final review F5). */
export const evidenceId = (proposalId, check, url) => `evd_${createHash('sha256').update(`${proposalId}|${check}|${url}`).digest('hex').slice(0, 40)}`;
export const questionCountKey = (proposalId) => `qCount:${shortId(proposalId)}`;
export const scopeCountKey = (proposalId) => `scCount:${shortId(proposalId)}`;
export const OPEN_POINT_MARKS = Object.freeze(['settled', 'not-open', 'asked']);
/**
 * True when free text poses as a checked quote: it carries one of the reasons only Concordia writes for drafts made from
 * checked quotes, or a comment ref. Compared after NFKC, lower case, folding look-alike Greek and Cyrillic letters and
 * dropping everything but letters and digits (red team R4 L36: double spaces, NBSP, "(", "Source - ", U+2011 and a Greek
 * omicron got past a plain prefix match).
 */
export const CONFUSABLES = Object.freeze({ '\u03BF': 'o', '\u043E': 'o', '\u03B1': 'a', '\u0430': 'a', '\u03B5': 'e', '\u0435': 'e', '\u03B9': 'i', '\u0456': 'i', '\u0440': 'p', '\u03C1': 'p', '\u0441': 'c', '\u03F2': 'c', '\u0455': 's', '\u0443': 'y', '\u0445': 'x', '\u0442': 't', '\u043C': 'm', '\u043D': 'h', '\u0432': 'b', '\u043A': 'k' });
export function looksChecked(text) {
  if (typeof text !== 'string' || !text) return false;
  const t = text.normalize('NFKC').toLowerCase().replace(/./gu, (ch) => CONFUSABLES[ch] ?? ch);
  if (/fromacomment|fromthesamplecomment|prefilledbyai/.test(t.replace(/[^a-z0-9]/g, ''))) return true;
  return /c-?(?:\d{8}|undated)-?[0-9a-f]{10}/.test(t.replace(/[\u2010-\u2015\u2212]/g, '-').replace(/\s+/g, ''));
}
/** The role a send's record entry names. */
export const SENT_RE = /^ok · ([a-z0-9_]+)(?=[:\s]|$)/;

export class Intake {
  createProposal(caller, raw) {
    return this._run('create_proposal', caller, raw, async () => {
      const accountId = this._requireCaller(caller);
      const input = S.parseCreateProposal(raw, this._reg.keys);
      // The course team signs one role at a time in a fixed order, with every role in the chain.
      if (this._cfg.fixedChain) {
        const missing = this._reg.keys.filter((k) => !input.requiredDepts.includes(k));
        if (missing.length) {
          throw new ConcordiaError(Codes.SCHEMA, `this team has a fixed sign-off chain: every role must be included (missing ${this._deptNames(missing)})`);
        }
        input.sequential = true;
        input.requiredDepts = this._reg.sortKeys(input.requiredDepts);
      }
      await this._requireIssue(accountId, input.issueKey, { comment: true });
      let mine = await this._deptsOf(accountId);
      if (!input.requiredDepts.some((d) => mine.has(d))) mine = await this._freshDeptsOf(accountId);
      if (mine.size === 0) {
        throw new ConcordiaError(Codes.NOT_DEPT_MEMBER, 'caller is not a member of any Concordia department');
      }
      const isAdmin = Boolean(await this._directory.isAdmin?.(accountId));
      if (!isAdmin && !input.requiredDepts.some((d) => mine.has(d))) {
        throw new ConcordiaError(Codes.NOT_DEPT_MEMBER, 'you can only open a proposal that includes one of your own departments');
      }
      // A proposal must hang on a real issue. Only a definite "not found" refuses; a Jira outage must not stop the work.
      const known = await this._context.forIssue(input.issueKey, { departments: this._reg.keys }).catch(() => null);
      if (known?.httpStatus === 404) throw new ConcordiaError(Codes.NOT_FOUND, `Jira issue ${input.issueKey} was not found (or this app cannot see it)`, { issueKey: input.issueKey });
      const [onIssue, onSite] = await together([() => this._repo.listProposalsByIssue(input.issueKey), () => this._repo.listProposalsByState(OPEN_STATES)]);
      const openHere = onIssue.filter((x) => OPEN_STATES.includes(x.state));
      if (openHere.length >= MAX_OPEN_PER_ISSUE) throw new ConcordiaError(Codes.STATE_INVALID, `${input.issueKey} already has ${MAX_OPEN_PER_ISSUE} open proposals`);
      // Site-wide too: one person cannot open proposals without limit on many issues (quota and comment flooding, 2026-11-09).
      const mineSite = onSite.filter((x) => x.createdBy === accountId).length;
      if (mineSite >= MAX_OPEN_PER_CREATOR_SITE) throw new ConcordiaError(Codes.STATE_INVALID, `you already have ${MAX_OPEN_PER_CREATOR_SITE} open proposals on this site; finish, withdraw or escalate some first`);
      const mineOpen = openHere.filter((x) => x.createdBy === accountId);
      if (mineOpen.length >= MAX_OPEN_PER_CREATOR) {
        throw new ConcordiaError(Codes.STATE_INVALID, `you already have ${MAX_OPEN_PER_CREATOR} open proposals on ${input.issueKey}; finish or escalate one first`);
      }
      // Places are claimed atomically before anything is stored, against the open count just read (red team r4-4 P1-2:
      // staggered parallel creates got 8-10 open with a cap of 5). A claim lasts the short time a create takes, so
      // proposals that close later free their place by being counted no more.
      const tooMany = `too many open proposals (at most ${MAX_OPEN_PER_ISSUE} on an issue, ${MAX_OPEN_PER_CREATOR} of yours per issue and ${MAX_OPEN_PER_CREATOR_SITE} of yours on the site); finish, withdraw or escalate some first`;
      const openKeys = [];
      // One after the other: given back together, more parallel creates were refused below the limit (211 against 131 of 1,500 runs).
      const releaseOpen = async () => { for (const k of openKeys) await this._releaseSlot(k, accountId); };
      try {
        for (const [k, floor, max] of [[`opn:i:${shortId(input.issueKey)}`, openHere.length, MAX_OPEN_PER_ISSUE], [`opn:c:${shortId(`${input.issueKey}:${accountId}`)}`, mineOpen.length, MAX_OPEN_PER_CREATOR], [`opn:s:${shortId(accountId)}`, mineSite, MAX_OPEN_PER_CREATOR_SITE]]) {
          await this._claimOpenSlot(k, floor, max, accountId, tooMany);
          openKeys.push(k);
        }
      } catch (e) {
        await releaseOpen();
        throw e;
      }
      const now = this._clock();
      const p = {
        id: this._newId('prp'),
        issueKey: input.issueKey,
        title: input.title,
        summary: input.summary,
        requiredDepts: input.requiredDepts,
        state: States.COLLECTING,
        version: 1,
        round: 0,
        createdBy: accountId,
        createdAt: now,
        collectDueAt: now + (input.collectDeadlineMinutes ?? (await this._windows()).collectMinutes) * MINUTE,
        signoffDueAt: null,
        outcome: null,
        scopeRev: 0,
      };
      // The chain first: if the second write fails there is an unused setting, never a request without its order.
      if (input.sequential) {
        await this._repo.setSetting(signoffChainKey(p.id), { sequential: true, order: input.requiredDepts, voided: [] }, accountId, now);
      }
      if (this._cfg.fixedChain) {
        const ownOf = (id) => (this._directory.ownDeptsOf ? this._directory.ownDeptsOf(id) : this._directory.deptsOf(id));
        const own = await ownOf(accountId);
        if (!input.requiredDepts.some((d) => own.has(d))) {
          const openedFor = [];
          for (const d of (await this._repo.listDelegations(now)).filter((x) => x.toAccount === accountId)) {
            if ([...(await ownOf(d.fromAccount))].some((k) => this._policy.isCrossReview(k))) openedFor.push(d.fromAccount);
          }
          if (openedFor.length) await this._repo.setSetting(onBehalfKey(p.id), { openedFor }, SYSTEM.accountId, now);
        }
      }
      try {
        await this._repo.createProposal(p);
        this._rememberIssue(p);
      } finally {
        await releaseOpen(); // stored (or not): from now on the stored proposals are what counts
      }
      // Safety net for the narrow race the claims leave (a count read just before another create was stored): count
      // again now that this one is stored and discard it when over a limit.
      // The claims above already held the limits; a recount that cannot be read keeps the request rather than telling the
      // caller it failed while it is stored (r5 fault team create: listProposalsBy* failing after the write).
      let over = false;
      try {
        // One after the other on purpose: read together, 30 creates at once counted each other and left 3 open instead of 5.
        const mineAll = (await this._repo.listProposalsByState(OPEN_STATES)).filter((x) => x.createdBy === accountId);
        over = mineAll.length > MAX_OPEN_PER_CREATOR_SITE
          || mineAll.filter((x) => x.issueKey === input.issueKey).length > MAX_OPEN_PER_CREATOR
          || (await this._repo.listProposalsByIssue(input.issueKey)).filter((x) => OPEN_STATES.includes(x.state)).length > MAX_OPEN_PER_ISSUE;
      } catch (e) {
        console.error(`ERROR open-limit recount failed after ${p.id} was stored; kept (the claims held the limits): ${e?.message ?? e}`);
      }
      if (over) {
        // Tried again with a fresh version: a request over the limit must not stay open because one write failed (red team R4 E13).
        for (let attempt = 0; attempt < 3; attempt++) {
          try {
            const cur = attempt === 0 ? p : await this._repo.getProposal(p.id);
            if (!cur || !OPEN_STATES.includes(cur.state)) break;
            const gone = await this._repo.updateProposal(p.id, cur.version, { state: States.REJECTED, outcome: { discarded: true, reason: 'over the open-proposal limit' } });
            await this._audit(p.id, SYSTEM, 'transition', `${cur.state}→${States.REJECTED}: discarded: over the open-proposal limit`, gone?.version ?? null);
            break;
          } catch (e) {
            if (attempt === 2) console.error(`ERROR could not discard over-limit proposal ${p.id}: ${e?.message ?? e}`);
          }
        }
        throw new ConcordiaError(Codes.STATE_INVALID, tooMany);
      }
      // Proactive notice: the issue's Jira due date has already passed. Told once, when the proposal opens, to the person
      // who opened it (an @mention, so Jira notifies them), with what Concordia does about it.
      const due = known?.deadlineHint?.date;
      if (due && Date.parse(`${due}T23:59:00Z`) < now) {
        await this._notify(p, [accountId], `the Jira ${known.deadlineHint.from} of ${input.issueKey} (${due}) has already passed. "${p.title}" will be planned as soon as every ${partyWords(this._reg, 'department')}'s conditions allow; if there is a new deadline, update the due date in Jira and Concordia will plan toward it.`);
        await this._audit(p.id, SYSTEM, 'deadline_passed', `Jira ${known.deadlineHint.from} ${due} had passed when the proposal opened; the opener was told`, p.version);
      }
      await this._sideEffect(p.id, () =>
        this._jira.comment(p.issueKey, `Concordia proposal "${p.title}" opened. Waiting for: ${this._deptNames(p.requiredDepts)}.`),
      );
      await this._notify(p, await this._people(p.requiredDepts, { exclude: [accountId] }), `Action needed: submit your ${partyWords(this._reg, 'department')}'s conditions for "${p.title}" before ${humanUtc(p.collectDueAt)}.`);
      return { proposalId: p.id, state: p.state, version: p.version, requiredDepts: p.requiredDepts, ...(input.sequential ? { sequential: true, chainOrder: input.requiredDepts } : {}) };
    });
  }

  /**
   * `replaceTypes` is set by the typed submits only (never from caller input): a department that has two kinds of
   * condition (timing and checks) sends them apart, so one kind replaces only itself and the other stays (B3).
   */
  submitConstraints(caller, raw, { replaceTypes = null } = {}) {
    return this._run('submit_constraints', caller, raw, async () => {
      const accountId = this._requireCaller(caller);
      const input = S.parseSubmitConstraints(raw, this._reg.keys);
      await this._requireDept(accountId, input.dept);
      const p = await this._load(input.proposalId);
      this._requireState(p, States.COLLECTING);
      if (!p.requiredDepts.includes(input.dept)) {
        throw new ConcordiaError(Codes.STATE_INVALID, `${input.dept} is not a required department for this proposal`);
      }
      this._assertAllowed(input.dept, input.constraints);
      // Every submit path, not only drafts (red team R4 L36): a reason posing as a checked quote is accepted only when it is
      // the one Concordia wrote into this department's used draft (or one pre-filled under development 7.12.0).
      if (looksChecked(input.rationale) || looksChecked(raw?.rationale)) {
        const drafts = await this._repo.listDrafts(p.id, [input.dept]).catch(() => []);
        if (!drafts.some((d) => d.fields?.rationale === raw?.rationale || d.fields?.rationale === input.rationale)) throw new ConcordiaError(Codes.SCHEMA, 'this reason looks like a checked quote from a comment; suggest it with suggest-conditions-action instead, or write your own reason');
      }

      const existing = await this._repo.listConstraints(p.id);
      const allowedTypes = new Set((this._reg.get(input.dept)?.can ?? []).flatMap((c) => TYPES_BY_CAPABILITY[c] ?? []));
      const kept = replaceTypes
        ? (existing.find((e) => e.dept === input.dept)?.constraints ?? []).filter((c) => !replaceTypes.includes(c.type) && allowedTypes.has(c.type))
        : [];
      const mineNow = [...kept, ...input.constraints];
      if (mineNow.length > MAX_PER_DEPT) throw new ConcordiaError(Codes.SCHEMA, `a department may keep at most ${MAX_PER_DEPT} conditions`);
      const merged = [...existing.filter((e) => e.dept !== input.dept), { dept: input.dept, constraints: mineNow }];

      // Fail fast on hard conflicts before anything is stored (no tokens wasted on doomed negotiation).
      // With the Jira due date: preparation after the release counts back from it (otherwise a submission that cannot fit
      // was accepted and only the full plan failed).
      const ctx = await this._contextConstraints(p);
      const pre = await this._arbiter.arbitrate(await this._planInput(p, merged, ctx));
      if (pre.status === 'invalid') throw new ConcordiaError(Codes.SCHEMA, pre.error);
      if (pre.status === 'conflict' && pre.conflicts.some((c) => c.depts.length === 0 || c.depts.includes(input.dept))) {
        throw new ConcordiaError(Codes.HARD_CONFLICT, pre.explanation, { conflicts: pre.conflicts, relaxations: pre.relaxations ?? [] });
      }
      // The conflict may name other departments although this submission caused it: required checks add their hours to
      // every plan, so the department asking for them never shows up in the conflicting group (Pre-Admission Feasibility Check: Security's pen test
      // made the plan impossible, was accepted, and the proposal ended in a dead end). Without this submission it fit?
      // Then it is this submission that does not fit.
      if (pre.status === 'conflict') {
        const before = existing.filter((e) => e.dept !== input.dept);
        const without = before.length ? await this._arbiter.arbitrate(await this._planInput(p, before, ctx)) : { status: 'resolved' };
        if (without.status !== 'conflict') {
          throw new ConcordiaError(Codes.HARD_CONFLICT, `With ${input.dept}'s conditions no plan fits any more: ${pre.explanation}`, { conflicts: [{ depts: [input.dept, ...new Set(pre.conflicts.flatMap((c) => c.depts))], reason: `${input.dept}'s conditions (for example the hours its checks take) leave no room for the others' hard conditions` }], relaxations: pre.relaxations ?? [] });
        }
      }

      const updated = await this._repo.updateProposal(p.id, input.expectedVersion, p.outcome?.reopened ? { outcome: answeredBy(p.outcome, input.dept) } : {});
      await this._repo.upsertConstraints({
        proposalId: p.id,
        dept: input.dept,
        constraints: mineNow,
        rationale: input.rationale,
        submittedBy: accountId,
        version: updated.version,
      });
      if (await this._isChain(p.id)) await this._keepLastRequirement(input.dept, mineNow, accountId);
      // Every submit path scores the AI suggestions this department used (red team R1 L10: submit-constraints skipped it).
      await this._scoreSubmission(caller, p, input.dept, input.constraints).catch((e) => console.error(`ERROR AI scoring after a submission failed: ${e?.message ?? e}`));

      // Decide from what is stored NOW, not from the snapshot read above: two departments submitting at the same
      // moment must not each believe the other is still missing (then nobody would arbitrate).
      // Stored from here on: a failed read or plan is logged and the caller is told the condition is in; the sweeper makes
      // the plan once everything is in (r5 fault team submit_*: E_INTERNAL with the condition stored).
      const later = (e) => {
        console.error(`ERROR ${input.dept}'s condition on ${p.id} is stored but the next step failed; the sweeper plans it: ${e?.message ?? e}`);
        return { accepted: true, proposalId: p.id, version: updated.version, pendingDepts: null, planning: 'the plan is made by the next sweep' };
      };
      let have;
      try { have = new Set((await this._repo.listConstraints(p.id)).map((x) => x.dept)); } catch (e) { return later(e); }
      const pendingDepts = p.requiredDepts.filter((d) => !have.has(d));
      if (pendingDepts.length > 0) {
        return { accepted: true, proposalId: p.id, version: updated.version, pendingDepts };
      }
      // Re-opened: every department may still change its condition until the window ends; the plan is made then.
      if (p.outcome?.reopened && this._clock() <= p.collectDueAt) {
        return { accepted: true, proposalId: p.id, version: updated.version, pendingDepts: [], plannedAt: iso(p.collectDueAt), note: partyWords(this._reg, `Re-opened: departments can change their conditions until ${humanUtc(p.collectDueAt)}; Concordia plans again then.`) };
      }
      try { return await this._arbitrateWhenComplete(p.id); } catch (e) { return later(e); }
    });
  }

  /** A department asks another department a question; it shows up in their pending list until answered. */
  askDepartment(caller, raw) {
    return this._run('ask_department', caller, raw, async () => {
      const accountId = this._requireCaller(caller);
      const input = S.parseAsk(raw, this._reg.keys);
      await this._requireDept(accountId, input.fromDept);
      if (input.fromDept === input.toDept) throw new ConcordiaError(Codes.SCHEMA, '`toDept` must be a different department');
      const p = await this._load(input.proposalId);
      if (!ACTIVE_STATES.includes(p.state)) throw new ConcordiaError(Codes.STATE_INVALID, `proposal is ${p.state}; questions can only be asked while departments are still working on it`, { state: p.state });
      for (const d of [input.fromDept, input.toDept]) {
        this._requirePartOf(p, d);
      }
      const mine = await this._repo.listRequests({ proposalId: p.id, fromDept: input.fromDept, status: 'OPEN', kind: 'clarify' });
      if (mine.length >= MAX_OPEN_QUESTIONS) {
        throw new ConcordiaError(Codes.STATE_INVALID, `${input.fromDept} already has ${MAX_OPEN_QUESTIONS} unanswered questions on this proposal`);
      }
      // Questions withdrawn at once for being over the open limit are not counted (red team r4-4 P1-4: a burst burned the total).
      const allClarify = (await this._repo.listRequests({ proposalId: p.id, kind: 'clarify' })).filter((x) => x.answer !== QUESTION_WITHDRAWN);
      const qFull = `this proposal already has ${MAX_TOTAL_QUESTIONS} questions in total`;
      if (allClarify.length >= MAX_TOTAL_QUESTIONS) throw new ConcordiaError(Codes.STATE_INVALID, qFull);
      // The open limit of this role claimed atomically before anything is stored, so a burst is refused before it leaves
      // records behind (red team r4-4 P1-4); the recount after the store below stays as a safety net.
      const openKey = `qo:${shortId(`${p.id}:${input.fromDept}`)}`;
      await this._claimOpenSlot(openKey, mine.length, MAX_OPEN_QUESTIONS, accountId, `${input.fromDept} already has ${MAX_OPEN_QUESTIONS} unanswered questions on this proposal`);
      // Counted and claimed atomically before writing: of several asked at once, only those that fit are kept.
      await this._claimSlot(questionCountKey(p.id), allClarify.length, MAX_TOTAL_QUESTIONS, accountId, qFull);
      const r = {
        id: this._newId('req'),
        proposalId: p.id,
        kind: 'clarify',
        fromDept: input.fromDept,
        toDept: input.toDept,
        refId: null,
        body: input.question,
        status: 'OPEN',
        dueAt: p.state === States.COLLECTING ? p.collectDueAt : p.signoffDueAt,
        createdAt: this._clock(),
        resolvedAt: null,
        resolvedBy: null,
        answer: null,
      };
      // A write that landed but answered with an error is a success, and a store that answers "not created" stored nothing:
      // either way the caller is told what is really stored (r5 red team Q-FAIL-create-after-write, fault team ask =false).
      let stored;
      try {
        stored = await this._repo.createRequestIfAbsent(r);
      } catch (e) {
        stored = await this._repo.getRequest?.(r.id).then((x) => Boolean(x)).catch(() => false);
        if (!stored) {
          await this._releaseSlot(questionCountKey(p.id), accountId);
          await this._releaseSlot(openKey, accountId);
          throw e;
        }
        console.error(`ERROR question ${r.id} was stored but the store answered with an error: ${e?.message ?? e}`);
      }
      if (stored === false) {
        await this._releaseSlot(questionCountKey(p.id), accountId);
        await this._releaseSlot(openKey, accountId);
        throw new ConcordiaError(Codes.INTERNAL, 'the question could not be stored; try again');
      }
      // Several asked at the same moment each passed the open count above: count again now this one is stored and withdraw
      // it when the role is over the limit (red team R4 E04: 12 open questions from one role, limit 5). A question that stays
      // saw at most the limit when it counted, and the last of those to count saw every other one that stays, so no more
      // than the limit can stay; at the same moment a few more than needed may be refused, and can simply be asked again.
      const openNow = await this._repo.listRequests({ proposalId: p.id, fromDept: input.fromDept, status: 'OPEN', kind: 'clarify' });
      await this._releaseSlot(openKey, accountId); // stored: from now on the stored question is what counts
      if (openNow.length > MAX_OPEN_QUESTIONS) {
        const withdrawn = await this._repo.resolveRequest(r.id, { status: 'DONE', answer: QUESTION_WITHDRAWN, resolvedBy: 'system', resolvedAt: this._clock() }).catch((e) => { console.error(`ERROR over-limit question ${r.id} could not be closed: ${e?.message ?? e}`); return false; });
        if (withdrawn) await this._releaseSlot(questionCountKey(p.id), accountId); // its place in the total is given back
        throw new ConcordiaError(Codes.STATE_INVALID, `${input.fromDept} already has ${MAX_OPEN_QUESTIONS} unanswered questions on this proposal`);
      }
      await this._notify(p, await this._people([input.toDept], { exclude: [accountId] }), `${this._deptNames([input.fromDept])} asks ${this._deptNames([input.toDept])} about "${p.title}": ${input.question}`);
      return { proposalId: p.id, requestId: r.id, status: 'OPEN', to: input.toDept, version: p.version };
    });
  }

  /** The asked department answers. Only a member of that department, and only once. */
  answerRequest(caller, raw) {
    return this._run('answer_request', caller, raw, async () => {
      const accountId = this._requireCaller(caller);
      const input = S.parseAnswer(raw);
      const r = await this._repo.getRequest(input.requestId);
      if (!r) throw new ConcordiaError(Codes.NOT_FOUND, `request ${input.requestId} not found`);
      if (r.kind !== 'clarify') throw new ConcordiaError(Codes.STATE_INVALID, 'only questions can be answered; submit constraints or sign off instead');
      await this._requireDept(accountId, r.toDept);
      const done = await this._repo.resolveRequest(r.id, { status: 'DONE', answer: input.answer, resolvedBy: accountId, resolvedAt: this._clock() });
      if (!done) throw new ConcordiaError(Codes.STATE_INVALID, 'this request is already closed');
      return { proposalId: r.proposalId, requestId: r.id, status: 'DONE' };
    });
  }

  /** Typed submit: builds constraints from native inputs, then uses the normal submit path. */
  submitTyped(tool, caller, raw) {
    return this._run(tool, caller, raw, async () => {
      const accountId = this._requireCaller(caller);
      const catalogue = this._cfg.checks.map((c) => c.key);
      const built =
        tool === 'submit_release_window'
          ? T.buildReleaseWindow(raw)
          : tool === 'submit_required_checks'
            ? T.buildRequiredChecks(raw, catalogue)
            : tool === 'submit_review_requirement'
              ? T.buildReviewRequirement(raw)
              : null;
      if (!built) throw new ConcordiaError(Codes.SCHEMA, `unknown typed tool ${tool}`);
      const dept = await this._actingDept(accountId, raw?.dept, (d) => this._reg.can(d, built.capability), `use ${tool.replaceAll('_', '-')}`);
      // Approve in advance (2026-11-09 flow optimisation): the person says the plan counts as approved by them when it meets
      // their department's conditions. Recorded for this round only; never for a department a person must confirm (Legal).
      // Only a person in the panel approves in advance, and only a submit that goes through keeps it (red team r4-6: a refused
      // agent submit left the advance approval behind, and it later became a final approval).
      const wantsAuto = caller?.channel === 'ui' && flagOn(raw?.autoApprove);
      const preKey = `preapprove:${built.proposalId}:${dept}`;
      // In a sign-off chain each step is signed in its turn, so nothing is approved in advance.
      const chained = wantsAuto && Boolean((await this._repo.getSetting(signoffChainKey(built.proposalId)).catch(() => null))?.sequential);
      let wrote = false;
      if (wantsAuto && !chained && !this._reg.humanConfirm(dept) && !(await this._routeFor(dept))) {
        const p0 = await this._load(built.proposalId);
        await this._repo.setSetting(preKey, { accountId, round: p0.round }, accountId, this._clock());
        wrote = true;
      } else if (await this._repo.getSetting(preKey).catch(() => null)) {
        // Sent again without it: an earlier advance approval no longer stands.
        await this._repo.setSetting(preKey, null, accountId, this._clock());
      }
      let result;
      try {
        result = await this.submitConstraints(caller, {
          proposalId: built.proposalId,
          dept,
          expectedVersion: built.expectedVersion,
          constraintsJson: JSON.stringify(built.constraints),
          rationale: built.rationale,
        }, { replaceTypes: TYPES_BY_CAPABILITY[built.capability] });
      } catch (e) {
        if (wrote) await this._repo.setSetting(preKey, null, accountId, this._clock()).catch((e2) => console.error(`ERROR advance approval could not be cleared after a refused submit: ${e2?.message ?? e2}`));
        throw e;
      }
      await this._repo.deleteDraft(built.proposalId, dept, built.capability).catch((e) => console.error(`ERROR sent draft could not be cleared: ${e?.message ?? e}`)); // what was staged has now been sent
      return result;
    });
  }

  /**
   * A department asked again by a re-opened request says "what we sent still stands" (2026-12-01 review, P0-1). It is
   * recorded and clears that department's to-do. It changes no requirement, plans nothing early and approves nothing:
   * the plan is still made when the window ends. A person of that department, in the panel, only.
   */
  keepRequirements(caller, raw) {
    return this._run('keep_requirements', caller, raw, async () => {
      const accountId = this._requireCaller(caller);
      this._requirePanel(caller, 'a person keeps requirements in the Concordia panel');
      const { proposalId } = S.parseProposalRef(raw);
      const dept = S.str(raw, 'dept', { max: 20 });
      const expectedVersion = S.int(raw, 'expectedVersion', { min: 1 });
      if (!this._reg.has(dept)) throw new ConcordiaError(Codes.SCHEMA, `\`dept\` must be one of ${this._reg.keys.join(', ')}`);
      await this._requireDept(accountId, dept);
      const p = await this._load(proposalId);
      this._requireState(p, States.COLLECTING);
      if (!p.outcome?.reopened) throw new ConcordiaError(Codes.STATE_INVALID, 'only a re-opened request asks a department to keep or change what it sent');
      if (!p.requiredDepts.includes(dept)) throw new ConcordiaError(Codes.STATE_INVALID, `${dept} is not a required department for this proposal`);
      if (!(await this._repo.listConstraints(p.id)).some((x) => x.dept === dept)) throw new ConcordiaError(Codes.STATE_INVALID, `${this._deptNames([dept])} has nothing on file to keep: send its requirements instead`);
      const plannedAt = iso(p.collectDueAt);
      if (p.outcome.answered?.includes(dept)) return { proposalId: p.id, dept, state: p.state, version: p.version, kept: true, duplicate: true, plannedAt };
      const done = await this._repo.updateProposal(p.id, expectedVersion, { outcome: answeredBy(p.outcome, dept) });
      return { proposalId: p.id, dept, state: p.state, version: done.version, kept: true, plannedAt };
    });
  }

  /**
   * Keep a department's work in progress on the server. It survives page reloads, an agent conversation being reset,
   * a new arbitration round and a scope change; only submitting or discarding it removes it. A draft is checked with
   * exactly the rules of the real submit, so a saved draft can always be submitted as it is.
   */
  saveDraft(caller, raw) {
    return this._run('save_draft', caller, raw, async () => {
      const accountId = this._requireCaller(caller);
      const input = S.parseDraftRef(raw);
      const p = await this._load(input.proposalId);
      this._requireState(p, States.COLLECTING);
      const dept = await this._actingDept(accountId, raw?.dept, (d) => this._reg.can(d, input.kind), `keep a ${input.kind.replaceAll('_', ' ')} draft`);
      this._requirePartOf(p, dept);
      const fields = T.draftFields(input.kind, raw);
      const built = T.buildByKind(input.kind, { ...fields, proposalId: p.id, expectedVersion: 1 }, this._cfg.checks.map((c) => c.key)); // validate only
      if (typeof fields.rationale === 'string') fields.rationale = admitFreeText(fields.rationale.trim(), 'rationale').text;
      // Only a suggestion that passed the quote check may say it came from a comment (red team R3 L30): a reason in that
      // form, or one naming a comment ref, is accepted only when it is the one the used draft (or one pre-filled under development 7.12.0) already has.
      const prior = await this._repo.getDraft(p.id, dept, input.kind);
      if (looksChecked(fields.rationale) && fields.rationale !== prior?.fields?.rationale) {
        throw new ConcordiaError(Codes.SCHEMA, 'this reason looks like a checked quote from a comment; suggest it with suggest-conditions-action instead, or write your own reason');
      }
      // A department that switched its AI suggestions off (or has them paused) also gets no drafts from assistants: the
      // switch would otherwise be bypassed by saving a draft (live measurement 2026-11-22). People in the panel still can.
      if (caller?.channel !== 'ui') {
        const t = await this._trust(await this._scopeOf(p, dept, input.kind));
        if (t.off || t.paused) throw new ConcordiaError(Codes.STATE_INVALID, `AI suggestions for ${this._reg.get(dept)?.name ?? dept} are ${t.off ? 'switched off' : 'paused'}, so assistants do not keep drafts for it; a person can fill the form in the Concordia panel`);
      }
      // A draft that only repeats what the department already sent is not kept: a save arriving just after the send would
      // otherwise put the form back as if nothing had been sent (2026-12-01 review, P0-2). An older, different draft of
      // the same kind goes with it, because the person has returned to what is on file.
      const onFile = (await this._repo.listConstraints(p.id)).find((x) => x.dept === dept);
      if (onFile && sameAsSent(onFile, built.constraints, input.kind, fields.rationale)) {
        if (await this._repo.deleteDraft(p.id, dept, input.kind)) await this._markChanged('draft');
        return { proposalId: p.id, dept, kind: input.kind, saved: false, alreadySent: true, note: partyWords(this._reg, 'This is what the department already sent, so no draft is kept.') };
      }
      await this._repo.upsertDraft({ proposalId: p.id, dept, kind: input.kind, fields, updatedBy: accountId, updatedAt: this._clock() });
      await this._markChanged('draft'); // drafts are not audited, but cached boards must not show the old one
      return { proposalId: p.id, dept, kind: input.kind, saved: true, note: 'Draft saved. It stays until it is submitted or discarded.' };
    });
  }

  getDrafts(caller, raw) {
    return this._run('get_drafts', caller, raw, async () => {
      const accountId = this._requireCaller(caller);
      const { proposalId } = S.parseProposalRef(raw);
      const p = await this._load(proposalId);
      const mine = [...(await this._deptsOf(accountId))].filter((d) => p.requiredDepts.includes(d));
      const want = raw?.dept ? mine.filter((d) => d === raw.dept) : mine;
      const rows = want.length ? await this._repo.listDrafts(p.id, want) : [];
      return { proposalId: p.id, drafts: rows.map((d) => ({ dept: d.dept, kind: d.kind, fields: d.fields, updatedBy: d.updatedBy, updatedAt: iso(d.updatedAt) })) };
    });
  }

  discardDraft(caller, raw) {
    return this._run('discard_draft', caller, raw, async () => {
      const accountId = this._requireCaller(caller);
      const input = S.parseDraftRef(raw);
      const dept = await this._actingDept(accountId, raw?.dept, (d) => this._reg.can(d, input.kind), `discard a ${input.kind.replaceAll('_', ' ')} draft`);
      // Only a department that takes part in this proposal has drafts on it (red team suggestion, 2026-11-09).
      const p = await this._load(input.proposalId);
      this._requirePartOf(p, dept);
      const discarded = await this._repo.deleteDraft(input.proposalId, dept, input.kind);
      // A draft made from a suggestion (used by a person, or pre-filled under development 7.12.0) and thrown away: +1 for the verified quote, −1 not used.
      // One person's discard is one event per scope (like a send): +1 −1, counted as not used.
      let first = null;
      for (const x of (await this._suggestionsOf(p)).filter((y) => (y.status === 'prefilled' || y.status === 'adopted') && y.dept === dept && y.kind === input.kind)) {
        if (await this._moveSuggestion(p, x.id, ['prefilled', 'adopted'], { status: 'dismissed', dismissedBy: accountId, dismissedAt: this._clock() }, accountId) && x.own !== false) first ??= x;
      }
      if (first) await this._trustEvent(caller, p, await this._scopeOf(p, dept, input.kind), { delta: TRUST.verified + TRUST.dismissed, why: 'quote verified (+1); a person discarded the draft made from it (−1)', checked: 'failed', evidence: evidenceOf(first) });
      await this._markChanged('draft');
      return { proposalId: input.proposalId, dept, kind: input.kind, discarded };
    });
  }

  /** Send the staged draft through the normal typed submit (same checks, same audit). */
  submitDraft(caller, raw) {
    return this._run('submit_draft', caller, raw, async () => {
      const accountId = this._requireCaller(caller);
      const input = S.parseDraftRef(raw);
      const dept = await this._actingDept(accountId, raw?.dept, (d) => this._reg.can(d, input.kind), `submit a ${input.kind.replaceAll('_', ' ')} draft`);
      const draft = await this._repo.getDraft(input.proposalId, dept, input.kind);
      if (!draft) throw new ConcordiaError(Codes.NOT_FOUND, `no ${input.kind} draft for ${dept} on this proposal`);
      const tool = { release_window: 'submit_release_window', required_checks: 'submit_required_checks', review_requirement: 'submit_review_requirement' }[input.kind];
      return this.submitTyped(tool, caller, { ...draft.fields, proposalId: input.proposalId, dept, expectedVersion: raw?.expectedVersion });
    });
  }

  /** Read-only list of the checks a department may require. */
  listCheckCatalogue(caller, raw) {
    return this._run('list_check_catalogue', caller, raw, async () => {
      const accountId = this._requireCaller(caller);
      const mine = await this._deptsOf(accountId);
      if (mine.size === 0) throw new ConcordiaError(Codes.NOT_DEPT_MEMBER, 'caller is not a member of any Concordia department');
      const offered = this._cfg.offeredChecks;
      return { checks: this._cfg.checks.filter((c) => !offered || offered.includes(c.key)).map((c) => ({ key: c.key, duration_hours: c.duration_hours })) };
    });
  }

  /** A team change in the words people use: role and check names, never their keys. */
  _scopeWords(change) {
    const check = (k) => this._cfg.checks?.find((c) => c.key === k)?.name ?? k;
    return describeScope({ ...change, moves: change.moves.map((m) => ({ ...m, check: check(m.check) })) }, (d) => this._deptNames([d]));
  }

  /**
   * Points the issue's comments raise and leave open, read now as the person asking (so Jira's own permissions decide
   * what is seen), less the ones someone has marked. The sample proposal shows one example written for it.
   */
  async _openPoints(p) {
    let source = 'unavailable';
    let found = [];
    try {
      const ctx = await this._context.forIssue(p.issueKey, { departments: this._reg.keys });
      const r = await this._issueComments(CALLER.getStore(), ctx);
      source = r.source;
      found = findOpenPoints(r.comments.map((c) => ({ ref: c.ref, at: c.at ?? null, sentences: sentencesOf(c.text, c.truncated) })), this._reg.keys.map((k) => this._reg.get(k)));
    } catch (e) {
      console.error(`ERROR open points could not be read for ${p.id}: ${e?.message ?? e}`);
    }
    if (await this._repo.getSetting(sampleMark(p.id))) {
      const sample = SAMPLE_OPEN_POINTS.filter((x) => p.requiredDepts.includes(x.dept)).map((x) => ({ ...x, commentRef: null, commentAt: null, sample: true }));
      found = [...found, ...sample];
    }
    const out = [];
    for (const x of found) {
      const id = shortId(x.quote);
      if (!(await this._repo.getSetting(openPointKey(p.id, id)))) out.push({ id, sample: false, ...x });
    }
    return { source, points: out };
  }

  /** A person marks an open point: settled, not really open, or turned into a question. Only from the panel. */
  settleOpenPoint(caller, raw) {
    return this._run('settle_open_point', caller, raw, async () => {
      const accountId = this._requireCaller(caller);
      this._requirePanel(caller, 'a person marks open points in the Concordia panel');
      const { proposalId } = S.parseProposalRef(raw);
      const pointId = S.str(raw, 'pointId', { max: 12, pattern: /^[0-9a-f]{12}$/ });
      const how = S.str(raw, 'how', { max: 10 });
      if (!OPEN_POINT_MARKS.includes(how)) throw new ConcordiaError(Codes.SCHEMA, `\`how\` must be one of ${OPEN_POINT_MARKS.join(', ')}`);
      const p = await this._load(proposalId);
      if (!OPEN_STATES.includes(p.state)) throw new ConcordiaError(Codes.STATE_INVALID, 'this proposal is closed');
      await this._requireViewer(p, accountId);
      const point = (await this._openPoints(p)).points.find((x) => x.id === pointId);
      if (!point) throw new ConcordiaError(Codes.NOT_FOUND, 'that point is no longer open: the comment changed, or someone already marked it');
      const [mine, decider] = await Promise.all([this._deptsOf(accountId), this._directory.isDecider(accountId)]);
      if (!(p.createdBy === accountId || mine.has(point.dept) || decider)) throw new ConcordiaError(Codes.NOT_DEPT_MEMBER, `only ${point.dept}, the person who opened the proposal or a decision-maker can mark this`);
      if (!(await this._repo.casSetting(openPointKey(p.id, pointId), null, { how, by: accountId, at: this._clock() }, accountId, this._clock()))) throw new ConcordiaError(Codes.STATE_INVALID, 'someone already marked it');
      await this._markChanged('open-point');
      return { proposalId: p.id, pointId, dept: point.dept, how };
    });
  }

  /**
   * One person reminds one department that still owes an answer (never one that has answered). Only from the panel: an
   * assistant may draft the words, a person sends them. At most one per department and proposal in NUDGE_GAP_MS.
   * When nobody is listed for the department, the administrators are told instead.
   */
  sendReminder(caller, raw) {
    return this._run('send_reminder', caller, raw, async () => {
      const accountId = this._requireCaller(caller);
      this._requirePanel(caller, 'a person sends reminders in the Concordia panel');
      const { proposalId } = S.parseProposalRef(raw);
      const dept = S.str(raw, 'dept', { max: 20 });
      // Braces are taken out BEFORE the free-text gate: removing them afterwards could join a split key or a split
      // instruction back together past the filter (red team r4-1 E01/E02).
      const input = { ...raw, message: typeof raw?.message === 'string' ? raw.message.replace(/[{}]/g, '') : raw?.message };
      const message = S.str(input, 'message', { max: 600, free: true });
      const forDecision = dept === DECISION; // a request that waits for a person: those who can decide are reminded
      if (!forDecision && !this._reg.has(dept)) throw new ConcordiaError(Codes.SCHEMA, `\`dept\` must be one of ${this._reg.keys.join(', ')}, or ${DECISION}`);
      const p = await this._load(proposalId);
      if (!OPEN_STATES.includes(p.state)) throw new ConcordiaError(Codes.STATE_INVALID, 'this proposal is closed');
      const [mine, decider, admin] = await Promise.all([this._deptsOf(accountId), this._directory.isDecider(accountId), this._directory.isAdmin?.(accountId)]);
      if (!(p.createdBy === accountId || p.requiredDepts.some((d) => mine.has(d)) || decider || admin)) throw new ConcordiaError(Codes.NOT_PARTICIPANT, 'only people on this proposal can send a reminder');
      let route = null;
      let alsoOther = false; // the department owes something besides the approval too
      if (forDecision) {
        if (p.state !== States.ESCALATED) throw new ConcordiaError(Codes.STATE_INVALID, 'this proposal waits for no decision, so no reminder is sent');
      } else {
        const owed = (await this._repo.listRequests({ proposalId: p.id, status: 'OPEN' })).filter((r) => r.toDept === dept && blockerKind(r.kind, false));
        if (!owed.length) throw new ConcordiaError(Codes.STATE_INVALID, `${dept} owes nothing on this proposal, so no reminder is sent`);
        if (owed.some((r) => r.kind === 'sign_off')) route = await this._routeFor(dept);
        alsoOther = owed.some((r) => r.kind !== 'sign_off');
      }
      const members = forDecision ? (await this._decisionPeople(p, accountId)).closers
        : !route ? await this._membersOrNull(dept)
          : [...new Set([...routePeople(route), ...(alsoOther ? (await this._membersOrNull(dept)) ?? [] : [])])];
      if (members === null) throw new ConcordiaError(Codes.INTERNAL, 'the people in this department could not be looked up; try again');
      const toAdmins = members.length === 0;
      const pool = toAdmins ? await this._helperIds() : members;
      let recipients = pool.filter((a) => a !== accountId).slice(0, MAX_NOTIFY);
      const isMarkedSample = Boolean(await this._repo.getSetting(sampleMark(p.id)).catch(() => null));
      const toSelf = !recipients.length && isMarkedSample && pool.includes(accountId);
      if (toSelf) recipients = [accountId];
      if (!recipients.length) throw new ConcordiaError(Codes.STATE_INVALID, 'there is nobody else to remind');
      const now = this._clock();
      const key = nudgeKey(p.id, dept);
      const before = await this._repo.getSettingRaw(key);
      const last = before === null ? null : JSON.parse(before).at;
      if (last != null && now - last < NUDGE_GAP_MS) throw new ConcordiaError(Codes.STATE_INVALID, `reminded recently; the next one can be sent after ${iso(last + NUDGE_GAP_MS)}`);
      // Total reminders per proposal cap (atomic CAS before cooldown claim & Jira notify). A damaged counter reads as 0.
      const totalKey = totalNudgeKey(p.id);
      await this._claimSlot(totalKey, 0, MAX_REMINDERS_PER_PROPOSAL, accountId, `this proposal already sent ${MAX_REMINDERS_PER_PROPOSAL} reminders in total`);
      // Claimed before sending: of two people pressing at once only one sends. A failed claim gives the place in the
      // total back (r5 red team NUDGE-FAIL-cooldown-cas: the total grew with no reminder sent).
      let claimedCooldown = false;
      try {
        claimedCooldown = await this._repo.casSetting(key, before, { at: now, by: accountId }, accountId, now);
      } catch (e) {
        await this._releaseSlot(totalKey, accountId);
        throw e;
      }
      if (!claimedCooldown) {
        await this._releaseSlot(totalKey, accountId);
        throw new ConcordiaError(Codes.STATE_INVALID, 'someone else is sending this reminder');
      }
      const sender = (await this._names([accountId]))[accountId];
      try {
        await this._jira.notify?.(p.issueKey, recipients, `Reminder${sender ? ` from ${sender}` : ''} about "${p.title}": ${message}`);
      } catch (e) {
        await this._repo.setSetting(key, { at: last ?? 0, by: accountId }, accountId, now).catch((e2) => console.error(`ERROR reminder cooldown could not be reset for ${p.id}: ${e2?.message ?? e2}`)); // not sent: it can be tried again
        await this._releaseSlot(totalKey, accountId);
        console.error(`ERROR reminder could not be posted for ${p.id}: ${e?.message ?? e}`);
        throw new ConcordiaError(Codes.INTERNAL, 'Jira did not take the reminder, so nothing was sent; try again');
      }
      await this._markChanged('reminder');
      return { proposalId: p.id, dept, notified: recipients.length, toAdmins, ...(toSelf ? { toSelf: true } : {}) };
    });
  }

  /**
   * The department that required a check attaches a link to where its result can be seen. Links are append-only: they
   * are added to the record, never edited, and the audit chain notes who added which link and when.
   */
  attachEvidence(caller, raw) {
    return this._run('attach_evidence', caller, raw, async () => {
      const accountId = this._requireCaller(caller);
      const input = S.parseEvidence(raw);
      const p = await this._load(input.proposalId);
      const rows = await this._repo.listConstraints(p.id);
      const mine = await this._deptsOf(accountId);
      let dept;
      if (input.check === 'review_note') {
        const candidates = p.requiredDepts.filter((d) => mine.has(d));
        dept = raw?.dept ? raw.dept : candidates[0];
        if (!dept || !p.requiredDepts.includes(dept) || !mine.has(dept)) {
          throw new ConcordiaError(Codes.NOT_DEPT_MEMBER, 'only a participating role on this proposal can attach review_note evidence');
        }
      } else {
        const owners = rows.filter((r) => r.constraints.some((c) => c.type === 'required_check' && c.key === input.check)).map((r) => r.dept);
        if (!owners.length) throw new ConcordiaError(Codes.NOT_FOUND, `${input.check} is not a required check on this proposal`);
        dept = raw?.dept ? raw.dept : owners.find((d) => mine.has(d));
        if (!dept || !owners.includes(dept) || !mine.has(dept)) throw new ConcordiaError(Codes.NOT_DEPT_MEMBER, `only the department that required ${input.check} (${owners.join(', ')}) can attach evidence for it`);
      }
      const existing = await this._repo.listEvidence(p.id);
      if (existing.length >= 100) throw new ConcordiaError(Codes.STATE_INVALID, 'at most 100 evidence links per proposal');
      if (existing.some((e) => e.check === input.check && e.url === input.url)) return { proposalId: p.id, check: input.check, dept, url: input.url, duplicate: true };
      // Atomic CAS counter prevents simultaneous calls from exceeding 100 links per proposal. A damaged counter reads as
      // the links stored, not as an error (r5 red team EV-CORRUPT-null: a stored JSON null refused every attachment).
      const cntKey = evdCountKey(p.id);
      // The same link for the same check is claimed for the time one call takes: calls made at the same moment store it
      // once (r5 red team EV-DUP: five parallel calls stored it five times).
      const sameKey = `evdu:${p.id}:${shortId(`${input.check}|${input.url}`)}`;
      await this._claimOnce(sameKey, accountId, 'this link is being attached at this moment; refresh to see it');
      try {
      try {
        await this._claimSlot(cntKey, existing.length, 100, accountId, 'at most 100 evidence links per proposal');
      } catch (e) {
        await this._releaseSlot(sameKey, accountId);
        throw e;
      }
      // Read again under the claim: a call that finished a moment ago may already have attached this very link.
      forgetCallCache();
      if ((await this._repo.listEvidence(p.id).catch(() => [])).some((e) => e.check === input.check && e.url === input.url)) {
        await this._releaseSlot(cntKey, accountId);
        return { proposalId: p.id, check: input.check, dept, url: input.url, duplicate: true };
      }
      // The id comes from the proposal, the check and the link, so the store itself keeps one copy: a second write of the
      // same link, from another function instance at the same moment, fails on the unique id (final review F5).
      const evId = evidenceId(p.id, input.check, input.url);
      const addedAt = this._clock();
      try {
        await this._repo.addEvidence({ id: evId, proposalId: p.id, check: input.check, dept, url: input.url, note: input.note, addedBy: accountId, addedAt });
      } catch (e) {
        // A write that landed but answered with an error is a success, not a stray link (r5 red team EV-FAIL-add-after-write);
        // the same id stored by another call is a duplicate.
        const stored = await this._repo.listEvidence(p.id).then((all) => all.find((x) => x.id === evId) ?? null).catch(() => null);
        if (stored && !(stored.addedBy === accountId && stored.addedAt === addedAt)) {
          await this._releaseSlot(cntKey, accountId);
          return { proposalId: p.id, check: input.check, dept, url: input.url, duplicate: true };
        }
        const landed = Boolean(stored);
        if (!landed) {
          // Not stored: the place is given back (red team R4 E06: 100 failed writes used up every place with nothing stored).
          await this._releaseSlot(cntKey, accountId);
          await this._releaseSlot(sameKey, accountId);
          throw e;
        }
        console.error(`ERROR evidence ${evId} was stored but the store answered with an error: ${e?.message ?? e}`);
      }
      } finally { this._endClaimOnce(sameKey); }
      await this._sideEffect(p.id, () => this._jira.comment(p.issueKey, `Evidence for check "${input.check}" (${this._deptNames([dept])}): ${input.url}${input.note ? ` — ${input.note}` : ''}`));
      return { proposalId: p.id, check: input.check, dept, url: input.url, duplicate: false };
    });
  }

  /**
   * One proposal's timeouts, heal and reminder: what the sweeper does for each open proposal. Also run on demand when a
   * request loads a proposal whose deadline has passed (see _load), so the hourly sweeper is only the safety net for
   * proposals nobody touches. Concurrent runs are safe: every state change is a versioned update (the loser gets
   * VERSION_CONFLICT and changes nothing) and reminders and confirmation waits are recorded once in the audit chain.
   * Returns 'escalated', 'healed' or null.
   */
  /**
   * A team change that is marked applied but whose conditions did not move (the store failed half way and could not be
   * put back either): the moves are made now. Moves already made are left alone (r5 fault team scope_ack outage).
   */
  async _healScope(p) {
    const rev = (await this._repo.listScopeRevisions(p.id)).find((r) => r.status === 'ACTIVE' && r.rev === p.scopeRev);
    if (!rev?.payload?.handover?.length) return false;
    // A change that landed (or was healed) is on the record: what a role sends afterwards is its own new requirement and is
    // never moved again (review 2026-12-15, R4: the hourly check took it away).
    const events = await this._repo.listAudit(p.id);
    if (events.some((e) => (e.tool === 'scope_apply' || e.tool === 'scope_healed') && e.actor === 'system' && String(e.result ?? '').startsWith(`rev ${rev.rev}: `))) return false;
    // Not on the record: a role that sent its requirements after the change was decided keeps them as sent.
    const since = Number(rev.resolvedAt ?? rev.createdAt ?? 0);
    const resent = new Set(events.filter((e) => e.at > since && SENT_RE.test(String(e.result ?? '')) && (TYPED_SENDS.has(e.tool) || e.tool === 'submit_constraints')).map((e) => String(e.result).match(SENT_RE)[1]));
    const submissions = await this._repo.listConstraints(p.id);
    let plan;
    try {
      plan = planScope({ current: p.requiredDepts, add: [], remove: [], handover: rev.payload.handover.filter((m) => !resent.has(m.from)).map((m) => ({ check: m.check, from: m.from, to: m.to })), submissions, registry: this._reg, catalogue: this._cfg.checks.map((c) => c.key) });
    } catch { return false; } // nothing left to move: the change is whole
    if (!plan.moves.length) return false;
    const { byDept } = applyToConstraints({ submissions, remove: [], moves: plan.moves });
    let changed = false;
    for (const [dept, constraints] of byDept) {
      const before = submissions.find((x) => x.dept === dept);
      if (before && JSON.stringify(before.constraints) === JSON.stringify(constraints)) continue;
      await this._repo.upsertConstraints({ proposalId: p.id, dept, constraints, rationale: before?.rationale || `scope change ${rev.rev}`, submittedBy: before?.submittedBy ?? `scope:${rev.id}`, version: p.version });
      changed = true;
    }
    for (const d of new Set(plan.moves.map((m) => m.from))) if (!byDept.has(d) && submissions.some((x) => x.dept === d)) { await this._repo.deleteConstraints(p.id, d); changed = true; }
    if (changed) await this._audit(p.id, SYSTEM, 'scope_healed', `rev ${rev.rev}: the moves that did not land were made`, p.version);
    return changed;
  }

  async _syncAfterSweep(proposalId) {
    await this._syncLogged(proposalId, 'the sweeper');
  }

  /** "Who is waiting" re-synced after a step; a failure is logged as ERROR (it used to be swallowed: outside review 2026-12-05). */
  async _syncLogged(proposalId, where, opts) {
    await this._syncRequests(proposalId, opts).catch((e) => console.error(`ERROR request sync failed after ${where}: ${e?.message ?? e}`));
  }

  /**
   * A department proposes changing who is on the proposal or who owns a check. Nothing changes
   * until every affected department agrees; then the service applies it in one deterministic step.
   */
  proposeScope(caller, raw) {
    return this._run('propose_scope', caller, raw, async () => {
      const accountId = this._requireCaller(caller);
      const input = S.parseProposeScope(raw, this._reg.keys);
      if (this._cfg.fixedChain && (input.add.length > 0 || input.remove.length > 0)) {
        throw new ConcordiaError(Codes.FORBIDDEN, 'this team has a fixed sign-off chain: roles cannot be added or removed (you can still hand over a required check)');
      }
      const p = await this._load(input.proposalId);
      this._requireState(p, States.COLLECTING);
      const proposerDept = await this._actingDept(accountId, input.dept, (d) => p.requiredDepts.includes(d), 'propose a scope change on this proposal');
      if ((p.scopeRev ?? 0) >= this._cfg.scopeLimit) {
        throw new ConcordiaError(Codes.ROUND_LIMIT, `this proposal already had ${this._cfg.scopeLimit} scope changes; ask a person to escalate it from the panel`);
      }
      const allRevs = await this._repo.listScopeRevisions(p.id);
      if (allRevs.length >= MAX_SCOPE_ATTEMPTS) {
        throw new ConcordiaError(Codes.ROUND_LIMIT, `this proposal already had ${MAX_SCOPE_ATTEMPTS} team-change attempts (including refused or expired ones); ask a person to escalate it from the panel`);
      }
      const submissions = await this._repo.listConstraints(p.id);
      const plan = planScope({
        current: p.requiredDepts,
        add: input.add,
        remove: input.remove,
        handover: input.handover,
        submissions,
        registry: this._reg,
        catalogue: this._cfg.checks.map((c) => c.key),
      });
      const now = this._clock();
      const rev = {
        id: this._newId('rev'),
        proposalId: p.id,
        rev: (p.scopeRev ?? 0) + 1,
        proposedBy: accountId,
        proposedDept: proposerDept,
        status: 'PROPOSED',
        payload: { add: input.add, remove: input.remove, handover: plan.moves, newDepts: plan.newDepts },
        reason: input.reason,
        archive: null,
        createdAt: now,
        dueAt: now + (await this._windows()).scopeMinutes * MINUTE,
        resolvedAt: null,
      };
      // A department whose approval must come from a person (Legal) is not dropped or handed away by an agent on its own
      // say-so: removing it would let the release commit without that person (red team 2026-11-09).
      if (this._reg.humanConfirm(proposerDept) && plan.affected.includes(proposerDept) && caller?.channel !== 'ui') {
        throw new ConcordiaError(Codes.FORBIDDEN, `a change that removes or hands over ${proposerDept} must be made by a person in ${proposerDept} in the Concordia panel`);
      }
      const needAck = plan.affected.filter((d) => d !== proposerDept);
      // The attempt is counted atomically before it is stored (red team R4 B8: 20 parallel calls stored 30 attempts).
      const scKey = scopeCountKey(p.id);
      await this._claimSlot(scKey, allRevs.length, MAX_SCOPE_ATTEMPTS, accountId, `this proposal already had ${MAX_SCOPE_ATTEMPTS} team-change attempts (including refused or expired ones); ask a person to escalate it from the panel`);
      const storeRev = async () => {
        try { await this._repo.createScopeRevision(rev); } catch (e) { await this._releaseSlot(scKey, accountId); throw e; }
      };
      if (needAck.length === 0) {
        await storeRev();
        try {
          return await this._applyScope(p, rev, input.expectedVersion);
        } catch (e) {
          await this._repo.setScopeRevisionStatus(rev.id, 'PROPOSED', 'REJECTED', { resolvedAt: this._clock() }).catch((e) => console.error(`ERROR orphan scope revision ${rev.id} could not be closed: ${e?.message ?? e}`)); // never leave an orphan waiting revision
          throw e;
        }
      }
      assertTransition(p.state, States.SCOPE_PENDING);
      let paused;
      try { paused = await this._repo.updateProposal(p.id, input.expectedVersion, { state: States.SCOPE_PENDING }); } catch (e) { await this._releaseSlot(scKey, accountId); throw e; }
      const summary = this._scopeWords({ add: input.add, remove: input.remove, moves: plan.moves, reason: input.reason });
      // After the pause, the revision and every answer request are stored, or the pause is undone: a proposal waiting on a
      // revision nobody was asked about could only be freed by the deadline (r5 red team SCOPE-FAIL-*, fault team scope_propose).
      // The answer requests go first and the revision last: a refused call leaves no revision behind, only requests it
      // closes again (the revision is what counts as an attempt).
      const asked = [];
      try {
        for (const dept of needAck) {
          const reqId = this._reqId(p.id, 'scope_ack', dept, rev.id);
          const made = await this._repo.createRequestIfAbsent({
          id: reqId,
          proposalId: p.id,
          kind: 'scope_ack',
          fromDept: proposerDept,
          toDept: dept,
          refId: rev.id,
          body: summary,
          status: 'OPEN',
          dueAt: rev.dueAt,
          createdAt: now,
          resolvedAt: null,
          resolvedBy: null,
          answer: null,
          });
          if (made === false) throw new Error(`the answer request for ${dept} was not created`); // r5 fault team: =false was not checked
          asked.push(reqId);
        }
        await this._repo.createScopeRevision(rev);
      } catch (e) {
        console.error(`ERROR team change ${rev.id} could not be stored: ${e?.message ?? e}`);
        const log = (what) => (e2) => console.error(`ERROR undoing the team change ${rev.id} (${what}): ${e2?.message ?? e2}`);
        for (const id of asked) await this._repo.resolveRequest(id, { status: 'DONE', answer: 'withdrawn: the team change could not be stored', resolvedBy: SYSTEM.accountId, resolvedAt: this._clock() }).catch(log('a request'));
        await this._repo.updateProposal(p.id, paused.version, { state: p.state }).catch(log('the pause'));
        await this._releaseSlot(scKey, accountId);
        throw new ConcordiaError(Codes.INTERNAL, 'the team change could not be stored, so nothing changed; try again');
      }
      await this._audit(p.id, caller, 'scope_propose', `rev ${rev.rev}: ${summary}`, paused.version);
      await this._notify(p, await this._people(needAck, { exclude: [accountId] }), `Action needed: ${this._deptNames([proposerDept])} proposes a scope change on "${p.title}": ${describeScope({ add: input.add, remove: input.remove, moves: plan.moves, reason: input.reason }, (d) => this._deptNames([d]))}. Please answer before ${humanUtc(rev.dueAt)}.`);
      return { proposalId: p.id, revisionId: rev.id, state: States.SCOPE_PENDING, needAckFrom: needAck, version: paused.version };
    });
  }

  /** An affected department agrees or refuses. Departments that need a human can only do it from the panel. */
  ackScope(caller, raw) {
    return this._run('ack_scope', caller, raw, async () => {
      const accountId = this._requireCaller(caller);
      const input = S.parseAckScope(raw);
      const p = await this._load(input.proposalId);
      this._requireState(p, States.SCOPE_PENDING);
      const rev = (await this._repo.listScopeRevisions(p.id)).find((r) => r.status === 'PROPOSED');
      if (!rev) throw new ConcordiaError(Codes.STATE_INVALID, 'there is no scope change waiting for an answer');
      const asked = (await this._repo.listRequests({ proposalId: p.id, kind: 'scope_ack' })).filter((r) => r.refId === rev.id);
      const open = asked.filter((r) => r.status === 'OPEN');
      const waiting = new Set(open.map((r) => r.toDept));
      // A department that already said yes to this change, while it still waits, may say yes again: that finishes a change
      // whose apply failed after the answer was stored (r5 fault team scope_ack: the retry was refused, nobody could finish it).
      const saidYes = new Set(asked.filter((r) => r.status === 'DONE' && r.answer === 'ack').map((r) => r.toDept));
      const dept = await this._actingDept(accountId, input.dept, (d) => waiting.has(d) || (input.decision === 'ack' && saidYes.has(d)), 'answer this scope change');
      if (this._reg.humanConfirm(dept) && caller.channel !== 'ui') {
        return { proposalId: p.id, revisionId: rev.id, pendingHuman: true, version: p.version, message: `${dept} must confirm this scope change in the Concordia panel on ${p.issueKey}.` };
      }
      // A role change proposed before the chain was fixed can no longer apply: close it instead of taking the answer,
      // so the request goes back to collecting and is not left waiting on an answer nobody can give.
      if (this._cfg.fixedChain && (rev.payload.add.length > 0 || rev.payload.remove.length > 0)) {
        const back = await this._closeScope(p, rev, 'REJECTED', 'this team has a fixed sign-off chain: roles cannot be added or removed');
        return { proposalId: p.id, revisionId: rev.id, state: back.state, version: back.version, outcome: 'REJECTED' };
      }
      const mine = open.find((r) => r.toDept === dept) ?? asked.find((r) => r.toDept === dept && r.status === 'DONE' && r.answer === 'ack');
      const now = this._clock();
      if (mine.status === 'OPEN') {
        const closed = await this._repo.resolveRequest(mine.id, { status: 'DONE', answer: input.decision === 'ack' ? 'ack' : `reject: ${input.reason}`, resolvedBy: accountId, resolvedAt: now });
        if (!closed) throw new ConcordiaError(Codes.STATE_INVALID, 'this scope change was already answered');
        await this._audit(p.id, caller, 'scope_ack', `${dept} ${input.decision}${input.reason ? `: ${input.reason}` : ''}`, p.version);
      }
      if (input.decision === 'reject') {
        const back = await this._closeScope(p, rev, 'REJECTED', `${this._deptNames([dept])} refused: ${input.reason}`);
        return { proposalId: p.id, revisionId: rev.id, state: back.state, version: back.version, outcome: 'REJECTED' };
      }
      // From here on any failure asks this department again while the change still waits, so the answer can be given once
      // more; before, only a failed apply did, and a failed read left the change waiting on an answer nobody could give
      // (r5 fault team scope_ack: retry refused with E_NOT_DEPT_MEMBER).
      const reask = async () => {
        if (mine.status !== 'OPEN') return; // the yes was given before and stays given
        const waiting = await this._repo.listScopeRevisions(p.id).then((rs) => rs.find((x) => x.id === rev.id)?.status === 'PROPOSED').catch(() => true);
        if (waiting) await this._repo.createRequestIfAbsent({ ...mine, id: this._newId('req'), status: 'OPEN', answer: null, resolvedBy: null, resolvedAt: null }).catch((e2) => console.error(`ERROR scope answer could not be asked again for ${p.id}: ${e2?.message ?? e2}`));
      };
      try {
        forgetCallCache();
        const scopeReqs = (await this._repo.listRequests({ proposalId: p.id, kind: 'scope_ack' })).filter((r) => r.refId === rev.id);
        if (scopeReqs.some((r) => r.status === 'CANCELLED' || String(r.answer ?? '').startsWith('reject:'))) {
          throw new ConcordiaError(Codes.STATE_INVALID, 'this scope change was already refused or cancelled');
        }
        const latestRev = (await this._repo.listScopeRevisions(p.id)).find((x) => x.id === rev.id);
        if (!latestRev || latestRev.status !== 'PROPOSED') {
          throw new ConcordiaError(Codes.STATE_INVALID, 'this scope change was already handled');
        }
        const stillWaiting = scopeReqs.filter((r) => r.status === 'OPEN');
        if (stillWaiting.length > 0) {
          return { proposalId: p.id, revisionId: rev.id, state: p.state, version: p.version, stillWaitingFor: stillWaiting.map((r) => r.toDept) };
        }
        return await this._applyScope(p, rev, p.version);
      } catch (e) {
        await reask();
        throw e;
      }
    });
  }

  /** The shared view: current scope, the change waiting for answers, and history. */
  getScope(caller, raw) {
    return this._run('get_scope', caller, raw, async () => {
      const accountId = this._requireCaller(caller);
      const { proposalId } = S.parseProposalRef(raw);
      const p = await this._load(proposalId);
      await this._requireViewer(p, accountId);
      const revs = await this._repo.listScopeRevisions(p.id);
      const acks = await this._repo.listRequests({ proposalId: p.id, kind: 'scope_ack' });
      return {
        proposalId: p.id,
        state: p.state,
        scopeRev: p.scopeRev ?? 0,
        requiredDepts: p.requiredDepts,
        revisions: revs.map((r) => ({
          revisionId: r.id,
          rev: r.rev,
          status: r.status,
          proposedBy: r.proposedBy,
          proposedDept: r.proposedDept,
          change: { add: r.payload.add, remove: r.payload.remove, handover: r.payload.handover.map((m) => ({ check: m.check, from: m.from, to: m.to })) },
          reason: r.reason,
          dueAt: iso(r.dueAt),
          answers: acks.filter((a) => a.refId === r.id).map((a) => ({ dept: a.toDept, status: a.status, answer: a.answer })),
        })),
      };
    });
  }

  /** Apply an agreed revision. Whoever flips PROPOSED -> ACTIVE first does the work; everyone else backs off. */
  async _applyScope(p, rev, expectedVersion) {
    if (this._cfg.fixedChain && (rev.payload.add.length > 0 || rev.payload.remove.length > 0)) {
      throw new ConcordiaError(Codes.FORBIDDEN, 'this team has a fixed sign-off chain: roles cannot be added or removed (you can still hand over a required check)');
    }
    const submissions = await this._repo.listConstraints(p.id);
    const plan = planScope({
      current: p.requiredDepts,
      add: rev.payload.add,
      remove: rev.payload.remove,
      handover: rev.payload.handover.map((m) => ({ check: m.check, from: m.from, to: m.to })),
      submissions,
      registry: this._reg,
      catalogue: this._cfg.checks.map((c) => c.key),
    });
    const { byDept, archive } = applyToConstraints({ submissions, remove: rev.payload.remove, moves: plan.moves });
    const now = this._clock();
    forgetCallCache();
    const revReqs = (await this._repo.listRequests({ proposalId: p.id, kind: 'scope_ack' })).filter((r) => r.refId === rev.id);
    if (revReqs.some((r) => r.status === 'CANCELLED' || String(r.answer ?? '').startsWith('reject:'))) {
      throw new ConcordiaError(Codes.STATE_INVALID, 'this scope change was already refused or cancelled');
    }
    const won = await this._repo.setScopeRevisionStatus(rev.id, 'PROPOSED', 'ACTIVE', { resolvedAt: now, archive });
    if (!won) throw new ConcordiaError(Codes.STATE_INVALID, 'this scope change was already handled');

    // The version check on the proposal is the lock: if it fails nothing else has been touched, and the revision goes back to waiting.
    if (p.state === States.SCOPE_PENDING) assertTransition(p.state, States.COLLECTING);
    let reopened;
    try {
      reopened = await this._repo.updateProposal(p.id, expectedVersion ?? p.version, {
        state: States.COLLECTING,
        requiredDepts: plan.newDepts,
        scopeRev: rev.rev,
        collectDueAt: now + (await this._windows()).collectMinutes * MINUTE,
      });
    } catch (e) {
      await this._repo.setScopeRevisionStatus(rev.id, 'ACTIVE', 'PROPOSED', { resolvedAt: null });
      throw e;
    }
    // The conditions move all or nothing (red team r4-5 P1-2: a failed write left the revision applied, the check deleted
    // from its old owner and never given to the new one). The new owners are written before the old ones are cleared;
    // if any step fails, every touched department gets its conditions back, the request and the revision go back to
    // waiting, and the caller sees an error it can retry.
    const touched = new Set([...rev.payload.remove, ...plan.moves.map((m) => m.from), ...byDept.keys()]);
    let chain = null;
    try {
      for (const [dept, constraints] of byDept) {
        if (!plan.newDepts.includes(dept)) continue;
        const before = submissions.find((x) => x.dept === dept);
        if (before && JSON.stringify(before.constraints) === JSON.stringify(constraints)) continue;
        await this._repo.upsertConstraints({
          proposalId: p.id,
          dept,
          constraints,
          rationale: before?.rationale || `scope change ${rev.rev}`,
          submittedBy: before?.submittedBy ?? `scope:${rev.id}`,
          version: reopened.version,
        });
      }
      for (const d of new Set([...rev.payload.remove, ...plan.moves.map((m) => m.from)])) {
        if (!byDept.has(d)) await this._repo.deleteConstraints(p.id, d);
      }
      // Signing in order follows the new team: a removed one is no longer waited for, an added one gets its turn.
      chain = await this._repo.getSetting(signoffChainKey(p.id));
      if (chain?.sequential) await this._repo.setSetting(signoffChainKey(p.id), { ...chain, order: chainOrderAfter(chain.order, plan.newDepts, this._reg.keys) }, SYSTEM.accountId, now);
    } catch (e) {
      console.error(`ERROR scope change ${rev.id} could not be applied; undone: ${e?.message ?? e}`);
      const log = (what) => (e2) => console.error(`ERROR ${what} could not be put back after a failed scope change: ${e2?.message ?? e2}`);
      for (const d of touched) {
        const before = submissions.find((x) => x.dept === d);
        await (before ? this._repo.upsertConstraints({ ...before, proposalId: p.id, dept: d }) : this._repo.deleteConstraints(p.id, d)).catch(log(`the conditions of ${d}`));
      }
      if (chain) await this._repo.setSetting(signoffChainKey(p.id), chain, SYSTEM.accountId, this._clock()).catch(log('the signing order'));
      await this._repo.updateProposal(p.id, reopened.version, { state: p.state, requiredDepts: p.requiredDepts, scopeRev: p.scopeRev ?? 0, collectDueAt: p.collectDueAt }).catch(log('the request'));
      await this._repo.setScopeRevisionStatus(rev.id, 'ACTIVE', 'PROPOSED', { resolvedAt: null }).catch(log('the team change'));
      throw new ConcordiaError(Codes.INTERNAL, 'the team change could not be applied, so nothing changed; try again');
    }
    // Applied from here on: marking older changes superseded is housekeeping, and its failure is logged, not reported as a
    // failed change (r5 fault team scope_ack: E_INTERNAL with the change applied).
    try {
      for (const old of await this._repo.listScopeRevisions(p.id)) {
        if (old.status === 'ACTIVE' && old.id !== rev.id) await this._repo.setScopeRevisionStatus(old.id, 'ACTIVE', 'SUPERSEDED', { resolvedAt: now });
      }
    } catch (e) {
      console.error(`ERROR older team changes on ${p.id} could not be marked superseded: ${e?.message ?? e}`);
    }
    const summary = this._scopeWords({ add: rev.payload.add, remove: rev.payload.remove, moves: plan.moves, reason: rev.reason });
    await this._audit(p.id, SYSTEM, 'scope_apply', `rev ${rev.rev}: ${summary}`, reopened.version);
    await this._sideEffect(p.id, () => this._jira.comment(p.issueKey, `Concordia scope changed (rev ${rev.rev}): ${this._scopeWords({ add: rev.payload.add, remove: rev.payload.remove, moves: plan.moves, reason: rev.reason }, (d) => this._deptNames([d]))}. Now: ${this._deptNames(plan.newDepts)}.`));
    // Applied: a plan that cannot be made now is made by the sweeper, and the change is not reported as failed.
    try {
      const remaining = await this._repo.listConstraints(p.id);
      const ready = plan.newDepts.every((d) => remaining.some((x) => x.dept === d));
      if (ready) {
        const arb = await this._arbitrate(reopened);
        return { proposalId: p.id, revisionId: rev.id, outcome: 'APPLIED', requiredDepts: plan.newDepts, version: arb.version, arbitration: summarize(arb.result) };
      }
    } catch (e) {
      if (e?.code === Codes.VERSION_CONFLICT) throw e;
      console.error(`ERROR scope change ${rev.id} was applied but the plan could not be made now; the sweeper makes it: ${e?.message ?? e}`);
    }
    return { proposalId: p.id, revisionId: rev.id, outcome: 'APPLIED', requiredDepts: plan.newDepts, state: States.COLLECTING, version: reopened.version };
  }

  /** Back to COLLECTING without changing the scope (refused or timed out). */
  async _closeScope(p, rev, status, why) {
    const now = this._clock();
    const won = await this._repo.setScopeRevisionStatus(rev.id, 'PROPOSED', status, { resolvedAt: now });
    if (!won) throw new ConcordiaError(Codes.STATE_INVALID, 'this scope change was already handled');
    for (const r of await this._repo.listRequests({ proposalId: p.id, kind: 'scope_ack', status: 'OPEN' })) {
      if (r.refId === rev.id) await this._repo.resolveRequest(r.id, { status: 'CANCELLED', resolvedBy: 'system', resolvedAt: now });
    }
    assertTransition(p.state, States.COLLECTING);
    const back = await this._repo.updateProposal(p.id, p.version, { state: States.COLLECTING, collectDueAt: now + (await this._windows()).collectMinutes * MINUTE });
    await this._audit(p.id, SYSTEM, `scope_${status.toLowerCase()}`, `rev ${rev.rev}: ${why}`, back.version);
    await this._sideEffect(p.id, () => this._jira.comment(p.issueKey, `Concordia scope change (rev ${rev.rev}) ${status.toLowerCase()}: ${why}.`));
    return back;
  }

  /**
   * Revise a department's constraints without losing what it did not mention: a new constraint replaces an
   * old one with the same identity, except that a soft one never replaces a hard one (both are kept).
   */
  _mergeRevision(oldList, newList) {
    const kept = oldList.filter((o) => !newList.some((n) => identity(n) === identity(o) && !(o.kind === 'hard' && n.kind === 'soft')));
    // "Not before X" moves the start of a window, never its end: a new hard window keeps the department's own latest
    // date when that is earlier (Constraint Monotonicity: preserving strictest upper bounds across revisions).
    const oldWindow = oldList.find((o) => o.kind === 'hard' && o.type === 'release_window');
    const merged = newList.map((n) => (n.kind === 'hard' && n.type === 'release_window' && oldWindow && Number.isFinite(oldWindow.latest) && n.latest > oldWindow.latest ? { ...n, latest: oldWindow.latest } : n));
    // "Sooner" replaces aiming for the deadline (Objective Function Mutex: release_asap overrides release_target).
    const sooner = newList.some((n) => n.type === 'release_asap');
    return [...kept.filter((o) => !(sooner && o.type === 'release_target')), ...merged];
  }

  _reqId(proposalId, kind, dept, ref) {
    return `req_${createHash('sha256').update(`${proposalId}|${kind}|${dept}|${ref}`).digest('hex').slice(0, 24)}`;
  }

  /**
   * Make the OPEN workflow requests match the proposal's real state. Idempotent, so it is safe
   * to call after every tool: it opens what is now owed, closes what was satisfied, and
   * cancels (or expires) everything once the proposal is no longer open.
   */
  async _syncRequests(proposalId, { terminalStatus = 'CANCELLED' } = {}) {
    if (!proposalId) return;
    // It cancels requests, so it reads the proposal fresh, never this call's cached copy (red team r4-4 P1-1: a cached
    // COLLECTING with fresh requests cancelled a new team-change question and left the request stuck).
    forgetCallCache();
    const p = await this._repo.getProposal(proposalId);
    if (!p) return;
    const now = this._clock();
    const [open, subs, arb] = await Promise.all([this._repo.listRequests({ proposalId, status: 'OPEN' }), this._repo.listConstraints(p.id), this._repo.getLatestArbitration(p.id)]);
    const isOpenState = ACTIVE_STATES.includes(p.state);
    const finals = arb ? (await this._repo.listSignoffs(arb.id)).filter((x) => x.status === 'final') : [];

    const want = new Map();
    let turn = null; // the step of a sign-off chain that is owed now
    if (p.state === States.COLLECTING || p.state === States.SCOPE_PENDING) {
      for (const dept of p.requiredDepts) {
        if (subs.some((x) => x.dept === dept)) continue;
        const refId = `r${p.round}.s${p.scopeRev ?? 0}`;
        want.set(this._reqId(p.id, 'submit_constraints', dept, refId), { kind: 'submit_constraints', toDept: dept, refId, dueAt: p.collectDueAt });
      }
    } else if (p.state === States.PENDING_SIGNOFF && arb) {
      const chainCfg = await this._repo.getSetting(signoffChainKey(p.id)).catch(() => null);
      if (chainCfg?.sequential) {
        const active = chainCfg.rework ? null : activeChainDept(chainCfg.order, finals);
        if (active) {
          want.set(this._reqId(p.id, 'sign_off', active, arb.id), { kind: 'sign_off', toDept: active, refId: arb.id, dueAt: p.signoffDueAt });
          turn = { id: this._reqId(p.id, 'sign_off', active, arb.id), chain: chainCfg, dept: active, arb: arb.id };
        }
      } else {
        for (const dept of p.requiredDepts) {
          if (finals.some((x) => x.dept === dept)) continue;
          want.set(this._reqId(p.id, 'sign_off', dept, arb.id), { kind: 'sign_off', toDept: dept, refId: arb.id, dueAt: p.signoffDueAt });
        }
      }
    }
    // At most one of them is a chain step whose people are told; the others are separate rows.
    await together([...want].filter(([id]) => !open.some((r) => r.id === id)).map(([id, spec]) => async () => {
      const made = await this._repo.createRequestIfAbsent({ id, proposalId: p.id, fromDept: null, body: '', status: 'OPEN', createdAt: now, resolvedAt: null, resolvedBy: null, answer: null, ...spec });
      if (made && turn?.id === id) await this._dispatchTurn(p, turn.chain, turn.dept, turn.arb);
    }));
    for (const r of open) {
      if (want.has(r.id)) continue;
      if (r.kind === 'scope_ack' && p.state === States.SCOPE_PENDING) continue; // managed by ack/close
      if (r.kind === 'clarify') {
        if (!isOpenState) await this._repo.resolveRequest(r.id, { status: terminalStatus, resolvedBy: 'system', resolvedAt: now });
        continue;
      }
      let status = isOpenState ? 'CANCELLED' : terminalStatus;
      let answer = null; // how a sign-off request was answered: the activity list must not call a rejection an approval
      if (r.kind === 'submit_constraints' && subs.some((x) => x.dept === r.toDept)) status = 'DONE';
      if (r.kind === 'sign_off') {
        const list = arb && r.refId === arb.id ? finals : await this._repo.listSignoffs(r.refId);
        const sig = list.find((x) => x.status === 'final' && x.dept === r.toDept);
        if (sig) { status = 'DONE'; answer = sig.decision; }
      }
      await this._repo.resolveRequest(r.id, { status, answer, resolvedBy: 'system', resolvedAt: now });
    }
  }

  /** Keeps a chain role's checks and review hours for its next form. Dates and reasons belong to one video, so not those. */
  async _keepLastRequirement(dept, constraints, accountId) {
    const { required_checks: checks, review_requirement: review } = formFields(constraints, this._reg.get(dept)?.can ?? []);
    if (!checks && !review) return;
    await this._repo.setSetting(lastReqKey(dept), { ...(checks ? { required_checks: checks } : {}), ...(review ? { review_requirement: review } : {}) }, accountId, this._clock())
      .catch((e) => console.error(`ERROR the role's last requirement was not kept: ${e?.message ?? e}`));
  }
}
