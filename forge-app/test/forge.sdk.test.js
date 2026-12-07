/**
 * The Forge SDK surface Concordia uses in production really exists in the installed packages (2026-11-09).
 * Unit tests replace these calls with stand-ins, so an SDK upgrade could remove one unnoticed: moving @forge/api from
 * 5 to 8 dropped `storage` (now `kvs` in @forge/kvs) and the live panel logged "hot store read failed". This test loads
 * the real packages and checks every export and method the source code calls.
 */
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';

const api = await import('@forge/api');
const kvsPkg = await import('@forge/kvs');

// 1. @forge/api: default export with asUser/asApp, the helpers imported by name, and privacy
const def = api.default;
assert.equal(typeof def?.asUser, 'function', 'api.asUser');
assert.equal(typeof def?.asApp, 'function', 'api.asApp');
for (const name of ['route', 'assumeTrustedRoute', 'privacy']) assert.ok(api[name], `@forge/api exports ${name}`);
assert.equal(typeof api.privacy.reportPersonalData, 'function', 'privacy.reportPersonalData');
console.log('  ok 1 @forge/api: default api, route, assumeTrustedRoute, privacy.reportPersonalData');

// 2. the methods called on asUser() / asApp() exist without a running Forge (they only call out when invoked)
const user = def.asUser();
const app = def.asApp();
for (const m of ['requestJira', 'requestTeamworkGraph']) assert.equal(typeof user[m], 'function', `asUser().${m}`);
assert.equal(typeof app.requestJira, 'function', 'asApp().requestJira');
console.log('  ok 2 asUser().requestJira / requestTeamworkGraph and asApp().requestJira exist');

// 3. @forge/kvs replaces the old storage export
assert.equal(typeof kvsPkg.kvs?.get, 'function', 'kvs.get');
assert.equal(typeof kvsPkg.kvs?.set, 'function', 'kvs.set');
assert.equal(api.storage, undefined, 'storage is gone from @forge/api: nothing may import it');
console.log('  ok 3 @forge/kvs kvs.get/set present; @forge/api storage absent');

// 4. no source file still reaches for the removed export
const files = (dir) => readdirSync(new URL(dir, import.meta.url), { withFileTypes: true }).flatMap((d) => (d.isDirectory() ? files(`${dir}${d.name}/`) : d.name.endsWith('.js') ? [`${dir}${d.name}`] : []));
for (const f of files('../src/')) {
  const src = readFileSync(new URL(f, import.meta.url), 'utf8');
  assert.ok(!/import\('@forge\/api'\)\)\.storage|\{[^}]*\bstorage\b[^}]*\}\s*=\s*await import\('@forge\/api'\)|import\s*\{[^}]*\bstorage\b[^}]*\}\s*from\s*'@forge\/api'/.test(src), `${f} imports storage from @forge/api`);
}
console.log('  ok 4 no source file imports the removed storage export');
console.log('PASS forge.sdk.test.js');
