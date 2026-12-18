/**
 * The course team's own words, walked on the paths that write them (2026-12-04). The screen scan and the source scan
 * both stayed green with a turner removed from the scheduler, the one-person note or the receipt, and neither saw that
 * a send-back reason a person typed was being rewritten on its way into the record. Each block here turns red when its
 * turner is taken away, and what a person typed must come out exactly as it went in.
 */
import assert from 'node:assert/strict';
import { createApp } from '../src/app.js';
import { createAccessDirectory } from '../src/adapters/accessDirectory.js';
import { createTeamworkGraph } from '../src/adapters/teamworkGraph.js';
import { MemoryRepo } from '../src/adapters/memoryRepo.js';
import { JsArbiter } from '../src/adapters/jsArbiter.js';
import { teamProfile } from '../src/core/profiles.js';

for (const level of ['log', 'info', 'warn']) console[level] = () => {};

const WORD = /\bdepartments?\b/i;
const TYPED = 'Slide 3 names the Finance Department; the department logo is wrong';
const ORDER = ['peer_fa', 'pm_review', 'pm_final', 'director', 'manager_two'];
const WHO = { peer_fa: 'fa', pm_review: 'pm', pm_final: 'pm', director: 'dir', manager_two: 'mgr' };
const NAMES = { fa: 'Fay', pm: 'Pat', dir: 'Dee', mgr: 'Max', admin: 'Ada' };
const SITE = 'ari:cloud:jira::site/00000000-0000-4000-8000-000000000001';

/** Every string in a value, without what the person typed: nothing else may say "department". */
const strings = (value, out = []) => {
  if (typeof value === 'string') out.push(value.split(TYPED).join(''));
  else if (value && typeof value === 'object') for (const v of Object.values(value)) strings(v, out);
  return out;
};
const noWord = (value, where) => assert.deepEqual(strings(value).filter((t) => WORD.test(t)), [], `${where}: the course team reads "department"`);

async function site() {
  let now = Date.parse('2026-12-04T08:00:00Z');
  const profile = teamProfile('course');
  const repo = new MemoryRepo();
  const sent = [];
  const jira = {
    comment: async (...a) => sent.push(a),
    notify: async (...a) => sent.push(a.at(-1)),
    onEscalated: async (...a) => sent.push(a),
    onCommitted: async () => ({}),
  };
  const directory = createAccessDirectory({
    repo, registry: profile.registry, lookupGroups: async () => [], siteAdmin: async (a) => a === 'admin',
    lookupMembers: async () => [], lookupNames: async (ids) => Object.fromEntries(ids.filter((a) => NAMES[a]).map((a) => [a, NAMES[a]])),
    ttlMs: 0, clock: () => now,
  });
  for (const dept of ORDER) await repo.addMember({ accountId: WHO[dept], dept, addedBy: 'admin', addedAt: now });
  const note = { __typename: 'JiraWorkItemComment', content: 'The final cut needs two hours of review', createdAt: '2026-12-02T10:00:00.000Z' };
  const teamworkGraph = createTeamworkGraph({
    request: async (_q, _v, op) => ({ status: 200, json: async () => (op === 'concordia_issueComments' ? { data: { jiraWorkItemComments: { edges: [{ node: note }] } } } : { data: {} }) }),
  });
  const context = { forIssue: async (key) => ({ source: 'jira-issue', nodes: [{ id: `issue:${key}`, type: 'issue', label: key, metadata: {} }], edges: [], suggestedDepts: [], issueId: '10001' }) };
  const app = createApp({ repo, directory, arbiter: new JsArbiter(), jira, context, teamworkGraph, departments: profile.departments, config: profile.config, clock: () => now });
  const ui = (call, payload, accountId, issue = 'VID-1') => app.handleUiResolver({ call, payload, context: { accountId, installContext: SITE, extension: { issue: { key: issue } } } });
  const act = (action, inputs, accountId) => app.handleAction({ action, inputs, context: { accountId, installContext: SITE } });
  const must = async (...a) => { const r = await ui(...a); assert.notEqual(r.ok, false, `${a[0]} by ${a[2]}: ${JSON.stringify(r.error)}`); return r; };

  /** A five-role request; `review` is the director's shortest review in hours. */
  const request = async ({ review = 2 } = {}) => {
    const made = await must('createProposal', { title: 'Weekly Market Video', requiredDepts: ORDER.join(','), sequential: true }, 'pm');
    const inputs = [
      ['submitRequiredChecks', { dept: 'peer_fa', checks: 'brand_review' }, 'fa'],
      ['submitReleaseWindow', { dept: 'pm_review', urgency: 'normal' }, 'pm'],
      ['submitRequiredChecks', { dept: 'pm_final', checks: 'launch_announcement' }, 'pm'],
      ['submitReviewRequirement', { dept: 'director', minReviewHours: review, preferredReviewHours: review }, 'dir'],
      ['submitReviewRequirement', { dept: 'manager_two', minReviewHours: 2, preferredReviewHours: 2 }, 'mgr'],
    ];
    let version = made.version;
    let last;
    for (const [call, extra, who] of inputs) {
      last = await ui(call, { proposalId: made.proposalId, expectedVersion: version, ...extra }, who);
      if (last.ok === false) break;
      version = last.version;
    }
    // Every approval needs a file to review: the opener names one first.
    if (last.ok !== false) await must('setDeliverableVersion', { proposalId: made.proposalId, label: 'Lesson 1 cut' }, 'pm');
    return { proposalId: made.proposalId, last };
  };
  const status = (id) => must('getStatus', { proposalId: id }, 'pm');
  const decide = async (id, dept, decision, extra = {}) => {
    const s = await status(id);
    return ui('signOff', { proposalId: id, solutionId: s.arbitration.chosen.id, dept, decision, expectedVersion: s.version, ...extra }, WHO[dept]);
  };
  return { sent, must, ui, act, request, status, decide, tick: (ms) => { now += ms; } };
}

// 1. The plan's own explanation, written by the scheduler.
{
  const s = await site();
  const { proposalId, last } = await s.request();
  assert.notEqual(last.ok, false, JSON.stringify(last));
  const status = await s.status(proposalId);
  assert.match(status.arbitration.explanation, /every role's hard conditions/);
  noWord(status, 'status of a planned request');
  // 2. The note that goes with comments, and the receipt of a named approver.
  const ctx = await s.act('get-context-action', { proposalId }, 'pm');
  assert.match(ctx.commentsNote ?? '', /The role decides/, `${ctx.commentsSource} ${JSON.stringify(ctx.comments)}`);
  await s.must('addApprover', { accountId: 'dir', dept: 'director' }, 'admin');
  let done;
  for (const dept of ORDER) {
    done = await s.decide(proposalId, dept, 'ack');
    assert.notEqual(done.ok, false, `${dept}: ${JSON.stringify(done.error)}`);
  }
  assert.equal(done.state, 'COMMITTED', JSON.stringify(done));
  // 3. One person held two steps: the answer and the record both say so in this team's words.
  assert.match(done.sod_notice, /^Multi-role self-approval detected: /);
  const report = await s.must('getAuditReport', { proposalId }, 'pm');
  const lines = report.entries.map((e) => e.what);
  assert.equal(lines.filter((w) => w.startsWith('Note: one person approved more than one step')).length, 1, lines.join('\n'));
  assert.deepEqual(lines.filter((w) => /self-approval/i.test(w)), [], 'no leftover of the stored sentence');
  assert.ok(report.export.receipts?.length, 'the named approver left a receipt');
  assert.match(report.export.receipts[0], /\nRole: /);
  assert.match(report.export.markdown, /\nRole: /);
  noWord([report.entries, report.export], 'record and export');
  const trail = await s.act('get-audit-action', { proposalId }, 'pm');
  noWord(trail.receipts, 'receipts for an assistant');
  noWord(s.sent, 'notices');
}

// 4. Conditions no plan can meet: the scheduler's refusal.
{
  const s = await site();
  const { proposalId, last } = await s.request({ review: 600 });
  const seen = last.ok === false ? last : await s.status(proposalId);
  const said = strings(seen).join('\n');
  assert.match(said, /the other roles are not part of the conflict|feasible slot|release slot/, said.slice(0, 600));
  assert.match(said, /\brole/i, said.slice(0, 600));
  noWord(seen, 'no plan');
  noWord(s.sent, 'notices about no plan');
}

// 5. What a person types when sending back is theirs, also when it ends up in the escalation and the record.
{
  const s = await site();
  const { proposalId } = await s.request();
  let state = 'PENDING_SIGNOFF';
  for (let round = 0; round < 8 && state !== 'ESCALATED'; round += 1) {
    if (round) await s.must('readyForReview', { proposalId }, 'pm'); // a send-back waits for rework first
    const r = await s.decide(proposalId, 'peer_fa', 'reject', { reason: TYPED, newConstraintsJson: JSON.stringify([{ kind: 'soft', type: 'release_asap', horizon_hours: 72, weight: 1 }]) });
    assert.notEqual(r.ok, false, `round ${round}: ${JSON.stringify(r.error)}`);
    state = (await s.status(proposalId)).state;
  }
  assert.equal(state, 'ESCALATED', 'the round limit sends it to a person');
  const report = await s.must('getAuditReport', { proposalId }, 'pm');
  const record = JSON.stringify(report.entries);
  const notices = JSON.stringify(s.sent);
  assert.ok(record.includes(`last reject by peer_fa: ${TYPED}`) || record.includes(TYPED), record.slice(0, 800));
  for (const [where, text] of [['record', record], ['notices', notices], ['export', report.export.markdown]]) {
    assert.doesNotMatch(text, /Finance Role|the role logo/, `${where}: the typed reason was rewritten`);
  }
  assert.ok(notices.includes(TYPED), 'the escalation carries the typed reason');
  noWord([report.entries, report.export.markdown], 'record of a send-back');
  noWord(s.sent, 'notices of a send-back');
}

process.stdout.write('PASS course.words.flows.test.js\n');
process.exit(0);
