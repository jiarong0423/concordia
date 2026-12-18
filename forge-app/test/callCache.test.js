/**
 * The per-call read cache (src/core/callCache.js, 2026-12-06):
 *   C1 every ForgeSqlRepo method is listed as a read or a write, with every table its SQL touches;
 *   C2 inside one call a repeated read is answered once; outside a call nothing is held;
 *   C3 a write forgets the reads of its own tables only, settings by key;
 *   C4 a read that was in flight while a write ran is not kept, and a failed read is not kept;
 *   C4b a read that STARTS while a write is running is not kept once the write has finished (the write-end forget);
 *   C5 each caller gets its own copy, so changing a returned row cannot change what the next read sees;
 *   C6 panel calls run inside the cache (one board load repeats no statement);
 *   C7 a call that waited for another call's work forgets what it read before waiting (queued trust update, on-demand timeout check);
 *   C8 wrapping a repository twice is harmless, and two repositories in one call never answer each other;
 *   C9 a member's departments read inside a call are fresh after the member is added or removed (memory and SQL).
 *   C10 a write on a named request starts its reads before the issue gate (the read-ahead); a read tool, a call with no request,
 *       and a call outside the cache read nothing ahead; a refused write gives its caller the refusal and nothing else.
 *   C11 the measure script calls a run reproducible only from the latency that gave the same counts every time (scripts/measure-label.mjs).
 * Mutation check (run by hand on 2026-12-06, outside npm test): taking out the write-end forget, or the two forgetCallCache()
 * calls in service.js, must make this file fail; C4b and C7 are the checks that do. Taking out the read-ahead call, or moving it
 * behind the gate, must fail too (C10), and so must a measure-script label that calls a 1 ms run reproducible (C11).
 */
import { serviceSource } from './helpers/serviceSource.js';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { cachedRepo, withCallCache, READ_TABLES, WRITE_TABLES, ALL } from '../src/core/callCache.js';

const out = console.log.bind(console);
let passed = 0;
const failed = [];
async function t(id, name, fn) {
  try { await fn(); passed += 1; out(`  ok ${id} ${name}`); } catch (e) { failed.push(id); out(`  FAIL ${id} ${name}\n    ${String(e?.message ?? e).split('\n').slice(0, 8).join('\n    ')}`); }
}

await t('C1', 'every ForgeSqlRepo method is classified with the tables its SQL touches', async () => {
  const src = readFileSync(new URL('../src/adapters/forgeSqlRepo.js', import.meta.url), 'utf8');
  const cls = src.slice(src.indexOf('export class ForgeSqlRepo'));
  // A parameter list may hold one level of parentheses (`at = Date.now()`): the first version of this split stopped at it,
  // merged accountRef's INSERT into the method before it, and made a plain SELECT look like a write.
  const parts = cls.split(/\n {2}(?:async )?(\w+)\((?=(?:[^()]|\([^()]*\))*\)\s*\{)/);
  const bodies = new Map();
  for (let i = 1; i < parts.length; i += 2) bodies.set(parts[i], parts[i + 1]);
  const tablesIn = (body, re) => new Set([...body.matchAll(re)].map((m) => m[1].toLowerCase()));
  const WRITE_RE = /\b(?:INSERT(?: IGNORE)? INTO|REPLACE INTO|UPDATE|DELETE FROM)\s+(\w+)/gi;
  const READ_RE = /\b(?:FROM|JOIN)\s+(\w+)/gi;
  const problems = [];
  // What this check cannot see it refuses: SQL kept outside the class's methods (a shared constant) is not classified.
  const outside = src.slice(0, src.indexOf('export class ForgeSqlRepo'));
  if (/\b(?:SELECT\s[^;]*?\sFROM|INSERT\s+(?:IGNORE\s+)?INTO|REPLACE\s+INTO|UPDATE\s+\w+\s+SET|DELETE\s+FROM)\b/i.test(outside)) problems.push('SQL text outside the ForgeSqlRepo methods cannot be classified by this check: move it into the method or extend the check');
  for (const [name, body] of bodies) {
    if (name === 'constructor' || name.startsWith('_')) continue;
    const writes = tablesIn(body, WRITE_RE);
    const reads = new Set([...tablesIn(body, READ_RE)].filter((x) => x !== 'one')); // "FROM one" is a word in a comment
    const declaredW = WRITE_TABLES[name];
    const declaredR = READ_TABLES[name];
    if (declaredW && declaredR) problems.push(`${name}: listed as both read and write`);
    if (writes.size) {
      if (!declaredW) { problems.push(`${name}: writes ${[...writes]} but is not in WRITE_TABLES`); continue; }
      if (!declaredW.includes(ALL)) for (const x of writes) if (!declaredW.includes(x)) problems.push(`${name}: writes ${x}, not listed`);
    } else if (declaredR) {
      for (const x of reads) if (!declaredR.includes(x)) problems.push(`${name}: reads ${x}, not listed`);
    } else if (!declaredW) problems.push(`${name}: not classified`);
    else if (!declaredW.includes(ALL)) problems.push(`${name}: listed in WRITE_TABLES but its SQL writes nothing (a plain read is cached, not treated as a write)`);
  }
  for (const name of [...Object.keys(READ_TABLES), ...Object.keys(WRITE_TABLES)]) if (!bodies.has(name)) problems.push(`${name}: listed but not a ForgeSqlRepo method`);
  assert.deepEqual(problems, []);
});

/** A tiny repository that counts calls. */
function fakeRepo() {
  const n = {};
  const rows = { proposals: new Map([['p1', { id: 'p1', version: 1, tags: ['a'] }]]), settings: new Map([['chn:x', '1'], ['clock', '2']]) };
  const count = (k) => { n[k] = (n[k] ?? 0) + 1; };
  let gate = null;
  return {
    n, rows,
    hold() { let open; gate = new Promise((r) => { open = r; }); return () => { gate = null; open(); }; },
    async getProposal(id) { count('getProposal'); if (gate) await gate; return structuredClone(rows.proposals.get(id) ?? null); },
    async updateProposal(id, v, patch) { count('updateProposal'); const p = { ...rows.proposals.get(id), ...patch, version: v + 1 }; rows.proposals.set(id, p); return structuredClone(p); },
    async listConstraints() { count('listConstraints'); return [{ dept: 'a' }]; },
    async upsertConstraints() { count('upsertConstraints'); },
    async getSetting(k) { count(`getSetting:${k}`); return rows.settings.get(k) ?? null; },
    async listSettingsPrefix(p) { count(`prefix:${p}`); return new Map([...rows.settings].filter(([k]) => k.startsWith(p))); },
    async setSetting(k, v) { count('setSetting'); rows.settings.set(k, v); },
    async listDelegations() { count('listDelegations'); if (fakeRepo.failNext) { fakeRepo.failNext = false; throw new Error('boom'); } return []; },
    async mystery() { count('mystery'); },
  };
}

await t('C2', 'a repeated read inside one call is answered once; outside a call every read goes through', async () => {
  const raw = fakeRepo();
  const repo = cachedRepo(raw);
  await withCallCache(async () => { await repo.getProposal('p1'); await repo.getProposal('p1'); await Promise.all([repo.listConstraints('p1'), repo.listConstraints('p1')]); });
  assert.equal(raw.n.getProposal, 1);
  assert.equal(raw.n.listConstraints, 1);
  await repo.getProposal('p1'); await repo.getProposal('p1');
  assert.equal(raw.n.getProposal, 3, 'no cache outside withCallCache');
  await withCallCache(() => repo.getProposal('p1'));
  assert.equal(raw.n.getProposal, 4, 'nothing is kept from one call to the next');
});

await t('C3', 'a write forgets its own tables only; settings are forgotten by key and covering prefix', async () => {
  const raw = fakeRepo();
  const repo = cachedRepo(raw);
  await withCallCache(async () => {
    await repo.getProposal('p1'); await repo.listConstraints('p1');
    const done = await repo.updateProposal('p1', 1, { state: 'X' });
    assert.equal((await repo.getProposal('p1')).version, done.version, 'the read after the write sees it');
    await repo.listConstraints('p1');
    assert.equal(raw.n.getProposal, 2);
    assert.equal(raw.n.listConstraints, 1, 'a proposals write keeps the constraints read');
    await repo.getSetting('chn:x'); await repo.getSetting('clock'); await repo.listSettingsPrefix('chn:');
    await repo.setSetting('chn:x', '9');
    assert.equal(await repo.getSetting('chn:x'), '9');
    await repo.getSetting('clock');
    assert.equal((await repo.listSettingsPrefix('chn:')).get('chn:x'), '9');
    assert.equal(raw.n['getSetting:chn:x'], 2);
    assert.equal(raw.n['getSetting:clock'], 1, 'writing chn:x keeps clock');
    assert.equal(raw.n['prefix:chn:'], 2, 'the prefix covering the key is read again');
    await repo.mystery();
    await repo.getSetting('clock');
    assert.equal(raw.n['getSetting:clock'], 2, 'an unlisted method forgets everything');
  });
});

await t('C4', 'a read in flight while a write runs is not kept; a failed read is not kept', async () => {
  const raw = fakeRepo();
  const repo = cachedRepo(raw);
  await withCallCache(async () => {
    const open = raw.hold();
    const early = repo.getProposal('p1');
    const write = repo.updateProposal('p1', 1, { state: 'Y' });
    open();
    await early; await write;
    assert.equal((await repo.getProposal('p1')).state, 'Y');
    assert.equal(raw.n.getProposal, 2);
    fakeRepo.failNext = true;
    await assert.rejects(() => repo.listDelegations(5), /boom/);
    assert.deepEqual(await repo.listDelegations(5), []);
    assert.equal(raw.n.listDelegations, 2);
  });
});

await t('C5', 'each caller gets its own copy', async () => {
  const raw = fakeRepo();
  const repo = cachedRepo(raw);
  await withCallCache(async () => {
    const a = await repo.getProposal('p1');
    a.tags.push('changed'); a.version = 99;
    const b = await repo.getProposal('p1');
    assert.deepEqual(b.tags, ['a']);
    assert.equal(b.version, 1);
  });
});

await t('C6', 'panel calls run inside the cache: one board load reads the stand-ins and the admin check once', async () => {
  const { buildPreview } = await import('../scripts/preview-server.mjs');
  const quiet = console.log; console.log = () => {};
  try {
    const pv = buildPreview({ seed: false, courseTeam: true, likeSite: true });
    await pv.ui('assignMeAll', {}, 'admin');
    const seen = [];
    const real = pv.repo._db.query;
    pv.repo._db.query = async (sql, params = []) => { seen.push(`${String(sql).replace(/\s+/g, ' ')}|${JSON.stringify(params)}`); return real(sql, params); };
    const board = await pv.ui('getBoard', {}, 'admin');
    assert.ok(!board?.error, board?.error?.message);
    const repeats = seen.filter((x, i) => seen.indexOf(x) !== i);
    assert.deepEqual(repeats, [], 'no statement repeats with the same parameters inside one board load');
  } finally { console.log = quiet; }
});

await t('C4b', 'a read that starts while a write is running is not kept once the write has finished', async () => {
  let open;
  const gate = new Promise((r) => { open = r; });
  const raw = {
    row: { id: 'p1', v: 1 },
    async getProposal() { return structuredClone(this.row); },
    async updateProposal(_id, patch) { await gate; this.row = { ...this.row, ...patch }; return structuredClone(this.row); },
  };
  const repo = cachedRepo(raw);
  await withCallCache(async () => {
    const write = repo.updateProposal('p1', { v: 2 }); // starts: forgets the reads of its tables
    const during = await repo.getProposal('p1');        // begun while the write runs: sees v 1 and is kept
    assert.equal(during.v, 1);
    open(); await write;                                 // the row is v 2 now, and the end of the write forgets what was kept
    assert.equal((await repo.getProposal('p1')).v, 2, 'a read after the write goes to the database again');
  });
});

await t('C7', 'a call that waited for another call forgets what it read before waiting', async () => {
  const { ConcordiaService, trustKey } = await import('../src/core/service.js');
  const { MemoryRepo } = await import('../src/adapters/memoryRepo.js');
  const { JsArbiter } = await import('../src/adapters/jsArbiter.js');
  // (a) a trust update queued behind another one on the same record: it reads the record again after waiting, so its
  // compare-and-set is right the first time. Without the forget it works from the old copy, fails, and tries again.
  class CountingRepo extends MemoryRepo { casCalls = 0; async casSetting(...a) { this.casCalls += 1; return super.casSetting(...a); } }
  const repo = new CountingRepo();
  const quiet = [console.log, console.info, console.warn];
  console.log = () => {}; console.info = () => {}; console.warn = () => {};
  try {
    const svc = new ConcordiaService({
      repo,
      directory: { deptsOf: async () => new Set(['marketing', 'legal']), isDecider: async () => true, isAdmin: async () => false },
      arbiter: new JsArbiter(),
      clock: () => Date.parse('2026-12-06T08:00:00Z'),
      context: { forIssue: async () => ({ source: 'jira-issue', nodes: [], edges: [], suggestedDepts: [], deadlineHint: null, issueId: '1' }) },
      jira: { comment: async () => {}, notify: async () => {}, onCommitted: async () => {}, onEscalated: async () => {} },
    });
    const me = { accountId: 'mia', via: 'test', channel: 'ui' };
    const p = await svc.createProposal(me, { issueKey: 'MC-1', title: 'Launch', requiredDepts: 'marketing,legal' });
    const prop = await repo.getProposal(p.proposalId);
    repo.casCalls = 0; // opening the proposal claims and gives back its places under the open limits (r5): not counted here
    const scope = { dept: 'marketing', kind: 'conditions' };
    const key = trustKey(scope);
    const bump = (t) => ({ ...t, score: t.score + 1 });
    const describe = () => ({ delta: 1, why: 'test' });
    const first = withCallCache(() => svc._mutateTrust(me, prop, scope, bump, describe));
    const second = withCallCache(async () => {
      await svc._repo.getSettingRaw(key); // this call has read the record (still empty) before it has to wait
      return svc._mutateTrust(me, prop, scope, bump, describe);
    });
    await Promise.all([first, second]);
    assert.equal(JSON.parse(JSON.stringify(await repo.getSetting(key))).score, 2, 'both updates are in the record');
    assert.equal(repo.casCalls, 2, 'one compare-and-set per update: the queued call did not work from its old copy and retry');
  } finally { [console.log, console.info, console.warn] = quiet; }
  // (b) the on-demand timeout check: a request that waits for the check another request is running must read the proposal
  // again afterwards. No test could make that read stale on the in-memory repository, so the two call sites are pinned.
  const src = serviceSource();
  assert.match(src, /await prev;\s*\n\s*forgetCallCache\(\);/, '_mutateTrust forgets the call cache after waiting for the queue');
  assert.match(src, /await this\._settling\.get\(p\.id\);\s*\n\s*forgetCallCache\(\);/, '_settleOverdue forgets the call cache after waiting for the check');
});

await t('C8', 'wrapping a repository twice is harmless, and two repositories in one call never answer each other', async () => {
  const raw = fakeRepo();
  const once = cachedRepo(raw);
  assert.equal(cachedRepo(once), once, 'a wrapped repository is returned as it is');
  await withCallCache(async () => {
    const twice = cachedRepo(cachedRepo(raw));
    const seen = await Promise.race([twice.getProposal('p1'), new Promise((r) => setTimeout(() => r('HANG'), 1000))]);
    assert.notEqual(seen, 'HANG', 'a stacked wrapper must not wait for itself');
  });
  const a = fakeRepo();
  const b = fakeRepo();
  b.rows.proposals.set('p1', { id: 'p1', version: 7, tags: [] });
  await withCallCache(async () => {
    assert.equal((await cachedRepo(a).getProposal('p1')).version, 1);
    assert.equal((await cachedRepo(b).getProposal('p1')).version, 7, 'the second repository is asked; the first one is not remembered for it');
    assert.equal((await cachedRepo(a).getProposal('p1')).version, 1);
    assert.equal(a.n.getProposal, 1, 'but each repository still answers its own repeats from memory');
  });
});

await t('C9', "a member's departments read inside a call are fresh after the member is added or removed", async () => {
  const { MemoryRepo } = await import('../src/adapters/memoryRepo.js');
  const { ForgeSqlRepo } = await import('../src/adapters/forgeSqlRepo.js');
  const { sqliteClient } = await import('./helpers/sqliteClient.js');
  for (const [kind, raw] of [['memory', new MemoryRepo()], ['sql', new ForgeSqlRepo(await sqliteClient())]]) {
    const repo = cachedRepo(raw);
    await withCallCache(async () => {
      assert.deepEqual(await repo.listMemberDepts('a1'), [], `${kind}: nobody yet`);
      assert.deepEqual(await repo.listMemberDepts('a1'), [], `${kind}: a repeat is answered from memory`);
      await repo.addMember({ accountId: 'a1', dept: 'peer_fa', addedBy: 'x', addedAt: 1 });
      assert.deepEqual(await repo.listMemberDepts('a1'), ['peer_fa'], `${kind}: the read after addMember sees the new row`);
      await repo.removeMember('a1', 'peer_fa');
      assert.deepEqual(await repo.listMemberDepts('a1'), [], `${kind}: and after removeMember`);
    });
  }
});

await t('C10', 'a write on a named request starts its reads before the issue gate; other calls read nothing ahead', async () => {
  const { ConcordiaService } = await import('../src/core/service.js');
  const { MemoryRepo } = await import('../src/adapters/memoryRepo.js');
  const { JsArbiter } = await import('../src/adapters/jsArbiter.js');
  const events = [];
  const quiet = [console.log, console.info, console.warn];
  console.log = () => {}; console.info = () => {}; console.warn = () => {};
  try {
    const svc = new ConcordiaService({
      repo: cachedRepo(new MemoryRepo()),
      directory: { deptsOf: async () => new Set(['marketing']), isDecider: async () => true, isAdmin: async () => false },
      arbiter: new JsArbiter(),
      clock: () => Date.parse('2026-12-06T08:00:00Z'),
      context: { forIssue: async () => ({ source: 'jira-issue', nodes: [], edges: [], suggestedDepts: [], deadlineHint: null, issueId: '1' }) },
      jira: { comment: async () => {}, notify: async () => {}, onCommitted: async () => {}, onEscalated: async () => {} },
    });
    const me = { accountId: 'mia', via: 'test', channel: 'ui' };
    // The service's view of its repository logs the four reads the moment they are asked for (the cache below it answers or
    // forwards them a moment later, so the underlying repository cannot show the order).
    const watched = new Set(['getProposal', 'listConstraints', 'getSetting', 'getLatestArbitration']);
    svc._repo = new Proxy(svc._repo, {
      get: (target, prop) => {
        const v = target[prop];
        if (typeof v !== 'function') return v;
        return watched.has(prop) ? (...a) => { events.push(`read:${String(prop)}`); return v.apply(target, a); } : v.bind(target);
      },
    });
    // the gate is replaced by one that records itself and refuses: what happened before it is what the read-ahead did
    let ran = false;
    svc._gateIssueOf = async () => { events.push('gate'); throw Object.assign(new Error('stopped at the gate'), { code: 'TEST_GATE' }); };
    const before = async (tool, raw, { cached = true } = {}) => {
      events.length = 0;
      const go = () => svc._run(tool, me, raw, async () => { ran = true; return 'ran'; });
      try { await (cached ? withCallCache(go) : go()); } catch (e) { if (e?.code !== 'TEST_GATE') throw e; }
      const at = events.indexOf('gate');
      assert.ok(at >= 0, `${tool}: the gate was reached`);
      return events.slice(0, at);
    };
    const ahead = await before('sign_off', { proposalId: 'p1' });
    for (const m of ['getProposal', 'listConstraints', 'getSetting', 'getLatestArbitration']) assert.ok(ahead.includes(`read:${m}`), `a write on a named request reads ${m} before the gate (saw: ${ahead.join(', ') || 'nothing'})`);
    const settingsAhead = (list) => list.filter((x) => x === 'read:getSetting').length;
    assert.equal(settingsAhead(ahead), 2, 'an approval also reads the sample mark ahead');
    assert.equal(settingsAhead(await before('submit_constraints', { proposalId: 'p1' })), 1, 'another write reads only the chain setting ahead');
    assert.deepEqual(await before('get_board', { proposalId: 'p1' }), [], 'a read tool reads nothing ahead');
    assert.deepEqual(await before('sign_off', {}), [], 'a call with no request reads nothing ahead');
    assert.deepEqual(await before('sign_off', { proposalId: '' }), [], 'an empty request id reads nothing ahead');
    assert.deepEqual(await before('sign_off', { proposalId: 'p1' }, { cached: false }), [], 'outside a call cache there is nothing to keep the reads in');
    assert.equal(ran, false, 'a refused write did not run');
    await assert.rejects(() => withCallCache(() => svc._run('sign_off', me, { proposalId: 'p1' }, async () => 'ran')), /stopped at the gate/, 'the caller of a refused write gets the refusal');
  } finally { [console.log, console.info, console.warn] = quiet; }
  // the order itself, as text: the read-ahead call stands before the gate call in _run
  const src = serviceSource();
  assert.match(src, /this\._readAhead\(raw, tool\);[\s\S]{0,600}await this\._gateIssueOf\(/, '_run starts the read-ahead before it awaits the gate');
});

await t('C11', 'the measure script calls a run reproducible only from the latency that gave the same counts every time', async () => {
  const { REPRODUCIBLE_FROM_MS, reproducibleNote } = await import('../scripts/measure-label.mjs');
  assert.equal(REPRODUCIBLE_FROM_MS, 300, 'every evidence file was made with --latency 300');
  for (const ms of [0, 1, 100, 299]) {
    assert.doesNotMatch(reproducibleNote(ms), /reproducible$/, `--latency ${ms} must not be called reproducible (808, 808 and 807 statements were counted at 1 ms)`);
    assert.match(reproducibleNote(ms), /do not quote these totals$/, `--latency ${ms} must say that its totals are not to be quoted`);
  }
  for (const ms of [300, 500]) assert.equal(reproducibleNote(ms), `--latency ${ms}: reproducible`);
  // the script takes its first output line from that rule (a 60-second measurement cannot be part of npm test)
  const src = readFileSync(new URL('../scripts/measure-sql-per-call.mjs', import.meta.url), 'utf8');
  assert.match(src, /^import \{ reproducibleNote \} from '\.\/measure-label\.mjs';$/m, 'the script imports the label rule');
  assert.match(src, /out\(`# source: \$\{gitHead\(\)\}; \$\{reproducibleNote\(LATENCY\)\}`\);/, 'the first output line takes its label from reproducibleNote(LATENCY)');
  assert.doesNotMatch(src, /\$\{LATENCY \? `--latency/, 'the label is not decided by a bare LATENCY test again');
});

out(failed.length ? `FAIL callCache.test.js (${failed.join(', ')})` : `PASS callCache.test.js (${passed} checks)`);
if (failed.length) process.exit(1);
