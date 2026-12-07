/**
 * Countdown-to-zero trigger (panel.js overdueKeys): a panel asks for a full board read only for deadlines the server
 * settles on read, and only once per deadline. Regression found in review (2026-11-08): an ESCALATED proposal keeps its
 * old signoffDueAt and `open: true`, and the earlier trigger re-read the whole board every 10 s while a panel stayed open.
 */
import assert from 'node:assert/strict';
import { overdueKeys, SETTLED_BY_SERVER } from '../static/ui/src/panel.js';

const NOW = Date.parse('2026-11-08T12:00:00Z');
const PAST = '2026-11-08T11:00:00Z';
const FUTURE = '2026-11-08T13:00:00Z';

// 1. only the states the server settles on read
assert.deepEqual([...SETTLED_BY_SERVER], ['COLLECTING', 'PENDING_SIGNOFF']);

// 2. an escalated (or scope-pending, committed, rejected) proposal with a past deadline asks for nothing
for (const state of ['ESCALATED', 'SCOPE_PENDING', 'COMMITTED', 'REJECTED', 'ARBITRATED']) {
  assert.deepEqual(overdueKeys([{ proposalId: 'p1', state, round: 1, open: true, dueAt: PAST }], NOW), [], state);
}

// 3. a past sign-off deadline gives one key naming proposal, state, round and deadline
const signoff = overdueKeys([{ proposalId: 'p1', state: 'PENDING_SIGNOFF', round: 2, dueAt: PAST }], NOW);
assert.deepEqual(signoff, [`p1:PENDING_SIGNOFF:2:${Date.parse(PAST)}`]);

// 4. a deadline still ahead gives nothing
assert.deepEqual(overdueKeys([{ proposalId: 'p1', state: 'COLLECTING', round: 1, dueAt: FUTURE }], NOW), []);

// 5. open requests count only under a collecting proposal; answered requests never count
const collecting = {
  proposalId: 'p2', state: 'COLLECTING', round: 1, dueAt: FUTURE,
  requests: [
    { requestId: 'r1', status: 'OPEN', dueAt: PAST },
    { requestId: 'r2', status: 'ANSWERED', dueAt: PAST },
    { requestId: 'r3', status: 'OPEN', dueAt: FUTURE },
  ],
};
assert.deepEqual(overdueKeys([collecting], NOW), [`p2:req:r1:${Date.parse(PAST)}`]);
assert.deepEqual(overdueKeys([{ ...collecting, state: 'ESCALATED', open: true }], NOW), []);

// 6. once-per-deadline: a panel that has tried a key does not try it again, however many ticks pass;
//    a new round (new deadline) is a new key and is tried once
const tried = new Set();
let reads = 0;
function tick(proposals, at) {
  const fresh = overdueKeys(proposals, at).filter((k) => !tried.has(k));
  fresh.forEach((k) => tried.add(k));
  if (fresh.length) reads += 1;
}
const stuck = [{ proposalId: 'p3', state: 'PENDING_SIGNOFF', round: 1, dueAt: PAST }];
for (let i = 0; i < 360; i += 1) tick(stuck, NOW + i * 10000); // one hour of 10 s ticks
assert.equal(reads, 1, 'one full read for one passed deadline');
const replanned = [{ proposalId: 'p3', state: 'PENDING_SIGNOFF', round: 2, dueAt: '2026-11-08T11:30:00Z' }];
for (let i = 0; i < 60; i += 1) tick(replanned, NOW + i * 10000);
assert.equal(reads, 2, 'a new deadline is tried once more');

// 7. empty or missing input is safe
assert.deepEqual(overdueKeys(undefined, NOW), []);
assert.deepEqual(overdueKeys([], NOW), []);

console.log('due.trigger.once: 7 groups PASS');
