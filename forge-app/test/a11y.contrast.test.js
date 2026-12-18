/**
 * Colour contrast (WCAG 2.1 AA, 4.5:1 for text) for every text/background pair the panel uses, in the light theme,
 * the explicit dark theme and the prefers-color-scheme dark theme. Reads styles.css: where a colour is an
 * Atlassian design token, the fallback written beside it is what is checked (inside Jira the token's own value applies).
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const css = readFileSync(new URL('../static/ui/src/styles.css', import.meta.url), 'utf8');
const tokens = (block) => Object.fromEntries([...block.matchAll(/--([a-z-]+):\s*(?:var\(--ds-[a-z-]+,\s*)?(#[0-9a-fA-F]{6})/g)].map((m) => [m[1], m[2]]));
const light = tokens(css.slice(0, css.indexOf(':root[data-color-mode="dark"]')));
const darkBlock = css.slice(css.indexOf(':root[data-color-mode="dark"]'), css.indexOf('@media (prefers-color-scheme: dark)'));
const dark = { ...light, ...tokens(darkBlock) };
const mediaStart = css.indexOf('@media (prefers-color-scheme: dark)');
const mediaDark = { ...light, ...tokens(css.slice(mediaStart, css.indexOf('* { box-sizing', mediaStart))) };

const lum = (hex) => {
  const c = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
  return 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
};
const ratio = (a, b) => { const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p); return (x + 0.05) / (y + 0.05); };

// [text token, background token, what it is]
const PAIRS = [
  ['ink', 'bg', 'body text'], ['ink', 'panel', 'text on cards'], ['muted', 'bg', 'secondary text'], ['muted', 'panel', 'secondary text on cards'],
  ['blue', 'blue-bg', 'blue pill'], ['green', 'green-bg', 'green pill'], ['amber', 'amber-bg', 'amber pill / banner'],
  ['red', 'red-bg', 'red pill'], ['purple', 'purple-bg', 'purple pill'], ['gray-text', 'rule', 'grey pill'],
  ['on-accent', 'solid', 'primary button'], ['on-accent', 'blue', 'labels on bars and letter marks'], ['on-accent', 'red', 'error toast'], ['bg', 'ink', 'toast'],
  ['blue', 'bg', 'active tab / links'], ['red', 'bg', 'danger button text'], ['red', 'panel', 'danger button on cards'],
  ...['a', 'b', 'c', 'd', 'e'].flatMap((k) => [[`role-${k}`, 'bg', `role colour ${k}`], [`role-${k}`, 'panel', `role colour ${k} on cards`]]),
];
let n = 0;
for (const [name, theme] of [['light', light], ['dark', dark], ['prefers-dark', mediaDark]]) {
  const bad = [];
  for (const [fg, bg, what] of PAIRS) {
    assert.ok(theme[fg] && theme[bg], `${name}: token ${fg} or ${bg} missing`);
    const r = ratio(theme[fg], theme[bg]);
    if (r < 4.5) bad.push(`${what} (${fg} ${theme[fg]} on ${bg} ${theme[bg]}) = ${r.toFixed(2)}`);
  }
  assert.deepEqual(bad, [], `${name} theme contrast below 4.5:1:\n  ${bad.join('\n  ')}`);
  console.log(`  ok ${++n} ${name} theme: ${PAIRS.length} text/background pairs all >= 4.5:1`);
}
assert.deepEqual(dark, { ...dark, ...mediaDark }, 'the explicit dark theme and the media-query dark theme use the same colours');
console.log(`  ok ${++n} the two dark definitions agree`);
console.log('PASS a11y.contrast.test.js');
