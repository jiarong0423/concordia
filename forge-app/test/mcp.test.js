/**
 * Calls the MCP-exposed actions in-process, the way an external MCP client reaches them through the Forge
 * action handlers. This proves the dispatch, identity, and the shape of what comes back; it does NOT prove the
 * hosted Atlassian MCP endpoint (that needs a live site). Every reply is asserted.
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createApp, ACTION_KEYS } from '../src/app.js';
import { createGroupDirectory } from '../src/adapters/groupDirectory.js';
import { MemoryRepo } from '../src/adapters/memoryRepo.js';
import { JsArbiter } from '../src/adapters/jsArbiter.js';
import { createIssueContext } from '../src/adapters/issueContext.js';

let n = 0;
const ok = (m) => console.log(`  ok ${++n} ${m}`);
const ALL = ['concordia-eng', 'concordia-sec', 'concordia-legal'];
const { handleAction } = createApp({
  repo: new MemoryRepo(),
  directory: createGroupDirectory({ lookupGroups: async (id) => (id === 'external-claude-user' ? ALL : []), lookupMembers: async () => [] }),
  arbiter: new JsArbiter(),
  context: createIssueContext({ request: async () => ({ status: 200, json: async () => ({ fields: { summary: 'Rotate TLS certificates', issuetype: { name: 'Task' }, labels: ['security'], components: [{ id: '7', name: 'edge' }] } }) }) }),
});
const caller = { accountId: 'external-claude-user', agentId: 'claude-desktop-mcp' };
const call = (action, inputs, context = caller) => handleAction({ action, inputs, context });

// the tools the manifest exposes through MCP are exactly the actions the dispatcher knows
const manifest = readFileSync(new URL('../manifest.yml', import.meta.url), 'utf8');
const mcpBlock = manifest.slice(manifest.indexOf('rovo:mcp:'), manifest.indexOf('action:\n'));
const tools = [...mcpBlock.matchAll(/^\s+- ([a-z-]+-action)\s*$/gm)].map((m) => m[1]);
// MCP clients get the typed tools only: the raw JSON fallback and draft discarding stay with the Rovo agents (sponsor review 2026-11-09).
const NOT_ON_MCP = ['submit-constraints-action', 'discard-draft-action'];
assert.deepEqual([...tools].sort(), [...ACTION_KEYS].filter((k) => !NOT_ON_MCP.includes(k)).sort(), 'MCP tool list equals the dispatcher\'s action list minus the Rovo-only ones');
const actionBlock = manifest.slice(manifest.indexOf('  action:\n'));
for (const t of tools) {
  const d = actionBlock.slice(actionBlock.indexOf(`- key: ${t}`)).match(/description: "([^"]*)"/)?.[1] ?? '';
  assert.match(d, /^(READ-ONLY|WRITES)\. /, `${t} description starts with READ-ONLY or WRITES`);
}
ok(`MCP exposes ${tools.length} typed actions, each described as READ-ONLY or WRITES; the JSON fallback and draft discard stay Rovo-only`);

const created = await call('create-proposal-action', { issueKey: 'SEC-88', title: 'Global TLS Certificate Rotation', requiredDepts: 'engineering,security,legal' });
assert.match(created.proposalId, /^prp_/);
assert.equal(created.state, 'COLLECTING');
assert.deepEqual(created.requiredDepts, ['engineering', 'security', 'legal']);
ok('create-proposal returns an id, COLLECTING and the departments');

const status = await call('get-status-action', { proposalId: created.proposalId });
assert.equal(status.state, 'COLLECTING');
assert.equal(status.version, created.version);
ok('get-status agrees with create');

const ctx = await call('get-context-action', { proposalId: created.proposalId });
assert.equal(ctx.source, 'jira-issue');
assert.ok(ctx.nodes.length >= 3 && ctx.nodes[0].label === 'Rotate TLS certificates');
assert.ok(ctx.suggestedDepts.some((d) => d.dept === 'security'), 'the "security" label suggests the security department');
assert.ok(!JSON.stringify(ctx).includes('ADR-142'), 'nothing invented');
ok('get-context reads the Jira issue and suggests departments with reasons');

const audit = await call('get-audit-action', { proposalId: created.proposalId });
assert.equal(audit.chain.valid, true);
assert.ok(audit.events.length >= 1 && audit.events[0].tool === 'create_proposal');
ok('get-audit returns a valid chain starting with the creation');

// identity comes from the platform context only
const stranger = await call('get-status-action', { proposalId: created.proposalId }, { accountId: 'someone-else' });
assert.ok(stranger.error, 'a caller with no department cannot read the proposal');
const anon = await call('get-status-action', { proposalId: created.proposalId }, {});
assert.equal(anon.error?.code, 'E_UNAUTHENTICATED');
const spoof = await call('create-proposal-action', { issueKey: 'SEC-89', title: 'T', requiredDepts: 'engineering,security', accountId: 'external-claude-user' }, { accountId: 'someone-else' });
assert.ok(spoof.error, 'an accountId passed as a tool input does not give an identity');
ok('identity: unknown caller refused, missing identity refused, an accountId in the inputs is ignored');

const unknown = await call('not-a-real-action', {});
assert.ok(unknown.error);
ok('unknown action name is refused');
console.log('PASS mcp.test.js');
