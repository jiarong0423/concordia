/**
 * the public export copies only what may be published and stops on anything that must not leave the machine.
 */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ALLOW, exportPublic, scanText } from '../scripts/export-public.mjs';

let n = 0;
const ok = (m) => console.log(`  ok ${++n} ${m}`);
const FAKE_KEY = `AKIA${'ABCDEFGHIJKLMNOP'}`; // built at run time so this file holds no literal credential, path or address
const HOME = ['', 'Users', 'someone', 'Developer', 'x'].join('/');
const MAIL = ['someone', 'gmail.com'].join('@');
const WIN = ['C:', 'Users', 'bob', 'x'].join('\\');

// 1. the scanner
{
  assert.deepEqual(scanText('const a = 1;\nreturn a;'), []);
  assert.ok(scanText(`key = "${FAKE_KEY}"`).some((f) => f.kind.startsWith('secret')));
  assert.ok(scanText(`const p = "${HOME}";`).some((f) => f.kind === 'personal home-directory path'));
  assert.ok(scanText(`mail me at ${MAIL}`).some((f) => f.kind === 'personal e-mail address'));
  assert.equal(scanText('contact: support@example.com').length, 0, 'an example.com address is fine');
  assert.ok(scanText(WIN).length >= 1);
  // internal review codenames and personal handles never reach the public copy
  assert.ok(scanText('// fixed after the ' + 'RT' + '13 review').some((f) => f.kind === 'internal review codename'));
  assert.ok(scanText('// from the ' + 'SIM' + '4 role-play').some((f) => f.kind === 'internal review codename'));
  // private terms come from an untracked local file, so the repository never spells them out
  assert.ok(scanText('owner: handle-xyz', ['handle-xyz']).some((f) => f.kind === 'private term'));
  assert.ok(scanText('path: /opt/Tool-Folder/x', ['tool-folder']).some((f) => f.kind === 'private term'), 'case-insensitive');
  assert.equal(scanText('owner: someone-else', ['handle-xyz']).length, 0);
  // review 2026-11-09: disguised or glued forms are caught too
  assert.ok(scanText('docs/' + 'RT' + '12_judge.md').some((f) => f.kind === 'internal review codename'), 'glued with _');
  assert.ok(scanText('see ' + 'rt' + '14b').some((f) => f.kind === 'internal review codename'), 'lower case');
  assert.ok(scanText('cd /Users/' + 'someone').some((f) => f.kind === 'personal home-directory path'), 'no trailing slash');
  assert.ok(scanText('by ｈａｎｄｌｅ-xyz', ['handle-xyz']).some((f) => f.kind === 'private term'), 'full-width letters');
  assert.ok(scanText('by hand\u200Ble-xyz', ['handle-xyz']).some((f) => f.kind === 'private term'), 'zero-width space');
  assert.equal(scanText('PARTS3 smart2 start1').length, 0, 'ordinary words are fine');
  assert.equal(scanText('const RTT = 1; // SIMD lanes, ART3 is fine').length, 0, 'words that only contain the letters are fine');
  // links to private cloud documents (found in the shoot test on 2026-12-06): built at run time, so this file holds none
  const DOC_ID = ['AbCdEfGhIj', 'KlMnOpQrSt', '-_'].join('');
  const host = (sub) => `https://${sub}.google.${'com'}`;
  for (const link of [`${host('docs')}/document/d/${DOC_ID}/edit`, `${host('docs')}/spreadsheets/d/${DOC_ID}/view`, `${host('docs')}/presentation/d/${DOC_ID}`, `${host('docs')}/forms/d/${DOC_ID}`, `${host('drive')}/file/d/${DOC_ID}/view`, `${host('drive')}/open?id=${DOC_ID}`]) {
    assert.ok(scanText(`evidence: ${link}`).some((f) => f.kind === 'private document link'), `finds ${link.replace(DOC_ID, '<id>')}`);
  }
  // the other link forms a person can copy out of a browser: published and multi-account forms, folders, direct downloads
  for (const link of [`${host('docs')}/forms/d/e/${DOC_ID}/viewform`, `${host('drive')}/drive/folders/${DOC_ID}`, `${host('drive')}/drive/u/0/folders/${DOC_ID}`, `${host('docs')}/document/u/0/d/${DOC_ID}/edit`, `${host('docs')}/a/example.org/document/d/${DOC_ID}/edit`, `${host('drive')}/uc?id=${DOC_ID}&export=download`, `${host('docs')}/document/d/e/2PACX-${DOC_ID}/pub`]) {
    assert.ok(scanText(`evidence: ${link}`).some((f) => f.kind === 'private document link'), `finds ${link.replace(DOC_ID, '<id>')}`);
  }
  assert.equal(scanText('evidence: https://example.com/review-notes/week6').length, 0, 'a neutral link is fine');
  assert.equal(scanText(`the review sheet lives in ${host('docs')} (private)`).length, 0, 'the host name alone is fine');
  assert.equal(scanText(`${host('docs')}/document/d/short`).length, 0, 'a link without a real-looking document id is fine');
  ok('scanner finds secrets, home-directory paths, personal e-mail addresses and private document links, and nothing in ordinary code');
}

// 2. a throw-away project laid out like the real one
function project() {
  const root = mkdtempSync(join(tmpdir(), 'concordia-export-'));
  for (const rel of ALLOW) {
    const abs = join(root, rel);
    if (/\.[a-z]+$/i.test(rel) || rel.endsWith('.gitignore')) { mkdirSync(join(abs, '..'), { recursive: true }); writeFileSync(abs, 'ok\n'); } else { mkdirSync(abs, { recursive: true }); writeFileSync(join(abs, 'a.js'), 'export const a = 1;\n'); }
  }
  return root;
}
{
  const root = project();
  // things that must never be copied, placed inside allow-listed folders
  writeFileSync(join(root, 'forge-app', '.forge-env'), 'export FORGE_EMAIL=x\n');
  mkdirSync(join(root, 'forge-app', 'src', '.claude'), { recursive: true });
  writeFileSync(join(root, 'forge-app', 'src', '.claude', 'notes.md'), 'internal');
  mkdirSync(join(root, 'forge-app', 'src', 'node_modules', 'x'), { recursive: true });
  writeFileSync(join(root, 'forge-app', 'src', 'node_modules', 'x', 'i.js'), 'x');
  writeFileSync(join(root, 'forge-app', 'src', 'debug.log'), 'x');
  writeFileSync(join(root, 'forge-app', 'src', '.env.local'), 'TOKEN=x');
  mkdirSync(join(root, 'docs', 'redteam'), { recursive: true });
  writeFileSync(join(root, 'docs', 'redteam', 'review-notes.md'), 'internal'); // not on the allow-list at all
  const out = join(mkdtempSync(join(tmpdir(), 'concordia-out-')), 'export');
  const res = exportPublic({ out, root });
  assert.deepEqual(res.problems, [], JSON.stringify(res.problems));
  const listed = (await import('node:fs')).readFileSync(join(out, 'EXPORT_MANIFEST.txt'), 'utf8');
  for (const bad of ['.forge-env', '.claude', 'node_modules', 'debug.log', '.env.local', 'redteam']) assert.ok(!listed.includes(bad), `${bad} must not be exported`);
  assert.ok(existsSync(join(out, 'forge-app', 'src', 'a.js')) && existsSync(join(out, 'docs', 'THREAT_MODEL.md')));
  assert.ok(!existsSync(join(out, 'forge-app', '.forge-env')));
  ok('credential files, tool folders, logs, node_modules and internal notes are never copied, even inside allow-listed folders');

  // 3. a secret in a published file blocks everything
  writeFileSync(join(root, 'forge-app', 'src', 'a.js'), `export const k = "${FAKE_KEY}";\n`);
  const out2 = join(mkdtempSync(join(tmpdir(), 'concordia-out-')), 'export');
  const blocked = exportPublic({ out: out2, root });
  assert.equal(blocked.problems.length, 1);
  assert.match(blocked.problems[0].kind, /secret/);
  assert.equal(blocked.problems[0].line, 1);
  assert.ok(!JSON.stringify(blocked.problems).includes(FAKE_KEY), 'the finding never repeats the value');
  assert.ok(!existsSync(out2), 'nothing is written when anything is found');
  writeFileSync(join(root, 'forge-app', 'src', 'a.js'), `const p = "${HOME}";\n`);
  assert.match(exportPublic({ out: out2, root }).problems[0].kind, /home-directory/);
  ok('a secret or a personal path in a published file blocks the whole export; the finding names file and line, never the value; nothing is written');

  // 4. it refuses to overwrite things it does not own
  assert.throws(() => exportPublic({ out: root, root }), /refusing/);
  assert.throws(() => exportPublic({ out: join(root, '..'), root }), /refusing/);
  const stranger = mkdtempSync(join(tmpdir(), 'concordia-stranger-'));
  writeFileSync(join(stranger, 'precious.txt'), 'keep');
  assert.throws(() => exportPublic({ out: stranger, root: project() }), /not a previous export/);
  assert.ok(existsSync(join(stranger, 'precious.txt')));
  assert.ok(readdirSync(out).length > 0);
  ok('it refuses to export over the project, a parent folder, or any folder that is not a previous export');
}

// 5. the real project passes its own check
{
  const out = join(mkdtempSync(join(tmpdir(), 'concordia-real-')), 'export');
  const res = exportPublic({ out });
  assert.deepEqual(res.problems, [], `the real project must export cleanly: ${JSON.stringify(res.problems)}`);
  assert.ok(res.files > 50);
  const listed = (await import('node:fs')).readFileSync(join(out, 'EXPORT_MANIFEST.txt'), 'utf8');
  const paths = listed.split('\n').slice(1).map((l) => l.trim()).filter(Boolean); // first line is the file count
  const allowed = (r) => ALLOW.some((a) => r === a || r.startsWith(`${a}/`));
  assert.equal(paths.length, res.files);
  for (const r of paths) assert.ok(allowed(r), `only allow-listed paths are exported: ${r}`);
  // 2026-12-06: no exported file may name the local review folder or spell out the host of a private cloud document (a round-2
  // edit did both and only the machine gate noticed); the two strings are put together here so this file holds neither
  const LOCAL_ONLY = ['redteam', '1206'].join('_');
  const CLOUD_HOSTS = ['docs', 'drive'].map((h) => [h, 'google', 'com'].join('.'));
  for (const r of paths.filter((p) => /\.(?:mjs|cjs|js|json|md|yml|yaml|txt|sh|css|html)$/.test(p))) {
    const text = readFileSync(join(out, r), 'utf8');
    assert.ok(!text.includes(LOCAL_ONLY), `an exported file names the local review folder: ${r}`);
    for (const h of CLOUD_HOSTS) assert.ok(!text.includes(h), `an exported file spells out the host of a private cloud document: ${r}`);
  }
  ok(`the real project exports cleanly (${res.files} files), without handoff notes, helper servers or review reports`);
}
// 6. the command line does not export when the private-terms list is missing or empty, unless that is asked for (2026-12-06:
// the check used to print a warning and pass everything)
{
  const script = fileURLToPath(new URL('../scripts/export-public.mjs', import.meta.url));
  const run = (args, termsFile) => spawnSync(process.execPath, ['--no-warnings', script, ...args], { encoding: 'utf8', env: { ...process.env, EXPORT_PRIVATE_TERMS_FILE: termsFile } });
  const dir = mkdtempSync(join(tmpdir(), 'concordia-terms-'));
  const fresh = () => join(mkdtempSync(join(tmpdir(), 'concordia-out-')), 'export');
  const missing = join(dir, 'does-not-exist.txt');
  const onlyComments = join(dir, 'only-comments.txt');
  writeFileSync(onlyComments, '# nothing here\n\n');
  const withTerm = join(dir, 'one-term.txt');
  // assembled here so that this file does not contain the term (the export scans this file and would block it)
  writeFileSync(withTerm, ['zz', 'unlikely', 'private', 'term'].join('-') + '\n');
  const outA = fresh();
  const none = run(['--out', outA], missing);
  assert.equal(none.status, 2, `missing list: ${none.stderr}`);
  assert.match(none.stderr, /ERROR export refused: no private terms loaded/);
  assert.ok(!existsSync(outA), 'nothing is written when the export is refused');
  assert.equal(run(['--out', outA], onlyComments).status, 2, 'a list with only comments is as good as none');
  const asked = run(['--out', outA, '--no-names'], missing);
  assert.equal(asked.status, 0, `--no-names: ${asked.stderr}`);
  assert.match(asked.stdout, /private terms NOT checked/, 'the unchecked export says so');
  const normal = run(['--out', fresh()], withTerm);
  assert.equal(normal.status, 0, `a list with a term: ${normal.stderr}`);
  assert.doesNotMatch(normal.stdout, /NOT checked/);
  ok('the command line refuses to export when the private-terms list is missing or empty, unless --no-names says so');
}
{
  // The shipped code carries no internal review labels in its comments: found left over twice on 2026-12-18, after a
  // wording clean-up and again after a narrower guard, so every kind seen is listed below.
  // Checked on comment text only (after "//", "/*" or a leading "*"), so strings and identifiers such as
  // "submit-review-requirement-action" never match. Kinds of label, each found left over once:
  const LABEL_RULES = [
    /\b(?:review|walk)\b[^)\n]{0,24}\bP[0-2]-\d/i, // "(2026-12-01 review, P0-1)", "review-5 P1-2", "live walk 12-03, P1-7"
    /\breview-gate dry run\b/i,
    /\breview-\d+\b/i, // "review-6", "review-3 T19"
    /\b(?:review|audit|attack test|attack matrix)\b,? (?:of )?\d{4}-\d{2}-\d{2}/i, // "(review 2026-12-15, R6)", "(audit 2026-12-01, B6)"
    /\b(?:final|outside|sponsor|architecture) review\b/i,
    /\bfound in review\b/i,
    /\br5\b|\bfault team\b|\bred team L\d/i, // round labels of earlier test teams
    /\bFable attack test\b/i,
    /\bproduction walk\b|\bpanel study\b|\bplan item \d/i,
    /\bR\d{1,2} P[0-2]\b|\baccepted P[0-2]\b|\b[RL]\d{1,2} L\d{2}\b/, // "R10 P2", "(L58, accepted P2)", "R3 L28"
    /§\d/, // section numbers of an internal plan
    /(?:\/\/|\*)\s*(?:[A-Z]\d{1,2}(?:[\/&][A-Z]?\d{1,2})*|S\d & S\d):\s/, // "// J14: ...", "* D1: ...", "// S6 & S7: ..."
    /(?:\/\/|\*)\s*[A-Z]\d{1,2} [A-Z]{2,}/, // "// S6 TOCTOU guard: ..."
    /\(review\s*$|\(review (?:one|two|a|an|the)\b/i, // a "(review" left behind when a label was cut
    /\bred[- ]team\b/i,
    /^\s*\/\/\.\s*$/, // a lone "//." left when a label was cut
  ];
  const commentOf = (l) => { const m = l.match(/(?:\/\/|\/\*)(.*)$|^\s*\*(.*)$/); return m ? (m[1] ?? m[2] ?? '') : ''; };
  const LABEL = { test: (l) => { const c = commentOf(l); return c !== '' && LABEL_RULES.some((r) => r.test(/^\s*\*/.test(l) ? '*' + c : '//' + c)); } };
  const here = fileURLToPath(new URL('..', import.meta.url));
  const walk = (d) => readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(join(d, e.name)) : /\.(m?js|css|html)$/.test(e.name) ? [join(d, e.name)] : []));
  const hits = ['src', join('static', 'ui', 'src')].flatMap((d) => walk(join(here, d))).flatMap((f) => readFileSync(f, 'utf8').split('\n').map((l, i) => (LABEL.test(l) ? `${f.slice(here.length)}:${i + 1}` : null)).filter(Boolean));
  assert.deepEqual(hits, [], `internal review labels in shipped code: ${hits.join(', ')}`);
  for (const bad of ['// (2026-12-01 review, P0-1)', '// (review-5 P1-2: x)', '// (review 2026-12-15, R6).', '// x (review-3 T19: y',
    '   * Formats the final review F3 got', '// (r5 P35, P36)', '// J14: what a role', '   * D1: explain', '// (L58, accepted P2)',
    '/* (course team, design 2026-12-04, plan item 4) */', '// (audit 2026-12-01, B6)', '// vowel signs kept (R10 P2: Hindi)', '// plan §6.3', '// S6 TOCTOU guard: bypass', '// sent (review', '// (review one person', '// does not (red-team', '      //.']) {
    assert.ok(LABEL.test(bad), `the guard catches ${bad}`);
  }
  for (const fine of ['// a P1 bug', "  'submit-review-requirement-action',", '// the review must be longer', '// seen live on 2026-12-01',
    '  const x = { L0: 1 }; // levels', '   * Scoring is credited', '// (reviewed 2026-11-09)', '// the reviewer saw it']) {
    assert.ok(!LABEL.test(fine), `the guard lets through ${fine}`);
  }
  ok('the shipped code has no internal review labels in its comments');
}
console.log('PASS export.public.test.js');
