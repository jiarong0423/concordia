/**
 * Who can really do what. Every panel call and every Rovo action is made by each kind of person, each time on a fresh request.
 * Who may is written here from the documented rules, not read from the code, so a check that goes missing shows up as somebody
 * who suddenly can. The people who may are then made blind to the Jira issue: nothing may work or be shown any more.
 * A call or an action that is not in the table fails the test: a new way in has to say who may use it.
 * Prove that it notices: node --no-warnings test/permissions.table.test.js --break _requireAdmin (exit 1).
 */
import assert from 'node:assert/strict';
import { world, diff, quiet, settingKey, COMMENT } from './helpers/permissionWorld.js';
import { UI_CALLS, ACTION_FUNCTIONS } from '../src/app.js';
import { ConcordiaService } from '../src/core/service.js';

const broken = process.argv.includes('--break') ? process.argv[process.argv.indexOf('--break') + 1] : null;
if (broken) {
  const real = ConcordiaService.prototype[broken];
  assert.ok(real, `no method ${broken}`);
  // the check still runs, but its refusal is ignored
  const instead = (a) => (broken === '_requireAdmin' ? a[0].accountId : broken === '_actingDept' ? a[1] : undefined);
  ConcordiaService.prototype[broken] = function (...a) {
    try { const r = real.apply(this, a); return typeof r?.then === 'function' ? r.catch(() => instead(a)) : r; } catch { return instead(a); }
  };
}

const PEOPLE = ['outsider', 'fa_peer', 'fa_other', 'pm_lead', 'dir_lead', 'mgr2', 'admin1'];
const STAFF = ['fa_peer', 'fa_other', 'pm_lead', 'dir_lead', 'mgr2'];
const K = 'VID-1';
const ok = (r, what) => { if (!r || r.error) throw new Error(`${what}: ${JSON.stringify(r?.error ?? r).slice(0, 200)}`); return r; };
const S = {
  none: async () => null,
  collecting: (w) => w.open(K, { collect: false }),
  checked: async (w) => { const id = await w.open(K, { collect: false }); ok(await w.act('submit-required-checks-action', { proposalId: id, expectedVersion: await v(w, id), dept: 'peer_fa', checks: 'content_review' }, 'fa_peer'), 'check'); return id; },
  pending: (w) => w.open(K),
  versioned: async (w) => { const id = await w.open(K); ok(await w.ui('setDeliverableVersion', { proposalId: id, label: 'v1', url: 'https://example.com/v1' }, 'pm_lead', ext), 'version'); return id; },
  escalated: async (w) => { const id = await w.open(K); ok(await w.ui('requestEscalation', { proposalId: id, reason: 'We cannot agree on the plan' }, 'pm_lead', ext), 'escalate'); return id; },
  committed: async (w) => { const id = await S.versioned(w); for (const d of ['peer_fa', 'pm_review', 'pm_final', 'director', 'manager_two']) ok(await w.ui('signOff', await w.signPayload(id, d), w.SIGNER[d], ext), `sign ${d}`); return id; },
};
const ext = { extension: { issue: { key: K, id: '10001' } } };
const v = (w, id) => w.version(id);
const draft = (w, id) => w.act('save-draft-action', { proposalId: id, kind: 'required_checks', dept: 'peer_fa', checks: 'content_review' }, 'fa_peer').then((r) => ok(r, 'draft'));
const ask = (w, id) => w.ui('askDepartment', { proposalId: id, fromDept: 'peer_fa', toDept: 'director', question: 'Is the intro final?' }, 'fa_peer', ext).then((r) => ok(r, 'ask'));
const requestId = async (w, id) => (await w.repo.listRequests({ proposalId: id, kind: 'clarify' }))[0]?.id;
const scope = (w, id) => w.ui('proposeScope', { proposalId: id, action: 'handover', fromDept: 'peer_fa', toDept: 'director', reason: 'The director covers this step' }, 'fa_peer', ext);
const seat = (w, id) => w.act('take-seat-action', { proposalId: id, dept: 'peer_fa', agentLabel: 'Helper' }, 'fa_peer').then((r) => ok(r, 'seat'));
const member = (w) => w.ui('addMember', { accountId: 'outsider', dept: 'director' }, 'admin1', ext).then((r) => ok(r, 'member'));
const ADMIN = ['admin1'];
const SENT = JSON.stringify([{ kind: 'soft', type: 'release_asap', horizon_hours: 96, weight: 0.5 }]);
const R = (state) => [state, (w, id) => ({ proposalId: id }), 'read']; // reads: who sees it is reported; nothing may be written, a blind person sees nothing
const signFa = async (w, id) => ok(await w.ui('signOff', await w.signPayload(id, 'peer_fa'), 'fa_peer', ext), 'sign');
const refOf = async (w, id) => ok(await w.act('get-context-action', { proposalId: id }, 'fa_peer'), 'context').comments[0].ref;
const suggestion = async (w, id) => ({ proposalId: id, dept: 'peer_fa', kind: 'required_checks', checks: 'content_review', commentRef: await refOf(w, id), quote: COMMENT });
const suggest = async (w, id) => { const r = ok(await w.act('suggest-conditions-action', await suggestion(w, id), 'pm_lead'), 'suggest'); w.sug = r.suggestionId ?? r.id; return r; };
const handover = async (w, id) => ({ proposalId: id, expectedVersion: await v(w, id), handover: 'content_review:peer_fa>pm_review', reason: 'The PM runs this check', dept: 'peer_fa' });
const hand = async (w, id) => ok(await w.ui('proposeScope', await handover(w, id), 'fa_peer', ext), 'hand over');
// No meeting starts by itself (owner ruling 2026-12-17): the convener starts it, with the kind and the minutes a round.
const meet = async (w, id) => { const o = ok(await w.ui('openMeeting', { proposalId: id, topic: 'Ready for Friday?' }, 'dir_lead', ext), 'meeting'); ok(await w.ui('steerMeeting', { proposalId: id, meeting: String(o.meeting), step: 'start', kind: 'plan', minutes: '3', total: '15' }, 'dir_lead', ext), 'started'); return o; };
const spoken = async (w, id) => { await meet(w, id); return ok(await w.ui('speakInMeeting', { proposalId: id, dept: 'director', stance: 'ready', text: '' }, 'dir_lead', ext), 'spoken'); };
// The others have not come: the convener goes on, so the chair may write the board (people speak first, owner ruling 2026-12-17).
const heard = async (w, id) => { await spoken(w, id); return ok(await w.ui('steerMeeting', { proposalId: id, step: 'go_on', round: 1 }, 'dir_lead', ext), 'gone on'); };
const agreed = async (w, id) => { await spoken(w, id); return ok(await w.ui('closeMeeting', { proposalId: id, outcome: 'Friday stands.', steps: [{ owner: 'manager_two', what: 'Read it once more.' }] }, 'dir_lead', ext), 'agreed'); };
// name: [state, payload, who may, set-up]
const UI = {
  createProposal: ['none', () => ({ title: 'Weekly video', requiredDepts: 'peer_fa,pm_review,pm_final,director,manager_two' }), STAFF],
  submitReleaseWindow: ['collecting', async (w, id) => ({ proposalId: id, expectedVersion: await v(w, id), dept: 'pm_review', urgency: 'normal' }), ['pm_lead']],
  submitRequiredChecks: ['collecting', async (w, id) => ({ proposalId: id, expectedVersion: await v(w, id), dept: 'peer_fa', checks: 'content_review' }), ['fa_peer', 'fa_other']],
  submitReviewRequirement: ['collecting', async (w, id) => ({ proposalId: id, expectedVersion: await v(w, id), dept: 'director', minReviewHours: 2 }), ['dir_lead']],
  signOff: ['versioned', (w, id) => w.signPayload(id, 'peer_fa'), ['fa_peer', 'fa_other']],
  'signOff#reject': ['versioned', async (w, id) => ({ ...(await w.signPayload(id, 'pm_review')), decision: 'reject', reason: 'The sound is wrong in the intro', newConstraintsJson: SENT }), ['pm_lead'], signFa],
  askDepartment: ['pending', (w, id) => ({ proposalId: id, fromDept: 'peer_fa', toDept: 'director', question: 'Is the intro final?' }), ['fa_peer', 'fa_other']],
  answerRequest: ['pending', async (w, id) => ({ requestId: await requestId(w, id), answer: 'Yes, it is final.' }), ['dir_lead'], ask],
  proposeScope: ['pending', async (w, id) => ({ proposalId: id, expectedVersion: await v(w, id), addDepts: 'director', reason: 'We need them too' }), []],
  requestEscalation: ['pending', (w, id) => ({ proposalId: id, reason: 'We cannot agree on the plan' }), STAFF],
  resolveEscalation: ['escalated', async (w, id) => ({ proposalId: id, decision: 'reject', reason: 'We stop here', expectedVersion: await v(w, id) }), ['pm_lead']],
  'resolveEscalation#approve': ['escalated', async (w, id) => ({ proposalId: id, decision: 'approve', reason: 'Go ahead with it', expectedVersion: await v(w, id) }), []],
  withdrawProposal: ['pending', (w, id) => ({ proposalId: id, reason: 'No longer needed' }), ['pm_lead', 'admin1']],
  attachEvidence: ['pending', (w, id) => ({ proposalId: id, dept: 'peer_fa', check: 'content_review', url: 'https://example.com/report', note: 'Reviewed' }), ['fa_peer', 'fa_other']],
  saveDraft: ['collecting', (w, id) => ({ proposalId: id, kind: 'required_checks', dept: 'peer_fa', checks: 'content_review' }), ['fa_peer', 'fa_other']],
  discardDraft: ['collecting', (w, id) => ({ proposalId: id, kind: 'required_checks', dept: 'peer_fa' }), ['fa_peer', 'fa_other'], draft],
  submitDraft: ['collecting', async (w, id) => ({ proposalId: id, kind: 'required_checks', dept: 'peer_fa', expectedVersion: await v(w, id) }), ['fa_peer', 'fa_other'], draft],
  setAiSuggestions: ['collecting', (w, id) => ({ proposalId: id, kind: 'required_checks', dept: 'peer_fa', enabled: false }), ['fa_peer', 'fa_other', 'admin1']],
  sendReminder: ['pending', (w, id) => ({ proposalId: id, dept: 'peer_fa', message: 'Please look at the cut today.' }), [...STAFF, 'admin1']],
  recordResult: ['committed', (w, id) => ({ proposalId: id, result: 'late', note: 'Published' }), [...STAFF], (w) => { w.tick(10 * 86400_000); return {}; }],
  acknowledgeTurn: ['versioned', (w, id) => ({ proposalId: id }), ['fa_peer', 'fa_other']],
  readyForReview: ['versioned', (w, id) => ({ proposalId: id }), ['pm_lead', 'admin1'], async (w, id) => { await signFa(w, id); return ok(await w.ui('signOff', { ...(await w.signPayload(id, 'pm_review')), decision: 'reject', reason: 'The sound is wrong in the intro', newConstraintsJson: SENT }, 'pm_lead', ext), 'send back'); }],
  setRoleDuty: ['none', () => ({ role: 'director', from: '2026-12-10', to: '2026-12-11' }), ['dir_lead', 'admin1', 'pm_lead']],
  setRoleProgress: ['pending', (w, id) => ({ proposalId: id, role: 'director', progress: 40 }), ['dir_lead', 'admin1']],
  setPmDeputy: ['none', () => ({ accountId: 'fa_other' }), ADMIN],
  leaveSeat: ['pending', (w, id) => ({ proposalId: id, dept: 'peer_fa' }), ['fa_peer', 'fa_other', 'admin1'], seat],
  // The convener speaks from a seat of their own (owner ruling 2026-12-17): an administrator with no role here does not convene.
  openMeeting: ['pending', (w, id) => ({ proposalId: id, topic: 'Ready for Friday?' }), STAFF],
  steerMeeting: ['pending', (w, id) => ({ proposalId: id, step: 'go_on', round: 1 }), ['dir_lead'], meet],
  speakInMeeting: ['pending', (w, id) => ({ proposalId: id, dept: 'peer_fa', stance: 'concern', text: 'The chart is old.', fix: 'Use the new one.' }), ['fa_peer', 'fa_other'], spoken], // in turn (owner ruling 2026-12-18): the convener's seat opens, then the cross-review
  sendMyAssistant: ['pending', (w, id) => ({ proposalId: id, dept: 'peer_fa', note: 'Say the chart is old.' }), ['fa_peer', 'fa_other'], meet],
  // The chair is AI and only it writes a board (owner ruling 2026-12-17): in the panel the convener, the PM or an administrator moves on
  // without one, never another role's person.
  chairMeeting: ['pending', (w, id) => ({ proposalId: id, round: 1, skip: true }), ['pm_lead', 'dir_lead', 'admin1'], heard],
  // Who may end it, here for next time; only the convener sets a direction (test/meeting.chair.test.js).
  // A site administrator closes only a meeting whose time is over (owner ruling 2026-12-18); this one is still running.
  closeMeeting: ['pending', (w, id) => ({ proposalId: id, outcome: 'Friday stands.', nextTime: true }), ['pm_lead', 'dir_lead'], spoken],
  finishStep: ['pending', (w, id) => ({ proposalId: id, meeting: 1, step: 1 }), ['mgr2', 'pm_lead', 'dir_lead', 'admin1'], agreed],
  setReviewRules: ['pending', (w, id) => ({ proposalId: id, rules: 'Every chart shows its data date' }), ['pm_lead', 'admin1']],
  getMeeting: ['pending', (w, id) => ({ proposalId: id }), 'read', spoken],
  // Any panel showing the meeting asks the AI chair to run; it calls the model only when the chair is due (owner ruling 2026-12-18).
  runChair: ['pending', (w, id) => ({ proposalId: id, meeting: '1' }), 'read', spoken],
  setDeliverableVersion: ['pending', (w, id) => ({ proposalId: id, label: 'v1', url: 'https://example.com/v1' }), [...STAFF, 'admin1']],
  'setDeliverableVersion#afterApproval': ['versioned', (w, id) => ({ proposalId: id, label: 'v2', url: 'https://example.com/v2' }), ['pm_lead', 'admin1'], async (w, id) => ok(await w.ui('signOff', await w.signPayload(id, 'peer_fa'), 'fa_peer', ext), 'sign')],
  setStepMilestones: ['pending', async (w, id) => ({ proposalId: id, expectedVersion: await v(w, id), milestones: { peer_fa: '2026-12-02T10:00:00Z' } }), ['pm_lead', 'admin1']],
  rescheduleEarlier: ['pending', async (w, id) => ({ proposalId: id, expectedVersion: await v(w, id), reason: 'A partner asked for it sooner', releaseAt: await earlier(w, id) }), ['pm_lead', 'admin1']],
  setClock: ['none', () => ({ preset: 'business' }), ADMIN],
  setDelegate: ['none', () => ({ toAccountId: 'outsider', hours: 48 }), []],
  addMember: ['none', () => ({ accountId: 'outsider', dept: 'director' }), ADMIN],
  removeMember: ['none', () => ({ accountId: 'outsider', dept: 'director' }), ADMIN, member],
  assignMeAll: ['none', () => ({}), ADMIN],
  leaveAllRoles: ['none', () => ({}), ADMIN, async (w) => ok(await w.ui('assignMeAll', {}, 'admin1', ext), 'assign')],
'setDelegate#forOther': ['none', () => ({ fromAccountId: 'dir_lead', toAccountId: 'outsider', hours: 48 }), ADMIN],
  clearDelegate: ['none', () => ({ fromAccountId: 'dir_lead' }), ['dir_lead', 'admin1'], async (w) => ok(await w.ui('setDelegate', { fromAccountId: 'dir_lead', toAccountId: 'outsider', hours: 48 }, 'admin1', ext), 'hand over')],
  'signOff#otherRole': ['versioned', async (w, id) => ({ ...(await w.signPayload(id, 'pm_review')) }), [ 'pm_lead'], async (w, id) => ok(await w.ui('signOff', await w.signPayload(id, 'peer_fa'), 'fa_peer', ext), 'sign')],
  'signOff#outOfTurn': ['versioned', (w, id) => w.signPayload(id, 'director'), []],
  'proposeScope#handover': ['checked', handover, ['fa_peer', 'fa_other']],
  ackScope: ['checked', (w, id) => ({ proposalId: id, decision: 'ack', dept: 'pm_review' }), ['pm_lead'], hand],
  adoptSuggestion: ['collecting', (w, id) => ({ proposalId: id, suggestionId: w.sug }), ['fa_peer', 'fa_other'], suggest],
  dismissSuggestion: ['collecting', (w, id) => ({ proposalId: id, suggestionId: w.sug }), ['fa_peer', 'fa_other'], suggest],
  adoptAllSuggestions: ['collecting', (w, id) => ({ proposalId: id, dept: 'peer_fa' }), [], suggest],
  keepRequirements: ['escalated', async (w, id) => ({ proposalId: id, dept: 'peer_fa', expectedVersion: await v(w, id) }), ['fa_peer', 'fa_other'], async (w, id) => ok(await w.ui('resolveEscalation', { proposalId: id, decision: 'reopen', reason: 'Try once more' }, 'pm_lead', ext), 'reopen')],
  assignTeam: ['none', () => ({ dept: 'director', teamId: 'team-1' }), []], whoAmI: ['none', () => ({}), 'read'],
  seedSampleSuggestions: ['collecting', (w, id) => ({ proposalId: id }), []],
  getStatus: R('pending'), getProgress: R('pending'), getBlockers: R('pending'), getHistory: R('pending'), getAuditReport: R('pending'), getDrafts: R('collecting'), getScope: R('pending'), getSeats: R('pending'), getBoard: R('pending'),
  getIssueContext: R('pending'), getBoardVersion: R('pending'), listUpcoming: R('pending'), previewRescheduleEarlier: ['pending', async (w, id) => ({ proposalId: id, reason: 'A partner asked', releaseAt: await earlier(w, id) }), ['pm_lead', 'admin1']],
  whatIf: ['pending', (w, id) => ({ proposalId: id, dept: 'pm_review', kind: 'release_window', urgency: 'hotfix' }), 'read'],
  listMembers: ['none', () => ({}), ADMIN], searchUsers: ['none', () => ({ query: 'name' }), 'read'], getUsage: ['none', () => ({}), ADMIN],
  addAdmin: ['none', () => ({ accountId: 'fa_other' }), ADMIN],
  removeAdmin: ['none', () => ({ accountId: 'fa_other' }), ADMIN, async (w) => ok(await w.ui('addAdmin', { accountId: 'fa_other' }, 'admin1', ext), 'add')],
  addWatcher: ['none', () => ({ accountId: 'outsider' }), ADMIN],
  removeWatcher: ['none', () => ({ accountId: 'fa_other' }), ADMIN, async (w) => ok(await w.ui('addWatcher', { accountId: 'fa_other' }, 'admin1', ext), 'add')],
  addApprover: ['none', () => ({ accountId: 'dir_lead', dept: 'director' }), ADMIN],
  removeApprover: ['none', () => ({ accountId: 'dir_lead', dept: 'director' }), ADMIN, async (w) => ok(await w.ui('addApprover', { accountId: 'dir_lead', dept: 'director' }, 'admin1', ext), 'add')],
};
async function earlier(w, id) { return new Date((await w.repo.getLatestArbitration(id)).result.chosen.release_at * 60000 - 3600_000).toISOString(); }
const MCP = { 'take-seat-action': ['pending', (w, id) => ({ proposalId: id, dept: 'peer_fa', agentLabel: 'Helper' }), ['fa_peer', 'fa_other']], 'draft-signoff-action': ['versioned', async (w, id) => ({ ...(await w.signPayload(id, 'peer_fa')) }), ['fa_peer', 'fa_other']] };
for (const [k, u] of [['create-proposal-action', 'createProposal'], ['submit-release-window-action', 'submitReleaseWindow'], ['submit-required-checks-action', 'submitRequiredChecks'], ['submit-review-requirement-action', 'submitReviewRequirement'], ['sign-off-action', 'signOff'], ['ask-department-action', 'askDepartment'], ['answer-request-action', 'answerRequest'], ['attach-evidence-action', 'attachEvidence'], ['save-draft-action', 'saveDraft'], ['submit-draft-action', 'submitDraft'], ['discard-draft-action', 'discardDraft'], ['leave-seat-action', 'leaveSeat']]) MCP[k] = [...UI[u]];
MCP['create-proposal-action'][1] = () => ({ issueKey: K, title: 'Weekly video', requiredDepts: 'peer_fa,pm_review,pm_final,director,manager_two', sequential: true });
for (const k of ['get-context-action', 'get-status-action', 'get-audit-action', 'list-requests-action', 'get-scope-action', 'get-progress-action', 'get-drafts-action', 'get-blockers-action', 'get-history-action', 'get-seats-action', 'list-upcoming-action']) MCP[k] = R('pending');
MCP['speak-in-meeting-action'] = ['pending', (w, id) => ({ ...UI.speakInMeeting[1](w, id), round: 1 }), ['fa_peer'], async (w, id) => { await meet(w, id); ok(await w.ui('sendMyAssistant', { proposalId: id, dept: 'peer_fa', note: 'Say the chart is old.' }, 'fa_peer', ext), 'send'); ok(await w.ui('speakInMeeting', { proposalId: id, dept: 'director', stance: 'ready', text: '' }, 'dir_lead', ext), 'convener spoke'); return seat(w, id); }]; // only the person whose assistant holds the seat; in turn, after the convener's own seat
MCP['chair-meeting-action'] = ['pending', (w, id) => ({ proposalId: id, round: 1, agreed: '#1 Friday stands.' }), ['dir_lead'], heard]; // the one AI chair: only the convener's assistant calls it up (owner ruling 2026-12-18)
MCP['get-meeting-action'] = UI.getMeeting;
MCP['list-pending-action'] = ['pending', () => ({ dept: 'peer_fa' }), ['fa_peer', 'fa_other']];
MCP['what-if-action'] = UI.whatIf; MCP['who-am-i-action'] = UI.whoAmI; MCP['list-check-catalogue-action'] = ['none', () => ({}), 'read'];
MCP['suggest-conditions-action'] = ['collecting', suggestion, STAFF];
MCP['propose-scope-action'] = ['checked', handover, []]; // handing a check on is a person's act, in the panel
MCP['ack-scope-action'] = ['checked', (w, id) => ({ proposalId: id, decision: 'ack', dept: 'pm_review' }), ['pm_lead'], hand];
MCP['submit-constraints-action'] = ['collecting', async (w, id) => ({ proposalId: id, dept: 'pm_review', expectedVersion: await v(w, id), constraintsJson: SENT }), ['pm_lead']];

/** Changes that matter: not the call's own record entry, its anchor, or remembered presence and marks of change. */
const real = (rows) => rows.filter((c) => !/^_?(audit|presence|accountRefs|account_refs|personal)/i.test(c.table) && !/^(anchor:|iid:|site-admins$|airef:)/.test(settingKey(c) ?? ''));
/** Reads anyone signed in may make: what they hold for somebody without a role is nothing of a request. */
const OPEN = new Set(['getBoard', 'getBoardVersion', 'getDrafts', 'get-drafts-action', 'whoAmI', 'who-am-i-action', 'list-check-catalogue-action']);
/** Calls without a request in this world, or whose answer is about the caller only: blindness to the issue changes nothing. */
const NOT_ON_ISSUE = new Set(['list-pending-action']);
/** Not in the table, and where its refusals are tested instead. */
const ELSEWHERE = { settleOpenPoint: 'blockers.test.js (it needs a request with an open point)' };

async function once(channel, name, [state, payload, , setup], who, blind) {
  const w = world();
  const id = await S[state](w);
  if (setup) ok((await setup(w, id)) ?? {}, 'setup');
  const p = await payload(w, id);
  if (blind) w.blind.add(who);
  const before = await w.snapshot();
  const r = channel === 'ui' ? await w.ui(name.split('#')[0], p, who, ext) : await w.act(name, p, who);
  const changed = real(diff(before, await w.snapshot()));
  const text = JSON.stringify(r ?? null);
  const told = text.includes('Weekly') || text.includes(`Video ${K}`) || Boolean(id && !r?.error && text.includes(id));
  return { told, code: r?.error?.code ?? 'ok', msg: r?.error?.message, wrote: changed.length, where: [...new Set(changed.map((c) => settingKey(c) ?? c.table))].slice(0, 5).join(' ') };
}

const faults = [];
let cells = 0;
for (const [channel, table] of [['panel', UI], ['agent', MCP]]) {
  for (const [name, def] of Object.entries(table)) {
    const run = async (who, blind) => { cells += 1; return (await quiet(() => once(channel === 'panel' ? 'ui' : 'mcp', name, def, who, blind))).value; };
    const fault = (what) => faults.push(`${channel} ${name}: ${what}`);
    const read = def[2] === 'read';
    const did = [];
    for (const who of PEOPLE) {
      const r = await run(who, false);
      if (r.code === 'ok') did.push(who);
      if (read) {
        if (r.wrote) fault(`a read by ${who} wrote ${r.where}`);
        if (who === 'outsider' && r.code === 'ok' && !OPEN.has(name)) fault('somebody without a role can read it');
      } else if (!def[2].includes(who)) {
        if (r.code === 'ok' || r.wrote) fault(`${who} may not, but got ${r.code} and wrote ${r.where || 'nothing'}`);
      } else if (r.code !== 'ok') fault(`${who} may, but was refused: ${r.code} ${r.msg}`);
    }
    if (read && !did.length) fault('nobody can read it, so its refusals prove nothing');
    if (def[0] === 'none' || NOT_ON_ISSUE.has(name)) continue;
    for (const who of did) {
      const r = await run(who, true);
      if (read ? r.told || r.wrote : r.code === 'ok' || r.wrote) fault(`${who} cannot see the issue, but got ${r.code}${r.wrote ? ` and wrote ${r.where}` : ''}`);
    }
  }
}
const inTable = new Set(Object.keys(UI).map((x) => x.split('#')[0]));
assert.deepEqual(UI_CALLS.filter((c) => !inTable.has(c) && !ELSEWHERE[c]), [], 'panel calls without a line in this table: say who may use them');
assert.deepEqual(Object.values(ACTION_FUNCTIONS).filter((k) => !MCP[k]), [], 'Rovo actions without a line in this table: say who may use them');
assert.deepEqual(faults, [], `rights that differ from the table:\n${faults.join('\n')}`);
console.log(`PASS permissions.table.test.js (${Object.keys(UI).length} panel and ${Object.keys(MCP).length} agent lines, ${cells} calls)`);
