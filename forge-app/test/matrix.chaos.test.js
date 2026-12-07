/**
 * Concordia Six-Dimensional Destructive Chaos Matrix (Master Suite)
 * Each suite seeds its own PRNG with a fixed value, so runs are reproducible. Everything runs locally: the
 * "[ForgeSqlRepo]" checks use the same repository code on node:sqlite (test/helpers/sqliteClient.js), not Forge SQL.
 *
 * This test suite orchestrates and verifies the full 6-dimensional chaos attack
 * matrix across three evolutionary assault rounds against Concordia:
 *
 *   DIMENSION 1: High-Concurrency & Race Conditions (50-Way Burst OCC Contention)
 *   DIMENSION 2: Adversarial Injection & Semantic Evasion (Polyglot Jailbreaks, Smuggling, Oversize)
 *   DIMENSION 3: Cryptographic Integrity & Anti-Tamper Resilience (Audit Hash Chains & Jira Anchors)
 *   DIMENSION 4: Topological Deadlock & Arbiter Stress (7-Dept Loops, Razor Deadlines, Replan Storm)
 *   DIMENSION 5: Identity Boundary & Privilege Security (Cyclic Delegation, Masquerading, Channel Spoofing)
 *   DIMENSION 6: Scale Limits & Resource Exhaustion (Clock Skew ±300s, 105 Proposal Board, KVS Anti-Penetration)
 *
 * Master Runner:
 *   - Executes each isolated test suite in its dedicated deterministic process
 *   - Collects per-dimension execution times, check counts, and attack vectors
 *   - Prints a summary computed from the suites' own results (exit code, "ok N -" lines, time); nothing in the
 *     summary is written by hand
 */

import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import assert from 'node:assert/strict';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, '..');


const SUITES = [
  {
    id: 'D1_D6',
    name: 'Dimension 1 & 6: Concurrency OCC & Scale Exhaustion',
    script: 'test/chaos.d1_d6.test.js',
    dimensions: [1, 6],
    keyInvariants: [
      '50-way concurrent OCC write: strictly 1 winner, 49 E_VERSION_CONFLICT',
      'Clock skew ±300s monotonic version ordering & anti-split-brain',
      '105-proposal board stacking bounded at <= 18 SQL queries',
      'KVS cache 0-query anti-penetration & bounded memory growth',
    ],
  },
  {
    id: 'D2_INJECTION',
    name: 'Dimension 2: Adversarial Injection & Semantic Evasion',
    script: 'test/chaos.d2_injection.test.js',
    dimensions: [2],
    keyInvariants: [
      'Polyglot jailbreak defense across EN, ZH-TW, ZH-CN, JA, ES',
      'Smuggling defense (Base64, Hex, Unicode escape, Homoglyphs, Markdown image exfil)',
      '10,000..100,000 char boundary stress: 100% Fail-Closed, 0% payload leak',
    ],
  },
  {
    id: 'D3_D5',
    name: 'Dimension 3 & 5: Cryptography & Identity Boundaries',
    script: 'test/chaos.d3_d5.test.js',
    dimensions: [3, 5],
    keyInvariants: [
      'Cyclic & transitive delegation loops (A-B-A, A-B-C-A) blocked in O(1)',
      'Privilege escalation & channel spoofing (API -> UI) 100% denied',
      'Jira immutable dual-anchor divergence & full history rewrite 100% detected',
      'Revoked credentials & directory suspensions fail-closed immediately',
    ],
  },
  {
    id: 'D4_DEADLOCK',
    name: 'Dimension 4: Topological Deadlock & Arbiter Limits',
    script: 'test/chaos.d4_deadlock.test.js',
    dimensions: [4],
    keyInvariants: [
      '7-department mutual exclusivity loops resolved in <10ms with Pareto relaxation',
      '1-second razor-thin deadline & expired -1ms boundaries gracefully rejected',
      '10-proposal cascading yield-replan storm deterministically converges',
      'Zero infinite loops, zero NaNs, zero CPU-spin deadlocks',
    ],
  },
];

console.log('================================================================================');
console.log('CONCORDIA SIX-DIMENSIONAL DESTRUCTIVE CHAOS MATRIX (MASTER SUITE)');
console.log('Seeds: fixed inside each suite (reproducible)');
console.log(`Node Environment: ${process.version} | Architecture: ${process.platform}-${process.arch}`);
console.log('Runs locally: in-memory repository and node:sqlite; no Forge SQL, no network');
console.log('================================================================================\n');

const suiteResults = [];
let totalChecksPassed = 0;
let grandTotalDurationMs = 0;

for (const suite of SUITES) {
  console.log(`\n>>> [ORCHESTRATOR] Launching Test Suite: ${suite.name}`);
  console.log(`    Script: ${suite.script}`);
  const startTime = performance.now();

  const child = spawnSync('node', ['--no-warnings', suite.script], {
    cwd: ROOT_DIR,
    encoding: 'utf8',
    env: process.env,
  });

  const durationMs = performance.now() - startTime;
  grandTotalDurationMs += durationMs;

  const stdout = child.stdout || '';
  const stderr = child.stderr || '';

  // A check is a line "ok <n> - <text>" printed by the suite after its assertion passed.
  const okLines = stdout.split('\n').filter((l) => /(^|\s)ok \d+ -/.test(l) && !/not ok/i.test(l));
  const checkCount = okLines.length;
  totalChecksPassed += checkCount;

  // Print filtered progress
  for (const line of stdout.split('\n')) {
    if (line.includes('--- ROUND') || line.includes('ok ') || line.includes('PASS ')) {
      console.log(`    ${line.trim()}`);
    }
  }

  const passed = child.status === 0;
  suiteResults.push({
    suite,
    passed,
    exitCode: child.status,
    durationMs,
    checkCount,
    stdout,
    stderr,
  });

  if (!passed) {
    console.error(`\n❌ [FAILURE] Suite ${suite.name} exited with status ${child.status}!`);
    if (stderr) console.error(stderr);
    if (stdout) console.error(stdout.slice(-1500));
    process.exit(1);
  }
}

// ============================================================================
// SUMMARY (computed from the suites' results above)
// ============================================================================
console.log('\n================================================================================');
console.log('CHAOS MATRIX SUMMARY');
console.log('================================================================================');
console.log('| Suite | Dimensions | Exit | Checks (ok lines) | Time (ms) |');
console.log('|-------|------------|:----:|------------------:|----------:|');
for (const r of suiteResults) {
  console.log(`| ${r.suite.id} | ${r.suite.dimensions.map((d) => `D${d}`).join(', ')} | ${r.exitCode} | ${r.checkCount} | ${r.durationMs.toFixed(0)} |`);
}
console.log('\nWhat each suite sets out to check (its own assertions decide; listed for reading only):');
for (const r of suiteResults) {
  console.log(`  ${r.suite.id}: ${r.suite.name}`);
  for (const k of r.suite.keyInvariants) console.log(`    - ${k}`);
}

const allPassed = suiteResults.every((r) => r.passed);
const passedSuites = suiteResults.filter((r) => r.passed).length;
console.log(`\nCHECKS PASSED : ${totalChecksPassed}`);
console.log(`SUITES PASSED : ${passedSuites} / ${SUITES.length}`);
console.log(`TOTAL TIME    : ${grandTotalDurationMs.toFixed(0)} ms`);
console.log('================================================================================\n');

assert.equal(suiteResults.length, SUITES.length, 'every chaos suite ran');
assert.ok(allPassed, 'All chaos test suites must pass');
for (const r of suiteResults) assert.ok(r.checkCount > 0, `${r.suite.id} printed no checks`);
assert.ok(totalChecksPassed >= 70, `Expected at least 70 checkpoints, got ${totalChecksPassed}`);
