/**
 * The connect card's address: read from this panel instance's own id (never typed, never hard-coded), and no link at
 * all when the id is not in the expected shape.
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { connectLink, connectPlan } from '../static/ui/src/panel.js';

let n = 0;
const ok = (name) => console.log(`  ok ${++n} ${name}`);

const APP = 'e096a4fb-1eb4-4b6e-9e91-6c3cf02d00c6';
const manifest = readFileSync(new URL('../manifest.yml', import.meta.url), 'utf8');
const panelId = `ari:cloud:ecosystem::extension/${APP}/0ee9f3f7-d0ae-4ca0-b087-a845b6ef8d80/static/concordia-issue-panel`;

assert.equal(connectLink(panelId), `https://mcp.atlassian.com/forge/${APP}`);
ok('the app id in the panel id becomes the connection link');

assert.equal(connectLink(panelId.replace(APP, APP.toUpperCase())), `https://mcp.atlassian.com/forge/${APP}`);
ok('the link is written in lower case');

for (const bad of [undefined, null, '', 'abc', `ari:cloud:ecosystem::installation/${APP}`, 'ari:cloud:ecosystem::extension/not-an-id/env/static/x', `https://example.test/ari:cloud:ecosystem::extension/${APP}/x`]) {
  assert.equal(connectLink(bad), null, String(bad));
}
ok('any other shape gives no link');

const main = readFileSync(new URL('../static/ui/src/main.js', import.meta.url), 'utf8');
assert.match(main, /c\?\.localId/);
assert.match(main, /openIssue, appRef \}\)/);
ok('the Jira entry point hands the panel its own id');

assert.match(manifest, /rovo:mcp:/);
const panel = readFileSync(new URL('../static/ui/src/panel.js', import.meta.url), 'utf8');
assert.ok(!panel.includes(APP), 'the app id is not hard-coded in the panel');
ok('the app id is not hard-coded in the panel');

// What the card says depends on whose turn it is, which roles are mine and whose seat is whose.
const steps = [
  { dept: 'peer_fa', status: 'your_turn', active: true },
  { dept: 'pm_review', status: 'waiting' },
  { dept: 'pm_final', status: 'waiting' },
];
const names = { peer_fa: 'Peer Instructor', pm_review: 'PM Review', pm_final: 'PM Final' };
const plan = (over) => connectPlan({ proposalId: 'prp_1', issueKey: 'KEY-1', steps, me: 'u1', nameOf: (d) => names[d], mine: new Set(['peer_fa']), ...over });

const turn = plan();
assert.equal(turn.myTurn, true);
assert.match(turn.say, /for the role peer_fa \(Peer Instructor\) and draft my sign-off/);
assert.match(turn.say, /Do not approve/);
ok('on my turn the message names the role and asks for a draft');

const multi = plan({ mine: new Set(['pm_review', 'peer_fa']) });
assert.equal(multi.dept, 'peer_fa');
ok('with several roles the one whose turn it is wins');

const early = plan({ mine: new Set(['pm_final']) });
assert.equal(early.myTurn, false);
assert.match(early.say, /pm_final.*Do not draft or approve/);
assert.doesNotMatch(early.say, /and draft my sign-off/);
assert.match(early.after, /^Waiting for Peer Instructor first/);
ok('before my turn the message does not ask for a draft and says who is waited for');

const other = plan({ seats: { peer_fa: { accountId: 'u2', agentLabel: 'theirs' } } });
assert.equal(other.mySeat, null);
assert.equal(other.taken, true);
const own = plan({ seats: { peer_fa: { accountId: 'u1', agentLabel: 'mine' } } });
assert.equal(own.mySeat.agentLabel, 'mine');
assert.equal(own.taken, false);
ok('only my own seat counts as connected');

assert.deepEqual(plan({ mine: new Set(), admin: true }), { adminOnly: true });
assert.equal(plan({ mine: new Set() }), null);
assert.equal(plan({ steps: [{ dept: 'peer_fa', status: 'signed' }], admin: true }), null);
ok('an administrator with no role gets the switch only; nobody else gets a card with nothing to do');

console.log(`connect.link.test.js: ${n} passed`);
