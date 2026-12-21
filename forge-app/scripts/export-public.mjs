/**
 * Builds a clean copy of the project for publishing (public repo, Devpost zip, Marketplace review).
 * It only COPIES: nothing in the working tree is changed or removed.
 *
 *   node scripts/export-public.mjs [--out <dir>] [--no-names]      default: <project>/output/public-export
 *   --no-names  export although the private-terms list (see PRIVATE_TERMS_FILE) is missing or empty; without it the
 *               command line refuses (exit 2), because a check that has nothing to look for passes everything
 *
 * What goes in is an allow-list (the app, its tests, the public docs). What can never go in is a deny-list
 * (credential files, tool folders, internal notes, archives). Every copied text file is then scanned: a secret
 * (same detector the app uses for free text), a personal home-directory path or a personal e-mail address
 * stops the export with a non-zero exit code and a list of findings (file and line, never the value).
 */
import { cpSync, existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { detect, foldDisguise } from '../src/core/admission.js';

const HERE = dirname(fileURLToPath(import.meta.url));
export const APP = resolve(HERE, '..');
export const ROOT = resolve(APP, '..');

/** Paths (relative to the project root) that are published. A directory means everything under it, minus the deny-list. */
export const ALLOW = [
  '.github/workflows/test.yml',
  '.gitignore',
  'README.md',
  'LICENSE',
  'forge-app/LICENSE',
  'forge-app/.gitignore',
  'forge-app/README.md',
  'forge-app/manifest.yml',
  'forge-app/package.json',
  'forge-app/package-lock.json',
  'forge-app/src',
  'forge-app/skills',
  'forge-app/static/ui/src',
  'forge-app/static/ui/build',
  'forge-app/test',
  'forge-app/scripts/build-ui.mjs',
  'forge-app/scripts/verify-ui-build.mjs',
  'forge-app/scripts/preview-page.mjs',
  'forge-app/scripts/preview-server.mjs',
  'forge-app/scripts/render-snapshot.mjs',
  'forge-app/scripts/record-replay.mjs', 'forge-app/scripts/build-replay.mjs', 'forge-app/scripts/replay-page.html',
  'forge-app/scripts/export-public.mjs',
  'forge-app/scripts/fuzz-portfolio.mjs',
  'forge-app/scripts/fuzz-decisions.mjs', 'forge-app/scripts/fuzz-course.mjs', 'forge-app/scripts/fuzz-attack.mjs', 'forge-app/scripts/away-compare.mjs',
  'forge-app/scripts/measure-sql-per-call.mjs', 'forge-app/scripts/measure-label.mjs',
  'forge-app/scripts/fuzz-meeting-v2.mjs', // npm test runs it (fuzz.meeting)
  'docs/THREAT_MODEL.md',
  'docs/JUDGE_GUIDE.md',
  'docs/images/architecture.png',
  'docs/images/five_step_flow.png',
  'docs/images/mcp_assistants.png',
  'docs/images/seat_map.png',
  'skills/concordia-mcp/SKILL.md',
];

const DENY_NAMES = new Set(['.forge-env', '.env', '.claude', '.cc-writes', 'node_modules', '.DS_Store', '.git']);
const DENY_PATTERNS = [/^\.env\./, /\.log$/, /\.pem$/, /\.key$/, /^id_rsa/];
const TEXT = /\.(js|mjs|cjs|json|yml|yaml|md|html|css|svg|txt|toml)$/i;
const MAX_BYTES = 2_000_000;

const denied = (name) => DENY_NAMES.has(name) || DENY_PATTERNS.some((re) => re.test(name));

function* walk(abs) {
  // A symbolic link would publish where it points (an absolute home path) or pull in a file outside the allow-list:
  // it is reported, never followed or copied (2026-11-09).
  if (lstatSync(abs).isSymbolicLink()) { yield { symlink: abs }; return; }
  const st = statSync(abs);
  if (st.isFile()) { yield abs; return; }
  for (const name of readdirSync(abs)) {
    if (denied(name)) continue;
    yield* walk(join(abs, name));
  }
}

/** Internal review-round labels that mean nothing to a reader of the public repo. */
export const INTERNAL_CODE = /(?<![A-Za-z0-9])(?:RT|SIM)\d+[a-z]?(?![a-z0-9])/i; // also when glued to a word by _ or written in lower case
/**
 * Private terms (the owner's handles, local tool folders, other projects' names) are NOT written in this repository:
 * they are read from an untracked file at the project root, one literal per line, `#` for comments. Without that file
 * this check finds nothing, and every other check still runs.
 */
export const PRIVATE_TERMS_FILE = process.env.EXPORT_PRIVATE_TERMS_FILE ? resolve(process.env.EXPORT_PRIVATE_TERMS_FILE) : join(ROOT, '.export-private-terms'); // the variable is for the tests
export function loadPrivateTerms(file = PRIVATE_TERMS_FILE) {
  if (!existsSync(file)) return [];
  return readFileSync(file, 'utf8').split('\n').map((l) => l.trim()).filter((l) => l && !l.startsWith('#'));
}
/**
 * A link to a private cloud document: any address on the document or drive host of Google's domain whose path holds a document id (20 or
 * more letters, digits, - or _): a Doc, Sheet, Slide, Form, Drive file or folder, in any of their link forms. The owner
 * keeps those documents private on purpose: anyone who opens the link lands on a request-access page, and the
 * document's revision history carries a person's real name. A neutral link (example.com) is used in demos and tests.
 */
export const PRIVATE_DOC_LINK = /(?:docs|drive)\.google\.com\/[^\s"'<>)\]]*?[A-Za-z0-9_-]{20,}/i;
const PRIVATE_TERMS = loadPrivateTerms();
if (!PRIVATE_TERMS.length) console.error(`WARN no private terms loaded (${PRIVATE_TERMS_FILE} missing or empty): personal handles are not checked in this export`);

/**
 * Extra readings of one line: what a person gets after undoing common escapes. A disguised spelling must be found in
 * any of them: percent-encoded slashes, numeric or named HTML entities, bracketed dots or at signs, and blanks around
 * the at sign or the dots of an address. The raw line is always scanned as well.
 */
const NAMED_ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", sol: '/', bsol: '\\', period: '.', commat: '@', hyphen: '-', lowbar: '_' };
export function undoEscapes(line) {
  let out = String(line);
  for (let round = 0; round < 3; round += 1) {
    const before = out;
    out = out
      .replace(/&#x([0-9a-f]{1,6});?/gi, (m, h) => { const n = parseInt(h, 16); return n <= 0x10FFFF ? String.fromCodePoint(n) : m; })
      .replace(/&#(\d{1,7});?/g, (m, d) => { const n = Number(d); return n <= 0x10FFFF ? String.fromCodePoint(n) : m; })
      .replace(/&([a-z]{2,8});/gi, (m, name) => (name.toLowerCase() in NAMED_ENTITIES ? NAMED_ENTITIES[name.toLowerCase()] : m));
    try { out = decodeURIComponent(out); } catch { out = out.replace(/%([0-9a-f]{2})/gi, (m, h) => String.fromCharCode(parseInt(h, 16))); }
    if (out === before) break;
  }
  out = out.replace(/\s*(?:\[\.\]|\(\.\)|\[dot\]|\(dot\))\s*/gi, '.').replace(/\s*(?:\[at\]|\(at\))\s*/gi, '@');
  if (out.includes('@')) out = out.replace(/\s*@\s*/g, '@').replace(/@([^\s@]*?)\s*\.\s*(?=[a-z]{2,}\b)/gi, '@$1.');
  return out;
}

/**
 * Lines in a text that a human should never publish: a secret, a personal path, a personal e-mail address, an internal
 * review codename, a link to a private cloud document (PRIVATE_DOC_LINK), or a private term (see PRIVATE_TERMS_FILE).
 */
export function scanText(text, privateTerms = PRIVATE_TERMS) {
  const terms = privateTerms.map((t) => t.toLowerCase());
  const findings = [];
  const lines = text.split('\n');
  lines.forEach((line, i) => {
    for (const s of detect(line)) {
      if (s.cls === 'secret') findings.push({ line: i + 1, kind: `secret (${s.kind})` });
    }
    // The same checks run on the line as written and on the line as a reader sees it (no invisible, direction-control or
    // combining characters, look-alike letters folded), so a disguised spelling is found as well.
    const seen = new Set();
    const add = (kind) => { if (!seen.has(kind)) { seen.add(kind); findings.push({ line: i + 1, kind }); } };
    const decoded = undoEscapes(line);
    for (const text of new Set([line, foldDisguise(line), decoded, foldDisguise(decoded)])) {
      if (/\/Users\/[A-Za-z0-9._-]+/.test(text) || /\/home\/[A-Za-z0-9._-]+/.test(text) || /C:\\Users\\[A-Za-z0-9._-]+/i.test(text)) add('personal home-directory path');
      if (/[A-Za-z0-9._%+-]+@(gmail|outlook|hotmail|yahoo|icloud|qq|163)\.[a-z]{2,}/i.test(text)) add('personal e-mail address');
      if (INTERNAL_CODE.test(text)) add('internal review codename');
      if (PRIVATE_DOC_LINK.test(text)) add('private document link');
      // full-width letters and zero-width characters are folded first, so a term cannot be hidden by disguising it
      const low = text.normalize('NFKC').replace(/[\u200B-\u200D\u2060\uFEFF\u00AD]/g, '').toLowerCase();
      if (terms.some((t) => low.includes(t))) add('private term');
    }
    // A private term split over two lines (a hyphen or a plain line break inside it) is read as one word by a person.
    if (i + 1 < lines.length && !seen.has('private term')) {
      const joined = foldDisguise(`${line.trimEnd()}${lines[i + 1].trimStart()}`).normalize('NFKC').replace(/[\u200B-\u200D\u2060\uFEFF\u00AD]/g, '').toLowerCase();
      if (terms.some((t) => joined.includes(t))) add('private term');
    }
  });
  return findings;
}

/**
 * Lines that are fake on purpose: the admission-gate tests contain example credentials to prove they are refused.
 * Only these exact fixture markers are tolerated, and only under test/.
 */
const FIXTURE = /(AKIAABCDEFGHIJKLMNOP|ghp_abcdefghijklmnopqrstuvwxyz0123456789|ghp_[a-z]{10,}|sk-ant-[A-Za-z]*(0123456789|ABCDEFGHIJ)[A-Za-z0-9_-]*|AIza[A-Za-z]*(0123456789|ABCDEFGHIJ)[A-Za-z0-9_-]*|xox[abprs]-0123456789[A-Za-z0-9-]*|-----BEGIN PRIVATE KEY-----' \+ 'q'\.repeat|eyJhbGciOiJIUzI1NiJ9\.eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+|sk_(live|test)_[A-Za-z0-9]*(0123456789|ABCDEFGH)[A-Za-z0-9]*|gl(pat|dt)-[A-Za-z0-9_-]*(0123456789|ABCDEFGH)[A-Za-z0-9_-]*|password: Tr0ub4dor3xyz99)/;

export function exportPublic({ out, root = ROOT } = {}) {
  const dest = resolve(out ?? join(root, 'output', 'public-export'));
  if (dest === root || root.startsWith(`${dest}${sep}`)) throw new Error('refusing to export over the project or one of its parents');
  if (existsSync(dest) && readdirSync(dest).length > 0 && !existsSync(join(dest, 'EXPORT_MANIFEST.txt'))) throw new Error(`refusing to replace ${dest}: it is not a previous export (no EXPORT_MANIFEST.txt)`);
  const problems = [];
  const copied = [];
  const staging = [];
  for (const rel of ALLOW) {
    const abs = join(root, rel);
    if (!existsSync(abs)) { problems.push({ file: rel, kind: 'allow-listed path is missing' }); continue; }
    for (const file of walk(abs)) {
      if (file?.symlink) { problems.push({ file: relative(root, file.symlink).split(sep).join('/'), kind: 'symbolic link (not exported)' }); continue; }
      const r = relative(root, file).split(sep).join('/');
      if (r.split('/').some((seg) => denied(seg))) continue;
      staging.push(r);
    }
  }
  for (const r of staging) {
    const abs = join(root, r);
    const size = statSync(abs).size;
    if (size > MAX_BYTES) { problems.push({ file: r, kind: `file is ${size} bytes (limit ${MAX_BYTES})` }); continue; }
    // Every file that is not binary is scanned, whatever its extension (LICENSE, .sh, .ts, .map ...). A binary file
    // (a NUL byte in its first 8 KB) cannot be read as lines; its name is still checked.
    const buf = readFileSync(abs);
    const binary = buf.subarray(0, 8192).includes(0);
    for (const f of scanText(r)) problems.push({ file: r, kind: `file name: ${f.kind}` });
    if (!binary || TEXT.test(r)) {
      const lines = readFileSync(abs, 'utf8').split('\n');
      const fixtureOk = r.startsWith('forge-app/test/') || r === 'forge-app/scripts/export-public.mjs'; // the fake credentials the tests (and this script's own marker list) contain on purpose
      for (const f of scanText(readFileSync(abs, 'utf8'))) {
        if (fixtureOk && f.kind.startsWith('secret') && FIXTURE.test(lines[f.line - 1] ?? '')) continue;
        problems.push({ file: r, line: f.line, kind: f.kind });
      }
    }
    copied.push(r);
  }
  if (problems.length === 0) {
    rmSync(dest, { recursive: true, force: true }); // only an empty folder or a previous export (checked above)
    for (const r of copied) {
      mkdirSync(dirname(join(dest, r)), { recursive: true });
      cpSync(join(root, r), join(dest, r));
    }
    // npm scripts that run a file the export leaves out (the local sandbox, the plan diagram) are dropped, so every
    // script in the published package.json works.
    const pkgPath = join(dest, 'forge-app/package.json');
    let pkg = null;
    try { pkg = existsSync(pkgPath) ? JSON.parse(readFileSync(pkgPath, 'utf8')) : null; } catch { pkg = null; } // not JSON: copied as it is
    if (pkg) {
      for (const [name, cmd] of Object.entries(pkg.scripts ?? {})) {
        const files = [...String(cmd).matchAll(/scripts\/[\w.-]+\.(?:mjs|py)/g)].map((m) => `forge-app/${m[0]}`);
        if (files.some((f) => !copied.includes(f))) delete pkg.scripts[name];
      }
      if (pkg.scripts?.predeploy && !pkg.scripts['review:gate']) {
        pkg.scripts.predeploy = String(pkg.scripts.predeploy).replace(/\s*&&\s*npm run review:gate\b/, '');
      }
      writeFileSync(pkgPath, `${JSON.stringify(pkg, null, 2)}\n`);
    }
    writeFileSync(join(dest, 'EXPORT_MANIFEST.txt'), `${copied.length} files\n${copied.join('\n')}\n`);
  }
  return { dest, files: copied.length, problems };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const i = process.argv.indexOf('--out');
  if (!PRIVATE_TERMS.length && !process.argv.includes('--no-names')) {
    // Found in the review round of 2026-12-06: without the list the personal-handle check printed a warning and passed.
    console.error(`ERROR export refused: no private terms loaded (${PRIVATE_TERMS_FILE} is missing or empty), so personal handles and private names would not be checked`);
    console.error('ERROR create that file (one literal per line, # for a comment) or pass --no-names to export without that check');
    process.exit(2);
  }
  const res = exportPublic({ out: i > 0 ? process.argv[i + 1] : undefined });
  if (res.problems.length) {
    for (const p of res.problems) console.error(`ERROR export blocked: ${p.file}${p.line ? `:${p.line}` : ''} - ${p.kind}`);
    console.error(`ERROR ${res.problems.length} problem(s); nothing was written`);
    process.exit(1);
  }
  console.log(`exported ${res.files} files to ${res.dest}${PRIVATE_TERMS.length ? '' : ' (private terms NOT checked: --no-names)'}`);
}
