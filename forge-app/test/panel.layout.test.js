// Wide layout: the seat grid must fill its row whichever seats are in it (a fixed column list once left PM's two seats in a 183px column).
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const css = readFileSync(new URL('../static/ui/src/styles.css', import.meta.url), 'utf8');
const rules = [...css.matchAll(/\.seat-grid\.has-pm-group\s*\{([^}]*)\}/g)].map((m) => m[1]);
assert.ok(rules.length, 'a rule for the seat grid with the PM pair exists');
for (const body of rules) {
  const columns = body.match(/grid-template-columns:\s*([^;}]+)/)?.[1] ?? '';
  assert.ok(!/(?:^|\s)[\d.]+fr\s+[\d.]+fr\s+[\d.]+fr/.test(columns), `no fixed column list that assumes which seats are shown: ${columns}`);
}
assert.match(css, /\.seat-grid\.has-pm-group > \.pm-group\s*\{\s*flex:/, 'the PM pair takes the free width');
// Links and native controls follow the panel's theme (a dark card once showed the browser's own blue at 1.2:1).
assert.match(css, /(?:^|\n)\s*a\s*\{\s*color:\s*var\(--blue\)/, 'links use the theme link colour');
assert.match(css, /\[data-color-mode="dark"\] body\s*\{\s*color-scheme:\s*dark/, 'dark mode sets the native colour scheme');
assert.match(css, /\[data-color-mode="light"\] body\s*\{\s*color-scheme:\s*light/, 'light mode sets the native colour scheme');
assert.match(css, /table\.roster td:first-child\s*\{\s*overflow-wrap:\s*anywhere/, 'a long title without spaces wraps in the overview');
console.log('PASS panel.layout.test.js (7 checks)');
