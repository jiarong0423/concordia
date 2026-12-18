/**
 * Random attacks on every panel call and every MCP / agent action (scripts/fuzz-attack.mjs): a few fixed seeds here, among
 * them those that once found something, and the three faults written out. `npm run fuzz:attack` draws new seeds every time.
 */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { buildPreview } from '../scripts/preview-server.mjs';

const script = fileURLToPath(new URL('../scripts/fuzz-attack.mjs', import.meta.url));
for (const args of [['60', '1', 'memory'], ['1', '68', 'memory'], ['1', '122', 'memory'], ['1', '149', 'memory'], ['1', '172', 'memory'], ['1', '394', 'memory'], ['1', '637803485', 'memory'], ['1', '637803935', 'memory'], ['1', '637805915', 'memory'], ['1', '1315262529', 'memory'], ['1', '221', 'memory'], ['20', '61', 'sql']]) {
  const out = execFileSync(process.execPath, ['--no-warnings', script, ...args], { encoding: 'utf8' });
  assert.match(out, /all rules held/, out);
  console.log(`  ok ${out.split('\n')[0]}`);
}

// A field that is an object used to end in "internal error": nothing was stored, but the caller was not told what was wrong.
const pv = buildPreview({ courseTeam: true }); const { proposalId, version } = await pv.ready;
const odd = JSON.parse('{"toString":"x"}');
for (const [call, payload, who] of [
  ['setRoleDuty', { role: 'pm_review', from: odd, to: '2099-01-01' }, 'pm_lead'], ['setRoleDuty', { role: 'pm_review', from: '2099-01-01', to: odd }, 'pm_lead'],
  ['setRoleProgress', { proposalId, role: 'pm_review', progress: odd }, 'pm_lead'], ['previewRescheduleEarlier', { proposalId, earlierHours: odd }, 'pm_lead'],
  ['setDeliverableVersion', { proposalId, label: '課程1-1', expectedVersion: odd }, 'pm_lead'], ['setDeliverableVersion', { proposalId, label: '課程1-1', url: odd, expectedVersion: version }, 'pm_lead'],
]) {
  const x = await pv.ui(call, payload, who);
  assert.equal(x.error?.code, 'E_SCHEMA', `${call} ${JSON.stringify(payload)}: ${JSON.stringify(x).slice(0, 200)}`);
}
// A name every JavaScript object carries is not an urgency.
for (const urgency of ['__proto__', 'valueOf', 'toString']) {
  const x = await pv.ui('submitReleaseWindow', { proposalId, expectedVersion: version, dept: 'pm_review', urgency }, 'pm_lead');
  assert.equal(x.error?.code, 'E_SCHEMA', `${urgency}: ${JSON.stringify(x).slice(0, 200)}`);
}
// Leave is noted by the person who holds the role, not by a stand-in: somebody who was also the PM's deputy could turn one hour
// as a stand-in into weeks of signing for the PM, because the deputy signs while the PM's leave lasts.
for (const likeSite of [false, true]) {
  let now = Date.parse('2026-12-16T08:00:00Z');
  const t = buildPreview({ seed: false, courseTeam: true, likeSite, clock: () => now });
  for (const k of Object.keys(t.users)) delete t.users[k];
  for (const id of ['boss_acct', 'pat_acct', 'vic_acct']) t.users[id] = { groups: [], siteAdmin: id === 'boss_acct', label: id };
  const code = async (call, payload, who) => (await t.ui(call, payload, who, 'DEMO-1')).error?.code ?? 'ok';
  const roles = async (who) => (await t.ui('getBoard', {}, who, 'DEMO-1')).me.departments;
  for (const dept of ['pm_review', 'pm_final']) assert.equal(await code('addMember', { accountId: 'pat_acct', dept }, 'boss_acct'), 'ok');
  assert.equal(await code('setPmDeputy', { accountId: 'vic_acct' }, 'boss_acct'), 'ok');
  assert.equal(await code('setDelegate', { toAccountId: 'vic_acct', fromAccountId: 'pat_acct', hours: 1 }, 'boss_acct'), 'ok');
  assert.deepEqual([...await roles('vic_acct')].sort(), ['pm_final', 'pm_review'], 'the stand-in holds the PM steps for the hour');
  for (const role of ['pm_review', 'pm_final', 'director']) {
    assert.equal(await code('setRoleDuty', { role, from: '2026-12-16', to: '2027-01-30' }, 'vic_acct'), 'E_FORBIDDEN', `a stand-in cannot note leave for ${role}`);
    assert.equal(await code('setRoleDuty', { role, clear: true }, 'vic_acct'), 'E_FORBIDDEN', `a stand-in cannot remove leave for ${role}`);
  }
  now += 2 * 3600_000;
  assert.deepEqual(await roles('vic_acct'), [], 'when the hour is over nothing is left');
  assert.equal(await code('setRoleDuty', { role: 'pm_review', from: '2026-12-16', to: '2026-12-17' }, 'pat_acct'), 'ok', 'the PM still notes their own leave');
  assert.deepEqual([...await roles('vic_acct')].sort(), ['pm_final', 'pm_review'], 'and then the deputy covers');
  assert.equal(await code('setRoleDuty', { role: 'pm_review', clear: true }, 'boss_acct'), 'ok', 'an administrator may remove it');
  console.log(`  ok [${likeSite ? 'sql' : 'memory'}] a stand-in cannot note or remove leave, so cover cannot prolong itself`);
}
console.log('PASS fuzz.attack.test.js');
