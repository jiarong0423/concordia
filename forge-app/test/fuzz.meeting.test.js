/**
 * A few seeds of the seeded random walk over meetings under the rules of 2026-12-18 (scripts/fuzz-meeting-v2.mjs): turns,
 * time, seat labels, the built-in delegate and the AI chair with a fake model that sometimes misbehaves. The rules are kept in
 * the script, not taken from the app. The same seed gives the same run twice. The full run is `npm run fuzz:meeting`.
 */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const script = fileURLToPath(new URL('../scripts/fuzz-meeting-v2.mjs', import.meta.url));
const run = (...args) => execFileSync(process.execPath, ['--no-warnings', script, ...args], { encoding: 'utf8' });
const body = (out) => out.replace(/ ms=\d+ maxRssMB=\d+/, ''); // timings and memory differ between runs
const out = run('6', '1', 'both', '250');
assert.match(out, /no rule broken/, out);
console.log(`  ok ${out.trim().split('\n')[0]}`);
assert.equal(body(run('6', '1', 'both', '250')), body(out), 'the same seeds give the same run');
console.log('  ok the same seed gives the same run twice');
console.log('PASS fuzz.meeting.test.js');
