/**
 * Static manifest <-> code consistency (no Forge CLI needed).
 * Catches: a manifest function whose handler is not exported, an action whose
 * function is missing, a function mapped to the wrong action key.
 * Does NOT replace `forge lint`.
 */
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { ACTION_FUNCTIONS } from '../src/app.js';
import * as index from '../src/index.js';

const text = readFileSync(new URL('../manifest.yml', import.meta.url), 'utf8');
const lines = text.split('\n');

// minimal block reader: items under a top-level module name (2-space indent)
function items(module) {
  const start = lines.findIndex((l) => l === `  ${module}:`);
  assert.ok(start >= 0, `module ${module} missing`);
  const out = [];
  for (let i = start + 1; i < lines.length; i++) {
    if (/^  \S/.test(lines[i]) || /^\S/.test(lines[i])) break;
    out.push(lines[i]);
  }
  return out;
}
const field = (block, key) => block.map((l) => l.match(new RegExp(`^\\s+(?:- )?${key}:\\s*"?([^"\\s]+)"?\\s*$`))).find(Boolean)?.[1];

// functions: key -> handler
const fnBlock = items('function');
const handlers = {};
for (let i = 0; i < fnBlock.length; i++) {
  const k = fnBlock[i].match(/- key:\s*(\S+)/)?.[1];
  if (k) handlers[k] = fnBlock[i + 1]?.match(/handler:\s*"?([^"\s]+)"?/)?.[1];
}
let checks = 0;
for (const [key, handler] of Object.entries(handlers)) {
  const [file, exp] = handler.split('.');
  if (file === 'index') {
    assert.equal(typeof index[exp], 'function', `manifest function ${key} -> index.${exp} is not exported`);
  } else {
    // other entry files import packages that are only installed with `npm install`, so check the source instead
    const src = readFileSync(new URL(`../src/${file}.js`, import.meta.url), 'utf8');
    assert.match(src, new RegExp(`export const ${exp}\\b`), `manifest function ${key} -> ${file}.${exp} is not exported`);
  }
  checks++;
}

// every action points at a declared function that maps to its own key
const actionBlock = items('action');
let current;
const actions = {};
for (const l of actionBlock) {
  const k = l.match(/^\s+- key:\s*(\S+)/)?.[1];
  if (k) current = actions[k] = {};
  const f = l.match(/^\s{6}function:\s*(\S+)/)?.[1];
  if (f && current) current.function = f;
}
for (const [actionKey, { function: fn }] of Object.entries(actions)) {
  assert.ok(fn, `action ${actionKey} has no function`);
  assert.ok(handlers[fn], `action ${actionKey}: function ${fn} not declared`);
  assert.equal(ACTION_FUNCTIONS[fn], actionKey, `function ${fn} is wired to ${ACTION_FUNCTIONS[fn]}, manifest says ${actionKey}`);
  checks++;
}
assert.equal(Object.keys(actions).length, Object.keys(ACTION_FUNCTIONS).length, 'action count differs from code');

// rovo:mcp tools and agent actions must reference declared actions
const known = new Set(Object.keys(actions));
for (const mod of ['rovo:mcp', 'rovo:agent']) {
  for (const l of items(mod)) {
    const m = l.match(/^\s+- (\S+-action)\s*$/);
    if (m) {
      assert.ok(known.has(m[1]), `${mod} references unknown action ${m[1]}`);
      checks++;
    }
  }
}

// workflow validators point at declared, exported functions
for (const l of items('jira:workflowValidator')) {
  const f = l.match(/^\s+function:\s*(\S+)/)?.[1];
  if (f) {
    assert.ok(handlers[f], `workflow validator function ${f} not declared`);
    assert.equal(typeof index[handlers[f].split('.')[1]], 'function', `workflow validator ${f} handler is not exported`);
    checks++;
  }
}
assert.ok(items('jira:workflowValidator').some((l) => /function:/.test(l)), 'the manifest declares at least one workflow validator');

// other declared handlers
for (const key of ['handleUiResolver', 'handleSweeper', 'handleMigrate']) assert.ok(handlers[key], `${key} not declared`);

// limits that `forge lint` enforces (found the hard way): names <= 30, descriptions <= 255
for (const [i, l] of lines.entries()) {
  const m = l.match(/^\s*(?:- )?(name|description|title):\s*"([^"]*)"\s*$/);
  if (!m) continue;
  const [, field, value] = m;
  assert.ok(value.length <= 255, `manifest.yml:${i + 1} ${field} is ${value.length} characters (max 255)`);
  if (field === 'name') assert.ok(value.length <= 30, `manifest.yml:${i + 1} name "${value}" is ${value.length} characters (max 30)`);
  checks++;
}

// forge lint (2026-11-22, found when deploying C19): an action may declare at most 10 inputs
{
  const src = lines.join('\n');
  for (const block of src.split(/\n    - key: /).slice(1)) {
    const key = block.split('\n')[0].trim();
    const at = block.indexOf('\n      inputs:\n');
    if (at < 0) continue;
    const inputs = (block.slice(at).match(/\n        [A-Za-z][A-Za-z0-9_]*:\n/g) ?? []).length;
    assert.ok(inputs <= 10, `${key} declares ${inputs} inputs (forge lint allows at most 10)`);
    checks++;
  }
}

// rovo:skill (2026-12-01): the folder and the file agree (Forge's published rules), and a skill never gives an agent an
// action the agent does not already list.
{
  const src = lines.join('\n');
  const section = (name) => (src.split(`\n  ${name}:\n`)[1] ?? '').split(/\n {0,2}(?=[#\w])/)[0];
  const entries = (text) => `\n${text}`.split(/\n    - key: /).slice(1);
  const list = (block, name) => (block.match(new RegExp(`\\n\\s*${name}:\\n((?:\\s+- [\\w-]+\\n?)+)`))?.[1] ?? '').match(/[\w-]+(?=\s*(?:\n|$))/g) ?? [];
  const skills = entries(section('rovo:skill'));
  assert.ok(skills.length >= 1, 'at least one rovo:skill');
  const agents = entries(section('rovo:agent'));
  assert.equal(agents.length, 5); // four role agents and the chair agent (owner ruling 2026-12-18)
  for (const block of skills) {
    const key = block.split('\n')[0].trim();
    const dir = block.match(/\n\s*dir: (\S+)/)?.[1];
    const tools = list(block, 'tools');
    assert.ok(tools.length, `${key} lists its tools`);
    for (const t of tools) assert.ok(actions[t], `${key}: unknown action ${t}`);
    const md = readFileSync(new URL(`../${dir}/SKILL.md`, import.meta.url), 'utf8');
    const front = md.split('---')[1];
    const field = (n) => front.match(new RegExp(`^${n}: (.+)$`, 'm'))?.[1]?.trim();
    assert.equal(field('name'), dir.split('/').at(-1), `${key}: SKILL.md name equals its folder`);
    assert.match(field('name'), /^[a-z0-9]+(-[a-z0-9]+)*$/);
    assert.ok(field('name').length <= 55 && field('description').length <= 1024, `${key}: name and description lengths`);
    assert.deepEqual(field('allowed-tools').split(' ').sort(), [...tools].sort(), `${key}: allowed-tools equals the declared tools`);
    assert.ok(md.split('\n').length <= 500);
    for (const agent of agents) {
      if (!list(agent, 'skills').includes(key)) continue;
      const own = list(agent, 'actions');
      assert.deepEqual(tools.filter((t) => !own.includes(t)), [], `${agent.split('\n')[0]} would gain actions through ${key}`);
    }
    checks += tools.length;
  }
  assert.equal(agents.filter((a) => list(a, 'skills').length).length, 4, 'every agent uses a skill');
  // app.rovo (required from 2027-01-05 for apps with rovo:mcp or rovo:skill) is declared since Forge CLI 16.0.0 (2026-12-05).
  assert.match(src, /\napp:\n(?:  .*\n)*?  rovo:\n    tag: concord\n    description: "[^"]+"\n    keywords: \[[^\]]+\]\n/);
  // The README must not contradict it (it said "does not declare app.rovo" for five days after the manifest did, found 2026-12-06).
  const readme = readFileSync(new URL('../README.md', import.meta.url), 'utf8');
  assert.doesNotMatch(readme, /does not declare `app\.rovo`/, 'README says app.rovo is not declared');
  assert.match(readme, /declares `app\.rovo`/, 'README states that the manifest declares app.rovo');
  checks += 2;
}

// "Runs on Atlassian": the manifest asks for no permission to reach another host, and nothing in the source names a way to do it.
// Found by the red-team review of 2026-12-06: no test said so, and the release gate that watched it read only committed history.
{
  const permissionsBlock = text.split(/^permissions:\s*$/m)[1]?.split(/^\S/m)[0] ?? '';
  assert.match(permissionsBlock, /^\s+scopes:\s*$/m, 'could not read the permissions block of manifest.yml');
  assert.doesNotMatch(permissionsBlock, /^\s+(?:external|remotes|egress|fetch|backend)\s*:/m, 'manifest.yml asks for an external or remote permission');
  assert.doesNotMatch(text, /^(?:remotes|egress)\s*:/m, 'manifest.yml declares a remote');
  const network = [
    /\bfetch\b/, /\bXMLHttpRequest\b/, /\bWebSocket\b/, /\bEventSource\b/, /\bsendBeacon\b/, /\brequestConfluence\b/, /\binvokeRemote\b/,
    /from\s+['"](?:node:)?(?:https?|http2|net|dns|tls|dgram)['"]/, /require\(\s*['"](?:node:)?(?:https?|http2|net|dns|tls|dgram)['"]\s*\)/,
  ];
  const hits = [];
  const scanned = [];
  for (const root of ['src', 'static/ui/src']) {
    for (const rel of readdirSync(new URL(`../${root}/`, import.meta.url), { recursive: true }).filter((f) => f.endsWith('.js')).sort()) {
      scanned.push(`${root}/${rel}`);
      readFileSync(new URL(`../${root}/${rel}`, import.meta.url), 'utf8').split('\n').forEach((line, i) => {
        if (/^\s*(?:\/\/|\/\*|\*)/.test(line)) return; // a comment may talk about them
        for (const re of network) if (re.test(line)) hits.push(`${root}/${rel}:${i + 1} ${line.trim().slice(0, 80)}`);
      });
    }
  }
  assert.ok(scanned.length >= 10 && scanned.includes('static/ui/src/panel.js'), `the egress scan read too few files (${scanned.length})`);
  assert.deepEqual(hits, [], 'the source names a way to reach another host');
  for (const rel of ['index.html', 'styles.css']) {
    assert.doesNotMatch(readFileSync(new URL(`../static/ui/src/${rel}`, import.meta.url), 'utf8'), /https?:\/\//, `static/ui/src/${rel} loads something from another host`);
  }
  checks += 4;
}

// The agent counts the docs give follow the manifest (review-gate dry run 2026-12-18: the chair agent added with
// meeting v2 left the READMEs at four agents and every action count two short).
{
  const L = text.split('\n'); const start = L.indexOf('  rovo:agent:'); const perAgent = {}; let cur = null; let inActions = false;
  for (let j = start + 1; j < L.length && !/^  \S/.test(L[j]); j += 1) {
    const l = L[j]; const k = l.match(/^    - key: (\S+)/); const nm = l.match(/^      name: "([^"]+)"/);
    if (k) { cur = k[1]; inActions = false; continue; }
    if (nm) { perAgent[nm[1]] = 0; cur = nm[1]; continue; }
    if (/^      actions:/.test(l)) { inActions = true; continue; }
    if (/^      \S/.test(l)) inActions = false;
    if (inActions && /^        - \S/.test(l)) perAgent[cur] += 1;
  }
  const agents = Object.keys(perAgent).length;
  assert.ok(agents >= 4, `read too few rovo:agent modules (${agents})`);
  const appReadme = readFileSync(new URL('../README.md', import.meta.url), 'utf8');
  const rootReadme = readFileSync(new URL('../../README.md', import.meta.url), 'utf8');
  for (const [name, n] of Object.entries(perAgent)) assert.ok(appReadme.includes(`| ${name} | ${n} |`), `forge-app/README.md agent table: "${name}" has ${n} actions in manifest.yml`);
  assert.ok(appReadme.includes(`manifest.yml     ${agents} rovo:agent,`), `forge-app/README.md project layout: ${agents} rovo:agent`);
  assert.ok(rootReadme.includes(`\`${agents} Rovo agents\``), `README.md: ${agents} Rovo agents`);
  assert.doesNotMatch(rootReadme, new RegExp(`\\b(?!${agents}\\b)\\d+ Rovo agents`), 'README.md names another number of Rovo agents');
  checks += 3 + agents;
}

console.log(`PASS manifest.test.js (${checks} references checked, ${Object.keys(actions).length} actions)`);
