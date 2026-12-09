import { createApp } from './app.js';
import { teamProfile } from './core/profiles.js';
import { ForgeSqlRepo } from './adapters/forgeSqlRepo.js';
import { createForgeSqlClient, runMigrations } from './adapters/forgeSqlClient.js';
import { JsArbiter } from './adapters/jsArbiter.js';
import { createIssueContext } from './adapters/issueContext.js';
import { createAccessDirectory } from './adapters/accessDirectory.js';
import { createJiraAdapter, forgeRequest } from './adapters/jiraAdapter.js';
import { createJiraIssueAccess } from './adapters/issueAccess.js';
import { createHotStore, createRealtimePublisher } from './adapters/hotStore.js';
import { createForgeTeamworkGraph } from './adapters/teamworkGraph.js';
import { createSubtaskReader, forgeUserRequest } from './adapters/subtaskStatus.js';

// Jira write-back (comment, issue property, sub-tasks with their due dates) runs as the app; failures are audited, never block a decision.
const jiraAdapter = createJiraAdapter({ request: forgeRequest() });

const repo = new ForgeSqlRepo(createForgeSqlClient());
// The course video team by default; CONCORDIA_PROFILE=general sets up the seven general departments instead.
const profile = teamProfile(process.env.CONCORDIA_PROFILE);

const app = createApp({
  repo,
  directory: createAccessDirectory({ repo, registry: profile.registry }),
  arbiter: new JsArbiter(),
  context: createIssueContext({ request: forgeRequest() }),
  jira: jiraAdapter,
  // The person's own Jira permissions gate every issue they reach through Concordia (the app itself writes as the app).
  issueAccess: createJiraIssueAccess(),
  hot: createHotStore(),
  realtime: createRealtimePublisher(),
  // Teamwork Graph (read, as the person): the goals an issue supports and the teams a person is in. Falls back silently.
  teamworkGraph: createForgeTeamworkGraph(),
  // Status of the sub-tasks Concordia created, read as the person asking.
  subtasks: createSubtaskReader({ request: forgeUserRequest() }),
  departments: profile.departments,
  config: profile.config,
});

// Jira workflow validators (see manifest jira:workflowValidator)
export const decisionGateOpen = app.gates.open;
export const decisionGateCommitted = app.gates.committed;
export const handleUiResolver = app.handleUiResolver;

// One exported handler per action, referenced by manifest `function` entries.
// Written out one by one: forge lint only recognises plain `export const name = ...`.
export const createProposal = app.actionHandlers.createProposal;
export const submitConstraints = app.actionHandlers.submitConstraints;
export const getContext = app.actionHandlers.getContext;
export const listPending = app.actionHandlers.listPending;
export const signOff = app.actionHandlers.signOff;
export const getStatus = app.actionHandlers.getStatus;
export const getAudit = app.actionHandlers.getAudit;
export const submitReleaseWindow = app.actionHandlers.submitReleaseWindow;
export const submitRequiredChecks = app.actionHandlers.submitRequiredChecks;
export const submitReviewRequirement = app.actionHandlers.submitReviewRequirement;
export const getProgress = app.actionHandlers.getProgress;
export const whatIf = app.actionHandlers.whatIf;
export const getBlockers = app.actionHandlers.getBlockers;
export const getHistory = app.actionHandlers.getHistory;
export const listUpcoming = app.actionHandlers.listUpcoming;
export const attachEvidence = app.actionHandlers.attachEvidence;
export const saveDraft = app.actionHandlers.saveDraft;
export const getDrafts = app.actionHandlers.getDrafts;
export const discardDraft = app.actionHandlers.discardDraft;
export const submitDraft = app.actionHandlers.submitDraft;
export const suggestConditions = app.actionHandlers.suggestConditions;
export const listCheckCatalogue = app.actionHandlers.listCheckCatalogue;
export const draftSignoff = app.actionHandlers.draftSignoff;
export const askDepartment = app.actionHandlers.askDepartment;
export const answerRequest = app.actionHandlers.answerRequest;
export const listRequests = app.actionHandlers.listRequests;
export const proposeScope = app.actionHandlers.proposeScope;
export const ackScope = app.actionHandlers.ackScope;
export const getScope = app.actionHandlers.getScope;
export const whoAmI = app.actionHandlers.whoAmI;
export const takeSeat = app.actionHandlers.takeSeat;
export const leaveSeat = app.actionHandlers.leaveSeat;
export const getSeats = app.actionHandlers.getSeats;

let lastMigrationCheck = 0;

/** Hourly safety net: expire timeouts nobody's request has settled yet (requests settle overdue proposals themselves). Migrations are re-checked hourly once they succeeded; a failed or timed-out run is retried on the next sweep. */
export async function handleSweeper() {
  if (Date.now() - lastMigrationCheck > 3_600_000) {
    try {
      await runMigrations();
      lastMigrationCheck = Date.now();
    } catch (e) {
      console.error(`ERROR migrations failed: ${e?.message ?? e}`);
    }
  }
  return await app.handleSweeper();
}

/** Weekly: report stored account ids to Atlassian and erase closed accounts (personal data reporting). */
export async function handlePersonalData() {
  return await app.handlePersonalData();
}

/** Runs on app install/upgrade (avi:forge:installed:app, avi:forge:upgraded:app). */
export async function handleMigrate() {
  try {
    await runMigrations();
    return { ok: true };
  } catch (e) {
    console.error(`ERROR migrations failed: ${e?.message ?? e}`);
    throw e;
  }
}
