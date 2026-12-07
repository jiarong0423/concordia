/**
 * A stand-in must be a real Jira user (2026-11-08). The format check alone let a well-formed but mistyped account id
 * hold a department that nobody could act for. Jira is asked first; when it cannot be asked the format check stands.
 */
import assert from 'node:assert/strict';
import { createApp } from '../src/app.js';
import { MemoryRepo } from '../src/adapters/memoryRepo.js';
import { createAccessDirectory } from '../src/adapters/accessDirectory.js';
import { JsArbiter } from '../src/adapters/jsArbiter.js';

const KNOWN = { 'acct-alice-000000': 'Alice', 'acct-ben-000000': 'Ben' };

function setup({ lookupNames }) {
  const now = Date.parse('2026-11-08T12:00:00Z');
  const repo = new MemoryRepo();
  const directory = createAccessDirectory({
    repo,
    lookupGroups: async () => [],
    lookupMembers: async () => [],
    siteAdmin: async (id) => id === 'judge',
    lookupNames,
    ttlMs: 0,
    clock: () => now,
    onError: () => {},
  });
  const app = createApp({ repo, directory, arbiter: new JsArbiter(), clock: () => now });
  const ui = (call, payload, who) => app.handleUiResolver({ call, payload: payload ?? {}, context: { accountId: who } });
  return { ui, directory };
}

// 1. the directory answers true / false / null
{
  const ok = setup({ lookupNames: async (ids) => Object.fromEntries(ids.filter((id) => KNOWN[id]).map((id) => [id, KNOWN[id]])) });
  assert.equal(await ok.directory.accountExists('acct-ben-000000'), true);
  assert.equal(await ok.directory.accountExists('acct-nobody-0000'), false);
  assert.equal(await ok.directory.accountExists(''), false);
  const down = setup({ lookupNames: async () => { throw new Error('HTTP 503'); } });
  assert.equal(await down.directory.accountExists('acct-ben-000000'), null);
  console.log('  ok 1 accountExists answers true, false, or null when Jira cannot be asked');
}

// 2. a mistyped id is refused; a real one is accepted
{
  const { ui } = setup({ lookupNames: async (ids) => Object.fromEntries(ids.filter((id) => KNOWN[id]).map((id) => [id, KNOWN[id]])) });
  await ui('addMember', { accountId: 'acct-alice-000000', dept: 'engineering' }, 'judge');
  const typo = await ui('setDelegate', { toAccountId: 'acct-bne-000000', hours: 24 }, 'acct-alice-000000');
  assert.equal(typo.error?.code, 'E_SCHEMA', `a mistyped id is refused: ${JSON.stringify(typo)}`);
  assert.match(typo.error.message, /no Jira user/);
  const real = await ui('setDelegate', { toAccountId: 'acct-ben-000000', hours: 24 }, 'acct-alice-000000');
  assert.ok(!real.error, `a real user is accepted: ${JSON.stringify(real)}`);
  assert.equal(real.toAccountId, 'acct-ben-000000');
  console.log('  ok 2 a mistyped stand-in is refused, a real one is set');
}

// 3. when Jira cannot be asked, a well-formed id is still accepted (the format check stands)
{
  const { ui } = setup({ lookupNames: async () => { throw new Error('HTTP 503'); } });
  await ui('addMember', { accountId: 'acct-alice-000000', dept: 'engineering' }, 'judge');
  const origError = console.error;
  const logged = [];
  console.error = (m) => logged.push(String(m));
  try {
    const res = await ui('setDelegate', { toAccountId: 'acct-ben-000000', hours: 24 }, 'acct-alice-000000');
    assert.ok(!res.error, `outage does not block: ${JSON.stringify(res)}`);
  } finally {
    console.error = origError;
  }
  assert.ok(logged.some((m) => m.startsWith('ERROR stand-in lookup failed')), 'the unchecked set is logged with ERROR');
  console.log('  ok 3 a Jira outage does not block a well-formed stand-in, and it is logged');
}

console.log('PASS delegate.exists.test.js');
