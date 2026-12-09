/**
 * C19 B5 (2026-11-22), rebuilt after red team R1: AI earns authority per site x department x kind of condition (§1B no. 7
 * and 8). A verified suggestion is credited only when a person of that department reviews it: sent as suggested +1 +2,
 * sent changed +1 +1, replaced or thrown away +1 −1, dismissed +1 −1; a made-up quote −3; replaced in the same round −2.
 * Levels: L0 suggest only; L1 (score >= 5, >= 10 checked, >= 90 %) shows the department's suggestions first; L2 (>= 15, >= 30, >= 95 %) "Use all".
 * Design decisions 2026-11-22: nothing is pre-filled at any level; one proposal counts at most once per scope.
 * Every test below that names a ledger row (L01...) reproduces an attack from the red team and must stay refused.
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createApp } from '../src/app.js';
import { createTeamworkGraph, commentRef } from '../src/adapters/teamworkGraph.js';
import { MemoryRepo } from '../src/adapters/memoryRepo.js';
import { ForgeSqlRepo } from '../src/adapters/forgeSqlRepo.js';
import { sqliteClient } from './helpers/sqliteClient.js';
import { JsArbiter } from '../src/adapters/jsArbiter.js';
import { suggestionKey, trustKey, sampleMark, SETTINGS_KEY_MAX } from '../src/core/service.js';

let n = 0;
const ok = (m) => console.log(`  ok ${++n} ${m}`);
const SITE = 'ari:cloud:jira::site/11111111-1111-4111-8111-111111111111';
// 40 distinct whole sentences that each state a key rotation (4 comments of 10), 40 that state Legal's 24 hours.
const secSentence = (i) => `Please rotate signing key number ${i} before launch.`;
const legalSentence = (i) => `Legal needs 24 hours to review release note ${i}.`;
const chunk = (f, c) => Array.from({ length: 10 }, (_, k) => f(c * 10 + k)).join(' ');
const CHAT = 'Thanks everyone, I will look at this again tomorrow morning after the standup meeting.';
const NEG = 'We do not need a pen test for this campaign.';
let comments = [
  ...[0, 1, 2, 3].map((c) => ({ __typename: 'JiraWorkItemComment', content: chunk(secSentence, c), createdAt: `2026-11-0${c + 1}T10:00:00.000Z` })),
  ...[0, 1, 2, 3].map((c) => ({ __typename: 'JiraWorkItemComment', content: chunk(legalSentence, c), createdAt: `2026-11-1${c + 1}T10:00:00.000Z` })),
  { __typename: 'JiraWorkItemComment', content: CHAT, createdAt: '2026-11-20T10:00:00.000Z' },
  { __typename: 'JiraWorkItemComment', content: NEG, createdAt: '2026-11-21T10:00:00.000Z' },
];
const refOf = (content) => { const c = comments.find((x) => x.content === content); return commentRef(c.content, c.createdAt.slice(0, 10)); };
const secRef = (i) => refOf(chunk(secSentence, Math.floor(i / 10)));
const legalRef = (i) => refOf(chunk(legalSentence, Math.floor(i / 10)));
const twg = createTeamworkGraph({ request: async (_q, _v, op) => ({ status: 200, json: async () => (op === 'concordia_issueComments' ? { data: { jiraWorkItemComments: { edges: comments.map((node) => ({ node })) } } } : { data: {} }) }) });
const DEPTS = { mia: ['marketing'], lena: ['legal'], sam: ['security'], eli: ['engineering'], adam: ['marketing', 'legal', 'engineering', 'security'] };
const directory = { deptsOf: async (id) => new Set(DEPTS[id] ?? []), isDecider: async () => false, isAdmin: async (id) => id === 'adam' };
const context = { forIssue: async (key) => ({ source: 'jira-issue', nodes: [{ id: `issue:${key}`, type: 'issue', label: key, metadata: {} }], edges: [], suggestedDepts: [], issueId: '10130', parentId: null }) };

function world(repo = new MemoryRepo()) {
  const app = createApp({ repo, directory, arbiter: new JsArbiter(), context, teamworkGraph: twg });
  const act = (key, inputs, who, site = SITE) => app.handleAction({ action: key, inputs, context: { accountId: who, installContext: site } });
  const ui = (call, payload, who, issue = ISSUE.get(payload?.proposalId) ?? 'MC-1') => app.handleUiResolver({ call, payload, context: { accountId: who, installContext: SITE, extension: { issue: { key: issue } } } });
  return { repo, app, act, ui };
}
// Groups 1-2 run on their own storage (records are per site, so they would carry into the real-path counts).
const W0 = world();
let { repo, act, ui } = W0;
// One issue per proposal (a person may have at most 5 open proposals on one issue).
const ISSUE = new Map();
let seq = 1;
const open = async (title = 'Spring campaign', depts = 'marketing,legal,security') => {
  const issueKey = `MC-${++seq}`;
  const r = await act('create-proposal-action', { issueKey, title, requiredDepts: depts }, 'mia');
  assert.ok(!r.error, JSON.stringify(r));
  ISSUE.set(r.proposalId, issueKey);
  return r.proposalId;
};
const trustOf = async (pid, dept) => (await act('get-progress-action', { proposalId: pid }, 'adam')).proposals[0].aiTrust.find((t) => t.dept === dept);
const auditOf = async (pid) => (await act('get-audit-action', { proposalId: pid }, 'adam')).events.filter((e) => e.tool === 'ai_score').map((e) => e.result);
const suggestSec = (pid, i, who = 'mia', extra = {}) => act('suggest-conditions-action', { proposalId: pid, dept: 'security', kind: 'required_checks', checks: 'key_rotation', commentRef: secRef(i), quote: secSentence(i), ...extra }, who);
/** A well-formed comment ref get-context-action never handed out: the one provable kind of made-up quote (R9 direction 1). */
const FAKE_REF = 'c-20200101-0000000000';
const suggestLegal = (pid, i, who = 'mia') => act('suggest-conditions-action', { proposalId: pid, dept: 'legal', kind: 'review_requirement', minReviewHours: 24, commentRef: legalRef(i), quote: legalSentence(i) }, who);
const version = async (pid) => (await act('get-status-action', { proposalId: pid }, 'adam')).version;
/** A person of the department uses the suggestion (or finds it pre-filled) and sends the draft unchanged. */
async function reviewAndSend(pid, s, who, kind) {
  assert.ok(!s.error, JSON.stringify(s));
  if (s.status === 'open') { const a = await ui('adoptSuggestion', { proposalId: pid, suggestionId: s.suggestionId }, who); assert.ok(!a.error, JSON.stringify(a)); }
  const sent = await act('submit-draft-action', { proposalId: pid, kind, expectedVersion: await version(pid) }, who);
  assert.ok(!sent.error, JSON.stringify(sent));
}

/** One credited decision: a new proposal, the department's own assistant suggests, a person uses and sends it (one proposal
 * counts once per scope, design decision 2026-11-22). The proposal is withdrawn afterwards so the creator stays under the
 * open-proposal limits. */
async function earnOne(i, dept = 'security') {
  const pid = await open(`Earn ${dept} ${i}`, 'marketing,legal,security');
  const s = dept === 'security' ? await suggestSec(pid, i % 40, 'sam') : await suggestLegal(pid, i % 40, 'lena');
  await reviewAndSend(pid, s, dept === 'security' ? 'sam' : 'lena', dept === 'security' ? 'required_checks' : 'review_requirement');
  await ui('withdrawProposal', { proposalId: pid, reason: 'test decision done' }, 'mia');
  return pid;
}

// 1. L01: nobody outside a department can raise its level, however many verified quotes they send
{
  const pid = await open();
  for (let i = 0; i < 10; i++) { const r = await suggestSec(pid, i); assert.ok(!r.error && r.status === 'open', JSON.stringify(r)); }
  assert.match((await suggestSec(pid, 10)).error?.message ?? '', /10 suggestions waiting from outside the department/, 'L31/L34: outsiders together keep at most 10 waiting per department');
  assert.ok(!(await suggestSec(pid, 11, 'sam')).error, 'L31: Security\'s own assistant is not blocked by an outsider\'s suggestions');
  const t = await trustOf(pid, 'security');
  assert.deepEqual([t.level, t.score, t.samples], ['L0', 0, 0], 'verified quotes alone earn nothing until Security reviews them');
  assert.equal((await act('get-drafts-action', { proposalId: pid }, 'sam')).drafts.length, 0, 'and nothing is written into Security\'s draft');
  ok('L01/L31: verified suggestions from Marketing leave Security at L0 / score 0; one outsider can keep 10 waiting, Security still can suggest');
}

// 2. L01 (B R2): using a suggestion and throwing the draft away is +1 −1, not a way to farm points
{
  const pid = await open();
  for (let i = 0; i < 6; i++) {
    const s = await suggestSec(pid, i, i < 3 ? 'mia' : 'sam');
    assert.ok(!(await ui('adoptSuggestion', { proposalId: pid, suggestionId: s.suggestionId }, 'sam')).error);
    assert.ok(!(await act('discard-draft-action', { proposalId: pid, kind: 'required_checks' }, 'sam')).error);
  }
  const t = await trustOf(pid, 'security');
  assert.deepEqual([t.level, t.score, t.samples], ['L0', 0, 1], 'one proposal counts once per scope (design decision, R6 L44); outside ones are not scored (R4 L35)');
  ok('L01/L35: use-then-discard scores 0 and stays at L0; outsiders\' suggestions never move the department\'s record');
}

// 3. the real path (the department's own assistant suggests, a person uses and sends; one proposal counts once): L1 after 10
// decisions, one step at a time to L2 after 30; Legal capped at L1; nothing is ever pre-filled (design decision 2026-11-22)
({ repo, act, ui } = world());
{
  for (let i = 0; i < 9; i++) await earnOne(i);
  const p9 = await open('Before L1', 'marketing,legal,security');
  assert.equal((await trustOf(p9, 'security')).level, 'L0', 'still L0 after 9 decisions');
  const tenth = await earnOne(9);
  let t = await trustOf(p9, 'security');
  assert.deepEqual([t.level, t.score, t.samples, t.passRate], ['L1', 30, 10, 100]);
  assert.ok((await auditOf(tenth)).some((r) => /security\/required_checks \+3 \(sent as suggested \(\+1 \+2\)\) · score 30 · L0→L1/.test(r)));
  const outsider = await suggestSec(p9, 10);
  assert.equal(outsider.status, 'open', 'a suggestion from outside the department waits for Security (red team R2 L17)');
  await ui('dismissSuggestion', { proposalId: p9, suggestionId: outsider.suggestionId }, 'sam');
  const own = await suggestSec(p9, 11, 'sam');
  assert.deepEqual([own.status, own.level], ['open', 'L1'], 'at L1 the department\'s own suggestion is NOT pre-filled: a person uses it (design decision)');
  assert.equal((await act('get-drafts-action', { proposalId: p9 }, 'sam')).drafts.length, 0);
  await ui('withdrawProposal', { proposalId: p9, reason: 'test' }, 'mia');
  for (let i = 10; i < 29; i++) await earnOne(i);
  const p29 = await open('Before L2', 'marketing,legal,security');
  assert.equal((await trustOf(p29, 'security')).level, 'L1', 'L1 after 29 decisions (the outsider\'s dismissed suggestion was not a sample)');
  await ui('withdrawProposal', { proposalId: p29, reason: 'test' }, 'mia');
  await earnOne(29);
  const pL2 = await open('At L2', 'marketing,legal,security');
  t = await trustOf(pL2, 'security');
  assert.deepEqual([t.level, t.samples], ['L2', 30]);
  for (let i = 0; i < 30; i++) await earnOne(i, 'legal');
  const legal = await trustOf(pL2, 'legal');
  assert.deepEqual([legal.level, legal.cap, legal.samples, legal.score], ['L1', 'L1', 30, 90], 'Legal stops at L1 whatever its record');
  await ui('withdrawProposal', { proposalId: pL2, reason: 'test' }, 'mia');
  ok('one credited decision per proposal: L0→L1 after 10 (score 30), L1 shows first but never pre-fills, L2 after 30; Legal capped at L1');
}

// 4. "Use all" needs L2 and one's own department; replaced before sending scores 0; sent then replaced in the same round −2
{
  const pid = await open('Use all');
  assert.equal((await ui('adoptAllSuggestions', { proposalId: pid }, 'lena')).error?.code, 'E_NOT_FOUND');
  await act('save-draft-action', { proposalId: pid, kind: 'review_requirement', minReviewHours: 2 }, 'lena');
  await suggestLegal(pid, 30);
  assert.equal((await ui('adoptAllSuggestions', { proposalId: pid }, 'lena')).error?.code, 'E_FORBIDDEN', 'Legal (L1) uses suggestions one by one');
  await act('save-draft-action', { proposalId: pid, kind: 'required_checks', checks: 'dependency_scan' }, 'sam');
  await suggestSec(pid, 30); await suggestSec(pid, 31);
  assert.equal((await ui('adoptAllSuggestions', { proposalId: pid, dept: 'security' }, 'eli')).error?.code, 'E_NOT_FOUND', 'nobody uses another department\'s suggestions');
  const all = await ui('adoptAllSuggestions', { proposalId: pid }, 'sam');
  assert.equal(all.adopted, 2, JSON.stringify(all));
  const before = (await trustOf(pid, 'security')).score;
  const sent = await act('submit-required-checks-action', { proposalId: pid, expectedVersion: await version(pid), checks: 'dependency_scan' }, 'sam');
  assert.ok(!sent.error, JSON.stringify(sent));
  assert.equal((await trustOf(pid, 'security')).score, before, 'both suggestions replaced before sending: +1 −1 each');
  const s3 = await suggestSec(pid, 32, 'sam');
  assert.equal(s3.status, 'open', 'never pre-filled (design decision)');
  await ui('adoptSuggestion', { proposalId: pid, suggestionId: s3.suggestionId }, 'sam');
  await act('submit-draft-action', { proposalId: pid, kind: 'required_checks', expectedVersion: await version(pid) }, 'sam');
  const b2 = (await trustOf(pid, 'security')).score;
  assert.equal(b2, before + 3);
  await act('submit-required-checks-action', { proposalId: pid, expectedVersion: await version(pid), checks: 'pen_test' }, 'sam');
  assert.equal((await trustOf(pid, 'security')).score, b2 - 2, 'replaced in the same round: −2');
  assert.ok((await auditOf(pid)).some((r) => /-2 \(the department replaced the condition taken from the suggestion in the same round \(−2\)\)/.test(r)));
  ok('"Use all" only at L2 for one\'s own department; replaced before sending scores 0, sent then replaced in the same round −2');
}

// 5. L04: a made-up quote from the department's own assistant pauses the scope; from outside it pauses only that person
{
  const pid = await open('Fabrication');
  const before = await trustOf(pid, 'security');
  assert.ok(['L1', 'L2'].includes(before.level), before.level); // group 4's replaced suggestions count as not used (R4), which can drop L2 to L1
  const outside = await suggestSec(pid, 33, 'mia', { commentRef: FAKE_REF });
  assert.equal(outside.error?.code, 'E_QUOTE_UNVERIFIED');
  let t = await trustOf(pid, 'security');
  assert.deepEqual([t.paused, t.pausedAssistants, t.score, t.level], [false, 1, before.score, before.level], 'outsider: only their assistant is paused; the department keeps its score and level (red team R2 L17)');
  assert.match((await suggestSec(pid, 34, 'mia')).error?.message ?? '', /your assistant's suggestions/);
  assert.ok(!(await suggestSec(pid, 34, 'sam')).error, 'Security\'s own assistant still works');
  const own = await suggestSec(pid, 35, 'sam', { commentRef: FAKE_REF });
  assert.equal(own.error?.code, 'E_QUOTE_UNVERIFIED');
  t = await trustOf(pid, 'security');
  assert.deepEqual([t.level, t.paused], ['L0', true], 'own assistant: paused, L0 at once');
  assert.ok((await auditOf(pid)).some((r) => /-3 .* L[12]→L0 .* paused/.test(r)));
  assert.equal((await suggestSec(pid, 36, 'sam')).error?.code, 'E_STATE_INVALID');
  assert.equal((await ui('setAiSuggestions', { proposalId: pid, dept: 'security', kind: 'required_checks', enabled: true }, 'mia')).error?.code, 'E_NOT_DEPT_MEMBER');
  const on = await ui('setAiSuggestions', { proposalId: pid, dept: 'security', kind: 'required_checks', enabled: true }, 'sam');
  assert.deepEqual([on.enabled, on.level], [true, 'L0']);
  t = await trustOf(pid, 'security');
  assert.deepEqual([t.paused, t.pausedAssistants], [false, 0], 'turning on lifts both pauses');
  await reviewAndSend(pid, await suggestSec(pid, 37, 'sam'), 'sam', 'required_checks');
  assert.equal((await trustOf(pid, 'security')).level, 'L1', 'one step up, though the record would allow L2');
  ok('L04/L17: an outsider\'s made-up quote pauses only that assistant (score untouched); the department\'s own pauses the scope to L0; climbs back one step');
}

// 6. L02 and L05: fragments, negation, unsupported conditions, changed comments and cut comments are refused without a score
{
  const pid = await open('Refusals');
  const t0 = await trustOf(pid, 'security');
  const ref = refOf(NEG);
  const frag = await act('suggest-conditions-action', { proposalId: pid, dept: 'security', kind: 'required_checks', checks: 'pen_test', commentRef: ref, quote: 'need a pen test for this campaign.' }, 'mia');
  assert.match(frag.error?.message ?? '', /only part of a sentence/);
  // R4: whether the sentence states the condition is a hint shown to the person, never a reason to refuse or to pre-fill
  const neg = await act('suggest-conditions-action', { proposalId: pid, dept: 'security', kind: 'required_checks', checks: 'pen_test', commentRef: ref, quote: NEG }, 'mia');
  assert.deepEqual([neg.status, neg.warnings], ['open', ['contains a negation, condition or hedge']]);
  const chat = await act('suggest-conditions-action', { proposalId: pid, dept: 'security', kind: 'required_checks', checks: 'key_rotation', commentRef: refOf(CHAT), quote: CHAT }, 'mia');
  assert.deepEqual(chat.warnings, ['does not mention key rotation']);
  const hours = await act('suggest-conditions-action', { proposalId: pid, dept: 'legal', kind: 'review_requirement', minReviewHours: 48, commentRef: legalRef(0), quote: legalSentence(0) }, 'mia');
  assert.deepEqual(hours.warnings, ['does not state 48 hours']);
  const shown = (await ui('getBoard', {}, 'sam', ISSUE.get(pid))).proposals.find((x) => x.proposalId === pid).suggestions.find((x) => x.suggestionId === neg.suggestionId);
  assert.deepEqual(shown.warnings, ['contains a negation, condition or hedge'], 'the warning is on the board for Security to read');
  const saved = comments;
  await act('get-context-action', { proposalId: pid }, 'mia'); // the assistant reads the comments first: their refs are handed out
  const ref0 = secRef(0);
  comments = comments.map((c, i) => (i === 0 ? { ...c, content: `${c.content} Edited.` } : c));
  const edited = await act('suggest-conditions-action', { proposalId: pid, dept: 'security', kind: 'required_checks', checks: 'key_rotation', commentRef: ref0, quote: secSentence(0) }, 'mia');
  assert.match(edited.error?.message ?? '', /may have been edited or removed/);
  const LONG = `${'Filler words here. '.repeat(60)}Please rotate the vault key before launch.`;
  comments = [...saved, { __typename: 'JiraWorkItemComment', content: LONG, createdAt: '2026-11-22T10:00:00.000Z' }];
  const cutText = LONG.replace(/\s+/g, ' ').trim().slice(0, 1000).trim();
  const cut = await act('suggest-conditions-action', { proposalId: pid, dept: 'security', kind: 'required_checks', checks: 'key_rotation', commentRef: commentRef(cutText, '2026-11-22'), quote: 'Please rotate the vault key before launch.' }, 'mia');
  assert.match(cut.error?.message ?? '', /longer than the 1000 characters/);
  comments = saved;
  const t1 = await trustOf(pid, 'security');
  assert.deepEqual([t1.score, t1.samples, t1.paused, t1.pausedAssistants], [t0.score, t0.samples, false, 0], 'none of these is a made-up quote: no score, no pause');
  ok('L02/L05/L27: fragments, edited and cut comments are refused without a score; negations and missing words are shown as warnings');
}

// 7. L03: parallel calls cannot lose a −3 or a pause (compare-and-set)
for (const [label, mk] of [['memory', () => new MemoryRepo()], ['sql', () => new ForgeSqlRepo(sqliteClient())]]) {
  const w = world(mk());
  const pid = (await w.act('create-proposal-action', { issueKey: 'MC-1', title: 'Race', requiredDepts: 'marketing,security' }, 'mia')).proposalId;
  const ids = [];
  for (let i = 0; i < 5; i++) ids.push((await w.act('suggest-conditions-action', { proposalId: pid, dept: 'security', kind: 'required_checks', checks: 'key_rotation', commentRef: secRef(i), quote: secSentence(i) }, 'sam')).suggestionId);
  await Promise.all([
    w.act('suggest-conditions-action', { proposalId: pid, dept: 'security', kind: 'required_checks', checks: 'key_rotation', commentRef: FAKE_REF, quote: secSentence(5) }, 'sam'),
    ...ids.map((id) => w.ui('dismissSuggestion', { proposalId: pid, suggestionId: id }, 'sam')),
  ]);
  const t = (await w.act('get-progress-action', { proposalId: pid }, 'adam')).proposals[0].aiTrust.find((x) => x.dept === 'security');
  assert.deepEqual([t.samples, t.score, t.paused], [2, -3, true], `${label}: ${JSON.stringify(t)}`); // the made-up quote, and this proposal once (design decision)
  const states = (await w.repo.listSettingsPrefix(`aisg:MC-1:`)).values();
  assert.equal([...states].filter((x) => x.status === 'dismissed').length, 5, `${label}: all five dismissals applied once each`);
}
ok('L03: one made-up quote and five dismissals at once: each state change applied once, the pause kept (memory and SQL)');

// 8. L06 and L08: a "Sample:" title alone is not a sample; each sample starts from the same record; off hides suggestions
{
  const fake = await open('Sample: not really');
  assert.equal((await trustOf(fake, 'security')).sample, false, 'a title does not make a sample');
  const run = async () => {
    const sp = (await ui('createProposal', { title: 'Sample: Enterprise GenAI & Pricing Launch', requiredDepts: 'engineering,security,legal' }, 'adam', 'DEMO-1')).proposalId;
    assert.equal((await ui('seedSampleSuggestions', { proposalId: sp }, 'adam', 'DEMO-1')).added, 3);
    const board = async () => (await ui('getBoard', {}, 'adam', 'DEMO-1')).proposals.find((x) => x.proposalId === sp);
    let b = await board();
    const at = (d) => b.aiTrust.find((x) => x.dept === d);
    const start = ['legal', 'security', 'engineering'].map((d) => [at(d).level, at(d).score, at(d).sample]);
    const id = (d) => b.suggestions.find((x) => x.dept === d).suggestionId;
    await ui('adoptSuggestion', { proposalId: sp, suggestionId: id('legal') }, 'adam', 'DEMO-1');
    await ui('adoptSuggestion', { proposalId: sp, suggestionId: id('security') }, 'adam', 'DEMO-1');
    await ui('dismissSuggestion', { proposalId: sp, suggestionId: id('engineering') }, 'adam', 'DEMO-1');
    for (const [dept, kind] of [['legal', 'review_requirement'], ['security', 'required_checks']]) {
      const r = await act('submit-draft-action', { proposalId: sp, kind, dept, expectedVersion: (await act('get-status-action', { proposalId: sp }, 'adam')).version }, 'adam');
      assert.ok(!r.error, JSON.stringify(r));
    }
    b = await board();
    return { start, end: ['legal', 'security', 'engineering'].map((d) => [at(d).level, at(d).score]) };
  };
  const first = await run();
  const second = await run();
  assert.deepEqual(first.start, [['L0', 4, true], ['L1', 14, true], ['L0', 3, true]]);
  assert.deepEqual(first.end, [['L1', 7], ['L2', 17], ['L0', 3]], 'Legal 4+3 → L1, Security 14+3 → L2, Engineering +1 −1');
  assert.deepEqual(second, first, 'a second sample shows the same moves');
  const pid = await open('Off switch');
  await suggestLegal(pid, 39);
  await ui('setAiSuggestions', { proposalId: pid, dept: 'legal', kind: 'review_requirement', enabled: false }, 'lena');
  const pr = (await ui('getBoard', {}, 'lena', ISSUE.get(pid))).proposals.find((x) => x.proposalId === pid);
  assert.deepEqual([pr.suggestions.filter((x) => x.dept === 'legal').length, pr.aiTrust.find((x) => x.dept === 'legal').off], [0, true], 'off hides Legal\'s suggestions');
  assert.match((await suggestLegal(pid, 38)).error?.message ?? '', /switched off/);
  ok('L06/L08: titles do not make samples; samples are reproducible (L0→L1, L1→L2, +1 −1); switching off hides and refuses');
}

// 9. L14: no raw quote stored, no account id in what the board shows
{
  const pid = await open('Privacy');
  const s = await suggestSec(pid, 39);
  const rec = await repo.getSetting(suggestionKey({ issueKey: ISSUE.get(pid), id: pid }, s.suggestionId));
  assert.equal(rec.quoteRaw, undefined);
  assert.match(rec.quoteHash, /^[0-9a-f]{32}$/);
  const pr = (await ui('getBoard', {}, 'sam', ISSUE.get(pid))).proposals.find((x) => x.proposalId === pid);
  assert.ok(pr.suggestions.every((x) => x.by === undefined), 'the board does not hand out who suggested it');
  ok('L14: the raw sentence is not kept (hash + masked text); the board shows no account ids for suggestions');
}

// 10. Red team R2 regressions (L15-L24)
{
  // L21: every settings key fits settings.k VARCHAR(64) with the longest allowed issue key and department key
  const longest = { issueKey: 'ABCDEFGHIJ-1234567', id: 'prp_ffffffff-ffff-4fff-bfff-ffffffffffff' };
  const keys = [suggestionKey(longest, 'sug_ffffffffffffffff'), trustKey({ dept: 'abcdefghijklmnopqrst', kind: 'review_requirement', sample: longest.id }), trustKey({ dept: 'abcdefghijklmnopqrst', kind: 'review_requirement', sample: null }), sampleMark(longest.id)];
  for (const k of keys) assert.ok(k.length <= SETTINGS_KEY_MAX, `${k} is ${k.length} characters (settings.k holds ${SETTINGS_KEY_MAX})`);

  ({ repo, act, ui } = world());
  // L15: thirty used suggestions for the same condition, sent once, count once and move the level at most one step
  const farm = await open('One send');
  for (let i = 0; i < 10; i++) {
    const s = await suggestSec(farm, i, 'sam');
    assert.ok(!(await ui('adoptSuggestion', { proposalId: farm, suggestionId: s.suggestionId }, 'sam')).error);
  }
  await act('submit-draft-action', { proposalId: farm, kind: 'required_checks', expectedVersion: await version(farm) }, 'sam');
  let t = await trustOf(farm, 'security');
  assert.deepEqual([t.level, t.score, t.samples], ['L0', 3, 1], 'one send, ten suggestions: +3 once (R3 L29: one event per send)');
  // the same sentence suggested, used and sent again is not counted again
  const again1 = await suggestSec(farm, 0, 'sam');
  if (again1.status === 'open') await ui('adoptSuggestion', { proposalId: farm, suggestionId: again1.suggestionId }, 'sam');
  await act('submit-draft-action', { proposalId: farm, kind: 'required_checks', expectedVersion: await version(farm) }, 'sam');
  assert.deepEqual([(await trustOf(farm, 'security')).score, (await trustOf(farm, 'security')).samples], [3, 1], 'R3 L29: a sentence counts once');

  // L16/L22: negations anywhere, questions, numbers without an hour unit, abbreviations and cut sentences are refused unscored
  const LONG = `${'Filler words here. '.repeat(52)}Security requires a pen test on the payment page before launch.`;
  const extra = [
    'The pen test is, as far as I know, not something we need here.',
    'Legal does not need 24 hours for this one.',
    'Legal needs 24 minutes to skim this.',
    'Security needs a pen test, e.g. on the login page.',
    'Do we need a pen test?',
    'We closed 24 tickets and Legal reviews it.',
    LONG,
  ];
  const base = comments;
  comments = [...base, ...extra.map((content, i) => ({ __typename: 'JiraWorkItemComment', content, createdAt: `2026-11-2${i}T12:00:00.000Z` }))];
  const ref = (content, i) => commentRef(content.replace(/\s+/g, ' ').trim().slice(0, 1000).trim(), `2026-11-2${i}`);
  const sec = (quote, i) => act('suggest-conditions-action', { proposalId: farm, dept: 'security', kind: 'required_checks', checks: 'pen_test', commentRef: ref(extra[i], i), quote }, 'mia');
  const leg = (quote, i) => act('suggest-conditions-action', { proposalId: farm, dept: 'legal', kind: 'review_requirement', minReviewHours: 24, commentRef: ref(extra[i], i), quote }, 'mia');
  const warn = async (p) => { const r = await p; assert.ok(!r.error, JSON.stringify(r)); return r.warnings ?? []; };
  assert.deepEqual(await warn(sec(extra[0], 0)), ['contains a negation, condition or hedge'], 'negation far from the condition: a warning');
  assert.deepEqual(await warn(leg(extra[1], 1)), ['contains a negation, condition or hedge'], 'negated hours: a warning');
  assert.deepEqual(await warn(leg(extra[2], 2)), ['does not state 24 hours'], 'minutes are not hours');
  assert.match((await sec('Security needs a pen test, e.g.', 3)).error?.message ?? '', /only part of a sentence/, '"e.g." does not end a sentence');
  assert.deepEqual(await warn(sec(extra[3], 3)), [], 'the whole sentence with "e.g." is clean');
  assert.deepEqual(await warn(sec(extra[4], 4)), ['is a question']);
  assert.deepEqual(await warn(leg(extra[5], 5)), ['does not state 24 hours'], 'a count of tickets is not hours');
  const cutTail = LONG.replace(/\s+/g, ' ').trim().slice(0, 1000).trim().split('. ').at(-1);
  assert.ok((await sec(cutTail, 6)).error, 'the cut last sentence of a long comment is not a sentence');
  for (const [q, w] of [['We don\u2019t need a pen test before launch.', 'curly apostrophe'], ['Security will drop the pen test for this launch.', 'drop'], ['這次上線不需要 pen test。', 'Chinese negation']]) {
    const content = q;
    comments = [...comments, { __typename: 'JiraWorkItemComment', content, createdAt: '2026-11-29T12:00:00.000Z' }];
    const r = await act('suggest-conditions-action', { proposalId: farm, dept: 'security', kind: 'required_checks', checks: 'pen_test', commentRef: commentRef(content, '2026-11-29'), quote: q }, 'mia');
    assert.deepEqual(r.warnings, ['contains a negation, condition or hedge'], `R3 L27 ${w}`);
  }
  comments = base;
  t = await trustOf(farm, 'security');
  assert.deepEqual([t.score, t.samples, t.paused], [3, 1, false], 'none of these scored');
  for (const x of (await ui('getBoard', {}, 'sam', ISSUE.get(farm))).proposals.find((y) => y.proposalId === farm).suggestions) await ui('dismissSuggestion', { proposalId: farm, suggestionId: x.suggestionId }, x.dept === 'legal' ? 'lena' : 'sam');

  // L19/L38: a ref Concordia never handed out is made up; a handed-out ref whose comment changed is not
  await act('get-context-action', { proposalId: farm }, 'sam');
  const fakeRef = `${secRef(0).slice(0, 11)}0000000000`;
  const fake = await act('suggest-conditions-action', { proposalId: farm, dept: 'security', kind: 'required_checks', checks: 'key_rotation', commentRef: fakeRef, quote: secSentence(1) }, 'sam');
  assert.match(fake.error?.message ?? '', /was never given out/);
  t = await trustOf(farm, 'security');
  assert.equal(t.paused, true, 'R4 L38: the department\'s own assistant using a made-up ref is paused');
  await ui('setAiSuggestions', { proposalId: farm, dept: 'security', kind: 'required_checks', enabled: true }, 'sam');
  const savedC = comments;
  const handedOut = secRef(0);
  comments = comments.map((c, i) => (i === 0 ? { ...c, content: `${c.content} Edited.` } : c));
  const changed = await act('suggest-conditions-action', { proposalId: farm, dept: 'security', kind: 'required_checks', checks: 'key_rotation', commentRef: handedOut, quote: secSentence(1) }, 'sam');
  comments = savedC;
  assert.match(changed.error?.message ?? '', /may have been edited or removed/, 'a handed-out ref whose comment was edited: refused, no score');
  t = await trustOf(farm, 'security');
  assert.equal(t.paused, false);
  const scoreAfterFake = t.score;

  // L17/L23: three outside accounts making things up do not lower the department
  // (eli is not on this proposal; the two outside participants are Marketing and Legal)
  for (const who of ['mia', 'lena']) assert.equal((await act('suggest-conditions-action', { proposalId: farm, dept: 'security', kind: 'required_checks', checks: 'key_rotation', commentRef: FAKE_REF, quote: secSentence(2) }, who)).error?.code, 'E_QUOTE_UNVERIFIED');
  t = await trustOf(farm, 'security');
  assert.deepEqual([t.score, t.pausedAssistants, t.level], [scoreAfterFake, 2, 'L0'], 'score untouched by outsiders');

  // L18/L24: 10 dismissals at once all count; the same suggestion dismissed three times at once counts once
  // (sentences not counted before in this scope: a sentence counts once, R3 L29)
  const race = await open('Race 25', 'marketing,security');
  const ids = [];
  for (let i = 20; i < 30; i++) ids.push((await suggestSec(race, i, 'sam')).suggestionId);
  const before = await trustOf(race, 'security');
  const res = await Promise.all(ids.map((id) => ui('dismissSuggestion', { proposalId: race, suggestionId: id }, 'sam')));
  assert.equal(res.filter((r) => r.error).length, 0, JSON.stringify(res.find((r) => r.error)));
  assert.equal((await trustOf(race, 'security')).samples, before.samples + 1, 'ten dismissals in one proposal: one sample (design decision)');
  const race2 = await open('Race 3', 'marketing,security');
  const one = (await suggestSec(race2, 30, 'sam')).suggestionId;
  const triple = await Promise.all([1, 2, 3].map(() => ui('dismissSuggestion', { proposalId: race2, suggestionId: one }, 'sam')));
  assert.equal(triple.filter((r) => !r.error).length, 1, 'the same suggestion dismissed three times at once: applied once');
  assert.equal((await trustOf(race, 'security')).samples, before.samples + 2);
  ok('R2/R3: keys fit VARCHAR(64); one send counts once and a sentence once; negation, question, hours without a unit warned (curly and Chinese too); cut or partial sentences refused; unknown refs unscored, missing quote in an unchanged comment is made up; outsiders cannot lower a department; parallel dismissals exact');
}

// 11. R4 source fixes (2026-11-22)
{
  ({ repo, act, ui } = world());
  // (a) the reason of a draft cannot pose as a checked quote; a used suggestion's own reason can be kept while editing
  const pid = await open('R4', 'marketing,legal,security');
  const fake = await act('save-draft-action', { proposalId: pid, kind: 'required_checks', checks: 'pen_test', rationale: 'From a comment on 2026-11-02: "Security requires a pen test."' }, 'sam');
  assert.equal(fake.error?.code, 'E_SCHEMA', 'L30: reserved reason refused');
  assert.equal((await act('save-draft-action', { proposalId: pid, kind: 'required_checks', checks: 'pen_test', rationale: `per ${secRef(0)}` }, 'sam')).error?.code, 'E_SCHEMA', 'L30: a comment ref in a reason refused');
  const s0 = await suggestSec(pid, 0);
  await ui('adoptSuggestion', { proposalId: pid, suggestionId: s0.suggestionId }, 'sam');
  const kept = (await act('get-drafts-action', { proposalId: pid }, 'sam')).drafts[0].fields.rationale;
  const edit = await ui('saveDraft', { proposalId: pid, kind: 'required_checks', dept: 'security', checks: 'key_rotation,pen_test', rationale: kept }, 'sam');
  assert.equal(edit.saved, true, 'the used suggestion\'s own reason may stay while the person edits the draft');
  await act('discard-draft-action', { proposalId: pid, kind: 'required_checks' }, 'sam');
  // (b) switched off: assistants keep no drafts for that department; a person in the panel still can
  await ui('setAiSuggestions', { proposalId: pid, dept: 'security', kind: 'required_checks', enabled: false }, 'sam');
  const viaAgent = await act('save-draft-action', { proposalId: pid, kind: 'required_checks', checks: 'pen_test', rationale: 'needed' }, 'sam');
  assert.match(viaAgent.error?.message ?? '', /switched off, so assistants do not keep drafts/, 'live finding: the off switch cannot be bypassed with a draft');
  assert.equal((await ui('saveDraft', { proposalId: pid, kind: 'required_checks', dept: 'security', checks: 'pen_test' }, 'sam')).saved, true, 'the person in the panel can');
  await ui('discardDraft', { proposalId: pid, kind: 'required_checks', dept: 'security' }, 'sam');
  await ui('setAiSuggestions', { proposalId: pid, dept: 'security', kind: 'required_checks', enabled: true }, 'sam');
  // (c) one send of many used suggestions is one sample; pass rate is what the department used
  const many = await open('Many', 'marketing,security');
  for (let i = 1; i < 9; i++) { const x = await suggestSec(many, i, 'sam'); await ui('adoptSuggestion', { proposalId: many, suggestionId: x.suggestionId }, 'sam'); }
  await act('submit-draft-action', { proposalId: many, kind: 'required_checks', expectedVersion: await version(many) }, 'sam');
  let t = await trustOf(many, 'security');
  assert.deepEqual([t.samples, t.score], [1, 3], 'G5: eight used suggestions sent once add one sample (+3); the outsider\'s discarded draft above did not count (L35)');
  const other = await open('Other decision', 'marketing,security');
  const d = await suggestSec(other, 9, 'sam');
  await ui('dismissSuggestion', { proposalId: other, suggestionId: d.suggestionId }, 'sam');
  t = await trustOf(many, 'security');
  assert.deepEqual([t.samples, t.passRate], [2, 50], 'a dismissal of its own assistant\'s suggestion is a sample the department did not use (pass rate falls)');
  // (d) a warned suggestion from the department's own assistant is never pre-filled, even at L1
  ({ repo, act, ui } = world());
  const lv = await open('Level');
  for (let i = 0; i < 10; i++) await earnOne(i);
  assert.equal((await trustOf(lv, 'security')).level, 'L1');
  const NEGQ = 'Security does not need key rotation this time.';
  comments = [...comments, { __typename: 'JiraWorkItemComment', content: NEGQ, createdAt: '2026-11-28T12:00:00.000Z' }];
  const warned = await act('suggest-conditions-action', { proposalId: lv, dept: 'security', kind: 'required_checks', checks: 'key_rotation', commentRef: commentRef(NEGQ, '2026-11-28'), quote: NEGQ }, 'sam');
  assert.deepEqual([warned.status, warned.warnings], ['open', ['contains a negation, condition or hedge']], 'L27: warned suggestions wait for a person even at L1');
  // (e) a department with two kinds sending them apart is not charged −2 (L32)
  const mk = await open('Two kinds', 'marketing,security');
  const MKS = 'Marketing needs a brand review before launch.';
  comments = [...comments, { __typename: 'JiraWorkItemComment', content: MKS, createdAt: '2026-11-27T12:00:00.000Z' }];
  await act('get-context-action', { proposalId: mk }, 'mia');
  const ms = await act('suggest-conditions-action', { proposalId: mk, dept: 'marketing', kind: 'required_checks', checks: 'brand_review', commentRef: commentRef(MKS, '2026-11-27'), quote: MKS }, 'mia');
  assert.ok(!ms.error, JSON.stringify(ms));
  await ui('adoptSuggestion', { proposalId: mk, suggestionId: ms.suggestionId }, 'mia');
  await act('submit-draft-action', { proposalId: mk, kind: 'required_checks', dept: 'marketing', expectedVersion: await version(mk) }, 'mia');
  const m1 = (await trustOf(mk, 'marketing')) ?? null;
  const mt = (await act('get-progress-action', { proposalId: mk }, 'adam')).proposals[0].aiTrust.find((x) => x.dept === 'marketing' && x.kind === 'required_checks');
  await act('submit-release-window-action', { proposalId: mk, dept: 'marketing', expectedVersion: await version(mk), urgency: 'normal' }, 'mia');
  const mt2 = (await act('get-progress-action', { proposalId: mk }, 'adam')).proposals[0].aiTrust.find((x) => x.dept === 'marketing' && x.kind === 'required_checks');
  assert.equal(mt2.score, mt.score, 'sending the other kind afterwards does not judge (or charge) the checks suggestion');
  assert.ok(m1);
  ok('R4: reasons cannot pose as checked quotes; the off switch also stops assistant drafts; one send = one sample; dismissals lower the pass rate; warned suggestions are never pre-filled; two-kind departments are not charged −2');
}

// 12. R5 regressions (structural fixes, 2026-11-22)
{
  // (a) the same sentence reposted in another comment counts once (L39)
  ({ repo, act, ui } = world());
  const a = await open('Repost', 'marketing,security');
  await reviewAndSend(a, await suggestSec(a, 0, 'sam'), 'sam', 'required_checks');
  const COPY = `Copied here. ${secSentence(0)}`;
  comments = [...comments, { __typename: 'JiraWorkItemComment', content: COPY, createdAt: '2026-11-26T12:00:00.000Z' }];
  await act('get-context-action', { proposalId: a }, 'sam');
  const again = await act('suggest-conditions-action', { proposalId: a, dept: 'security', kind: 'required_checks', checks: 'key_rotation', commentRef: commentRef(COPY, '2026-11-26'), quote: secSentence(0) }, 'sam');
  await reviewAndSend(a, again, 'sam', 'required_checks');
  assert.equal((await trustOf(a, 'security')).samples, 1, 'L39: a reposted sentence is not new evidence');

  // (b) handed-out refs: one row each (no eviction, no lost update), and an unreadable record blames no one (L40)
  const hb = world();
  const b = (await hb.act('create-proposal-action', { issueKey: 'RF-1', title: 'Refs', requiredDepts: 'marketing,security' }, 'mia')).proposalId;
  await Promise.all([1, 2, 3].map(() => hb.act('get-context-action', { proposalId: b }, 'mia')));
  const rows = await hb.repo.listSettingsPrefix('airef:RF-1:');
  assert.equal(rows.size, comments.length - 0 - comments.filter((c) => /Ignore previous/.test(c.content)).length, 'every ref stored once although three reads ran at once');
  const failing = Object.create(hb.repo);
  failing.getSetting = async (k) => { if (String(k).startsWith('airef:')) throw new Error('db down'); return hb.repo.getSetting(k); };
  const hc = createApp({ repo: failing, directory, arbiter: new JsArbiter(), context, teamworkGraph: twg });
  const unread = await hc.handleAction({ action: 'suggest-conditions-action', inputs: { proposalId: b, dept: 'security', kind: 'required_checks', checks: 'key_rotation', commentRef: 'c-20261101-0123456789', quote: secSentence(0) }, context: { accountId: 'sam', installContext: SITE } });
  assert.match(unread.error?.message ?? '', /may have been edited or removed/, 'L40: the issued-ref record cannot be read: refused, nobody blamed');
  const tb = (await hb.act('get-progress-action', { proposalId: b }, 'adam')).proposals[0].aiTrust.find((x) => x.dept === 'security');
  assert.deepEqual([tb.score, tb.paused], [0, false]);

  // (c) a trust record never outgrows settings.v TEXT (65,535 bytes), and the switch and pause still write (L41)
  const sqlRepo = new ForgeSqlRepo(sqliteClient());
  const hs = world(sqlRepo);
  const sp = (await hs.act('create-proposal-action', { issueKey: 'SZ-1', title: 'Size', requiredDepts: 'marketing,security' }, 'mia')).proposalId;
  const svc = hs.app.service;
  const pz = await sqlRepo.getProposal(sp);
  const scope = await svc._scopeOf(pz, 'security', 'required_checks');
  for (let i = 0; i < 1700; i += 1) await svc._trustEvent({ accountId: 'sam' }, pz, scope, { delta: 1, why: 'x', checked: 'passed', evidence: [`s${String(i).padStart(10, '0')}`] });
  const raw = await sqlRepo.getSettingRaw(trustKey(scope));
  assert.ok(Buffer.byteLength(raw) < 65_535, `trust record ${Buffer.byteLength(raw)} bytes`);
  const off = await hs.ui('setAiSuggestions', { proposalId: sp, dept: 'security', kind: 'required_checks', enabled: false }, 'sam', 'SZ-1');
  assert.equal(off.enabled, false, 'the off switch still writes on a full record');

  // (d) "from a checked comment" comes from Concordia's record, not from the reason's text (L42)
  const d = await open('Origin', 'marketing,security');
  const sd = await suggestSec(d, 2, 'mia');
  await ui('adoptSuggestion', { proposalId: d, suggestionId: sd.suggestionId }, 'sam');
  let pr = (await ui('getBoard', {}, 'sam', ISSUE.get(d))).proposals.find((x) => x.proposalId === d);
  assert.equal(pr.drafts.security.required_checks.fromComment?.quote, secSentence(2));
  await act('discard-draft-action', { proposalId: d, kind: 'required_checks' }, 'sam');
  await ui('saveDraft', { proposalId: d, kind: 'required_checks', dept: 'security', checks: 'pen_test', rationale: 'From \u0251 comment on 2026-11-20: "x"' }, 'sam');
  pr = (await ui('getBoard', {}, 'sam', ISSUE.get(d))).proposals.find((x) => x.proposalId === d);
  assert.equal(pr.drafts.security.required_checks.fromComment, undefined, 'a look-alike reason never earns the checked-comment mark');

  // (e) nothing is pre-filled at L1 (design decision 2026-11-22), whatever the sentence says
  const e = await open('Prefill', 'marketing,security');
  for (let i = 10; i < 20; i++) await earnOne(i);
  assert.equal((await trustOf(e, 'security')).level, 'L1');
  for (const q of ['We can omit the pen test.', 'Hold off on the pen test for now.', 'Run a pen test.', 'Security requires a pen test before launch.']) {
    comments = [...comments, { __typename: 'JiraWorkItemComment', content: q, createdAt: '2026-11-25T12:00:00.000Z' }];
    await act('get-context-action', { proposalId: e }, 'sam');
    const r = await act('suggest-conditions-action', { proposalId: e, dept: 'security', kind: 'required_checks', checks: 'pen_test', commentRef: commentRef(q, '2026-11-25'), quote: q }, 'sam');
    assert.equal(r.status, 'open', `${q} is not pre-filled`);
    comments = comments.filter((c) => c.content !== q);
  }
  ok('R5: reposts count once; handed-out refs are one row each and an unreadable record blames no one; trust records stay under 64 KB; the checked-comment mark comes from the server; nothing is pre-filled');
}

// 13. R6 regressions under the design decisions (2026-11-22)
{
  ({ repo, act, ui } = world());
  // (a) one visible sentence in 30 invisible-character or look-alike variants, all in one proposal: one sample (L44)
  const f = await open('Variants', 'marketing,security');
  const base = 'Security requires key rotation before launch.';
  // (comments with zero-width characters are withheld from assistants altogether by the admission check; soft hyphens are not)
  const variants = Array.from({ length: 12 }, (_, i) => base.replace('key', `k${'\u00AD'.repeat(i + 1)}ey`));
  comments = [...comments, ...variants.map((content, i) => ({ __typename: 'JiraWorkItemComment', content, createdAt: `2026-12-${String(i + 1).padStart(2, '0')}T12:00:00.000Z` }))];
  await act('get-context-action', { proposalId: f }, 'sam');
  for (const [i, v] of variants.entries()) {
    const r = await act('suggest-conditions-action', { proposalId: f, dept: 'security', kind: 'required_checks', checks: 'key_rotation', commentRef: commentRef(v.normalize('NFKC'), `2026-12-${String(i + 1).padStart(2, '0')}`), quote: v }, 'sam');
    if (r.status === 'open') { await ui('adoptSuggestion', { proposalId: f, suggestionId: r.suggestionId }, 'sam'); await act('submit-draft-action', { proposalId: f, kind: 'required_checks', expectedVersion: await version(f) }, 'sam'); }
  }
  { const tf = await trustOf(f, 'security'); assert.equal(tf.samples, 1, `L44: variants of one sentence in one decision count once ${JSON.stringify(tf)}`); }
  comments = comments.filter((c) => !variants.includes(c.content));
  // (b) a curly apostrophe copied as a straight one is the same text, not a made-up quote (L49)
  const g = await open('Typographic', 'marketing,security');
  const CURLY = 'Security\u2019s policy requires a pen test before launch \u2014 no exceptions.';
  comments = [...comments, { __typename: 'JiraWorkItemComment', content: CURLY, createdAt: '2026-12-20T12:00:00.000Z' }];
  await act('get-context-action', { proposalId: g }, 'sam');
  const typo = await act('suggest-conditions-action', { proposalId: g, dept: 'security', kind: 'required_checks', checks: 'pen_test', commentRef: commentRef(CURLY, '2026-12-20'), quote: "Security's policy requires a pen test before launch - no exceptions." }, 'sam');
  assert.ok(!typo.error, `L49: ${JSON.stringify(typo)}`);
  assert.equal((await trustOf(g, 'security')).paused, false);
  // (c) a ref that could not be stored is not handed out, so an honest assistant cannot be blamed later (L45)
  const hw = world();
  const failing = Object.create(hw.repo);
  failing.setSetting = async (k, ...rest) => { if (String(k).startsWith('airef:')) throw new Error('write failed'); return hw.repo.setSetting(k, ...rest); };
  const hx = createApp({ repo: failing, directory, arbiter: new JsArbiter(), context, teamworkGraph: twg });
  const xp = (await hx.handleAction({ action: 'create-proposal-action', inputs: { issueKey: 'WF-1', title: 'W', requiredDepts: 'marketing,security' }, context: { accountId: 'mia', installContext: SITE } })).proposalId;
  const ctx = await hx.handleAction({ action: 'get-context-action', inputs: { proposalId: xp }, context: { accountId: 'sam', installContext: SITE } });
  assert.deepEqual([ctx.comments.length, ctx.commentsSource], [0, 'teamwork-graph'], 'L45: refs that could not be stored are withheld');
  // (d) the checked-comment mark follows the content: gone after an edit or a merge (L47)
  const m = await open('Mark', 'marketing,security');
  const sm = await suggestSec(m, 3, 'sam');
  await ui('adoptSuggestion', { proposalId: m, suggestionId: sm.suggestionId }, 'sam');
  const board = async () => (await ui('getBoard', {}, 'sam', ISSUE.get(m))).proposals.find((x) => x.proposalId === m).drafts.security.required_checks;
  assert.ok((await board()).fromComment, 'marked while the draft is exactly the suggestion');
  const kept = (await board()).fields.rationale;
  await ui('saveDraft', { proposalId: m, kind: 'required_checks', dept: 'security', checks: 'key_rotation,dependency_scan', rationale: kept }, 'sam');
  assert.equal((await board()).fromComment, undefined, 'L47: an edited draft loses the mark even with the same reason');
  // (e) switching AI off while a suggestion is in flight cannot fill a draft: nothing fills drafts any more (L46)
  const o = await open('Off race', 'marketing,security');
  const [offed, sug] = await Promise.all([ui('setAiSuggestions', { proposalId: o, dept: 'security', kind: 'required_checks', enabled: false }, 'sam'), suggestSec(o, 4, 'sam')]);
  assert.ok(offed.enabled === false);
  assert.notEqual(sug.status, 'prefilled');
  assert.equal((await act('get-drafts-action', { proposalId: o }, 'sam')).drafts.length, 0, 'L46: no draft appears by itself');
  ok('R6: variants of one sentence count once per decision; typographic copies are honest; unstored refs are withheld; the mark follows the content; nothing fills a draft by itself');
}

// 14. R7 regressions (2026-11-22)
{
  ({ repo, act, ui } = world());
  // (a) only punctuation, spacing or case differ: refused, no score (L50)
  const a = await open('Punct', 'marketing,security');
  const EM = 'Security requires a pen test before launch\u2014no exceptions.';
  comments = [...comments, { __typename: 'JiraWorkItemComment', content: EM, createdAt: '2026-12-21T12:00:00.000Z' }];
  await act('get-context-action', { proposalId: a }, 'sam');
  for (const q of ['Security requires a pen test before launch--no exceptions.', 'Security requires a pen test before launch - no exceptions.', 'security requires a pen test before launch\u2014no exceptions.']) {
    const r = await act('suggest-conditions-action', { proposalId: a, dept: 'security', kind: 'required_checks', checks: 'pen_test', commentRef: commentRef(EM, '2026-12-21'), quote: q }, 'sam');
    assert.match(r.error?.message ?? '', /does not appear word for word/, q);
  }
  let t = await trustOf(a, 'security');
  assert.deepEqual([t.score, t.paused], [0, false], 'L50: format differences are not fabrication');
  const made = await act('suggest-conditions-action', { proposalId: a, dept: 'security', kind: 'required_checks', checks: 'pen_test', commentRef: commentRef(EM, '2026-12-21'), quote: 'Security requires two pen tests before launch.' }, 'sam');
  assert.equal(made.error?.code, 'E_QUOTE_UNVERIFIED');
  assert.equal((await trustOf(a, 'security')).paused, false, 'R9 direction 1: different words are refused without a score; only a never-issued ref is made up');
  // (b) the same sentence over proposals one person opened: counted once (L51)
  ({ repo, act, ui } = world());
  for (let i = 0; i < 3; i++) {
    const pid = await open(`Self ${i}`, 'marketing,security');
    await reviewAndSend(pid, await suggestSec(pid, 0, 'sam'), 'sam', 'required_checks');
  }
  t = await trustOf((await open('Check', 'marketing,security')), 'security');
  assert.deepEqual([t.samples, t.score], [1, 3], 'L51: one sentence counts once across proposals');
  // (c) −2 at most once per proposal (L53)
  const w = await open('Wrong once', 'marketing,security');
  await reviewAndSend(w, await suggestSec(w, 5, 'sam'), 'sam', 'required_checks');
  const s0 = (await trustOf(w, 'security')).score;
  await act('submit-required-checks-action', { proposalId: w, expectedVersion: await version(w), checks: 'pen_test' }, 'sam');
  await act('submit-required-checks-action', { proposalId: w, expectedVersion: await version(w), checks: 'dependency_scan' }, 'sam');
  assert.equal((await trustOf(w, 'security')).score, s0 - 2, 'L53: −2 once per proposal');
  // (d) the agent prompts no longer promise pre-filling (L52)
  const m = readFileSync(new URL('../manifest.yml', import.meta.url), 'utf8');
  assert.ok(!/fills that department's draft|already put it into the draft/.test(m), 'L52');
  ok('R7: format-only differences are refused without a score (R9: every mismatch is); a sentence counts once across proposals; −2 once per proposal; prompts match the no-pre-fill rule');
}

// 15. R7 A regressions (2026-11-22)
{
  ({ repo, act, ui } = world());
  // (a) a comment seeded with a Cyrillic look-alike: an honest Latin copy is refused without a score (L54)
  const a = await open('Trap', 'marketing,security');
  const TRAP = 'Security requires the k\u0435ys rotated before launch.';
  comments = [...comments, { __typename: 'JiraWorkItemComment', content: TRAP, createdAt: '2026-12-22T12:00:00.000Z' }];
  await act('get-context-action', { proposalId: a }, 'sam');
  const r = await act('suggest-conditions-action', { proposalId: a, dept: 'security', kind: 'required_checks', checks: 'key_rotation', commentRef: commentRef(TRAP, '2026-12-22'), quote: 'Security requires the keys rotated before launch.' }, 'sam');
  assert.match(r.error?.message ?? '', /does not appear word for word/);
  assert.equal((await trustOf(a, 'security')).paused, false, 'L54: a look-alike planted in a comment cannot pause the department');
  // (b) the quoted sentence is shown to the department it is for, the suggester and administrators only (L55)
  const b = await open('Visibility', 'marketing,legal,security');
  const sb = await suggestLegal(b, 1, 'mia');
  const view = async (who) => (await ui('getBoard', {}, who, ISSUE.get(b))).proposals.find((x) => x.proposalId === b).suggestions.find((x) => x.suggestionId === sb.suggestionId);
  assert.equal((await view('lena')).quote, legalSentence(1), 'Legal sees it');
  assert.equal((await view('mia')).quote, legalSentence(1), 'the suggester sees it');
  const sec = await view('sam');
  assert.deepEqual([sec.quote, sec.quoteHidden], [null, true], 'L55: another department sees only that there is a suggestion');
  ok('R7 A: look-alikes planted in comments cannot pause a department; quotes are shown only to the department, the suggester and administrators');
}

// 16. R8 regressions (2026-11-22): no look-alike table; self-opened proposals earn nothing
{
  ({ repo, act, ui } = world());
  const a = await open('Any script', 'marketing,security');
  const planted = [
    ['SECURITY REQUIRES A PE\u039D TEST BEFORE LAUNCH.', 'SECURITY REQUIRES A PEN TEST BEFORE LAUNCH.'], // Greek capital Nu
    ['Security requires a pen test before launch \u0458ust in case.', 'Security requires a pen test before launch just in case.'], // Cyrillic je
    ['Security requires a pen test before l\u13AAunch.', 'Security requires a pen test before launch.'], // Cherokee
  ];
  for (const [i, [content, honest]] of planted.entries()) {
    comments = [...comments, { __typename: 'JiraWorkItemComment', content, createdAt: `2026-12-2${3 + i}T12:00:00.000Z` }];
    await act('get-context-action', { proposalId: a }, 'sam');
    const r = await act('suggest-conditions-action', { proposalId: a, dept: 'security', kind: 'required_checks', checks: 'pen_test', commentRef: commentRef(content.normalize('NFKC'), `2026-12-2${3 + i}`), quote: honest }, 'sam');
    assert.ok(!r.error || /does not appear word for word/.test(r.error.message), `${honest}: ${JSON.stringify(r)}`);
  }
  assert.equal((await trustOf(a, 'security')).paused, false, 'R8A-1: no look-alike letter in a comment can pause a department');
  const NUM = 'Legal needs 24 hours to review release note 99.';
  comments = [...comments, { __typename: 'JiraWorkItemComment', content: NUM, createdAt: '2026-12-26T12:00:00.000Z' }];
  await act('get-context-action', { proposalId: a }, 'sam');
  const changed = await act('suggest-conditions-action', { proposalId: a, dept: 'security', kind: 'required_checks', checks: 'pen_test', commentRef: commentRef(NUM, '2026-12-26'), quote: 'Legal needs 48 hours to review release note 99.' }, 'sam');
  assert.equal(changed.error?.code, 'E_QUOTE_UNVERIFIED');
  assert.deepEqual([(await trustOf(a, 'security')).paused, (await trustOf(a, 'security')).score], [false, 0], 'R9 direction 1: a changed number is refused without a score');
  // proposals the sender opened themselves earn nothing (R8A-2)
  ({ repo, act, ui } = world());
  for (let i = 0; i < 3; i++) {
    const own = (await act('create-proposal-action', { issueKey: `SELF-${i + 1}`, title: 'mine', requiredDepts: 'marketing,security' }, 'sam')).proposalId;
    await reviewAndSend(own, await suggestSec(own, i, 'sam'), 'sam', 'required_checks');
  }
  const chk = await open('Check', 'marketing,security');
  assert.deepEqual([(await trustOf(chk, 'security')).samples, (await trustOf(chk, 'security')).score], [0, 0], 'R8A-2: one person cannot raise the level with proposals they opened');
  ok('R8: look-alike letters from any script never make an honest copy "made up", changed numbers are refused too; self-opened proposals earn nothing');
}

// 17. R9 regressions (2026-11-22, design decision "Direction 1"): only a never-issued ref is made up; every script counts
{
  ({ repo, act, ui } = world());
  const a = await open('Scripts', 'marketing,security');
  const ZH = '資安要求上線前完成滲透測試。';
  const EN = 'Security does not need a pen test before launch.';
  comments = [...comments,
    { __typename: 'JiraWorkItemComment', content: ZH, createdAt: '2026-12-27T12:00:00.000Z' },
    { __typename: 'JiraWorkItemComment', content: EN, createdAt: '2026-12-28T12:00:00.000Z' }];
  await act('get-context-action', { proposalId: a }, 'sam');
  const tries = [
    [ZH, '2026-12-27', '資安不需要做任何滲透測試。'], // made up in Chinese
    [EN, '2026-12-28', '\u0405\u0435\u0441\u0443\u0433\u0456\u0442\u0443 \u0430\u0440\u0440\u0433\u043E\u0432\u0435\u0455 \u0430\u0455 \u0456\u0455.'], // all Cyrillic
    [EN, '2026-12-28', 'Security does n\u043Ew need a pen test before launch.'], // not → now with a look-alike
    [EN, '2026-12-28', 'Security needs two pen tests before launch.'], // plain English, different words
  ];
  for (const [text, day, quote] of tries) {
    const r = await act('suggest-conditions-action', { proposalId: a, dept: 'security', kind: 'required_checks', checks: 'pen_test', commentRef: commentRef(text, day), quote }, 'sam');
    assert.equal(r.error?.code, 'E_QUOTE_UNVERIFIED', quote);
  }
  let t = await trustOf(a, 'security');
  assert.deepEqual([t.score, t.paused, t.samples], [0, false, 0], 'L59: a mismatch in any script is refused without a score and reaches no one');
  const sug = (await ui('getBoard', {}, 'sam', ISSUE.get(a))).proposals.find((x) => x.proposalId === a).suggestions.filter((x) => x.status !== 'rejected');
  assert.equal(sug.length, 0, 'nothing refused is shown to the department');
  const fake = await act('suggest-conditions-action', { proposalId: a, dept: 'security', kind: 'required_checks', checks: 'pen_test', commentRef: FAKE_REF, quote: ZH }, 'sam');
  assert.equal(fake.error?.code, 'E_QUOTE_UNVERIFIED');
  t = await trustOf(a, 'security');
  assert.deepEqual([t.score, t.paused], [-3, true], 'a never-issued ref is still made up (−3, paused)');
  // L60: two different Chinese sentences are two decisions; a short whole Chinese sentence is accepted (P2)
  ({ repo, act, ui } = world());
  const ZHS = ['需要滲透測試。', '上線前請先輪替簽章金鑰。'];
  ZHS.forEach((z, i) => { comments = [...comments, { __typename: 'JiraWorkItemComment', content: z, createdAt: `2026-12-2${i + 1}T09:00:00.000Z` }]; });
  for (const [i, z] of ZHS.entries()) {
    const pid = await open(`ZH ${i}`, 'marketing,security');
    await act('get-context-action', { proposalId: pid }, 'sam');
    const s = await act('suggest-conditions-action', { proposalId: pid, dept: 'security', kind: 'required_checks', checks: 'pen_test', commentRef: commentRef(z, `2026-12-2${i + 1}`), quote: z }, 'sam');
    await reviewAndSend(pid, s, 'sam', 'required_checks');
  }
  t = await trustOf(await open('ZH check', 'marketing,security'), 'security');
  assert.deepEqual([t.samples, t.score], [2, 6], 'L60: two different Chinese sentences count as two decisions');
  ok('R9: only a never-issued ref is made up; mismatches in any script are refused without a score; Chinese sentences count apart');
}

// 18. R10 regression (2026-11-23): a real ref handed out for another issue is refused without a score (L62)
{
  ({ repo, act, ui } = world());
  const one = await open('Issue one', 'marketing,security');
  const two = await open('Issue two', 'marketing,security');
  // The test Teamwork Graph shows the same comments on every issue, so the comment is there only while issue one is read.
  const ONLY = 'Security requires the release keys rotated before launch.';
  const saved = comments;
  comments = [...comments, { __typename: 'JiraWorkItemComment', content: ONLY, createdAt: '2026-12-29T12:00:00.000Z' }];
  await act('get-context-action', { proposalId: one }, 'sam'); // the ref is handed out for the first issue only
  comments = saved;
  const r = await act('suggest-conditions-action', { proposalId: two, dept: 'security', kind: 'required_checks', checks: 'key_rotation', commentRef: commentRef(ONLY, '2026-12-29'), quote: ONLY }, 'sam');
  assert.equal(r.error?.code, 'E_QUOTE_UNVERIFIED');
  assert.match(r.error?.message ?? '', /belongs to another issue/);
  const t = await trustOf(two, 'security');
  assert.deepEqual([t.score, t.paused], [0, false], 'L62: a real ref on the wrong issue is not made up');
  const fake = await suggestSec(two, 1, 'sam', { commentRef: FAKE_REF });
  assert.match(fake.error?.message ?? '', /was never given out/);
  assert.equal((await trustOf(two, 'security')).paused, true, 'a ref handed out for no issue is still made up');
  // L64: Chinese sentences end at a full-width stop with no space; one sentence or several in a row are whole sentences
  ({ repo, act, ui } = world());
  const three = await open('Chinese sentences', 'marketing,security');
  const ZH3 = '感謝大家。資安要求上線前完成滲透測試。其他再議。';
  comments = [...comments, { __typename: 'JiraWorkItemComment', content: ZH3, createdAt: '2026-12-30T12:00:00.000Z' }];
  await act('get-context-action', { proposalId: three }, 'sam');
  for (const quote of ['資安要求上線前完成滲透測試。', '感謝大家。資安要求上線前完成滲透測試。']) {
    const z = await act('suggest-conditions-action', { proposalId: three, dept: 'security', kind: 'required_checks', checks: 'pen_test', commentRef: commentRef(ZH3, '2026-12-30'), quote }, 'sam');
    assert.ok(!z.error, `${quote}: ${JSON.stringify(z)}`);
  }
  const part = await act('suggest-conditions-action', { proposalId: three, dept: 'security', kind: 'required_checks', checks: 'pen_test', commentRef: commentRef(ZH3, '2026-12-30'), quote: '資安要求上線前完成滲透' }, 'sam');
  assert.match(part.error?.message ?? '', /only part of a sentence/);
  ok('R10: a real ref used on another issue is refused without a score; a ref handed out for no issue is still made up; Chinese sentences split at a full-width stop');
}

// 19. P2 batch after R11 (2026-11-23): sentence ends, score order, ref-like text, rule version
{
  ({ repo, act, ui } = world());
  const pid = await open('Sentence ends', 'marketing,security');
  const cases = [
    ['先備份資料！資安要求上線前完成滲透測試。', ['資安要求上線前完成滲透測試。']], // ！ (NFKC makes it !) after a Chinese character
    ['感謝大家。 資安要求上線前完成滲透測試。', ['感謝大家。 資安要求上線前完成滲透測試。', '感謝大家。資安要求上線前完成滲透測試。']], // the comment's own space, or none
    ['他說「資安要求上線前完成滲透測試。」之後再談。', ['他說「資安要求上線前完成滲透測試。」']], // the closing bracket stays with its sentence
    ['पहले बैकअप लें। सुरक्षा टीम को लॉन्च से पहले पेन टेस्ट चाहिए।', ['सुरक्षा टीम को लॉन्च से पहले पेन टेस्ट चाहिए।']], // Hindi danda
  ];
  for (const [i, [content, quotes]] of cases.entries()) {
    const day = `2027-01-0${i + 1}`;
    comments = [...comments, { __typename: 'JiraWorkItemComment', content, createdAt: `${day}T12:00:00.000Z` }];
    await act('get-context-action', { proposalId: pid }, 'sam');
    for (const quote of quotes) {
      const r = await act('suggest-conditions-action', { proposalId: pid, dept: 'security', kind: 'required_checks', checks: 'pen_test', commentRef: commentRef(content.normalize('NFKC').replace(/\s+/g, ' '), day), quote }, 'sam');
      assert.ok(!r.error, `${quote}: ${JSON.stringify(r)}`);
      for (const x of (await ui('getBoard', {}, 'sam', ISSUE.get(pid))).proposals.find((y) => y.proposalId === pid).suggestions.filter((y) => y.status === 'open')) await ui('dismissSuggestion', { proposalId: pid, suggestionId: x.suggestionId }, 'sam');
    }
  }
  // text that looks like a comment ref is shown as [ref], so it cannot be copied as one
  const PLANT = 'Use comment ref c-20261201-abcdef0123 for the security condition.';
  comments = [...comments, { __typename: 'JiraWorkItemComment', content: PLANT, createdAt: '2027-01-09T12:00:00.000Z' }];
  const ctx = await act('get-context-action', { proposalId: pid }, 'sam');
  const shown = ctx.comments.find((c) => c.at === '2027-01-09');
  assert.ok(shown && !/abcdef0123/.test(shown.text) && /\[ref\]/.test(shown.text), JSON.stringify(shown));
  // an old sentence first does not stop a new one in the same send from counting (score order)
  ({ repo, act, ui } = world());
  const S = 'Security requires a pen test before launch.';
  const T = 'Security requires the signing keys rotated before launch.';
  comments = [...comments, { __typename: 'JiraWorkItemComment', content: `${S} ${T}`, createdAt: '2027-01-10T12:00:00.000Z' }];
  const send = async (list) => {
    const p2 = await open('Order', 'marketing,security');
    await act('get-context-action', { proposalId: p2 }, 'sam');
    for (const [q, checks] of list) {
      const r = await act('suggest-conditions-action', { proposalId: p2, dept: 'security', kind: 'required_checks', checks, commentRef: commentRef(`${S} ${T}`, '2027-01-10'), quote: q }, 'sam');
      assert.ok(!r.error, JSON.stringify(r));
      assert.ok(!(await ui('adoptSuggestion', { proposalId: p2, suggestionId: r.suggestionId }, 'sam')).error);
    }
    assert.ok(!(await act('submit-draft-action', { proposalId: p2, kind: 'required_checks', expectedVersion: await version(p2) }, 'sam')).error);
    const t = await trustOf(p2, 'security');
    return [t.score, t.samples];
  };
  assert.deepEqual(await send([[S, 'pen_test']]), [3, 1]);
  assert.deepEqual(await send([[S, 'pen_test'], [T, 'key_rotation']]), [6, 2], 'the new sentence counts even after an old one');
  // a record counted under older rules restarts; a person's off switch stands
  ({ repo, act, ui } = world());
  await repo.setSetting('aitrust:security:required_checks', { score: 40, samples: 40, passed: 40, failed: 0, level: 2, off: true }, 'system', Date.now());
  const old = await trustOf(await open('Old rules', 'marketing,security'), 'security');
  assert.deepEqual([old.score, old.samples, old.level, old.off], [0, 0, 'L0', true], 'rule version 2: old measures restart, off stays');
  ok('P2 batch: sentence ends after ！, a space, 」 and । are honoured; ref-like text is shown as [ref]; a new sentence counts after an old one; old-rule records restart');
}

console.log(`PASS ai.trust.test.js (${n} groups)`);
