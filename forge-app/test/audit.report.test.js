/**
 * G50: the decision record in words (who, when, what, why), its export, and evidence links for required checks.
 * Same scenarios on both repositories.
 */
import assert from 'node:assert/strict';
import { createApp } from '../src/app.js';
import { createAccessDirectory } from '../src/adapters/accessDirectory.js';
import { MemoryRepo } from '../src/adapters/memoryRepo.js';
import { ForgeSqlRepo } from '../src/adapters/forgeSqlRepo.js';
import { sqliteClient } from './helpers/sqliteClient.js';
import { JsArbiter } from '../src/adapters/jsArbiter.js';

let n = 0;
const ok = (impl, m) => console.log(`  ok ${++n} [${impl}] ${m}`);
const A = (x) => `acct-${x}-000000`;
const NAMES = { [A('eli')]: 'Eli Chen', [A('raj')]: 'Raj Patel', [A('lena')]: 'Lena Vogel' };
const MEMBERS = { [A('eli')]: 'engineering', [A('raj')]: 'security', [A('lena')]: 'legal' };

async function run(impl, makeRepo) {
  let t = Date.parse('2026-11-03T08:00:00Z');
  const repo = makeRepo();
  const comments = [];
  const jira = { comment: async (k, text) => { comments.push(text); }, notify: async () => {}, onCommitted: async () => {}, onEscalated: async () => {}, anchor: async () => {}, readAnchor: async () => null };
  const directory = createAccessDirectory({ repo, lookupGroups: async () => [], lookupMembers: async () => [], lookupNames: async (ids) => Object.fromEntries(ids.filter((i) => NAMES[i]).map((i) => [i, NAMES[i]])), siteAdmin: async () => false, ttlMs: 0, clock: () => t });
  for (const [acc, dept] of Object.entries(MEMBERS)) await repo.addMember({ accountId: acc, dept, addedBy: 'test', addedAt: t });
  const app = createApp({ repo, directory, arbiter: new JsArbiter(), jira, clock: () => t });
  const act = (key, inputs, who) => app.handleAction({ action: key, inputs, context: { accountId: who } });
  const ui = (call, payload, who) => app.handleUiResolver({ call, payload, context: { accountId: who } });
  const [eli, raj, lena] = [A('eli'), A('raj'), A('lena')];

  const c = await act('create-proposal-action', { issueKey: 'REL-12', title: 'Rotate payment keys', requiredDepts: 'engineering,security,legal' }, eli);
  let v = c.version;
  let r = await act('submit-release-window-action', { proposalId: c.proposalId, expectedVersion: v, urgency: 'normal' }, eli); v = r.version;
  r = await act('submit-required-checks-action', { proposalId: c.proposalId, expectedVersion: v, checks: 'key_rotation' }, raj); v = r.version;
  r = await act('submit-review-requirement-action', { proposalId: c.proposalId, expectedVersion: v, minReviewHours: 2 }, lena); v = r.version;
  const sol1 = r.arbitration.chosen.id;
  t += 120_000;
  const rej = await act('sign-off-action', { proposalId: c.proposalId, solutionId: sol1, dept: 'security', decision: 'reject', reason: 'We need a pen test first', expectedVersion: v, newConstraintsJson: JSON.stringify([{ kind: 'hard', type: 'required_check', key: 'pen_test' }]) }, raj);
  assert.ok(!rej.error, JSON.stringify(rej));
  v = rej.version;
  const sol2 = rej.arbitration.chosen.id;
  for (const [dept, who] of [['engineering', eli], ['security', raj]]) { r = await act('sign-off-action', { proposalId: c.proposalId, solutionId: sol2, dept, decision: 'ack', expectedVersion: v }, who); v = r.version; }
  const draft = await act('draft-signoff-action', { proposalId: c.proposalId, solutionId: sol2, expectedVersion: v }, lena);
  const done = await ui('signOff', { proposalId: c.proposalId, solutionId: sol2, dept: 'legal', decision: 'ack', expectedVersion: draft.version }, lena);
  assert.equal(done.state, 'COMMITTED', JSON.stringify(done));

  // --- the record in words
  const rep = await ui('getAuditReport', { proposalId: c.proposalId }, eli);
  assert.ok(!rep.error, JSON.stringify(rep));
  assert.equal(rep.chain.valid, true);
  const text = rep.entries.map((e) => `${e.who} | ${e.what}`).join('\n');
  assert.match(text, /Raj Patel \| Rejected the plan — Security: We need a pen test first/, 'a rejection shows who and the reason');
  assert.match(text, /Eli Chen \| Opened the request — "Rotate payment keys" for Engineering, Security, Legal/);
  assert.match(text, /Lena Vogel \| Drafted an approval|Lena Vogel \| Approved the plan — Legal/);
  assert.match(text, /Status changed: .*decided/);
  assert.match(text, /Security: We need a pen test first/, 'the reason is kept exactly as written (not rewritten by the name substitution)');
  assert.ok(!/acct-/.test(rep.entries.map((e) => e.who).join(' ')), 'people are shown by name, not account id');
  assert.ok(rep.entries.every((e) => /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d/.test(e.at)), 'every entry has a full date and time');
  const times = rep.entries.map((e) => Date.parse(e.at));
  assert.deepEqual([...times].sort((a, b) => a - b), times, 'in time order');
  ok(impl, 'the record reads in words: names, full time, the reason a department gave when it rejected');

  // --- export
  const md = rep.export.markdown;
  assert.match(md, /^# Concordia decision record — Rotate payment keys/);
  assert.match(md, /Audit chain: intact, \d+ entries, head [0-9a-f]{64}/);
  assert.match(md, /## Timeline[\s\S]*Raj Patel/);
  assert.match(md, /## Evidence\n- none attached/);
  const lines = rep.export.csv.split('\n');
  assert.equal(lines[0], 'when,who,channel,what');
  assert.equal(lines.length, rep.entries.length + 1);
  assert.match(rep.export.filename, /^concordia-REL-12-prp_/);
  ok(impl, 'export: markdown with chain status and timeline, CSV with one row per entry, a sensible file name');

  // --- evidence
  const url = 'https://example.com/reports/key-rotation-2026-11';
  const bad = [
    [{ proposalId: c.proposalId, check: 'key_rotation', url: 'http://example.com/x' }, raj, /https/],
    [{ proposalId: c.proposalId, check: 'key_rotation', url: 'https://user:pw@example.com/x' }, raj, /user name or password/],
    [{ proposalId: c.proposalId, check: 'key_rotation', url: 'https://192.168.1.5/x' }, raj, /public web address/],
    [{ proposalId: c.proposalId, check: 'key_rotation', url: 'https://localhost/x' }, raj, /public web address/],
    [{ proposalId: c.proposalId, check: 'key_rotation', url: 'not a url' }, raj, /full web address/],
    [{ proposalId: c.proposalId, check: 'key_rotation', url: 'https://example.com/ghp_abcdefghijklmnopqrstuvwxyz0123456789' }, raj, /refused|admission/i],
  ];
  for (const [inputs, who, re] of bad) {
    const res = await act('attach-evidence-action', inputs, who);
    assert.ok(res.error, `refused: ${inputs.url}`);
    if (re && !/admission/i.test(String(re))) assert.match(`${res.error.message} ${res.error.code}`, re, inputs.url);
  }
  assert.ok((await act('attach-evidence-action', { proposalId: c.proposalId, check: 'key_rotation', url }, eli)).error, 'engineering did not require that check');
  assert.ok((await act('attach-evidence-action', { proposalId: c.proposalId, check: 'dpia', url }, raj)).error, 'a check nobody required has no evidence');
  t += 60_000;
  const added = await act('attach-evidence-action', { proposalId: c.proposalId, check: 'key_rotation', url, note: 'Rotation report, Nov 2026' }, raj);
  assert.deepEqual([added.dept, added.duplicate], ['security', false], JSON.stringify(added));
  assert.equal((await act('attach-evidence-action', { proposalId: c.proposalId, check: 'key_rotation', url }, raj)).duplicate, true, 'the same link is not added twice');
  assert.ok(comments.some((x) => x.includes(url)), 'the link is also written to the Jira issue');
  const rep2 = await ui('getAuditReport', { proposalId: c.proposalId }, lena);
  assert.equal(rep2.evidence.length, 1);
  assert.deepEqual([rep2.evidence[0].check, rep2.evidence[0].addedBy, rep2.evidence[0].url], ['key_rotation', 'Raj Patel', url]);
  assert.match(rep2.entries.at(-1).what, /Attached evidence — Security for Key rotation: https:\/\/example\.com/);
  assert.match(rep2.export.markdown, /Key rotation \(Security\) · https:\/\/example\.com\/reports\/key-rotation-2026-11 · Rotation report, Nov 2026 · added by Raj Patel/);
  assert.equal(rep2.chain.valid, true);
  const board = await ui('getBoard', { issueKey: 'REL-12' }, raj);
  assert.equal(board.proposals.find((p) => p.proposalId === c.proposalId).evidence.length, 1, 'the board carries it for the task list');
  ok(impl, 'evidence: https only, no credentials, no local addresses, only the department that required the check; added once, written to Jira, in the record and the export');
}

await run('memory', () => new MemoryRepo());
await run('sql', () => new ForgeSqlRepo(sqliteClient()));
console.log('PASS audit.report.test.js');
