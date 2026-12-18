/**
 * Application factory: wires the service to its adapters and returns the
 * Forge handlers. index.js calls it with production adapters; tests call it
 * with fakes, so the exact dispatch and identity code is what gets tested.
 */
import { traced, snapshot } from './core/trace.js';
import { ConcordiaService } from './core/service.js';
import { withCallCache } from './core/callCache.js';
import { ConcordiaError, Codes, toErrorResponse } from './core/errors.js';

export const ACTION_KEYS = Object.freeze([
  'create-proposal-action',
  'submit-constraints-action',
  'get-context-action',
  'list-pending-action',
  'sign-off-action',
  'get-status-action',
  'get-audit-action',
  'submit-release-window-action',
  'submit-required-checks-action',
  'submit-review-requirement-action',
  'list-check-catalogue-action',
  'draft-signoff-action',
  'ask-department-action',
  'answer-request-action',
  'list-requests-action',
  'propose-scope-action',
  'ack-scope-action',
  'get-scope-action',
  'who-am-i-action',
  'get-progress-action',
  'what-if-action',
  'list-upcoming-action',
  'attach-evidence-action',
  'save-draft-action',
  'get-drafts-action',
  'discard-draft-action',
  'submit-draft-action',
  'suggest-conditions-action',
  'get-blockers-action',
  'get-history-action',
  'take-seat-action',
  'speak-in-meeting-action',
  'chair-meeting-action',
  'get-meeting-action',
  'leave-seat-action',
  'get-seats-action',
]);

/** Forge may qualify the module key; keep only the last segment. */
export function normalizeModuleKey(key) {
  return typeof key === 'string' ? key.split(/[/:]/).pop() : undefined;
}

/**
 * Accepts both shapes:
 *   Forge  : handler(payload, context)            – action key in context.moduleKey
 *   legacy : handler({ action, inputs, context }) – used by older tests
 */
export function readInvocation(a, b) {
  if (b !== undefined) return { action: normalizeModuleKey(b?.moduleKey), inputs: a, context: b };
  return { action: normalizeModuleKey(a?.action), inputs: a?.inputs, context: a?.context };
}

/** The calling person's account id from an action's runtime context (Forge: principal.accountId; tests: accountId). */
export function callerAccountId(ctx) {
  const id = ctx?.principal?.accountId ?? ctx?.accountId;
  return typeof id === 'string' && id !== '' ? id : undefined;
}

export function createApp({ repo, directory, arbiter, context, jira, issueAccess, hot, realtime, teamworkGraph, subtasks, config, clock, departments, llm, env }) {
  const cfg = departments ? { ...(config ?? {}), departments } : config;
  const service = new ConcordiaService({ repo, directory, arbiter, context, jira, ...(llm ? { llm } : {}), ...(env ? { env } : {}), ...(issueAccess ? { issueAccess } : {}), ...(hot ? { hot } : {}), ...(realtime ? { realtime } : {}), ...(teamworkGraph ? { teamworkGraph } : {}), ...(subtasks ? { subtasks } : {}), config: cfg, clock });

  /** Count what a run cost the database into this month's total. The platform's free allowance is per app per month. */
  const metered = async (boardLoad, fn) => {
    const before = snapshot();
    try {
      return await fn();
    } finally {
      const after = snapshot();
      await service.noteUsage({ boardLoads: boardLoad ? 1 : 0, queries: after.sql - before.sql, queryMs: after.sqlMs - before.sqlMs });
    }
  };

  /** Every agent and MCP call is timed like a panel call (INFO timing action:<key> ...), so their cost shows in the logs. */
  async function handleAction(a, b) {
    let name = 'action';
    try { name = `action:${String(readInvocation(a, b)?.action ?? 'unknown').slice(0, 60)}`; } catch { /* the call itself reports the error */ }
    return metered(false, () => traced(name, () => withCallCache(() => handleActionUntimed(a, b))));
  }

  /** Whoever sits down is told what the seat is for. The seat is taken even when the note cannot be read. */
  async function seated(caller, inputs) {
    const seat = await service.takeSeat(caller, inputs);
    try { return { ...seat, brief: await service.seatNote(seat, caller) }; } catch (e) {
      console.error(`ERROR the note for a seat could not be read: ${e?.message ?? e}`);
      return { ...seat, brief: null };
    }
  }

  async function handleActionUntimed(a, b) {
    try {
      const { action, inputs, context: ctx } = readInvocation(a, b);
      // Forge passes the function's runtime payload as the second argument: the caller is principal.accountId there
      // (the same field @forge/resolver copies into context.accountId for panel calls). Live Rovo test 2026-11-08:
      // reading only ctx.accountId refused every agent call with "caller identity is missing".
      const accountId = callerAccountId(ctx);
      if (typeof accountId !== 'string' || accountId === '') {
        throw new ConcordiaError(Codes.UNAUTHENTICATED, 'caller identity is missing');
      }
      // Which fields Forge passes for a Rovo agent call versus an MCP call is not documented: log the field NAMES once per
      // cold start (never values) so the audit's "via" can be made exact (sponsor review 2026-11-09).
      if (!handleAction.seenShape) { handleAction.seenShape = true; console.log(`INFO action context fields: ${Object.keys(ctx ?? {}).sort().join(',')}${ctx?.context ? ` | context: ${Object.keys(ctx.context).sort().join(',')}` : ''}`); }
      // `via` is stored in a VARCHAR(64): "rovo:" plus at most 59 characters.
      const caller = { accountId, via: typeof ctx?.agentId === 'string' ? `rovo:${ctx.agentId.slice(0, 59)}` : 'mcp-or-agent', channel: 'api', site: typeof ctx?.installContext === 'string' ? ctx.installContext : null };
      switch (action) {
        case 'create-proposal-action':
          return await service.createProposal(caller, inputs);
        case 'submit-constraints-action':
          return await service.submitConstraints(caller, inputs);
        case 'get-context-action':
          return await service.getProposalContext(caller, inputs);
        case 'list-pending-action':
          return await service.listPendingRequests(caller, inputs);
        case 'sign-off-action':
          return await service.signOff(caller, inputs);
        case 'get-status-action':
          return await service.getArbitrationStatus(caller, inputs);
        case 'get-audit-action':
          return await service.getAuditTrail(caller, inputs);
        case 'submit-release-window-action':
          return await service.submitTyped('submit_release_window', caller, inputs);
        case 'submit-required-checks-action':
          return await service.submitTyped('submit_required_checks', caller, inputs);
        case 'submit-review-requirement-action':
          return await service.submitTyped('submit_review_requirement', caller, inputs);
        case 'get-progress-action':
          return await service.getProgress(caller, inputs);
        case 'what-if-action':
          return await service.whatIf(caller, inputs);
        case 'get-blockers-action':
          return await service.getBlockers(caller, inputs);
        case 'get-history-action':
          return await service.getHistory(caller, inputs);
        case 'list-upcoming-action':
          return await service.listUpcoming(caller, inputs);
        case 'attach-evidence-action':
          return await service.attachEvidence(caller, inputs);
        case 'save-draft-action':
          return await service.saveDraft(caller, inputs);
        case 'get-drafts-action':
          return await service.getDrafts(caller, inputs);
        case 'discard-draft-action':
          return await service.discardDraft(caller, inputs);
        case 'submit-draft-action':
          return await service.submitDraft(caller, inputs);
        case 'suggest-conditions-action':
          return await service.suggestConditions(caller, inputs);
        case 'list-check-catalogue-action':
          return await service.listCheckCatalogue(caller, inputs);
        case 'draft-signoff-action':
          return await service.draftSignOff(caller, inputs);
        case 'ask-department-action':
          return await service.askDepartment(caller, inputs);
        case 'answer-request-action':
          return await service.answerRequest(caller, inputs);
        case 'list-requests-action':
          return await service.listProposalRequests(caller, inputs);
        case 'propose-scope-action':
          return await service.proposeScope(caller, inputs);
        case 'ack-scope-action':
          return await service.ackScope(caller, inputs);
        case 'get-scope-action':
          return await service.getScope(caller, inputs);
        case 'who-am-i-action':
          return await service.whoAmI(caller, inputs);
        case 'take-seat-action':
          return await seated(caller, inputs);
        case 'leave-seat-action':
          return await service.leaveSeat(caller, inputs);
        case 'get-seats-action':
          return await service.getSeats(caller, inputs);
        case 'speak-in-meeting-action':
          return await service.speakInMeeting(caller, inputs);
        case 'chair-meeting-action':
          return await service.chairMeeting(caller, inputs);
        case 'get-meeting-action':
          return await service.getMeeting(caller, inputs);
        default:
          throw new ConcordiaError(Codes.SCHEMA, `unknown action: ${action}`);
      }
    } catch (err) {
      return toErrorResponse(err, (t) => service.words(t));
    }
  }

  /**
   * Forge delivers `{ call: { functionKey, payload }, context }`; older callers pass
   * `{ call: 'name', payload, context }`. Both are accepted.
   */
  async function resolveUi(req) {
    try {
      const call = typeof req?.call === 'string' ? req.call : req?.call?.functionKey;
      const payload = (typeof req?.call === 'string' ? req?.payload : req?.call?.payload ?? req?.payload) ?? {};
      const ctx = req?.context;
      const accountId = ctx?.accountId;
      if (typeof accountId !== 'string' || accountId === '') {
        throw new ConcordiaError(Codes.UNAUTHENTICATED, 'caller identity is missing');
      }
      const caller = { accountId, via: 'Custom-UI', channel: 'ui', site: typeof ctx?.installContext === 'string' ? ctx.installContext : null };
      const issueKey = ctx?.extension?.issue?.key ?? payload?.issueKey; // the panel always acts on its own issue
      // Forge names the issue by id and key: the id finds the requests of an issue that moved to another project (followIssue).
      const own = ctx?.extension?.issue;
      const onOwnIssue = async (run, hasRequests) => {
        const quiet = (e) => console.error(`ERROR the issue id note failed for ${own?.key}: ${e?.message ?? e}`);
        await service.followIssue(own?.id, own?.key).catch(quiet);
        const out = await run();
        if (hasRequests(out)) await service.rememberIssueId(own?.id, own?.key).catch(quiet);
        return out;
      };
      switch (call) {
        case 'getBoard':
          return await onOwnIssue(() => service.getBoard(caller, { issueKey, owes: payload?.owes }), (r) => r?.proposals?.length > 0); // `owes` only picks which open request; it is compared, never stored
        case 'createProposal':
          return await onOwnIssue(() => service.createProposal(caller, { ...payload, issueKey }), (r) => Boolean(r?.proposalId));
        case 'getStatus':
          return await service.getArbitrationStatus(caller, payload);
        case 'submitReleaseWindow':
          return await service.submitTyped('submit_release_window', caller, payload);
        case 'submitRequiredChecks':
          return await service.submitTyped('submit_required_checks', caller, payload);
        case 'submitReviewRequirement':
          return await service.submitTyped('submit_review_requirement', caller, payload);
        case 'getProgress':
          return await service.getProgress(caller, payload);
        case 'whatIf':
          return await service.whatIf(caller, payload);
        case 'getBlockers':
          return await service.getBlockers(caller, payload);
        case 'getHistory':
          return await service.getHistory(caller, { ...payload, issueKey });
        case 'recordResult':
          return await service.recordResult(caller, payload);
        case 'sendReminder':
          return await service.sendReminder(caller, payload);
        case 'keepRequirements':
          return await service.keepRequirements(caller, payload);
        case 'settleOpenPoint':
          return await service.settleOpenPoint(caller, payload);
        case 'listUpcoming':
          return await service.listUpcoming(caller, payload);
        case 'withdrawProposal':
          return await service.withdrawProposal(caller, payload);
        case 'addWatcher':
          return await service.addWatcher(caller, payload);
        case 'removeWatcher':
          return await service.removeWatcher(caller, payload);
        case 'attachEvidence':
          return await service.attachEvidence(caller, payload);
        case 'getAuditReport':
          return await service.getAuditReport(caller, payload);
        case 'saveDraft':
          return await service.saveDraft(caller, payload);
        case 'getDrafts':
          return await service.getDrafts(caller, payload);
        case 'discardDraft':
          return await service.discardDraft(caller, payload);
        case 'submitDraft':
          return await service.submitDraft(caller, payload);
        case 'adoptSuggestion':
          return await service.adoptSuggestion(caller, payload);
        case 'dismissSuggestion':
          return await service.dismissSuggestion(caller, payload);
        case 'seedSampleSuggestions':
          return await service.seedSampleSuggestions(caller, payload);
        case 'adoptAllSuggestions':
          return await service.adoptAllSuggestions(caller, payload);
        case 'setAiSuggestions':
          return await service.setAiSuggestions(caller, payload);
        case 'signOff':
          return await service.signOff(caller, payload);
        case 'askDepartment':
          return await service.askDepartment(caller, payload);
        case 'answerRequest':
          return await service.answerRequest(caller, payload);
        case 'proposeScope':
          return await service.proposeScope(caller, payload);
        case 'ackScope':
          return await service.ackScope(caller, payload);
        case 'getScope':
          return await service.getScope(caller, payload);
        case 'requestEscalation':
          return await service.requestEscalation(caller, payload);
        case 'resolveEscalation':
          return await service.resolveEscalation(caller, payload);
        case 'whoAmI':
          return await service.whoAmI(caller, payload);
        case 'listMembers':
          return await service.listMembers(caller, payload);
        case 'addMember':
          return await service.addMember(caller, payload);
        case 'removeMember':
          return await service.removeMember(caller, payload);
        case 'assignMeAll':
          return await service.assignMeAll(caller, payload);
        case 'leaveAllRoles':
          return await service.leaveAllRoles(caller);
        case 'acknowledgeTurn':
          return await service.acknowledgeTurn(caller, payload);
        case 'readyForReview':
          return await service.readyForReview(caller, payload);
        case 'setRoleDuty':
          return await service.setRoleDuty(caller, payload);
        case 'setRoleProgress':
          return await service.setRoleProgress(caller, payload);
        case 'setPmDeputy':
          return await service.setPmDeputy(caller, payload);
        case 'leaveSeat':
          return await service.leaveSeat(caller, payload);
        case 'getSeats':
          return await service.getSeats(caller, payload);
        case 'sendMyAssistant':
          return await service.sendMyAssistant(caller, payload);
        case 'steerMeeting':
          return await service.steerMeeting(caller, payload);
        case 'openMeeting':
          return await service.openMeeting(caller, payload);
        case 'speakInMeeting':
          return await service.speakInMeeting(caller, payload);
        case 'chairMeeting':
          return await service.chairMeeting(caller, payload);
        case 'runChair':
          return await service.runChair(caller, payload);
        case 'closeMeeting':
          return await service.closeMeeting(caller, payload);
        case 'finishStep':
          return await service.finishStep(caller, payload);
        case 'setReviewRules':
          return await service.setReviewRules(caller, payload);
        case 'getMeeting':
          return await service.getMeeting(caller, payload);
        case 'setDeliverableVersion':
          return await service.setDeliverableVersion(caller, payload);
        case 'setStepMilestones':
          return await service.setStepMilestones(caller, payload);
        case 'rescheduleEarlier':
          return await service.rescheduleEarlier(caller, payload);
        case 'previewRescheduleEarlier':
          return await service.previewRescheduleEarlier(caller, payload);
        case 'assignTeam':
          return await service.assignTeam(caller, payload);
        case 'getBoardVersion':
          return await service.getBoardVersion(caller, { ...payload, issueKey });
        case 'getIssueContext':
          return await service.getIssueContext(caller, { ...payload, issueKey });
        case 'setClock':
          return await service.setClock(caller, payload);
        case 'setDelegate':
          return await service.setDelegate(caller, payload);
        case 'clearDelegate':
          return await service.clearDelegate(caller, payload);
        case 'addAdmin':
          return await service.addAdmin(caller, payload);
        case 'removeAdmin':
          return await service.removeAdmin(caller, payload);
        case 'addApprover':
          return await service.addApprover(caller, payload);
        case 'removeApprover':
          return await service.removeApprover(caller, payload);
        case 'searchUsers':
          return await service.searchUsers(caller, payload);
        case 'getUsage':
          return await service.getUsage(caller, payload);
        default:
          throw new ConcordiaError(Codes.SCHEMA, `unknown UI call: ${call}`);
      }
    } catch (err) {
      return toErrorResponse(err, (t) => service.words(t));
    }
  }

  /** Every panel call is timed (INFO timing <call> ...), except the 4-second board-version poll, which would drown the logs. */
  async function handleUiResolver(req) {
    const call = typeof req?.call === 'string' ? req.call : req?.call?.functionKey;
    if (call === 'getBoardVersion') return metered(false, () => withCallCache(() => resolveUi(req))); // costs nothing unless it had to read the database
    return metered(call === 'getBoard', () => traced(call ?? 'unknown', () => withCallCache(() => resolveUi(req))));
  }

  async function handleSweeper() {
    return await metered(false, () => service.sweepTimeouts());
  }

  /**
   * Weekly personal data report (Atlassian requires it of every app that stores account ids). `report` is
   * privacy.reportPersonalData from @forge/api in production; tests pass a stand-in. Failures are logged with ERROR.
   */
  async function handlePersonalData({ report } = {}) {
    try {
      const doReport = report ?? (await import('@forge/api')).privacy.reportPersonalData;
      const r = await metered(false, () => service.reportPersonalData({ report: doReport }));
      console.log(`INFO personal data report: ${r.reported} account(s) reported, ${r.closed} closed and erased`);
      return r;
    } catch (e) {
      console.error(`ERROR personal data report failed: ${e?.message ?? e?.status ?? e}`);
      return { error: true };
    }
  }

  /** One Forge function per action: the action key no longer depends on context.moduleKey. */
  const bind = (key) => (payload, ctx) => handleAction(payload, { ...(ctx ?? {}), moduleKey: key });
  const actionHandlers = Object.fromEntries(
    Object.entries(ACTION_FUNCTIONS).map(([fn, key]) => [fn, bind(key)]),
  );

  /**
   * Jira workflow validators. Jira calls these when someone moves an issue; they answer { result, errorMessage }.
   * If Concordia cannot check (an error), the transition is blocked with a message: a compliance gate fails closed.
   */
  const gate = (mode) => async (event) => {
    const issueKey = event?.issue?.key;
    try {
      if (typeof issueKey !== 'string' || !/^[A-Z][A-Z0-9_]+-\d+$/.test(issueKey)) throw new Error(`no usable issue key in the validator event (${typeof event?.issue?.key})`);
      return await metered(false, () => service.gateForIssue(issueKey, mode, event?.issue?.id));
    } catch (err) {
      // A compliance gate that cannot check must not wave the issue through (2026-11-09: it used to allow the transition).
      // The person sees why and can retry; an administrator can remove the validator if Concordia is down for long.
      console.error(`ERROR decision gate (${mode}) failed for ${issueKey ?? 'unknown issue'}; the transition is blocked: ${err?.message ?? err}`);
      return { result: false, errorMessage: 'Concordia could not check the release decision for this issue right now. Try again in a minute; if it keeps failing, ask a Jira administrator.' };
    }
  };

  return { service, handleAction, handleUiResolver, handleSweeper, handlePersonalData, actionHandlers, gates: { open: gate('no_open'), committed: gate('committed') } };
}

/** Every call the panel may make through the resolver (used by src/resolver.js and checked against panel.js). */
export const UI_CALLS = Object.freeze([
  'openMeeting', 'sendMyAssistant', 'steerMeeting', 'speakInMeeting', 'chairMeeting', 'runChair', 'closeMeeting', 'finishStep', 'setReviewRules', 'getMeeting',
  'getBoard', 'createProposal', 'getStatus', 'submitReleaseWindow', 'submitRequiredChecks', 'submitReviewRequirement',
  'signOff', 'askDepartment', 'answerRequest', 'proposeScope', 'ackScope', 'getScope', 'requestEscalation', 'resolveEscalation',
  'whoAmI', 'listMembers', 'addMember', 'removeMember', 'assignMeAll', 'leaveAllRoles', 'assignTeam', 'addAdmin', 'removeAdmin', 'searchUsers', 'setClock', 'setDelegate', 'clearDelegate', 'getIssueContext', 'getBoardVersion', 'attachEvidence', 'getAuditReport', 'listUpcoming', 'getProgress', 'whatIf', 'withdrawProposal', 'addWatcher', 'removeWatcher', 'saveDraft', 'getDrafts', 'discardDraft', 'submitDraft',
  'adoptSuggestion', 'dismissSuggestion', 'seedSampleSuggestions', 'adoptAllSuggestions', 'setAiSuggestions', 'getBlockers', 'sendReminder', 'settleOpenPoint', 'getHistory', 'recordResult', 'keepRequirements', 'addApprover', 'removeApprover', 'acknowledgeTurn', 'readyForReview', 'setRoleDuty', 'setRoleProgress', 'setPmDeputy', 'leaveSeat', 'getSeats', 'setDeliverableVersion', 'setStepMilestones', 'rescheduleEarlier', 'previewRescheduleEarlier', 'getUsage',
]);

/** manifest `function` key -> action key. Must match manifest.yml (checked by test/manifest.test.js). */
export const ACTION_FUNCTIONS = Object.freeze({
  createProposal: 'create-proposal-action',
  submitConstraints: 'submit-constraints-action',
  getContext: 'get-context-action',
  listPending: 'list-pending-action',
  signOff: 'sign-off-action',
  getStatus: 'get-status-action',
  getAudit: 'get-audit-action',
  submitReleaseWindow: 'submit-release-window-action',
  submitRequiredChecks: 'submit-required-checks-action',
  submitReviewRequirement: 'submit-review-requirement-action',
  listCheckCatalogue: 'list-check-catalogue-action',
  draftSignoff: 'draft-signoff-action',
  askDepartment: 'ask-department-action',
  answerRequest: 'answer-request-action',
  listRequests: 'list-requests-action',
  proposeScope: 'propose-scope-action',
  ackScope: 'ack-scope-action',
  getScope: 'get-scope-action',
  whoAmI: 'who-am-i-action',
  getProgress: 'get-progress-action',
  whatIf: 'what-if-action',
  listUpcoming: 'list-upcoming-action',
  attachEvidence: 'attach-evidence-action',
  saveDraft: 'save-draft-action',
  getDrafts: 'get-drafts-action',
  discardDraft: 'discard-draft-action',
  submitDraft: 'submit-draft-action',
  suggestConditions: 'suggest-conditions-action',
  getBlockers: 'get-blockers-action',
  getHistory: 'get-history-action',
  takeSeat: 'take-seat-action',
  leaveSeat: 'leave-seat-action',
  getSeats: 'get-seats-action',
  speakInMeeting: 'speak-in-meeting-action',
  chairMeeting: 'chair-meeting-action',
  getMeeting: 'get-meeting-action',
});
