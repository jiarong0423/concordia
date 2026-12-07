/**
 * The Custom UI source follows what Atlassian documents (bundled @forge/bridge invoke, @forge/resolver
 * define/getDefinitions, no inline script) and every call the panel makes has a backend.
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createApp, UI_CALLS } from '../src/app.js';
import { MemoryRepo } from '../src/adapters/memoryRepo.js';
import { JsArbiter } from '../src/adapters/jsArbiter.js';

const read = (p) => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8');
const shell = read('static/ui/src/index.html');
const panel = read('static/ui/src/panel.js');
const main = read('static/ui/src/main.js');
const resolver = read('src/resolver.js');
let n = 0;
const ok = (name) => console.log(`  ok ${++n} ${name}`);

assert.ok(!/<script(?![^>]*\bsrc=)[^>]*>/.test(shell), 'no inline script in the shell');
assert.ok(!/<style[\s>]/.test(shell), 'no inline <style> in the shell');
assert.ok(!/\son[a-z]+\s*=/.test(shell), 'no inline event handlers');
assert.ok(shell.includes('src="./main.js"') && shell.includes('href="./styles.css"'), 'shell loads ./main.js and ./styles.css');
assert.ok(!/setAttribute\('style'/.test(panel) && !/innerHTML|outerHTML|insertAdjacentHTML|eval\(|new Function/.test(panel), 'panel uses no inline styles via attributes, no HTML injection, no eval');
ok('shell and panel avoid inline script, inline style attributes and HTML injection (safe under a strict CSP)');

assert.match(main, /from '@forge\/bridge'/);
assert.match(main, /\binvoke\b/);
assert.match(main, /view\.getContext\(\)/);
assert.ok(!/__bridge/.test(panel + main), 'no undocumented window.__bridge');
assert.match(resolver, /from '@forge\/resolver'/);
assert.match(resolver, /resolver\.define\(name,/);
assert.match(resolver, /export const handler = resolver\.getDefinitions\(\)/);
ok('main.js uses the bundled bridge; resolver.js uses the documented define/getDefinitions pattern');

const used = new Set([...panel.matchAll(/\b(?:call|act)\('(\w+)'/g)].map((m) => m[1]));
assert.ok(used.size >= 15, `found ${used.size} UI calls`);
for (const name of used) assert.ok(UI_CALLS.includes(name), `panel calls "${name}" but the resolver does not define it`);
ok(`every one of the ${used.size} calls the panel makes is defined in the resolver`);

const app = createApp({ repo: new MemoryRepo(), directory: { deptsOf: async () => new Set(), isDecider: async () => false }, arbiter: new JsArbiter() });
for (const name of UI_CALLS) {
  const res = await app.handleUiResolver({ call: name, payload: {}, context: { accountId: 'someone-12345', extension: { issue: { key: 'OPS-1' } } } });
  assert.ok(!/unknown UI call/.test(res?.error?.message ?? ''), `${name} is not handled by handleUiResolver`);
}
const forge = await app.handleUiResolver({ call: { functionKey: 'getBoard', payload: {} }, context: { accountId: 'someone-12345', extension: { issue: { key: 'OPS-1' } } } });
assert.equal(forge.error?.code, undefined, 'the Forge-shaped request also works');
ok('every resolver call reaches a handler, in both request shapes');

console.log(`\nPASS ui.source.test.js (${n} checks)`);
