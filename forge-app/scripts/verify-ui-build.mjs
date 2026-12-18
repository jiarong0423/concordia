/** Run before `forge deploy`: refuses a build that is missing or still the placeholder. */
import { readFile, stat } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const out = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../static/ui/build');
const fail = (m) => { console.error(`ERROR ${m}`); process.exit(1); };
let html;
try { html = await readFile(path.join(out, 'index.html'), 'utf8'); } catch { fail('static/ui/build/index.html is missing. Run: npm run build:ui'); }
if (html.includes('UI not built')) fail('static/ui/build is the placeholder. Run: npm run build:ui');
if (!html.includes('src="./main.js"')) fail('index.html does not load ./main.js');
if (!html.includes('href="./styles.css"')) fail('index.html does not load ./styles.css');
try { await stat(path.join(out, 'styles.css')); } catch { fail('static/ui/build/styles.css is missing. Run: npm run build:ui'); }
try { await stat(path.join(out, 'icon.svg')); } catch { fail('static/ui/build/icon.svg is missing (the issue panel icon). Run: npm run build:ui'); }
let size;
try { size = (await stat(path.join(out, 'main.js'))).size; } catch { fail('static/ui/build/main.js is missing. Run: npm run build:ui'); }
if (size < 20_000) fail(`main.js is only ${size} bytes: the Forge bridge is probably not bundled. Run: npm install && npm run build:ui`);
// A build older than the panel source would ship yesterday's panel: `forge deploy` does not rebuild (2026-11-09: 6.2.0 went
// out with a 03:14 build while the panel source had changed after it).
import { readdir } from 'node:fs/promises';
const src = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../static/ui/src');
// A fresh git checkout (CI) gives every file the checkout time, so file times say nothing there; the check is skipped and
// said so (2026-12-18: a clean clone failed it five times out of five).
if (process.env.CI === 'true') {
  console.log('NOTE file-time check skipped: CI=true, a fresh checkout does not keep file times');
} else {
  const built = (await stat(path.join(out, 'main.js'))).mtimeMs;
  for (const f of await readdir(src)) {
    const t = (await stat(path.join(src, f))).mtimeMs;
    if (t > built) fail(`static/ui/src/${f} changed after the last build. Run: npm run build:ui`);
  }
}
const bundle = await readFile(path.join(out, 'main.js'), 'utf8');
if (bundle.includes('__CONCORDIA_BUILD__')) fail('main.js has no build id (the tab cache would survive a deploy). Run: npm run build:ui');
console.log(`OK static/ui/build looks built and current (main.js ${size} bytes)`);
