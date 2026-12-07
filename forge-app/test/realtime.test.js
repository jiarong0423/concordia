/**
 * Forge Realtime instead of fast polling (the Codegeist resources page recommends it; Atlassian's cost guide says to
 * push instead of poll). A change made from a panel publishes a change marker on the issue's channel; the other panels
 * on that issue then ask the server at once, and polling slows to a safety net for changes made by agents and the sweeper.
 */
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createApp } from '../src/app.js';
import { createGroupDirectory } from '../src/adapters/groupDirectory.js';
import { MemoryRepo } from '../src/adapters/memoryRepo.js';
import { JsArbiter } from '../src/adapters/jsArbiter.js';
import { createMemoryHotStore, createRealtimePublisher } from '../src/adapters/hotStore.js';
import { REALTIME_CHANNEL } from '../src/core/service.js';
import { pollPlan } from '../static/ui/src/panel.js';

for (const l of ['log', 'info', 'warn', 'error']) console[l] = () => {};
let n = 0;
const ok = (m) => process.stdout.write(`  ok ${++n} ${m}\n`);
const sent = [];
let failing = false;
const global = [];
const realtime = createRealtimePublisher({ publish: async (channel, payload) => { if (failing) throw new Error('realtime down'); sent.push({ channel, payload }); return { eventId: 'e1' }; }, publishGlobal: async (channel, payload) => { if (failing) throw new Error('realtime down'); global.push({ channel, payload }); return { eventId: 'g1' }; } });
const G = { a: ['concordia-eng'], b: ['concordia-sec'] };
const app = createApp({ repo: new MemoryRepo(), arbiter: new JsArbiter(), hot: createMemoryHotStore(), realtime, directory: createGroupDirectory({ lookupGroups: async (id) => G[id] ?? [], lookupMembers: async () => [] }) });
const act = (k, i, w) => app.handleAction({ action: k, inputs: i, context: { accountId: w } });
const ui = (call, payload, who) => app.handleUiResolver({ call: { functionKey: call, payload }, context: { accountId: who } });

// 1. a panel change publishes a marker; agent changes and reads do not
const c = await ui('createProposal', { issueKey: 'RT-1', title: 'rt', requiredDepts: 'engineering,security' }, 'a');
assert.ok(c.proposalId, JSON.stringify(c));
assert.ok(sent.length >= 1 && sent.every((x) => x.channel === REALTIME_CHANNEL && typeof x.payload.change === 'string' && Object.keys(x.payload).length === 1), JSON.stringify(sent));
const before = sent.length;
await ui('getBoard', { issueKey: 'RT-1' }, 'a');
await ui('getBoardVersion', { issueKey: 'RT-1' }, 'a');
assert.equal(sent.length, before, 'reading publishes nothing');
await act('submit-release-window-action', { proposalId: c.proposalId, expectedVersion: c.version, urgency: 'normal' }, 'a');
assert.equal(sent.length, before, 'an agent change has no issue context: nothing on the issue channel');
assert.ok(global.length >= 1 && global.every((x) => x.channel === 'concordia-changes' && Object.keys(x.payload).length === 1 && typeof x.payload.change === 'string'), JSON.stringify(global));
ok(`a panel change publishes one marker on "${REALTIME_CHANNEL}"; an agent change publishes a marker on the site-wide channel (only {change}, no content); reads publish nothing`);

// 2. realtime down: the change still goes through
failing = true;
const w = await ui('withdrawProposal', { proposalId: c.proposalId, reason: 'test' }, 'a');
assert.ok(!w.error, JSON.stringify(w));
failing = false;
ok('a failing publish never fails the change itself');

// 3. polling slows down while pushes arrive
const T = 1_000_000;
assert.deepEqual([0, 8, 30].map((q) => pollPlan({ now: T, lastInput: T, quiet: q, hidden: false, pushed: true }).delay), [60000, 60000, 60000]); // safety net only: pushes carry the changes (SQL quota, 2026-11-22)
assert.deepEqual([0, 8, 30].map((q) => pollPlan({ now: T, lastInput: T, quiet: q, hidden: false }).delay), [15000, 30000, 60000]);
assert.equal(pollPlan({ now: T, lastInput: T - 180000, quiet: 0, hidden: false, pushed: true }).pause, true, 'idle still pauses');
ok('with realtime the safety-net poll is once a minute (15 s / 30 s / 60 s without); idle still pauses');

// 4. the panel subscribes to the same channel and ignores pushes it already knows about
const main = await readFile(new URL('../static/ui/src/main.js', import.meta.url), 'utf8');
const panel = await readFile(new URL('../static/ui/src/panel.js', import.meta.url), 'utf8');
assert.match(main, /import \{ invoke, view, realtime(, router)?(, showFlag)? \} from '@forge\/bridge'/);
assert.ok(main.includes(`realtime.subscribe('${REALTIME_CHANNEL}'`), 'main.js subscribes to the channel the backend publishes on');
assert.ok(main.includes("realtime.subscribeGlobal?.('concordia-changes'"), 'main.js also listens on the site-wide channel for agent and MCP changes');
assert.match(panel, /if \(change && change === S\.change\) return; \/\/ already seen/);
assert.match(panel, /S\.pushed = false; \/\/ no realtime: polling as before/);
ok('the panel subscribes to the same channel, skips pushes it already saw or caused, and falls back to polling without realtime');
process.stdout.write('PASS realtime.test.js\n');
