/**
 * G59: a hash chain alone cannot notice that its newest entries were cut off, or that the whole chain was
 * rewritten and re-hashed. Anchors (newest entry id + hash) kept in the database and, at an end state, on the
 * Jira issue close that gap. Same scenarios on both repositories, through the service and the board.
 */
import assert from 'node:assert/strict';
import { createApp } from '../src/app.js';
import { createGroupDirectory } from '../src/adapters/groupDirectory.js';
import { MemoryRepo } from '../src/adapters/memoryRepo.js';
import { ForgeSqlRepo } from '../src/adapters/forgeSqlRepo.js';
import { sqliteClient } from './helpers/sqliteClient.js';
import { JsArbiter } from '../src/adapters/jsArbiter.js';
import { createJiraAdapter } from '../src/adapters/jiraAdapter.js';
import { chainHash, GENESIS, verifyChain } from '../src/core/auditChain.js';

let n = 0;
const ok = (impl, m) => console.log(`  ok ${++n} [${impl}] ${m}`);
const GROUPS = { a: ['concordia-eng'], b: ['concordia-sec'] };

async function build(makeRepo) {
  const store = makeRepo();
  const props = new Map(); // fake Jira issue properties
  const request = async (method, path, body) => {
    const m = path.match(/properties\/(concordia\.anchor\.[^/?]+)/);
    if (m && method === 'PUT') { props.set(m[1], body); return { status: 200, json: async () => ({}) }; }
    if (m && method === 'GET') return props.has(m[1]) ? { status: 200, json: async () => ({ value: props.get(m[1]) }) } : { status: 404, json: async () => ({}) };
    return { status: 200, json: async () => ({ fields: { project: { id: '1' }, issuetype: { subtask: false } } }) };
  };
  const app = createApp({ repo: store.repo, directory: createGroupDirectory({ lookupGroups: async (id) => GROUPS[id] ?? [] }), arbiter: new JsArbiter(), jira: createJiraAdapter({ request }) });
  const act = (key, inputs, who) => app.handleAction({ action: key, inputs, context: { accountId: who } });
  const c = await act('create-proposal-action', { issueKey: 'REL-3', title: 'T', requiredDepts: 'engineering,security' }, 'a');
  let v = c.version;
  let r = await act('submit-release-window-action', { proposalId: c.proposalId, expectedVersion: v, urgency: 'normal' }, 'a'); v = r.version;
  r = await act('submit-required-checks-action', { proposalId: c.proposalId, expectedVersion: v, checks: 'key_rotation' }, 'b'); v = r.version;
  const sol = r.arbitration.chosen.id;
  for (const [dept, who] of [['engineering', 'a'], ['security', 'b']]) { r = await act('sign-off-action', { proposalId: c.proposalId, solutionId: sol, dept, decision: 'ack', expectedVersion: v }, who); v = r.version; }
  assert.equal(r.state, 'COMMITTED');
  return { ...store, app, act, props, pid: c.proposalId };
}

const impls = {
  memory: () => ({
    repo: new MemoryRepo(),
    cutNewest(t) { t.repo._audit.get(t.pid).pop(); },
    dropLocalAnchor(t) { t.repo._settings.delete(`anchor:${t.pid}`); },
    rewriteAll(t) {
      let prev = GENESIS;
      for (const e of t.repo._audit.get(t.pid)) { if (e.tool === 'transition' && /COMMITTED/.test(e.result)) e.result = 'edited'; e.prevHash = prev; e.hash = chainHash(prev, e); prev = e.hash; }
    },
  }),
  sql: () => {
    const client = sqliteClient();
    const rows = (t) => client.db.prepare(`SELECT * FROM audit_log WHERE proposal_id = ? ORDER BY seq`).all(t.pid);
    return {
      repo: new ForgeSqlRepo(client),
      cutNewest(t) { const all = rows(t); client.db.prepare(`DELETE FROM audit_log WHERE seq = ?`).run(all.at(-1).seq); },
      dropLocalAnchor(t) { client.db.prepare(`DELETE FROM settings WHERE k = ?`).run(`anchor:${t.pid}`); },
      rewriteAll(t) {
        let prev = GENESIS;
        for (const r of rows(t)) {
          const e = { id: r.id, proposalId: r.proposal_id, at: Number(r.at), actor: r.actor, via: r.via, tool: r.tool, result: (r.tool === 'transition' && /COMMITTED/.test(r.result)) ? 'edited' : r.result, version: r.version };
          const h = chainHash(prev, e);
          client.db.prepare(`UPDATE audit_log SET result = ?, prev_hash = ?, hash = ? WHERE seq = ?`).run(e.result, prev, h, r.seq);
          prev = h;
        }
      },
    };
  },
};

for (const [impl, make] of Object.entries(impls)) {
  // 0. baseline: valid, anchored locally and on the Jira issue
  {
    const t = await build(make);
    const trail = await t.act('get-audit-action', { proposalId: t.pid }, 'a');
    assert.equal(trail.chain.valid, true);
    assert.ok(t.props.has(`concordia.anchor.${t.pid}`), 'end state wrote an anchor to the Jira issue');
    ok(impl, 'normal chain is valid; an anchor was written to the Jira issue at the end state');
  }
  // 1. newest entry removed: a plain chain still verifies, the anchor does not
  {
    const t = await build(make);
    const before = await t.act('get-audit-action', { proposalId: t.pid }, 'a');
    t.cutNewest(t);
    const plain = verifyChain((await t.repo.listAudit(t.pid)));
    assert.equal(plain.valid, true, 'precondition: the bare hash chain cannot see this');
    const trail = await t.act('get-audit-action', { proposalId: t.pid }, 'a');
    assert.equal(trail.chain.valid, false, JSON.stringify(trail.chain));
    assert.match(trail.chain.reason, /removed/);
    assert.equal(trail.events.length, before.events.length - 1);
    const board = await t.app.handleUiResolver({ call: 'getBoard', payload: { issueKey: 'REL-3' }, context: { accountId: 'a' } });
    assert.equal(board.proposals.find((p) => p.proposalId === t.pid).chain.valid, false, 'the board badge turns red too');
    ok(impl, 'deleting the newest entry is detected (trail and board badge)');
  }
  // 2. attacker also wipes the local anchor: the anchor on the Jira issue still catches it
  {
    const t = await build(make);
    t.cutNewest(t);
    t.dropLocalAnchor(t);
    const trail = await t.act('get-audit-action', { proposalId: t.pid }, 'a');
    assert.equal(trail.chain.valid, false);
    assert.equal(trail.chain.anchor, 'Jira issue');
    ok(impl, 'with the local anchor wiped as well, the Jira issue anchor still catches it');
  }
  // 3. whole chain rewritten and re-hashed: internally consistent, anchors disagree
  {
    const t = await build(make);
    t.rewriteAll(t);
    assert.equal(verifyChain(await t.repo.listAudit(t.pid)).valid, true, 'precondition: a re-hashed chain verifies on its own');
    const trail = await t.act('get-audit-action', { proposalId: t.pid }, 'a');
    assert.equal(trail.chain.valid, false);
    assert.match(trail.chain.reason, /rewritten/);
    ok(impl, 'a fully rewritten and re-hashed chain is detected');
  }
}
console.log('PASS audit.anchor.test.js');
