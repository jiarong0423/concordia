/**
 * Found on the first real Jira run (2026-11-04): Forge SQL (real MySQL) rejected `LIMIT ?` with "Unknown SQL execution error"
 * while the local SQLite shim accepted it. No statement the app sends may bind LIMIT or OFFSET as a parameter.
 */
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const dir = fileURLToPath(new URL('../src/', import.meta.url));
const files = [];
(function walk(d) {
  for (const e of readdirSync(d, { withFileTypes: true })) {
    if (e.isDirectory()) walk(join(d, e.name));
    else if (e.name.endsWith('.js')) files.push(join(d, e.name));
  }
})(dir);

const bad = [];
for (const f of files) {
  readFileSync(f, 'utf8').split('\n').forEach((line, i) => {
    if (/\b(LIMIT|OFFSET)\s+\?/i.test(line)) bad.push(`${f.slice(dir.length)}:${i + 1}`);
  });
}
assert.deepEqual(bad, [], `bound LIMIT/OFFSET is rejected by Forge SQL: ${bad.join(', ')}`);
console.log(`  ok 1 no bound LIMIT/OFFSET in ${files.length} source files`);
console.log('PASS sql.portability.test.js');
