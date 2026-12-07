/**
 * Found on a live site (2026-11-04): the decision record showed the word "null" under its table. The browser's
 * replaceChildren() turns a null argument into the text "null" (the panel's own h() skips null, replaceChildren does not).
 * No replaceChildren call in the panel may pass null.
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const src = readFileSync(fileURLToPath(new URL('../static/ui/src/panel.js', import.meta.url)), 'utf8');
const calls = [];
let i = 0;
while ((i = src.indexOf('replaceChildren(', i)) >= 0) {
  let depth = 0, j = i + 'replaceChildren'.length;
  for (; j < src.length; j++) { if (src[j] === '(') depth++; else if (src[j] === ')' && --depth === 0) break; }
  calls.push({ at: src.slice(0, i).split('\n').length, body: src.slice(i, j + 1) });
  i = j;
}
const bad = calls.filter((c) => /\bnull\b/.test(c.body.replace(/\/\/[^\n]*/g, '')));
assert.ok(calls.length >= 4, 'found the replaceChildren calls');
assert.deepEqual(bad.map((c) => c.at), [], 'replaceChildren calls that can pass null (they would print "null")');
console.log(`  ok 1 none of ${calls.length} replaceChildren calls can pass null`);
console.log('PASS replace.children.test.js');
