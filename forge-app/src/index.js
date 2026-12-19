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
import { createSiteApps, forgeSiteOf } from './siteApps.js';
import { createForgeLlm } from './adapters/forgeLlm.js';
import { forgePropertyWriter, showPanelOnNewWorkItem } from './adapters/panelVisibility.js';

// The course video team by default; CONCORDIA_PROFILE=general sets up the seven general departments instead.
const profile = teamProfile(process.env.CONCORDIA_PROFILE);

/** Everything that remembers anything is made here, once per Jira site (siteApps.js): nothing below may live at module level. */
function buildApp() {
  // Jira write-back (comment, issue property, sub-tasks with their due dates) runs as the app; failures are audited, never block a decision.
  const jiraAdapter = createJiraAdapter({ request: forgeRequest() });

  const repo = new ForgeSqlRepo(createForgeSqlClient());
  return createApp({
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
    // Forge LLMs (manifest `llm` module): the AI chair writes its board by itself; the daily budget is in service/autoChair.js.
    llm: createForgeLlm(),
    env: { CONCORDIA_AI_CHAIR: process.env.CONCORDIA_AI_CHAIR },
    departments: profile.departments,
    config: profile.config,
  });
}

const entryFor = createSiteApps({ build: buildApp, siteOf: forgeSiteOf });
/** Runs a handler of the calling site's own app. Forge passes the call's context as the second argument. */
const onSite = (pick) => async (payload, ctx) => pick((await entryFor(ctx)).app)(payload, ctx);

// Jira workflow validators (see manifest jira:workflowValidator)
export const decisionGateOpen = onSite((app) => app.gates.open);
export const decisionGateCommitted = onSite((app) => app.gates.committed);
/** Panel calls arrive as one object that holds their context (resolver.js). */
export const handleUiResolver = async (req) => (await entryFor(req?.context)).app.handleUiResolver(req);

// One exported handler per action, referenced by manifest `function` entries.
// Written out one by one: forge lint only recognises plain `export const name = ...`.
export const createProposal = onSite((app) => app.actionHandlers.createProposal);
export const submitConstraints = onSite((app) => app.actionHandlers.submitConstraints);
export const getContext = onSite((app) => app.actionHandlers.getContext);
export const listPending = onSite((app) => app.actionHandlers.listPending);
export const signOff = onSite((app) => app.actionHandlers.signOff);
export const getStatus = onSite((app) => app.actionHandlers.getStatus);
export const getAudit = onSite((app) => app.actionHandlers.getAudit);
export const submitReleaseWindow = onSite((app) => app.actionHandlers.submitReleaseWindow);
export const submitRequiredChecks = onSite((app) => app.actionHandlers.submitRequiredChecks);
export const submitReviewRequirement = onSite((app) => app.actionHandlers.submitReviewRequirement);
export const getProgress = onSite((app) => app.actionHandlers.getProgress);
export const whatIf = onSite((app) => app.actionHandlers.whatIf);
export const getBlockers = onSite((app) => app.actionHandlers.getBlockers);
export const getHistory = onSite((app) => app.actionHandlers.getHistory);
export const listUpcoming = onSite((app) => app.actionHandlers.listUpcoming);
export const attachEvidence = onSite((app) => app.actionHandlers.attachEvidence);
export const saveDraft = onSite((app) => app.actionHandlers.saveDraft);
export const getDrafts = onSite((app) => app.actionHandlers.getDrafts);
export const discardDraft = onSite((app) => app.actionHandlers.discardDraft);
export const submitDraft = onSite((app) => app.actionHandlers.submitDraft);
export const suggestConditions = onSite((app) => app.actionHandlers.suggestConditions);
export const listCheckCatalogue = onSite((app) => app.actionHandlers.listCheckCatalogue);
export const draftSignoff = onSite((app) => app.actionHandlers.draftSignoff);
export const askDepartment = onSite((app) => app.actionHandlers.askDepartment);
export const answerRequest = onSite((app) => app.actionHandlers.answerRequest);
export const listRequests = onSite((app) => app.actionHandlers.listRequests);
export const proposeScope = onSite((app) => app.actionHandlers.proposeScope);
export const ackScope = onSite((app) => app.actionHandlers.ackScope);
export const getScope = onSite((app) => app.actionHandlers.getScope);
export const whoAmI = onSite((app) => app.actionHandlers.whoAmI);
export const takeSeat = onSite((app) => app.actionHandlers.takeSeat);
export const leaveSeat = onSite((app) => app.actionHandlers.leaveSeat);
export const getSeats = onSite((app) => app.actionHandlers.getSeats);
export const speakInMeeting = onSite((app) => app.actionHandlers.speakInMeeting);
export const chairMeeting = onSite((app) => app.actionHandlers.chairMeeting);
export const getMeeting = onSite((app) => app.actionHandlers.getMeeting);

/** Hourly safety net: expire timeouts nobody's request has settled yet (requests settle overdue proposals themselves). Migrations are re-checked hourly once they succeeded; a failed or timed-out run is retried on the next sweep. */
export async function handleSweeper(_request, ctx) {
  const site = await entryFor(ctx);
  if (Date.now() - site.migratedAt > 3_600_000) {
    try {
      await runMigrations();
      site.migratedAt = Date.now();
    } catch (e) {
      console.error(`ERROR migrations failed: ${e?.message ?? e}`);
    }
  }
  return await site.app.handleSweeper();
}

/** Weekly: report stored account ids to Atlassian and erase closed accounts (personal data reporting). */
export async function handlePersonalData(_request, ctx) {
  return await (await entryFor(ctx)).app.handlePersonalData();
}

/** Runs when a work item is created (avi:jira:created:issue): shows the Concordia panel on it (adapters/panelVisibility.js). Never throws: a failure leaves Jira's default, a hidden panel. */
export async function handlePanelOnCreate(event) {
  try {
    const { getAppContext } = await import('@forge/api');
    const { appAri, environmentAri } = getAppContext();
    const shown = await showPanelOnNewWorkItem({ put: forgePropertyWriter(), issueKey: event?.issue?.key, appAri, environmentAri });
    return { ok: shown };
  } catch (e) {
    console.warn(`WARN panel on create failed: ${e?.message ?? e}`);
    return { ok: false };
  }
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
