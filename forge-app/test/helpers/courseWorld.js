/** The course video team on one store, with Jira groups, permissions and the clock in the test's hands. */
import assert from 'node:assert/strict';
import { createApp } from '../../src/app.js';
import { createAccessDirectory } from '../../src/adapters/accessDirectory.js';
import { createJiraIssueAccess } from '../../src/adapters/issueAccess.js';
import { MemoryRepo } from '../../src/adapters/memoryRepo.js';
import { ForgeSqlRepo } from '../../src/adapters/forgeSqlRepo.js';
import { JsArbiter } from '../../src/adapters/jsArbiter.js';
import { teamProfile } from '../../src/core/profiles.js';
import { sqliteClient } from './sqliteClient.js';

export const ORDER = ['peer_fa', 'pm_review', 'pm_final', 'director', 'manager_two'];
const WHO = { peer_fa: 'fa_peer', pm_review: 'pm_lead', pm_final: 'pm_lead', director: 'dir_lead', manager_two: 'mgr2' };
export const groupsNow = () => ({ fa_peer: ['concordia-peer-fa'], pm_lead: ['concordia-pm-review', 'concordia-pm-final'], dir_lead: ['concordia-director'], mgr2: ['concordia-manager-two'], cover: [] });
const jira = { comment: async () => {}, notify: async () => {}, onEscalated: async () => {}, onCommitted: async () => ({}) };

export function build(kind, { repo = kind === 'sql' ? new ForgeSqlRepo(sqliteClient()) : new MemoryRepo(), groups = groupsNow(), siteAdmins = [], hidden = [], clock = { now: Date.parse('2026-12-01T10:00:00Z') } , llm = null, env = null } = {}) {
  const profile = teamProfile('course');
  const directory = createAccessDirectory({
    repo, registry: profile.registry, clock: () => clock.now, lookupGroups: async (id) => groups[id] ?? [], siteAdmin: async (id) => siteAdmins.includes(id),
    searchUsers: async () => [], lookupNames: async (ids) => Object.fromEntries(ids.map((i) => [i, i])),
  });
  let asking = null;
  const issueAccess = createJiraIssueAccess({ clock: () => clock.now, request: async () => { const p = { havePermission: !hidden.includes(asking) }; return { status: 200, json: async () => ({ permissions: { BROWSE_PROJECTS: p, ADD_COMMENTS: p, CREATE_ISSUES: p, ASSIGN_ISSUES: p } }) }; } });
  const app = createApp({ repo, jira, directory, issueAccess, arbiter: new JsArbiter(), departments: profile.departments, config: profile.config, clock: () => clock.now, ...(llm ? { llm } : {}), ...(env ? { env } : {}) });
  const issue = (key, id = '10130') => ({ key, id });
  const ui0 = (call, payload, who, on = issue('VID-1')) => { clock.now += 1000; asking = who; return app.handleUiResolver({ call, payload, context: { accountId: who, extension: { issue: on } } }); };
  // Every meeting now waits for its convener's start (owner ruling 2026-12-17). A test that opens one starts it too, as a plan when
  // it names no kind and with 3 minutes a round, unless it leaves the kind to the chair or passes `noStart` to look at the setup.
  const ui = async (call, payload, who, on) => {
    if (call !== 'openMeeting' || payload?.kind === 'chair') return ui0(call, payload, who, on);
    const { noStart, minutes, total, ...rest } = payload;
    const r = await ui0(call, rest, who, on);
    if (noStart || r?.error) return r;
    const s = await ui0('steerMeeting', { proposalId: rest.proposalId, meeting: String(r.meeting), step: 'start', ...(rest.kind ? {} : { kind: 'plan' }), minutes: String(minutes ?? 3), total: String(total ?? 15) }, who, on);
    if (s?.error) throw new Error(`test helper could not start meeting ${r.payload.meeting}: ${JSON.stringify(s?.error)}`);
    return r;
  };
  // An assistant reads the meeting before it speaks and passes the round it read (the app requires it, red-team round 2); a test
  // that leaves `round` out gets the round as it stands, and one that sends `round: null` checks the refusal.
  const roundNow = async (payload, who, extra) => {
    const r = await app.handleAction({ proposalId: payload.proposalId, ...(payload.meeting ? { meeting: payload.meeting } : {}) }, { moduleKey: 'get-meeting-action', accountId: who, ...extra });
    return Number.isInteger(r?.meeting?.round) ? r.meeting.round : undefined;
  };
  const act = async (key, payload, who, extra = {}) => {
    const filled = key === 'speak-in-meeting-action' && payload && payload.round === undefined ? { ...payload, round: await roundNow(payload, who, extra) } : payload;
    clock.now += 1000; asking = who; return app.handleAction(filled, { moduleKey: key, accountId: who, ...extra });
  };
  const must = async (p, what) => { const r = await p; assert.equal(r?.error, undefined, `${what}: ${JSON.stringify(r?.error)}`); return r; };
  const open = async (on = issue('VID-1')) => {
    const p = await must(ui('createProposal', { title: 'Weekly Market Video #9', requiredDepts: ORDER.join(',') }, 'pm_lead', on), 'open');
    for (const [key, payload, who] of [
      ['submit-required-checks-action', { checks: 'content_review' }, 'fa_peer'], ['submit-release-window-action', { urgency: 'normal', dept: 'pm_review' }, 'pm_lead'],
      ['submit-required-checks-action', { checks: 'final_cut_review', dept: 'pm_final' }, 'pm_lead'], ['submit-review-requirement-action', { minReviewHours: 2, preferredReviewHours: 4 }, 'dir_lead'],
      ['submit-review-requirement-action', { minReviewHours: 2, preferredReviewHours: 4 }, 'mgr2'],
    ]) await must(act(key, { proposalId: p.proposalId, expectedVersion: (await repo.getProposal(p.proposalId)).version, ...payload }, who), key);
    await must(ui('setDeliverableVersion', { proposalId: p.proposalId, label: 'cut-v1', url: 'https://example.com/cut-v1' }, 'pm_lead', on), 'version');
    return p.proposalId;
  };
  const sign = async (id, dept, on, who = WHO[dept]) => ui('signOff', { proposalId: id, dept, decision: 'ack', expectedVersion: (await repo.getProposal(id)).version, solutionId: (await repo.getLatestArbitration(id)).result.chosen.id }, who, on);
  return { app, repo, groups, clock, issue, ui, ui0, act, must, open, sign };
}
export const quietly = async (fn) => { const real = [console.error, console.log]; const lines = []; console.error = console.log = (...a) => lines.push(a.join(' ')); try { return [await fn(), lines]; } finally { [console.error, console.log] = real; } };
