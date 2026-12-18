/**
 * Regressions for the architecture review of 2026-12-15 (proofs in output/arch_review_20261215), on BOTH stores.
 *  1: an approval reads the person's Jira groups again, not from the directory's own 30 s cache.
 *  2: a warm function process that serves two Jira sites keeps their memory apart.
 *  3: an issue that moves to another project keeps its requests, so the "no open decision" validator stays shut.
 *  5: the hourly check has more than the default time.
 *  6: the stored "via" of an agent call fits its column.
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createSiteApps, forgeSiteOf } from '../src/siteApps.js';
import { milestoneKey, seatKey } from '../src/core/service.js';
import { ORDER, build, groupsNow, quietly } from './helpers/courseWorld.js';

let n = 0;
const ok = (name) => console.log(`  ok ${++n} ${name}`);
for (const kind of ['memory', 'sql']) {
  {
    const w = build(kind);
    const id = await w.open();
    for (const d of ['peer_fa', 'pm_review', 'pm_final']) await w.must(w.sign(id, d), d);
    await w.must(w.ui('getBoard', {}, 'dir_lead'), 'the director opens the panel');
    w.groups.dir_lead = [];
    assert.equal((await w.sign(id, 'director')).error?.code, 'E_NOT_DEPT_MEMBER', `${kind}: someone just taken out of the Jira group cannot approve`);
    w.groups.dir_lead = ['concordia-director'];
    await w.must(w.sign(id, 'director'), 'back in the group');
    ok(`1 ${kind}: an approval asks Jira for the person's groups again`);
  }
  {
    const w = build(kind);
    const id = await w.open();
    for (const d of ['peer_fa', 'pm_review', 'pm_final']) await w.must(w.sign(id, d), d);
    await w.repo.setDelegation({ fromAccount: 'dir_lead', toAccount: 'cover', untilAt: w.clock.now + 86_400_000, setBy: 'dir_lead', createdAt: w.clock.now });
    await w.must(w.ui('getBoard', {}, 'cover'), 'the stand-in opens the panel');
    w.groups.dir_lead = [];
    assert.equal((await w.sign(id, 'director', undefined, 'cover')).error?.code, 'E_NOT_DEPT_MEMBER', `${kind}: a stand-in signs only while the person they stand in for still has the role`);
    ok(`1 ${kind}: the same for a stand-in of someone who left the group`);
  }
  {
    const w = build(kind);
    const moved = w.issue('MED-4');
    const other = await w.open(w.issue('VID-10', '10999')); // VID-10 starts with VID-1: it must stay where it is
    const id = await w.open();
    await w.must(w.ui('getBoard', {}, 'pm_lead'), 'the panel on VID-1');
    await w.repo.setSetting(milestoneKey({ id, issueKey: 'VID-1' }), { marker: 1 }, 'system', 1);
    await w.repo.setSetting(seatKey({ id, issueKey: 'VID-1' }, 'pm_review'), { marker: 2 }, 'system', 1);
    await w.must(w.sign(id, 'peer_fa'), 'peer_fa');
    const [gate] = await quietly(() => w.app.gates.open({ issue: moved }));
    assert.equal(gate.result, false, `${kind}: a running sign-off still blocks the issue after it moved`);
    assert.match(gate.errorMessage, /Weekly Market Video #9/);
    assert.equal((await w.repo.getProposal(id)).issueKey, 'MED-4');
    assert.equal((await w.repo.getProposal(other)).issueKey, 'VID-10', `${kind}: another issue whose key starts the same is left alone`);
    assert.deepEqual(await w.repo.getSetting(milestoneKey({ id, issueKey: 'MED-4' })), { marker: 1 });
    assert.deepEqual(await w.repo.getSetting(seatKey({ id, issueKey: 'MED-4' }, 'pm_review')), { marker: 2 });
    assert.equal(await w.repo.getSetting(milestoneKey({ id, issueKey: 'VID-1' })), null);
    const board = await w.must(w.ui('getBoard', {}, 'pm_lead', moved), 'the panel after the move');
    assert.deepEqual(board.proposals.map((p) => p.proposalId ?? p.id), [id]);
    for (const d of ORDER.slice(1)) await w.must(w.sign(id, d, moved), d);
    assert.equal((await w.app.gates.committed({ issue: moved })).result, true, `${kind}: the approvals from before and after the move open the gate`);
    assert.equal((await w.app.gates.open({ issue: w.issue('VID-10', '10999') })).result, false);
    // and on to a third key, seen first by the panel
    const third = w.issue('OPS-7');
    const [again] = await quietly(() => w.ui('getBoard', {}, 'pm_lead', third));
    assert.equal(again.proposals.length, 1);
    assert.equal((await w.app.gates.committed({ issue: third })).result, true, `${kind}: a finished decision follows the issue too`);
    ok(`3 ${kind}: requests, video version, dates and gate follow a moved issue`);
  }
  {
    const w = build(kind);
    const id = await w.open();
    await w.must(w.ui('getBoard', {}, 'pm_lead'), 'the panel on VID-1');
    const real = w.repo.moveIssue;
    w.repo.moveIssue = async () => { throw new Error('store down'); };
    const [shut] = await quietly(() => w.app.gates.open({ issue: w.issue('MED-4') }));
    assert.equal(shut.result, false, `${kind}: the gate closes when the move cannot be followed`);
    w.repo.moveIssue = real;
    const [after] = await quietly(() => w.app.gates.open({ issue: w.issue('MED-4') }));
    assert.match(after.errorMessage, /Weekly Market Video #9/, `${kind}: the next call finishes the move`);
    assert.equal((await w.repo.getProposal(id)).issueKey, 'MED-4');
    ok(`3 ${kind}: a failed move closes the gate and is finished by the next call`);
  }
  {
    // a request only agents have touched: the validator itself writes the note
    const w = build(kind);
    const p = await w.must(w.act('create-proposal-action', { issueKey: 'VID-1', title: 'Opened by an agent', requiredDepts: ORDER.join(',') }, 'pm_lead'), 'open by MCP');
    assert.equal((await w.app.gates.open({ issue: w.issue('VID-1') })).result, false);
    const [g] = await quietly(() => w.app.gates.open({ issue: w.issue('MED-4') }));
    assert.equal(g.result, false, `${kind}: ${p.proposalId}`);
    ok(`3 ${kind}: the validator notes the issue id as well`);
  }
  {
    const w = build(kind);
    const id = await w.open();
    const seen = [];
    const real = w.repo.appendAudit.bind(w.repo);
    w.repo.appendAudit = async (e) => { seen.push(String(e.via ?? '')); return real(e); };
    await w.must(w.act('ask-department-action', { proposalId: id, fromDept: 'pm_review', toDept: 'director', question: 'Is Friday fine?' }, 'pm_lead', { agentId: 'a'.repeat(90) }), 'an agent asks');
    assert.ok(seen.some((v) => v.startsWith('rovo:')) && seen.every((v) => v.length <= 64), `${kind}: via is at most 64 characters: ${seen.map((v) => v.length)}`);
    ok(`6 ${kind}: a long agent id fits the via column`);
  }
}

// 2: two sites, one process. Every store is per site, as on Forge; only the process is shared.
{
  const ARI = { A: 'ari:cloud:ecosystem::installation/aaaa', B: 'ari:cloud:ecosystem::installation/bbbb' };
  const worlds = {
    A: { siteAdmins: ['mallory'], groups: { ...groupsNow(), carl: ['concordia-director'] }, hidden: [] },
    B: { siteAdmins: [], groups: groupsNow(), hidden: ['bob'] },
  };
  let site = null;
  let built = 0;
  const entryFor = createSiteApps({ build: () => { built += 1; return build('sql', worlds[site]); }, siteOf: async (ctx) => ctx?.installContext ?? null });
  const call = async (on, name, payload, who) => { site = on; return (await entryFor({ installContext: ARI[on] })).app.ui(name, payload, who); };
  await call('A', 'whoAmI', {}, 'mallory');
  assert.equal((await call('B', 'addMember', { accountId: 'mallory', dept: 'director' }, 'mallory')).error?.code, 'E_FORBIDDEN', 'an administrator of site A is nobody on site B');
  await call('A', 'getBoard', {}, 'bob');
  assert.equal((await call('B', 'getBoard', {}, 'bob')).error?.code, 'E_NO_ISSUE_ACCESS', 'the same issue key on site B is asked again');
  assert.deepEqual((await call('A', 'whoAmI', {}, 'carl')).departments, ['director']);
  assert.deepEqual((await call('B', 'whoAmI', {}, 'carl')).departments, []);
  assert.equal(built, 2, 'each site keeps its own warm app');
  ok('2: administrators, issue permissions and roles never cross from one site to another');
}
{
  let made = 0;
  const entryFor = createSiteApps({ build: () => ({ no: ++made }), siteOf: async (c) => c, max: 2 });
  const [pair, lines] = await quietly(async () => [(await entryFor(null)).app, (await entryFor(null)).app]);
  assert.notEqual(pair[0], pair[1], 'a call without a site shares nothing');
  assert.match(lines[0], /ERROR the site of this call could not be told/);
  const a = (await entryFor('a')).app;
  await entryFor('b');
  assert.equal((await entryFor('a')).app, a);
  await entryFor('c'); // b was used longest ago
  assert.equal((await entryFor('a')).app, a);
  const before = made;
  await entryFor('b');
  assert.equal(made, before + 1, 'at most two sites are kept');
  const api = (fn) => async () => ({ getAppContext: fn });
  assert.equal(await forgeSiteOf({ installContext: 'ctx' }, api(() => ({ installationAri: { toString: () => 'ari:x' } }))), 'ari:x', 'the runtime is asked first');
  assert.equal(await forgeSiteOf({ installContext: 'ctx' }, api(() => { throw new Error('no runtime'); })), 'ctx');
  assert.equal(await forgeSiteOf(undefined, api(() => { throw new Error('no runtime'); })), null);
  ok('2: the site comes from the runtime, then the call; without one nothing is kept');
}
{
  const index = readFileSync(new URL('../src/index.js', import.meta.url), 'utf8');
  const top = index.split('\n').filter((l) => /^(const|let|var) /.test(l));
  assert.deepEqual(top.map((l) => l.match(/^\w+ (\w+)/)[1]).sort(), ['entryFor', 'onSite', 'profile'], 'index.js keeps nothing else at module level');
  ok('2: the entry file holds no repository, directory or app at module level');
  const manifest = readFileSync(new URL('../manifest.yml', import.meta.url), 'utf8');
  assert.match(manifest, /- key: handleSweeper\n\s+handler: "index\.handleSweeper"\n\s+timeoutSeconds: 300\n/);
  ok('5: the hourly check may run for five minutes');
}
console.log(`PASS arch.review1215.test.js (${n} checks)`);
