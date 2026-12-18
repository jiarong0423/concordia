/**
 * Regressions for the structured review of 2026-12-15 (docs/review_api/structured_20261215-210031.md), on BOTH stores.
 *  A1: an approval that is stored is never answered with "not saved" because a later step failed.
 *  A2: a request whose team change waits for an answer cannot be handed to a person, which left that change open for good.
 *  A3: the timeline names a change by where it ends: a decision reads Decided, not a second "Plan ready".
 *  A4: "verified" on a seat goes away while a question to that role is open, and comes back with the answer.
 */
import assert from 'node:assert/strict';
import { mount, all } from './helpers/fakeDom.js';
import { ORDER, build, quietly } from './helpers/courseWorld.js';

let n = 0;
const ok = (name) => console.log(`  ok ${++n} ${name}`);

/** From the moment the next approval is stored, `method` fails `times` times. */
function failAfterApproval(repo, method, times) {
  const add = repo.addSignoff; const real = repo[method];
  let left = 0; let hit = 0;
  repo.addSignoff = async function (...a) { const r = await add.apply(this, a); left = times; return r; };
  repo[method] = async function (...a) { if (left > 0) { left -= 1; hit += 1; throw new Error(`injected ${method}`); } return real.apply(this, a); };
  return { hits: () => hit, undo: () => { repo.addSignoff = add; repo[method] = real; } };
}
const audits = async (w, id) => (await w.repo.listAudit(id)).map((e) => `${e.tool} ${e.result}`);

for (const kind of ['memory', 'sql']) {
  {
    const w = build(kind);
    const id = await w.open();
    for (const d of ORDER.slice(0, 4)) await w.must(w.sign(id, d), d);
    const f = failAfterApproval(w.repo, 'listSignoffs', 1);
    const [last, lines] = await quietly(() => w.sign(id, 'manager_two'));
    f.undo();
    assert.equal(f.hits(), 1);
    assert.equal(last.state, 'COMMITTED', `${kind}: one failed read after the last approval: ${JSON.stringify(last)}`);
    assert.ok(lines.some((l) => /ERROR approval .* is stored, a step after it failed/.test(l)), 'the failure is logged');
    const log = await audits(w, id);
    assert.equal(log.filter((x) => /PENDING_SIGNOFF→COMMITTED/.test(x)).length, 1, 'decided once');
    assert.ok(!log.some((x) => /failed after it was recorded/.test(x)), 'the record does not call the approval failed');
    assert.equal((await w.app.gates.committed({ issue: w.issue('VID-1') })).result, true);
    ok(`A1 ${kind}: one failed read after the last approval still decides the request`);
  }
  {
    const w = build(kind);
    const id = await w.open();
    for (const d of ORDER.slice(0, 4)) await w.must(w.sign(id, d), d);
    const f = failAfterApproval(w.repo, 'listSignoffs', 99);
    const [last] = await quietly(() => w.sign(id, 'manager_two'));
    f.undo();
    assert.deepEqual([last.error, last.state, last.finishing], [undefined, 'PENDING_SIGNOFF', true], `${kind}: ${JSON.stringify(last)}`);
    assert.match(last.message, /^Your approval is saved\./);
    assert.equal((await w.app.gates.committed({ issue: w.issue('VID-1') })).result, false, 'not decided yet: the gate stays closed');
    w.clock.now += 60_000;
    await w.app.service.sweepTimeouts();
    assert.equal((await w.repo.getProposal(id)).state, 'COMMITTED', `${kind}: the hourly check finishes it, as the answer said`);
    ok(`A1 ${kind}: a lasting fault is answered with "saved", and the hourly check finishes it`);
  }
  {
    const w = build(kind);
    const id = await w.open();
    const f = failAfterApproval(w.repo, 'listSignoffs', 1);
    const [first] = await quietly(() => w.sign(id, 'peer_fa'));
    f.undo();
    assert.equal(first.error, undefined, `${kind}: ${JSON.stringify(first)}`);
    assert.equal(first.state, 'PENDING_SIGNOFF');
    await w.must(w.sign(id, 'pm_review'), 'the next role signs');
    ok(`A1 ${kind}: the same for an approval in the middle of the chain`);
  }
  {
    // an approval that was really taken back keeps its error
    const w = build(kind);
    const id = await w.open();
    const real = w.repo.getProposal; const add = w.repo.addSignoff;
    let broken = false;
    w.repo.addSignoff = async function (...a) { const r = await add.apply(this, a); broken = true; return r; };
    w.repo.getProposal = async function (...a) { if (broken) { broken = false; throw new Error('injected getProposal'); } return real.apply(this, a); };
    const [r] = await quietly(() => w.sign(id, 'peer_fa'));
    w.repo.getProposal = real; w.repo.addSignoff = add;
    assert.equal(r.error?.code, 'E_VERSION_CONFLICT');
    const arb = await w.repo.getLatestArbitration(id);
    assert.equal((await w.repo.listSignoffs(arb.id)).length, 0);
    ok(`A1 ${kind}: an approval that could not be checked is taken back and refused, as before`);
  }
  {
    const w = build(kind);
    const p = await w.must(w.ui('createProposal', { title: 'Weekly Market Video #9', requiredDepts: ORDER.join(',') }, 'pm_lead'), 'open');
    const id = p.proposalId;
    const version = async () => (await w.repo.getProposal(id)).version;
    await w.must(w.act('submit-required-checks-action', { proposalId: id, expectedVersion: await version(), checks: 'content_review' }, 'fa_peer'), 'checks');
    const change = await w.must(w.ui('proposeScope', { proposalId: id, expectedVersion: await version(), handover: 'content_review:peer_fa>pm_review', reason: 'PM takes the content check', dept: 'pm_review' }, 'pm_lead'), 'team change');
    assert.equal(change.state, 'SCOPE_PENDING');
    const asked = await w.ui('requestEscalation', { proposalId: id, reason: 'needs a decision' }, 'pm_lead');
    assert.equal(asked.error?.code, 'E_STATE_INVALID');
    assert.match(asked.error.message, /let it be answered or expire/);
    await w.must(w.ui('ackScope', { proposalId: id, decision: 'ack', dept: 'peer_fa' }, 'fa_peer'), 'the change can be answered');
    assert.equal((await w.must(w.ui('requestEscalation', { proposalId: id, reason: 'needs a decision' }, 'pm_lead'), 'after the answer')).state, 'ESCALATED');
    ok(`A2 ${kind}: a waiting team change is answered first, then a person can be asked`);
  }
  {
    const w = build(kind);
    const id = await w.open();
    const body = async () => ({ proposalId: id, solutionId: (await w.repo.getLatestArbitration(id)).result.chosen.id, expectedVersion: (await w.repo.getProposal(id)).version });
    await w.must(w.act('take-seat-action', { proposalId: id, dept: 'peer_fa', agentLabel: 'review-helper' }, 'fa_peer'), 'seat');
    await w.must(w.act('attach-evidence-action', { proposalId: id, check: 'content_review', url: 'https://example.com/notes' }, 'fa_peer'), 'evidence');
    assert.equal((await w.must(w.act('draft-signoff-action', { ...(await body()), requireVerified: true }, 'fa_peer'), 'draft')).verified, true);
    const seen = async () => [
      (await w.must(w.act('get-seats-action', { proposalId: id }, 'fa_peer'), 'seats')).seats[0].verified,
      (await w.must(w.ui('getBoard', {}, 'fa_peer'), 'board')).proposals[0].agentSeats.peer_fa.verified,
    ];
    assert.deepEqual(await seen(), [true, true]);
    await w.must(w.act('ask-department-action', { proposalId: id, fromDept: 'pm_review', toDept: 'peer_fa', question: 'Is the caption timing fixed in this cut?' }, 'pm_lead'), 'question');
    assert.deepEqual(await seen(), [false, false], `${kind}: a question is open`);
    const q = (await w.repo.listRequests({ proposalId: id, kind: 'clarify', status: 'OPEN' }))[0];
    await w.must(w.act('answer-request-action', { proposalId: id, requestId: q.id, answer: 'Yes, fixed in cut-v1.' }, 'fa_peer'), 'answer');
    assert.deepEqual(await seen(), [true, true], `${kind}: answered`);
    ok(`A4 ${kind}: a seat reads verified only while no question to its role is open`);
  }
}

{
  const w = build('memory');
  const id = await w.open();
  const shown = async () => {
    const board = await w.must(w.ui('getBoard', {}, 'pm_lead'), 'board');
    const page = await mount({ user: 'pm_lead', tab: 'record', snapshot: { users: { pm_lead: 'PM' }, responses: { pm_lead: { getBoard: board } } } });
    const svg = all(page, 'svg').find((s) => /Timeline|Gantt|sequence/i.test(s.attrs['aria-label'] ?? ''));
    assert.ok(svg, 'the timeline is drawn');
    return all(svg, 'text').map((x) => x.textContent);
  };
  const before = await shown();
  assert.ok(before.includes('Plan ready') && !before.includes('Decided'), before.join('|'));
  for (const d of ORDER) await w.must(w.sign(id, d), d);
  const after = await shown();
  assert.equal(after.filter((x) => x === 'Plan ready').length, 1, after.join('|'));
  assert.ok(after.includes('Decided'), after.join('|'));
  ok('A3: the timeline shows one plan and then the decision');
}
console.log(`PASS fable.structured1215.test.js (${n} checks)`);
