/** The export gate must find a private term, a home path, a personal address or a document link that is disguised with invisible, direction-control or combining characters, or look-alike letters. */
import assert from 'node:assert/strict';
process.env.EXPORT_PRIVATE_TERMS_FILE = '/dev/null';
const { scanText } = await import('../scripts/export-public.mjs');
const TERMS = ['handle-xyz'];
const hit = (text, kind) => assert.ok(scanText(text, TERMS).some((f) => f.kind === kind), `${kind} not found in ${JSON.stringify(text)}`);
const hide = ['\u200E', '\u200F', '\u202A', '\u202E', '\u2062', '\uFE0F', '\u{E0020}', '\u180E', '\u3164', '\u061C', '\u00AD', '\u200B'];
for (const c of hide) {
  hit(`owner: hand${c}le-xyz`, 'private term');
  hit(`cd /Us${c}ers/someone`, 'personal home-directory path');
  hit(`mail someone@gma${c}il.com`, 'personal e-mail address');
}
hit('owner: h\u0301andle-xyz', 'private term'); // an accent on a letter
hit('owner: h\u0430ndle-xyz', 'private term'); // a Cyrillic "a"
const host = ['d\u200Eocs', 'google', 'com'].join('.'); // built in pieces: the real export gate scans this file
hit(`https://${host}/document/d/${'1AbCdEfGhIjKlMnOpQrStUvWxYz'}`, 'private document link');
// escapes a person can undo: every spelling is built in pieces because the real export gate scans this file as well
const slash = ['%2', 'F'].join('');
hit(`cd ${slash}Us${'e'}rs${slash}someone`, 'personal home-directory path');
hit(`cd &#${'47'};Users&#x2F;someone`, 'personal home-directory path');
hit(`mail someone@gmail[${'.'}]com`, 'personal e-mail address');
hit(['mail someone@', ' gma', 'il . c', 'om'].join(''), 'personal e-mail address');
hit(['mail someone[a', 't]gma', 'il(do', 't)com'].join(''), 'personal e-mail address');
assert.ok(scanText('owner: handle-\nxyz', TERMS).some((f) => f.kind === 'private term'), 'a term split over two lines');
assert.equal(scanText('50% off and &amp; more, a [dot] here, 100%25 sure', TERMS).length, 0, 'ordinary escapes stay clean');
assert.equal(scanText('GET /users/search and contact: support@example.com', TERMS).length, 0, 'ordinary text stays clean');
console.log('PASS export.disguise.test.js');
