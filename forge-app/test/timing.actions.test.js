/**
 * Agent and MCP calls are timed like panel calls (2026-11-09, gap 28): one "INFO timing action:<key>" line per call, so
 * their cost (total, SQL, Jira) shows in the Forge logs next to the panel's.
 */
import assert from 'node:assert/strict';
import { createApp } from '../src/app.js';
import { createGroupDirectory } from '../src/adapters/groupDirectory.js';
import { MemoryRepo } from '../src/adapters/memoryRepo.js';
import { JsArbiter } from '../src/adapters/jsArbiter.js';

const app = createApp({ repo: new MemoryRepo(), directory: createGroupDirectory({ lookupGroups: async () => ['concordia-eng'], lookupMembers: async () => [] }), arbiter: new JsArbiter() });
const lines = [];
const orig = console.log;
console.log = (...a) => { lines.push(String(a[0])); };
try {
  await app.handleAction({ action: 'who-am-i-action', inputs: {}, context: { principal: { accountId: 'eli' } } });
  await app.handleAction({ action: 'no-such-action', inputs: {}, context: { principal: { accountId: 'eli' } } });
} finally {
  console.log = orig;
}
assert.ok(lines.some((l) => /^INFO timing action:who-am-i-action total=\d+ms sql=\d+\/\d+ms jira=\d+\/\d+ms$/.test(l)), lines.join('\n'));
assert.ok(lines.some((l) => l.startsWith('INFO timing action:no-such-action')), 'a refused call is timed too');
console.log('  ok 1 every agent / MCP call writes one timing line with its total, SQL and Jira cost');
console.log('PASS timing.actions.test.js');
