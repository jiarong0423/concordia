/**
 * Concordia application service: implements tools T1–T9 (plan §6.3) on top of
 * injected ports so it can be unit-tested without Forge.
 *
 * Ports:
 *   repo      – persistence with optimistic locking (memoryRepo / forgeSqlRepo)
 *   directory – { deptsOf(accountId): Promise<Set<string>>, isDecider(accountId): Promise<boolean> }
 *   arbiter   – { arbitrate(input), advance(input) } (JsArbiter)
 *   jira      – best-effort side effects { comment, onCommitted, onEscalated }
 *   context   – { forIssue(issueKey, { departments }) } (issue context read from Jira)
 *
 * Rule of thumb: the LLM proposes, this service decides. Every state change
 * passes schema → identity → state machine → version check → write.
 */
import { allowAllIssueAccess } from '../adapters/issueAccess.js';
import { noTeamworkGraph } from '../adapters/teamworkGraph.js';
import { noSubtaskReader } from '../adapters/subtaskStatus.js';
import { primedRepo } from './primedReads.js';
import { cachedRepo, noteWrite, inCallCache, trackWrites } from './callCache.js';
import { randomUUID } from 'node:crypto';
import { createRegistry } from './departments.js';
import { createPolicy } from './policy.js';
import { receiptText, APPROVER_PREFIX } from './approvers.js';
import { HOT_KEYS } from '../adapters/hotStore.js';
import { chainKey as signoffChainKey } from './chain.js';
import { Codes } from './errors.js';
import { noopJira, noopContext, DEFAULT_CONFIG, partyWords, SYSTEM, RUN_DEPTH, READ_TOOLS, SEES_FOR_ITSELF, CALLER, DENIED, auditResult, sampleMark } from './service/shared.js';
import { Access } from './service/access.js';
import { People } from './service/people.js';
import { Signoff } from './service/signoff.js';
import { Intake } from './service/intake.js';
import { Planning } from './service/planning.js';
import { Board } from './service/board.js';
import { Audit } from './service/audit.js';
import { Assistant } from './service/assistant.js';
import { Meeting } from './service/meeting.js';
import { Chair } from './service/chair.js';
import { AutoChair } from './service/autoChair.js';

export { DEFAULT_CONFIG, deliverableVersionKey, milestoneKey, SETTINGS_KEY_MAX, decidedKey, resultKey, sampleMark, ERASED, recordedSignings } from './service/shared.js';
export { REALTIME_CHANNEL, REALTIME_GLOBAL, recordRows } from './service/audit.js';
export { seatKey, groundCondition, trustKey, suggestionKey } from './service/assistant.js';
export { meetingKey, MAX_MEETINGS, MAX_OPEN, minutesHash } from './meetingModel.js';
export { milestonePace, HISTORY_NOTE, COMMENTS_NOTE } from './service/board.js';

export class ConcordiaService {
  _repo;
  _directory;
  _arbiter;
  _jira;
  _context;
  _issueAccess;
  _clock;
  _policy;
  _newId;
  _cfg;
  _reg;
  _deptCache = new Map();
  _coverCache = null;
  /** Calls whose own record entry was already written by the call itself (the cause), so the wrapper does not write it again after the effects. */
  _auditedEarly = new WeakSet();
  _settling = new Map(); // proposalId -> the overdue check running in this instance (others wait for it)
  _chainCache = new Map(); // proposalId -> { key: newest anchor, chain, at }: the board re-verifies a chain only when it changed

  constructor({ repo, directory, arbiter, jira = noopJira, context = noopContext, issueAccess = allowAllIssueAccess, hot = null, realtime = null, teamworkGraph = noTeamworkGraph, subtasks = noSubtaskReader, llm = null, env = null, clock = Date.now, newId, config = {} }) {
    // Board-primed answers first, then this call's own earlier reads (callCache.js), then the database.
    this._repo = primedRepo(cachedRepo(repo));
    this._subtasks = subtasks; // status of the sub-tasks Concordia created, read as the person asking
    this._twg = teamworkGraph; // Atlassian Teamwork Graph (read as the person): goals an issue supports, teams a person is in
    this._realtime = realtime; // optional Forge Realtime publisher: tells open panels on the same issue that something changed
    this._hot = hot; // optional key-value store for hot change markers (src/adapters/hotStore.js); null = always read SQL
    this._directory = directory;
    this._arbiter = arbiter;
    this._jira = jira;
    this._context = context;
    this._issueAccess = issueAccess;
    this._clock = clock;
    this._llm = llm; // optional Forge LLMs client ({ chat }): the AI chair runs by itself when it is there (service/autoChair.js)
    this._env = env ?? {}; // { CONCORDIA_AI_CHAIR }: `off` turns the self-running chair off (a Forge variable, read in src/index.js)
    this._newId = newId ?? ((prefix) => `${prefix}_${randomUUID()}`);
    this._cfg = { ...DEFAULT_CONFIG, ...config };
    this._reg = createRegistry(this._cfg.departments);
    this._policy = createPolicy(this._reg);
    // The scheduler writes its plan sentences in this team's words. advance() is not given them: it carries what a person
    // typed (a send-back reason), which is recorded exactly as written.
    this._arbiter = {
      arbitrate: (input) => arbiter.arbitrate(input, (text) => this.words(text)),
      advance: (input) => arbiter.advance(input),
    };
  }

  get departments() {
    return this._reg;
  }

  _receiptText(receipt) {
    return receiptText(receipt, (t) => this.words(t));
  }

  /** A sentence in this team's own words (a course team has roles, a software team departments). */
  words(text) {
    return partyWords(this._reg, text);
  }

  /**
   * Moves the site's change marker for a change that is not audited (a draft), so cached boards and progress answers
   * (BOARD_CACHE_MS, PROGRESS_CACHE_MS) are read again. One key-value write, no SQL.
   */
  async _markChanged(what) {
    this._boardCache?.clear();
    if (!this._hot) return;
    await this._hot.set(HOT_KEYS.change, `${what}:${this._clock()}:${randomUUID().slice(0, 8)}`).catch((e) => console.error(`ERROR change marker write failed: ${e?.message ?? e}`));
  }

  async _sideEffect(proposalId, fn) {
    noteWrite();
    try {
      await fn();
      return true;
    } catch (e) {
      await this._audit(proposalId, SYSTEM, 'jira_side_effect', `failed: ${e?.message ?? e}`).catch((e2) =>
        console.error(`ERROR audit append failed for jira_side_effect: ${e2?.message ?? e2}`),
      );
      return false;
    }
  }

  /**
   * A press on a request reads its row, conditions, plan, approvals and chain one after another (about 0.3 s each on the
   * live site). Start those reads together at the beginning, so the later reads are answered from the call's read cache
   * (callCache.js). Only inside a cached call, only for writes on a named request; a failed read here is ignored and the
   * real read then goes to the database and reports it.
   * It starts before the issue gate (_gateIssueOf) on purpose, so these reads overlap with the gate's own instead of
   * running after them. The cost is that a write the gate then refuses has made these four reads (a handful of statements)
   * for nothing. Their results go nowhere but this call's own cache, so nothing is shown to a caller who is refused.
   */
  _readAhead(raw, tool) {
    const id = typeof raw?.proposalId === 'string' && raw.proposalId ? raw.proposalId : null;
    if (!id || !inCallCache()) return;
    const quiet = () => {};
    this._repo.getProposal(id).catch(quiet);
    this._repo.listConstraints(id).catch(quiet);
    this._repo.getSetting(signoffChainKey(id)).catch(quiet);
    if (tool === 'sign_off') { // an approval also reads whether this is a marked sample and who is named as approver
      this._repo.getSetting(sampleMark(id)).catch(quiet);
      this._repo.listSettingsPrefix(APPROVER_PREFIX).catch(quiet);
    }
    this._repo.getLatestArbitration(id).then((a) => (a?.id ? this._repo.listSignoffs(a.id) : null)).catch(quiet);
  }

  /** Wrap a tool: every call — success or failure — lands in the audit log. */
  async _run(tool, caller, raw, fn) {
    const depth = RUN_DEPTH.getStore() ?? 0;
    const isOuter = depth === 0;
    let result;
    let error;
    const writes = { any: false };
    try {
      if (isOuter && !READ_TOOLS.has(tool)) this._readAhead(raw, tool);
      // Another instance may have taken a role away since this one last read it (the board reads look for themselves).
      if (isOuter && this._hot && !SEES_FOR_ITSELF.has(tool)) this._seeChange(await this._hot.get(HOT_KEYS.change).catch(() => null));
      await this._gateIssueOf(caller, raw, tool);
      const exec = () => (CALLER.getStore() ? fn() : CALLER.run(caller ?? null, fn));
      result = await trackWrites(writes, () => RUN_DEPTH.run(depth + 1, exec));
      return result;
    } catch (e) {
      error = e;
      throw e;
    } finally {
      if (!READ_TOOLS.has(tool)) {
        let proposalId = null;
        // An entry for this call is already on the chain: a failure after it is always recorded next to it, whoever the
        // caller is, so the record never shows only "ok" for a call that failed (red team R4 G04).
        const earlyOnChain = Boolean(error && raw && typeof raw === 'object' && this._auditedEarly.has(raw) && typeof raw.proposalId === 'string');
        if (!error) proposalId = result?.proposalId ?? null;
        else if (earlyOnChain) proposalId = raw.proposalId.trim();
        else if (DENIED.has(error.code)) console.warn(`WARN denied ${tool} ${error.code} by ${caller?.accountId ?? 'unknown'}`);
        // The id is read the way the tools read it (trimmed): a leading line break kept the failure off the record (r5 W11).
        else if (typeof raw?.proposalId === 'string' && await this._mayAuditOn(raw.proposalId.trim(), caller?.accountId).catch(() => false)) proposalId = raw.proposalId.trim();
        // Writing the record and re-syncing "who is waiting" do not depend on each other: run them together (each round trip is ~0.25 s).
        // Repeated failures by one person are recorded up to MAX_FAILED_AUDITS per ten minutes; beyond that they
        // are only logged, so nobody can bury the real events by failing on purpose (2026-11-09).
        const flooding = error && this._failedAuditFull(caller?.accountId, tool);
        if (flooding) console.warn(`WARN ${tool} failures by ${caller?.accountId ?? 'unknown'} are no longer recorded for a while`);
        const nothingHappened = !error && tool === 'leave_seat' && result?.vacated === false; // an empty seat was "left": nothing changed, so nothing is recorded
        const record = earlyOnChain || (!flooding && !nothingHappened && (!error || (!DENIED.has(error.code) && proposalId)))
          ? (async () => {
              if (error || !raw || typeof raw !== 'object' || !this._auditedEarly.has(raw)) await this._audit(proposalId, caller, tool, error ? `${earlyOnChain ? 'failed after it was recorded: ' : ''}${error.code ?? Codes.INTERNAL}` : auditResult(tool, raw, result), result?.version ?? null, [], { harmless: Boolean(error) && !earlyOnChain && !writes.any });
              // The call that ended the decision is recorded after the transition itself: anchor again so it is covered too.
              if (!error && proposalId && ['COMMITTED', 'REJECTED', 'ESCALATED'].includes(result?.state)) await this._externalAnchor(proposalId);
            })()
          : Promise.resolve();
        const sync = isOuter
          ? this._syncRequests(proposalId).catch((e) => console.error(`ERROR request sync failed after ${tool}: ${e?.message ?? e}`))
          : Promise.resolve();
        await Promise.all([record, sync]);
      }
    }
  }
}

// Each part is a class that only holds methods. A name in two parts would silently hide one of them, so it stops the start.
for (const Part of [Access, People, Signoff, Intake, Planning, Board, Audit, Assistant, Meeting, Chair, AutoChair]) {
  for (const [name, d] of Object.entries(Object.getOwnPropertyDescriptors(Part.prototype))) {
    if (name === 'constructor') continue;
    if (Object.hasOwn(ConcordiaService.prototype, name)) throw new Error(`two parts of the service define ${name}`);
    Object.defineProperty(ConcordiaService.prototype, name, d);
  }
}
