/**
 * Security red team, 2026-11-09 (second pass), each finding pinned after the fix:
 *  F1 a plan re-built inside an unrelated person's request read Teamwork Graph as that person and wrote their
 *     private goal into another team's plan and Jira comment (settle on load, re-plans of other proposals)
 *  F2 a re-plan nobody triggered reused a goal target date that had already passed
 *  F3 assignTeam granted reserved ids, wrote before checking the limits, and lost its audit row on a failure
 *  F4 Teamwork Graph dates that do not exist (2026-02-31) were accepted
 */
import assert from 'node:assert/strict';
import { ConcordiaService } from '../src/core/service.js';
import { MemoryRepo } from '../src/adapters/memoryRepo.js';
import { JsArbiter } from '../src/adapters/jsArbiter.js';
import { createTeamworkGraph } from '../src/adapters/teamworkGraph.js';
import { States } from '../src/core/stateMachine.js';

let n = 0;
const ok = (m) => console.log(`  ok ${++n} ${m}`);
const quiet = async (fn) => { const e = console.error; const w = console.warn; const l = console.log; console.error = console.warn = console.log = () => {}; try { return await fn(); } finally { console.error = e; console.warn = w; console.log = l; } };
const CLOUD = '11111111-1111-4111-8111-111111111111';
const SITE = `ari:cloud:jira::site/${CLOUD}`;
const GOAL = `ari:cloud:townsquare:${CLOUD}:goal/22222222-2222-4222-8222-222222222222`;
const who = { asUser: null }; // the person the simulated Forge asUser() call runs as
function graph(goalsFor) {
  const log = [];
  const twg = createTeamworkGraph({ request: async (q, v, op) => {
    log.push({ op, asUser: who.asUser });
    if (op === 'concordia_issueGoals') return { status: 200, json: async () => ({ data: { jiraWorkItemGoals: { edges: goalsFor(who.asUser).map((node) => ({ node })) } } }) };
    return { status: 200, json: async () => ({ data: {} }) };
  } });
  return { twg, log };
}
const ctxFor = (map) => ({ forIssue: async (k) => ({ source: 'jira-issue', nodes: [{ id: `issue:${k}`, type: 'issue', label: k, metadata: {} }], edges: [], suggestedDepts: [], deadlineHint: null, issueId: map[k], parentId: null }) });
const goal = (name, due) => ({ __typename: 'AtlassianGoal', id: GOAL, name, key: 'G-9', url: null, dueDateEndedAt: `${due}T00:00:00.000Z`, archived: false });

// F1a: a stranger loading an overdue proposal does not have the re-plan read Teamwork Graph as them
{
  let now = Date.UTC(2026, 10, 9, 8);
  const { twg, log } = graph((u) => (u === 'exec' ? [goal('Project Falcon - acquire Contoso', '2026-11-11')] : []));
  const repo = new MemoryRepo();
  const comments = [];
  const depts = { mia: ['marketing', 'product'] };
  const svc = new ConcordiaService({ repo, arbiter: new JsArbiter(), clock: () => now, teamworkGraph: twg, context: ctxFor({ 'MC-1': '10130' }),
    jira: { comment: async (k, t) => comments.push(t), notify: async () => {}, onCommitted: async () => {}, onEscalated: async () => {} },
    directory: { deptsOf: async (a) => new Set(depts[a] ?? []), isDecider: async () => false, isAdmin: async () => false } });
  const mia = { accountId: 'mia', via: 't', channel: 'ui', site: SITE };
  who.asUser = 'mia';
  let pid;
  await quiet(async () => {
    const c = await svc.createProposal(mia, { issueKey: 'MC-1', title: 'Campaign', requiredDepts: 'marketing,product' });
    pid = c.proposalId;
    await svc.submitTyped('submit_release_window', mia, { proposalId: pid, expectedVersion: c.version, urgency: 'normal', dept: 'marketing' });
  });
  const sub = (await repo.listConstraints(pid))[0];
  await repo.upsertConstraints({ ...sub, dept: 'product' }); // the wake-up was lost: the settle on load heals it
  now = (await repo.getProposal(pid)).collectDueAt + 60_000;
  who.asUser = 'exec';
  const r = await quiet(() => svc.getArbitrationStatus({ accountId: 'exec', via: 't', channel: 'api', site: SITE }, { proposalId: pid }).then(() => 'allowed', (e) => e.code));
  assert.equal(r, 'E_NOT_PARTICIPANT');
  assert.deepEqual(log.filter((x) => x.asUser === 'exec').map((x) => x.op), [], 'nothing read as the stranger');
  const arb = await repo.getLatestArbitration(pid);
  assert.ok(arb, 'the proposal was still healed and planned');
  assert.ok(!JSON.stringify(arb.input.context_constraints ?? []).includes('Falcon'), 'no stranger goal in the plan');
  assert.ok(!comments.some((t) => t.includes('Falcon')), 'no stranger goal in the Jira comment');
  ok('F1 a stranger loading an overdue proposal: the plan is healed as nobody, nothing is read as the stranger or written from their goals');
}

// F1b: only a participant (creator or one of its departments) who can see the issue is read as; re-plans of other proposals run as nobody
{
  const now = Date.UTC(2026, 10, 9, 8);
  const { twg, log } = graph((u) => (u === 'exec' ? [goal('Project Falcon - acquire Contoso', '2026-11-11')] : [goal('Ship Q4 launch', '2026-11-20')]));
  const repo = new MemoryRepo();
  const comments = [];
  const depts = { mia: ['marketing', 'product'], exec: ['engineering'] };
  const svc = new ConcordiaService({ repo, arbiter: new JsArbiter(), clock: () => now, teamworkGraph: twg, context: ctxFor({ 'MC-1': '10130' }),
    config: { departmentCapacity: { marketing: 1 } },
    jira: { comment: async (k, t) => comments.push(t), notify: async () => {}, onCommitted: async () => {}, onEscalated: async () => {} },
    directory: { deptsOf: async (a) => new Set(depts[a] ?? []), isDecider: async () => false, isAdmin: async () => false } });
  const mia = { accountId: 'mia', via: 't', channel: 'ui', site: SITE };
  const exec = { accountId: 'exec', via: 't', channel: 'ui', site: SITE };
  who.asUser = 'mia';
  let pid;
  await quiet(async () => {
    const c = await svc.createProposal(mia, { issueKey: 'MC-1', title: 'Campaign', requiredDepts: 'marketing,product' });
    pid = c.proposalId;
    const a = await svc.submitTyped('submit_release_window', mia, { proposalId: pid, expectedVersion: c.version, urgency: 'normal', dept: 'marketing' });
    await svc.submitTyped('submit_release_window', mia, { proposalId: pid, expectedVersion: a.version, urgency: 'normal', dept: 'product' });
  });
  const p = await repo.getProposal(pid);
  assert.equal(p.state, States.PENDING_SIGNOFF);
  assert.ok(JSON.stringify((await repo.getLatestArbitration(pid)).input.context_constraints).includes('Ship Q4 launch'), 'a participant\'s own plan still carries the goal');
  assert.equal(await svc._mayReadGoalsFor(p, mia), true);
  assert.equal(await svc._mayReadGoalsFor(p, exec), false, 'a person in no department of the proposal is never read as');
  assert.equal(await svc._mayReadGoalsFor(p, { accountId: 'system', site: SITE }), false);
  // A plan of exec's (engineering + marketing) displaces mia's plan: the re-plan of mia's proposal runs inside exec's call.
  const chosen = (await repo.getLatestArbitration(pid)).result.chosen;
  const winner = { id: 'prop_other', issueKey: 'ENG-1', requiredDepts: ['engineering', 'marketing'], version: 1 };
  who.asUser = 'exec';
  const before = log.length;
  await quiet(() => svc._run('replan_probe', exec, {}, () => svc._replanYielded(winner, { ...chosen, lead_hours: chosen.lead_hours ?? 4, prep_hours: 0 }, [{ o: p, release: chosen.release_at, lead: chosen.lead_hours ?? 4, prep: 0, deadline: Infinity }])));
  assert.deepEqual(log.slice(before).filter((x) => x.asUser === 'exec').map((x) => x.op), [], 'the displaced proposal is not re-planned as exec');
  const after = await repo.getLatestArbitration(pid);
  assert.ok(!JSON.stringify(after.input.context_constraints ?? []).includes('Falcon'));
  assert.ok(!comments.some((t) => t.includes('Falcon')));
  ok('F1 Teamwork Graph is read only as a participant; a proposal displaced by someone else\'s plan is re-planned as nobody');
}

// F2: a re-plan nobody triggered drops a goal target date that has passed
{
  let now = Date.UTC(2026, 10, 9, 8);
  const { twg } = graph(() => [goal('Ship Q4 launch', '2026-11-12')]);
  const repo = new MemoryRepo();
  const svc = new ConcordiaService({ repo, arbiter: new JsArbiter(), clock: () => now, teamworkGraph: twg, context: ctxFor({ 'MC-1': '10130' }),
    jira: { comment: async () => {}, notify: async () => {}, onCommitted: async () => {}, onEscalated: async () => {} },
    directory: { deptsOf: async () => new Set(['marketing', 'product']), isDecider: async () => false, isAdmin: async () => false } });
  const u = { accountId: 'mia', via: 't', channel: 'ui', site: SITE };
  who.asUser = 'mia';
  let pid;
  await quiet(async () => {
    const c = await svc.createProposal(u, { issueKey: 'MC-1', title: 'Campaign', requiredDepts: 'marketing,product' });
    pid = c.proposalId;
    const a = await svc.submitTyped('submit_release_window', u, { proposalId: pid, expectedVersion: c.version, urgency: 'normal', dept: 'marketing' });
    await svc.submitTyped('submit_release_window', u, { proposalId: pid, expectedVersion: a.version, urgency: 'normal', dept: 'product' });
  });
  const first = (await repo.getLatestArbitration(pid)).input.context_constraints;
  assert.ok(first.some((k) => k.source === 'goal' && k.type === 'release_by'), 'the goal date was a deadline while it could be met');
  const k1 = await svc._contextConstraints(await repo.getProposal(pid));
  assert.ok(k1.some((k) => k.source === 'goal' && k.type === 'release_by'), 'before the date, the no-caller fallback still reuses it');
  now = Date.UTC(2026, 10, 19, 8);
  who.asUser = null;
  const p = await repo.getProposal(pid);
  await repo.updateProposal(p.id, p.version, { outcome: { replanPending: true } });
  const k2 = await svc._contextConstraints(await repo.getProposal(pid));
  assert.ok(!k2.some((k) => k.source === 'goal' && k.type === 'release_by'), JSON.stringify(k2));
  await quiet(() => svc.sweepTimeouts());
  const arb = await repo.getLatestArbitration(pid);
  assert.ok(!(arb.input.context_constraints ?? []).some((k) => k.source === 'goal' && k.type === 'release_by'), 'the sweeper re-plan has no passed goal deadline');
  ok('F2 a goal target date that has passed is not reused as a deadline by a re-plan nobody triggered');
}

// F3: assignTeam validates ids, checks the limits first, and always records what it added
{
  const team = (i) => `ari:cloud:identity::team/${String(i).padStart(8, '0')}-7c9e-4dd2-b7b1-b1447472b4a7`;
  const members = {
    [team(1)]: Array.from({ length: 25 }, (_, i) => `712020:a${i}`),
    [team(3)]: ['system', 'erased-account', 'unknown', '712020:ok1', '712020:ok1', 'bad id!'],
    [team(4)]: Array.from({ length: 5 }, (_, i) => `712020:d${i}`),
  };
  const twg = createTeamworkGraph({ request: async (q, v, op) => ({ status: 200, json: async () => ({ data:
    op === 'concordia_userTeams' ? { atlassianUserInTeams: { edges: [1, 3, 4].map((i) => ({ node: { __typename: 'AtlassianTeam', id: team(i), displayName: `T${i}` } })) } }
    : op === 'concordia_teamMembers' ? { atlassianTeamMembers: { edges: (members[v.t] ?? []).map((a) => ({ node: { __typename: 'AtlassianUser', accountId: a, name: a } })) } } : {} }) }) });
  const repo = new MemoryRepo();
  const svc = new ConcordiaService({ repo, arbiter: new JsArbiter(), teamworkGraph: twg, directory: { deptsOf: async () => new Set(), isDecider: async () => false, isAdmin: async (a) => a.startsWith('adm') } });
  const adm = { accountId: 'adm1', via: 't', channel: 'ui', site: SITE };
  const teamAudits = async () => (await repo.listAudit(null)).filter((e) => e.tool === 'team_assign');

  const r = await quiet(() => svc.assignTeam(adm, { teamId: team(3), dept: 'security' }));
  const sec = (await repo.listMembers()).filter((m) => m.dept === 'security').map((m) => m.accountId);
  assert.deepEqual(sec, ['712020:ok1'], JSON.stringify(sec));
  assert.equal(r.added, 1);
  assert.ok(r.skipped >= 3, String(r.skipped)); // the three reserved ids (the adapter may already drop the malformed one)

  for (let i = 0; i < 30; i++) await repo.addMember({ accountId: `712020:x${i}`, dept: 'legal', addedBy: 'adm', addedAt: 1 });
  const over = await quiet(() => svc.assignTeam(adm, { teamId: team(1), dept: 'legal' }).then(() => 'accepted', (e) => e.code));
  assert.equal(over, 'E_STATE_INVALID');
  assert.equal((await repo.listMembers()).filter((m) => m.dept === 'legal').length, 30, 'a team that does not fit adds nobody');

  const real = svc._grant.bind(svc);
  let calls = 0;
  svc._grant = async (...a) => { if (++calls === 3) throw Object.assign(new Error('legal already has 50 members'), { code: 'E_STATE_INVALID' }); return real(...a); };
  const before = (await teamAudits()).length;
  const mid = await quiet(() => svc.assignTeam(adm, { teamId: team(4), dept: 'engineering' }).catch((e) => e));
  svc._grant = real;
  assert.deepEqual([mid.added, mid.stoppedEarly], [2, true], 'stopped partway: reports the 2 added instead of a failure');
  assert.match(mid.notice, /Added 2; stopped because/);
  const rows = await teamAudits();
  assert.equal(rows.length, before + 1, 'the audit row is written even when a parallel change stops the assignment');
  assert.match(rows.at(-1).result ?? JSON.stringify(rows.at(-1)), /2 added/);
  ok('F3 assignTeam skips reserved and malformed ids, refuses a team that would exceed a limit before writing, and always records what it added');
}

// F4: dates that do not exist are refused
{
  const twg = createTeamworkGraph({ request: async (q, v, op) => ({ status: 200, json: async () => ({ data: op === 'concordia_issueGoals'
    ? { jiraWorkItemGoals: { edges: [goal('Bad date', '2026-02-31'), { ...goal('Good date', '2026-02-28'), id: GOAL.replace('87e4', '97e4') }].map((node) => ({ node })) } } : {} }) }) });
  const r = await quiet(() => twg.goalsFor({ site: SITE, issueId: '10130' }));
  assert.equal(r.source, 'teamwork-graph', JSON.stringify(r));
  const byName = Object.fromEntries(r.goals.map((g) => [g.name, g.dueDate]));
  assert.equal(byName['Bad date'], null);
  assert.equal(byName['Good date'], '2026-02-28');
  ok('F4 a Teamwork Graph date that does not exist (2026-02-31) is not used as a date');
}

console.log(`redteam.sec2: ${n} passed`);
