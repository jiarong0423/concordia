/**
 * Unit & Integration Tests: Delegate Account Validation & Sanitation
 *
 * Verifies:
 *   1. Strict validation of delegate targets (`to` / `toAccountId`) in schema (parseSetDelegate / parseDelegate).
 *   2. Support for standard Atlassian accountId formats (12~128 hex/hyphen/colon/ARI) and test identifiers (alice, tester0001, bob).
 *   3. Rejection of blank, whitespace-only, malformed, non-string, or boundary-violating account IDs.
 *   4. Rejection of injection payloads (XSS, SQLi, path traversal, symbols, whitespace).
 *   5. Rejection of system reserved words and placeholders (system, unknown, null, undefined, placeholder, anonymous, admin, etc.).
 *   6. Proper E_SCHEMA error reporting and fail-closed security across MemoryRepo and ForgeSqlRepo.
 */

import assert from 'node:assert/strict';
import { parseSetDelegate, parseDelegate, validateAccountId, RESERVED_ACCOUNT_IDS } from '../src/core/schema.js';
import { ConcordiaError, Codes } from '../src/core/errors.js';
import { createApp } from '../src/app.js';
import { MemoryRepo } from '../src/adapters/memoryRepo.js';
import { ForgeSqlRepo } from '../src/adapters/forgeSqlRepo.js';
import { sqliteClient } from './helpers/sqliteClient.js';
import { createAccessDirectory } from '../src/adapters/accessDirectory.js';
import { JsArbiter } from '../src/adapters/jsArbiter.js';

let checkCount = 0;
const ok = (msg) => console.log(`  ok ${++checkCount} - ${msg}`);

console.log('--- Step 1: Schema Level Delegate Account Validation ---');

// 1. Alias parity: parseSetDelegate and parseDelegate must behave identically
assert.equal(parseSetDelegate, parseDelegate, 'parseSetDelegate and parseDelegate must be identical functions');
ok('parseSetDelegate and parseDelegate alias parity confirmed');

// 2. Valid account IDs (standard Atlassian IDs and development/test identifiers)
const VALID_ACCOUNTS = [
  'alice',
  'bob',
  'tester0001',
  'acct-ben-000000',
  '5b10ac8d82e05b22cc7d4ef5',
  '712020:00000000-0000-4000-8000-000000000001',
  'qm:00000000-0000-4000-8000-000000000000:712020:00000000-0000-4000-8000-000000000002',
  'sec-officer_01',
  'user_dev-99',
];

for (const acc of VALID_ACCOUNTS) {
  // toAccountId variant
  const r1 = parseSetDelegate({ toAccountId: acc, hours: 24 });
  assert.equal(r1.toAccountId, acc);
  assert.equal(r1.hours, 24);

  // to alias variant
  const r2 = parseSetDelegate({ to: acc });
  assert.equal(r2.toAccountId, acc);
  assert.equal(r2.hours, 72, 'default hours should be 72');

  // with fromAccountId
  const r3 = parseSetDelegate({ to: acc, from: 'acct-admin-01' });
  assert.equal(r3.fromAccountId, 'acct-admin-01');
}
ok(`All ${VALID_ACCOUNTS.length} valid accountId formats accepted under toAccountId and to keys`);

// 3. Blank, whitespace, missing, and non-string values
const BLANK_INPUTS = [
  {},
  { toAccountId: '' },
  { toAccountId: '   ' },
  { toAccountId: '\t\r\n  ' },
  { to: '' },
  { to: '   ' },
  { toAccountId: null },
  { toAccountId: undefined },
  { toAccountId: 12345 },
  { toAccountId: true },
  { toAccountId: false },
  { toAccountId: {} },
  { toAccountId: ['alice'] },
];

for (const input of BLANK_INPUTS) {
  assert.throws(
    () => parseSetDelegate(input),
    (err) => err instanceof ConcordiaError && err.code === Codes.SCHEMA,
    `Expected E_SCHEMA for blank/invalid input: ${JSON.stringify(input)}`
  );
}
ok('Blank, missing, whitespace-only, and non-string accountIds rejected with E_SCHEMA');

// 4. Malformed, out-of-bounds length, or special symbol injection attacks
const INJECTION_AND_MALFORMED = [
  'a',                                     // too short (< 3)
  'ab',                                    // too short (< 3)
  'a'.repeat(129),                         // too long (> 128)
  '---',                                   // symbols only, no alphanumeric
  ':::___',                                // symbols only
  'alice<script>alert(1)</script>',         // XSS tag
  '<img src=x onerror=1>',                 // HTML injection
  "alice'; DROP TABLE delegations;--",     // SQL injection
  '../../etc/passwd',                      // Path traversal
  'alice bob',                             // Embedded space
  'alice\tben',                            // Embedded tab
  'alice\nben',                            // Embedded newline
  'alice@example.com',                     // Email format (not Atlassian accountId)
  'user!#$',                               // Disallowed symbols
  'user%20id',                             // URL encoding
  'user$name',                             // Dollar / shell injection
  'user;id',                               // Semicolon
  'user*name',                             // Wildcard
];

for (const mal of INJECTION_AND_MALFORMED) {
  assert.throws(
    () => parseSetDelegate({ toAccountId: mal }),
    (err) => err instanceof ConcordiaError && err.code === Codes.SCHEMA,
    `Expected E_SCHEMA for malformed/injection accountId: ${mal}`
  );
}
ok(`All ${INJECTION_AND_MALFORMED.length} injection / malformed accountIds rejected with E_SCHEMA`);

// 5. System reserved words and placeholders (case-insensitive)
const RESERVED_INPUTS = [
  'system',
  'SYSTEM',
  'System',
  'anonymous',
  'ANONYMOUS',
  'unknown',
  'UNKNOWN',
  'placeholder',
  'Placeholder',
  'none',
  'NONE',
  'null',
  'NULL',
  'undefined',
  'UNDEFINED',
  'admin',
  'ADMIN',
  'administrator',
  'root',
  'concordia',
  'bot',
  'service',
  'nobody',
  'dummy',
  '[object object]',
  '[object Object]',
  'nan',
];

for (const res of RESERVED_INPUTS) {
  assert.throws(
    () => parseSetDelegate({ toAccountId: res }),
    (err) => err instanceof ConcordiaError && err.code === Codes.SCHEMA && err.message.includes('reserved'),
    `Expected E_SCHEMA reserved word rejection for: ${res}`
  );
}
ok(`All ${RESERVED_INPUTS.length} system reserved words and placeholders strictly rejected with E_SCHEMA`);

console.log('--- Step 2: Service & UI Integration Level Verification ---');

async function testServiceIntegration(repoName, makeRepo) {
  let now = Date.parse('2026-11-08T12:00:00Z');
  const clock = () => now;
  const repo = makeRepo();
  const directory = createAccessDirectory({
    repo,
    lookupGroups: async () => [],
    lookupMembers: async () => [],
    siteAdmin: async (id) => id === 'judge' || id === 'admin-site',
    ttlMs: 0,
    clock,
  });
  const app = createApp({ repo, directory, arbiter: new JsArbiter(), clock });
  const act = (key, inputs, who) => app.handleAction({ action: key, inputs, context: { accountId: who } });
  const ui = (call, payload, who) => app.handleUiResolver({ call, payload: payload ?? {}, context: { accountId: who } });

  const alice = 'acct-alice-000000';
  const delegateUser = 'tester0001';
  const judge = 'judge';

  // Seed alice with engineering
  await ui('addMember', { accountId: alice, dept: 'engineering' }, judge);
  assert.deepEqual((await act('who-am-i-action', {}, alice)).departments, ['engineering']);

  // Attack 1: Empty or whitespace accountId in UI setDelegate
  const blankRes1 = await ui('setDelegate', { toAccountId: '' }, alice);
  assert.equal(blankRes1.error?.code, 'E_SCHEMA', 'Empty toAccountId must be rejected with E_SCHEMA');

  const blankRes2 = await ui('setDelegate', { to: '   ' }, alice);
  assert.equal(blankRes2.error?.code, 'E_SCHEMA', 'Whitespace to must be rejected with E_SCHEMA');

  // Attack 2: XSS / Malformed accountId
  const xssRes = await ui('setDelegate', { toAccountId: 'user<script>alert(1)</script>' }, alice);
  assert.equal(xssRes.error?.code, 'E_SCHEMA', 'XSS toAccountId must be rejected with E_SCHEMA');

  // Attack 3: Reserved word accountId
  const sysRes = await ui('setDelegate', { toAccountId: 'system' }, alice);
  assert.equal(sysRes.error?.code, 'E_SCHEMA', 'System reserved word must be rejected with E_SCHEMA');

  const unkRes = await ui('setDelegate', { to: 'unknown' }, alice);
  assert.equal(unkRes.error?.code, 'E_SCHEMA', 'Unknown placeholder must be rejected with E_SCHEMA');

  // Attack 4: Self-delegation rejected
  const selfRes = await ui('setDelegate', { toAccountId: alice }, alice);
  assert.equal(selfRes.error?.code, 'E_SCHEMA', 'Self-delegation must be rejected with E_SCHEMA');

  // Legitimate Delegation 1: using test identifier `tester0001` via `to`
  const legit1 = await ui('setDelegate', { to: delegateUser, hours: 24 }, alice);
  assert.ok(!legit1.error, `Valid delegation to tester0001 should succeed: ${JSON.stringify(legit1)}`);
  assert.equal(legit1.toAccountId, delegateUser);
  assert.equal(legit1.fromAccountId, alice);

  // Verify delegateUser acquired alice's role
  assert.deepEqual((await act('who-am-i-action', {}, delegateUser)).departments, ['engineering']);

  // Clear delegation
  const clearRes = await ui('clearDelegate', {}, alice);
  assert.ok(!clearRes.error, 'Clearing delegation should succeed');
  assert.deepEqual((await act('who-am-i-action', {}, delegateUser)).departments, []);

  // Legitimate Delegation 2: using standard Atlassian 24-hex accountId via `toAccountId`
  const atlId = '5b10ac8d82e05b22cc7d4ef5';
  const legit2 = await ui('setDelegate', { toAccountId: atlId, hours: 12 }, alice);
  assert.ok(!legit2.error, `Valid delegation to Atlassian accountId should succeed: ${JSON.stringify(legit2)}`);
  assert.equal(legit2.toAccountId, atlId);
  assert.deepEqual((await act('who-am-i-action', {}, atlId)).departments, ['engineering']);

  ok(`[${repoName}] Full service integration: malicious payloads blocked, legitimate Atlassian/test IDs authorized`);
}

await testServiceIntegration('MemoryRepo', () => new MemoryRepo());
await testServiceIntegration('ForgeSqlRepo', () => new ForgeSqlRepo(sqliteClient()));

console.log('PASS delegate.validation.test.js');
