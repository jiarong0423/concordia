/**
 * Builds the Custom UI: bundles static/ui/src/main.js (with @forge/bridge) into static/ui/build/main.js
 * and copies index.html next to it. Run before every `forge deploy`:  npm install && npm run build:ui
 */
import { access, copyFile, mkdir } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const src = path.join(root, 'static/ui/src');
const out = path.join(root, 'static/ui/build');

let esbuild;
try {
  esbuild = await import('esbuild');
} catch {
  console.error('ERROR esbuild is not installed. Run: npm install');
  process.exit(1);
}
try {
  await access(path.join(root, 'node_modules/@forge/bridge/package.json')); // it is browser code: check it is installed, do not import it in Node
} catch {
  console.error('ERROR @forge/bridge is not installed. Run: npm install');
  process.exit(1);
}

await mkdir(out, { recursive: true });
// A build id from the panel source: the tab cache of a previous build is not reused after a deploy (red team, 2026-11-09).
const { createHash } = await import('node:crypto');
const { readFile } = await import('node:fs/promises');
const buildId = createHash('sha256').update(await readFile(path.join(src, 'panel.js'))).update(await readFile(path.join(src, 'main.js'))).digest('hex').slice(0, 10);
await esbuild.build({
  define: { __CONCORDIA_BUILD__: JSON.stringify(buildId) },
  entryPoints: [path.join(src, 'main.js')],
  bundle: true,
  format: 'iife',
  target: 'es2020',
  minify: true,
  legalComments: 'none',
  outfile: path.join(out, 'main.js'),
  logLevel: 'info',
});
await copyFile(path.join(src, 'index.html'), path.join(out, 'index.html'));
await copyFile(path.join(src, 'styles.css'), path.join(out, 'styles.css'));
await copyFile(path.join(src, 'icon.svg'), path.join(out, 'icon.svg')); // the issue panel icon is a path relative to this resource
console.log('built static/ui/build (main.js + index.html + styles.css). Now: forge deploy');
