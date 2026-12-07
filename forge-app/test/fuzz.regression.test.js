/**
 * Seeds of the random portfolio run (scripts/fuzz-portfolio.mjs) that once broke a rule (2026-11-04: a committed plan's
 * department hold counted only its review, not its checks, so another release was planned into a 24 h pen test).
 * They must keep passing. The full run is `npm run fuzz`.
 */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const script = fileURLToPath(new URL('../scripts/fuzz-portfolio.mjs', import.meta.url));
for (const seed of [17, 32, 46, 10, 23, 90, 181]) {
  const out = execFileSync(process.execPath, ['--no-warnings', script, '1', String(seed)], { encoding: 'utf8' });
  assert.match(out, /all rules held/, `seed ${seed}:\n${out}`);
  console.log(`  ok seed ${seed}: every rule held (capacity, committed plans fixed, deadlines, reasons, audit chains, determinism)`);
}
console.log('PASS fuzz.regression.test.js');
