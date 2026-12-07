/**
 * Found with a second, non-administrator account on a live site (2026-11-04): a newcomer was told to "ask an administrator"
 * with no name, because Jira site administrators are recognised on the fly and never stored. Each site administrator who
 * opens the panel is now remembered, so newcomers see whom to ask.
 */
import assert from 'node:assert/strict';
import { buildPreview } from '../scripts/preview-server.mjs';

let n = 0;
const ok = (m) => console.log(`  ok ${++n} ${m}`);
const pv = buildPreview({ seed: false });

let b = await pv.ui('getBoard', {}, 'visitor');
assert.deepEqual(b.helpers, [], 'nobody has been seen yet');
ok('before any administrator has opened the panel the list is empty (the panel then names Jira site administrators in general)');

await pv.ui('getBoard', {}, 'admin');
b = await pv.ui('getBoard', {}, 'visitor');
assert.deepEqual(b.helpers.map((h) => h.accountId), ['admin']);
ok('after the site administrator opened the panel, a newcomer is told to ask them');

await pv.ui('getBoard', {}, 'admin');
b = await pv.ui('getBoard', {}, 'visitor');
assert.equal(b.helpers.length, 1, 'remembered once, not once per visit');
const alice = await pv.ui('getBoard', {}, 'alice');
assert.deepEqual(alice.helpers, [], 'someone who already has a department is not shown the list');
ok('remembered once; people with a department do not get the list');
console.log('PASS helpers.names.test.js');
