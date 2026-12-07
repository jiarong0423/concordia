/**
 * Every English sentence in the code that says "department" is turned into the course team's word, or is listed here with
 * the reason it never reaches that team (2026-12-03: screen scans stayed green for states they never reached, and the
 * word kept coming back).
 *
 * "Turned into" means one of:
 *   - the string stands inside partyWords(...);
 *   - it is a refusal raised by fail() in the two input checkers, which is a ConcordiaError (checked below);
 *   - it is part of a ConcordiaError: every refusal leaves through toErrorResponse, which turns its words (checked below
 *     and by course.words.test.js);
 *   - it is one branch of a courseTeam() / isCourse / has('peer_fa') choice on the same line.
 */
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { literals } from './helpers/jsLiterals.js';

const root = new URL('../', import.meta.url);
const files = [
  'static/ui/src/panel.js', 'static/ui/src/main.js', 'src/app.js',
  ...readdirSync(new URL('src/', root), { recursive: true }).filter((f) => f.endsWith('.js') && f !== 'app.js').map((f) => `src/${f}`),
];

// [file, part of the sentence, why a course team never reads it]
const NEVER_COURSE = [
  ['src/core/departments.js', 'needs at least two departments', 'a developer error when the app starts with a broken team setup'],
  ['src/core/departments.js', 'department key ', 'the same startup error'],
  ['src/core/departments.js', 'department ', 'the same startup error'],
  ['src/core/errors.js', 'lack permission for this department', 'a hint, turned by toErrorResponse (checked below)'],
  ['src/core/service.js', 'Comments are what people wrote', 'turned where it is attached (checked below)'],
  ['static/ui/src/panel.js', 'Cross-department launch', "the general team's sample: the course team has left for courseSample() two lines up"],
  ['static/ui/src/panel.js', 'you hold every department', "the general team's sample: the same return"],
];

const prose = (text) => /\bdepartments?\b/i.test(text) && (/\s/.test(text) || /\bDepartment/.test(text));
const FAILS = new Set(['src/core/schema.js', 'src/core/scope.js']);
const used = new Set();
const bare = [];
let seen = 0;
for (const file of files) {
  const source = readFileSync(new URL(file, root), 'utf8');
  for (const lit of literals(source)) {
    if (!prose(lit.text)) continue;
    seen += 1;
    if (lit.calls.includes('partyWords') || lit.calls.includes('ConcordiaError') || /(\b(courseTeam\(\)|isCourse)|\.has\('peer_fa'\))\s*\?/.test(lit.before)) continue;
    if (FAILS.has(file) && lit.calls.includes('fail')) continue;
    const allowed = NEVER_COURSE.findIndex(([f, part]) => f === file && lit.text.includes(part));
    if (allowed >= 0) { used.add(allowed); continue; }
    bare.push(`${file}:${lit.line} ${lit.text.replace(/\s+/g, ' ').slice(0, 110)}`);
  }
}
// The one way out for refusals really does turn the words.
const outlets = readFileSync(new URL('src/app.js', root), 'utf8').match(/toErrorResponse\(err[^;]*;/g) ?? [];
assert.ok(outlets.length >= 2, 'the two ways out for refusals are still there');
assert.deepEqual(outlets.filter((o) => o !== 'toErrorResponse(err, (t) => service.words(t));'), [], 'every refusal leaves through the word turner');
assert.match(readFileSync(new URL('src/core/service.js', root), 'utf8'), /arbitrate: \(input\) => arbiter\.arbitrate\(input, \(text\) => this\.words\(text\)\)/, 'the scheduler is given the word turner');
for (const file of FAILS) assert.match(readFileSync(new URL(file, root), 'utf8'), /const fail = \(message, details\) => \{\s*throw new ConcordiaError\(/, `${file}: fail() is a refusal`);
assert.match(readFileSync(new URL('src/core/errors.js', root), 'utf8'), /words\(HINTS\[err\.code\]\)/, 'hints are turned');
assert.match(readFileSync(new URL('src/core/service.js', root), 'utf8'), /commentsNote: partyWords\(COMMENTS_NOTE\)/, 'the note on comments is turned');
assert.ok(seen > 40, `only ${seen} sentences found: the scan no longer reads the code`);
assert.deepEqual(bare, [], `sentences a course team may read with "department" in them:\n${bare.join('\n')}`);
assert.deepEqual(NEVER_COURSE.filter((_, i) => !used.has(i)), [], 'listed exceptions that no longer exist');
console.log(`PASS course.words.source.test.js (${seen} sentences, ${NEVER_COURSE.length} listed exceptions)`);
