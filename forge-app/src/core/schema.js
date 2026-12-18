/**
 * Input validation for every tool. Agents and MCP clients are untrusted:
 * everything is checked here before it reaches the service or the arbiter.
 */
import { ConcordiaError, Codes } from './errors.js';
import { admitFreeText } from './admission.js';
import { DEFAULT_REGISTRY } from './departments.js';

/** Default department keys. Parsers take the live registry's keys as `depts`. */
export const DEPTS = Object.freeze([...DEFAULT_REGISTRY.keys]);
const ISSUE_KEY = /^[A-Z][A-Z0-9_]{1,9}-\d{1,7}$/;
const ID = /^(prp|arb|sig|evt)_[A-Za-z0-9-]{6,64}$/;
const MAX_CONSTRAINTS = 20;

const fail = (message, details) => {
  throw new ConcordiaError(Codes.SCHEMA, message, details);
};

export function str(obj, key, { required = true, max = 500, pattern, free = false } = {}) {
  const v = obj?.[key];
  if (v === undefined || v === null || v === '') {
    if (required) fail(`\`${key}\` is required`);
    return undefined;
  }
  if (typeof v !== 'string') fail(`\`${key}\` must be a string`);
  const t = v.trim();
  // Spaces alone are no answer: a required reason of "   " was accepted (final review judge P2).
  if (!t && required) fail(`\`${key}\` is required`);
  if (t.length > max) fail(`\`${key}\` exceeds ${max} characters`);
  if (pattern && !pattern.test(t)) fail(`\`${key}\` has an invalid format`);
  if (!free) return t;
  // Only a summary keeps its line breaks: in any other field a line break could fake a separate Concordia paragraph in the
  // app's own Jira comment (red team 2026-11-09).
  const admitted = admitFreeText(key === 'summary' ? t : t.replace(/[\r\n\v\f\u0085\u2028\u2029]+/g, ' '), key).text;
  if (admitted.length > max) fail(`\`${key}\` is too long once personal data is masked (max ${max} characters)`);
  return admitted;
}

export function int(obj, key, { required = true, min = 0, max = Number.MAX_SAFE_INTEGER } = {}) {
  let v = obj?.[key];
  if (v === undefined || v === null || v === '') {
    if (required) fail(`\`${key}\` is required`);
    return undefined;
  }
  if (typeof v === 'string' && /^\d+$/.test(v)) v = Number(v);
  if (!Number.isInteger(v) || v < min || v > max) fail(`\`${key}\` must be an integer in [${min}, ${max}]`);
  return v;
}

/** LLM-friendly boolean: true/false, "true"/"false", "yes"/"no". */
export function bool(obj, key, { required = false, fallback = false } = {}) {
  const v = obj?.[key];
  if (v === undefined || v === null || v === '') {
    if (required) fail(`\`${key}\` is required`);
    return fallback;
  }
  if (typeof v === 'boolean') return v;
  const t = String(v).trim().toLowerCase();
  if (['true', 'yes', '1'].includes(t)) return true;
  if (['false', 'no', '0'].includes(t)) return false;
  return fail(`\`${key}\` must be true or false`);
}

function dept(obj, key = 'dept', depts = DEPTS) {
  const d = str(obj, key, { max: 20 })?.toLowerCase();
  if (!depts.includes(d)) fail(`\`${key}\` must be one of ${depts.join(', ')}`);
  return d;
}

function deptList(obj, key, depts = DEPTS, { preserveOrder = false } = {}) {
  const raw = str(obj, key, { max: 200 });
  const list = [...new Set(raw.split(',').map((s) => s.trim().toLowerCase()).filter(Boolean))];
  if (list.length < 2) fail(`\`${key}\` needs at least two departments (comma-separated)`);
  for (const d of list) if (!depts.includes(d)) fail(`unknown department \`${d}\``);
  return preserveOrder ? list : list.sort((a, b) => depts.indexOf(a) - depts.indexOf(b));
}

/** Latest time accepted. A value far outside the calendar is stored and then breaks every screen that prints it. */
const MAX_MINUTE = Date.UTC(2100, 0, 1) / 60000;

/** Accept unix minutes or an ISO-8601 string (LLMs prefer ISO). */
function time(v, path) {
  const inRange = (m) => (m >= 0 && m <= MAX_MINUTE ? m : fail(`${path} is outside the supported dates`));
  if (typeof v === 'number' && Number.isInteger(v)) return inRange(v);
  if (typeof v === 'string') {
    const ms = Date.parse(v);
    if (!Number.isNaN(ms)) return inRange(Math.floor(ms / 60000));
  }
  return fail(`${path} must be an ISO-8601 time or unix minutes`);
}

function hours(v, path) {
  if (!Number.isInteger(v) || v < 0 || v > 24 * 60) fail(`${path} must be an integer number of hours`);
  return v;
}

/**
 * Parse the `constraintsJson` string an agent sends into the arbiter's format.
 * @returns {Array<Record<string, unknown>>}
 */
export function parseConstraints(json) {
  let arr;
  try {
    arr = typeof json === 'string' ? JSON.parse(json) : json;
  } catch {
    fail('`constraintsJson` is not valid JSON');
  }
  if (!Array.isArray(arr) || arr.length === 0) fail('`constraintsJson` must be a non-empty JSON array');
  if (arr.length > MAX_CONSTRAINTS) fail(`at most ${MAX_CONSTRAINTS} constraints per department`);

  return arr.map((c, i) => {
    const p = `constraints[${i}]`;
    if (typeof c !== 'object' || c === null) fail(`${p} must be an object`);
    if (c.kind !== 'hard' && c.kind !== 'soft') fail(`${p}.kind must be "hard" or "soft"`);
    const weight = c.weight === undefined ? 1 : c.weight;
    if (typeof weight !== 'number' || !(weight > 0 && weight <= 1)) fail(`${p}.weight must be in (0, 1]`);
    const base = { kind: c.kind, weight };
    switch (c.type) {
      case 'required_check':
        return { ...base, type: c.type, key: str(c, 'key', { max: 60, pattern: /^[a-z0-9_]+$/, free: true }) };
      case 'release_window':
        return { ...base, type: c.type, earliest: time(c.earliest, `${p}.earliest`), latest: time(c.latest, `${p}.latest`) };
      case 'release_asap':
        return { ...base, type: c.type, horizon_hours: hours(c.horizon_hours ?? 48, `${p}.horizon_hours`) };
      case 'release_target':
        return { ...base, type: c.type, buffer_hours: hours(c.buffer_hours ?? 48, `${p}.buffer_hours`) };
      case 'prep_after_release':
        return { ...base, type: c.type, prep_hours: hours(c.prep_hours, `${p}.prep_hours`) };
      case 'review_duration':
        return {
          ...base,
          type: c.type,
          min_hours: hours(c.min_hours ?? 0, `${p}.min_hours`),
          preferred_hours: hours(c.preferred_hours, `${p}.preferred_hours`),
        };
      default:
        return fail(`${p}.type must be one of required_check, release_window, release_asap, release_target, prep_after_release, review_duration`);
    }
  });
}

export function parseCreateProposal(raw, depts = DEPTS) {
  const sequential = bool(raw, 'sequential', { fallback: false });
  const title = str(raw, 'title', { max: 200, free: true });
  const summary = str(raw, 'summary', { required: false, max: 2000, free: true }) ?? '';
  // Title and summary are shown one after the other, so they are also checked as one text: an instruction split across
  // the two fields is refused like one written in either (r5 red team E09). Personal data was already masked per field.
  if (summary) admitFreeText(`${title} ${summary}`, 'title and summary');
  return {
    issueKey: str(raw, 'issueKey', { max: 20, pattern: ISSUE_KEY }),
    title,
    summary,
    requiredDepts: deptList(raw, 'requiredDepts', depts, { preserveOrder: sequential }),
    collectDeadlineMinutes: int(raw, 'collectDeadlineMinutes', { required: false, min: 1, max: 7 * 24 * 60 }),
    sequential,
  };
}

export function parseSubmitConstraints(raw, depts = DEPTS) {
  return {
    proposalId: str(raw, 'proposalId', { max: 80, pattern: ID }),
    dept: dept(raw, 'dept', depts),
    constraints: parseConstraints(raw?.constraintsJson),
    expectedVersion: int(raw, 'expectedVersion', { min: 1 }),
    rationale: str(raw, 'rationale', { required: false, max: 1000, free: true }) ?? '',
  };
}

const REQUEST_ID = /^req_[A-Za-z0-9-]{6,64}$/;
const HANDOVER = /^([a-z0-9_]{1,60}):([a-z][a-z0-9_]{1,19})>([a-z][a-z0-9_]{1,19})$/;

function optionalDeptList(obj, key, depts) {
  const raw = str(obj, key, { required: false, max: 200 });
  if (!raw) return [];
  const list = [...new Set(raw.split(',').map((x) => x.trim().toLowerCase()).filter(Boolean))];
  for (const d of list) if (!depts.includes(d)) fail(`unknown department \`${d}\``);
  return list;
}

/** "pen_test:security>qa, dpia:legal>security" */
function handoverList(obj, key) {
  const raw = str(obj, key, { required: false, max: 400 });
  if (!raw) return [];
  const items = raw.split(',').map((x) => x.trim().toLowerCase()).filter(Boolean);
  if (items.length > 5) fail('at most 5 handovers per scope change');
  return items.map((it) => {
    const m = HANDOVER.exec(it);
    if (!m) fail(`handover \`${it}\` must look like check:fromDept>toDept`);
    return { check: m[1], from: m[2], to: m[3] };
  });
}

export const RESERVED_ACCOUNT_IDS = Object.freeze(new Set([
  'system',
  'anonymous',
  'unknown',
  'placeholder',
  'none',
  'null',
  'undefined',
  'admin',
  'administrator',
  'root',
  'concordia',
  'bot',
  'service',
  'daemon',
  'nobody',
  'dummy',
  'void',
  'empty',
  'nan',
  '[object object]',
]));

const ACCOUNT_ID = /^[A-Za-z0-9:_-]{3,128}$/;

export function validateAccountId(v, key = 'accountId', { required = true } = {}) {
  if (v === undefined || v === null || v === '') {
    if (required) fail(`\`${key}\` is required`);
    return undefined;
  }
  if (typeof v !== 'string') fail(`\`${key}\` must be a string`);
  const t = v.trim();
  if (t === '') {
    if (required) fail(`\`${key}\` is required`);
    return undefined;
  }
  if (RESERVED_ACCOUNT_IDS.has(t.toLowerCase())) {
    fail(`\`${key}\` cannot be a reserved system account or placeholder`);
  }
  if (t.length < 3 || t.length > 128) {
    fail(`\`${key}\` must be between 3 and 128 characters`);
  }
  if (!ACCOUNT_ID.test(t) || !/[A-Za-z0-9]/.test(t)) {
    fail(`\`${key}\` has an invalid format`);
  }
  return t;
}

export function parseMember(raw, depts = DEPTS) {
  return { accountId: validateAccountId(raw?.accountId, 'accountId'), dept: dept(raw, 'dept', depts) };
}

export function parseAccount(raw) {
  return { accountId: validateAccountId(raw?.accountId, 'accountId') };
}

export const CLOCK_PRESETS = Object.freeze({
  demo: { collectMinutes: 30, signoffMinutes: 15, scopeMinutes: 15 },
  business: { collectMinutes: 48 * 60, signoffMinutes: 24 * 60, scopeMinutes: 8 * 60 },
});

/** Response windows for the whole site: a preset or three custom values (5 minutes to 14 days each). */
export function parseClock(raw) {
  const preset = str(raw, 'preset', { required: false, max: 20, pattern: /^(demo|business)$/ });
  if (preset) return { preset, ...CLOCK_PRESETS[preset] };
  const w = (k) => int(raw, k, { required: true, min: 5, max: 14 * 24 * 60 });
  return { preset: 'custom', collectMinutes: w('collectMinutes'), signoffMinutes: w('signoffMinutes'), scopeMinutes: w('scopeMinutes') };
}

/** Hand my role to someone while I am away. Administrators may set it for another person with `fromAccountId`. */
export function parseSetDelegate(raw) {
  if (raw !== undefined && raw !== null && (typeof raw !== 'object' || Array.isArray(raw))) fail('the request must be an object');
  const toKey = (raw && 'to' in raw && !('toAccountId' in raw)) ? 'to' : 'toAccountId';
  const fromKey = (raw && 'from' in raw && !('fromAccountId' in raw)) ? 'from' : 'fromAccountId';
  const toVal = raw?.[toKey];
  const fromVal = raw?.[fromKey];

  const toAccountId = validateAccountId(toVal, toKey, { required: true });
  const fromAccountId = (fromVal !== undefined && fromVal !== null && fromVal !== '')
    ? validateAccountId(fromVal, fromKey, { required: false })
    : undefined;
  const hours = int(raw, 'hours', { required: false, min: 1, max: 30 * 24 }) ?? 72;

  return {
    toAccountId,
    fromAccountId,
    hours,
  };
}

export const parseDelegate = parseSetDelegate;

/** Evidence for a required check: a link to where the result can be seen (a ticket, a report, a build), https only. */
export function parseEvidence(raw) {
  const url = str(raw, 'url', { max: 500 });
  // The web-address parser silently drops tabs and line breaks, so `AKIA<TAB>…` would pass the gate in pieces and be
  // stored joined (red team r4-1 E04): refuse any blank or control character, then gate what is actually stored.
  let u;
  try { u = new URL(url); } catch { fail('`url` must be a full web address'); }
  if (/[\s\p{Cc}\p{Cf}]/u.test(url)) fail('`url` must not contain spaces, tabs, line breaks or hidden characters');
  if (u.protocol !== 'https:') fail('`url` must start with https://');
  if (u.username || u.password) fail('`url` must not contain a user name or password');
  if (/^(localhost|.*\.local|.*\.internal)$/i.test(u.hostname) || /^\d+\.\d+\.\d+\.\d+$/.test(u.hostname) || u.hostname.includes(':')) fail('`url` must be a public web address, not an IP address or a local host name');
  // Links that are themselves a key (webhooks, signed storage links) would be posted word for word into a Jira comment.
  if (/(^|\.)(hooks\.slack\.com|discord(app)?\.com|webhook\.office\.com|outlook\.office\.com)$/i.test(u.hostname) && /\/(services|api\/webhooks|webhook)/i.test(u.pathname)) fail('`url` is a webhook address, which works as a password: link to the report instead');
  for (const k of u.searchParams.keys()) if (/^(sig|signature|x-amz-signature|x-amz-credential|x-goog-signature|x-goog-credential|token|access_token|code|key|api_key|apikey|secret|password|sv)$/i.test(k)) fail(`\`url\` carries a credential (${k.slice(0, 20)}=…): link to a page that needs a sign-in instead`);
  // The same gate as every other free text (no secrets, no hidden instructions), on the text typed, on the address as it
  // is stored, and on that address with its %-escapes undone, so an escaped key or e-mail cannot slip through.
  const stored = u.toString();
  let decoded = stored;
  try { decoded = decodeURIComponent(stored); } catch { /* a broken escape: the stored and typed forms are still gated */ }
  for (const form of new Set([url, stored, decoded])) {
    if (admitFreeText(form, 'url').text !== form) fail('`url` contains personal data and cannot be kept');
  }
  return { ...parseProposalRef(raw), check: str(raw, 'check', { max: 60, pattern: /^[a-z0-9_]+$/ }), url: stored, note: str(raw, 'note', { required: false, max: 300, free: true }) ?? '' };
}

export function parseWithdraw(raw) {
  return { ...parseProposalRef(raw), reason: str(raw, 'reason', { max: 300, free: true }) };
}

export const DRAFT_KINDS = Object.freeze(['release_window', 'required_checks', 'review_requirement']);

export function parseDraftRef(raw) {
  const kind = str(raw, 'kind', { max: 30, pattern: /^[a-z_]+$/ });
  if (!DRAFT_KINDS.includes(kind)) fail(`\`kind\` must be one of ${DRAFT_KINDS.join(', ')}`);
  return { ...parseProposalRef(raw), kind };
}

export function parseUserQuery(raw) {
  return { query: str(raw, 'query', { max: 50, free: true }) };
}

export function parseIssueRef(raw) {
  return { issueKey: str(raw, 'issueKey', { max: 20, pattern: ISSUE_KEY }) };
}

export function parseProposeScope(raw, depts = DEPTS) {
  return {
    proposalId: str(raw, 'proposalId', { max: 80, pattern: ID }),
    expectedVersion: int(raw, 'expectedVersion', { min: 1 }),
    add: optionalDeptList(raw, 'addDepts', depts),
    remove: optionalDeptList(raw, 'removeDepts', depts),
    handover: handoverList(raw, 'handover'),
    reason: str(raw, 'reason', { max: 500, free: true }),
    dept: str(raw, 'dept', { required: false, max: 20 }),
  };
}

export function parseAckScope(raw) {
  const decision = str(raw, 'decision', { max: 10 })?.toLowerCase();
  if (decision !== 'ack' && decision !== 'reject') fail('`decision` must be "ack" or "reject"');
  return {
    proposalId: str(raw, 'proposalId', { max: 80, pattern: ID }),
    decision,
    reason: str(raw, 'reason', { required: decision === 'reject', max: 500, free: true }) ?? '',
    dept: str(raw, 'dept', { required: false, max: 20 }),
  };
}


export function parseAsk(raw, depts = DEPTS) {
  return {
    proposalId: str(raw, 'proposalId', { max: 80, pattern: ID }),
    fromDept: dept(raw, 'fromDept', depts),
    toDept: dept(raw, 'toDept', depts),
    question: str(raw, 'question', { max: 1000, free: true }),
  };
}

export function parseAnswer(raw) {
  return {
    requestId: str(raw, 'requestId', { max: 80, pattern: REQUEST_ID }),
    answer: str(raw, 'answer', { max: 1000, free: true }),
  };
}

export function parseProposalRef(raw) {
  return { proposalId: str(raw, 'proposalId', { max: 80, pattern: ID }) };
}

export function parseContextQuery(raw) {
  return parseProposalRef(raw);
}

export function parseDeptQuery(raw, depts = DEPTS) {
  return { dept: dept(raw, 'dept', depts) };
}

export function parseSignOff(raw, depts = DEPTS) {
  const decision = str(raw, 'decision', { max: 10 })?.toLowerCase();
  if (decision !== 'ack' && decision !== 'reject') fail('`decision` must be "ack" or "reject"');
  const out = {
    proposalId: str(raw, 'proposalId', { max: 80, pattern: ID }),
    solutionId: str(raw, 'solutionId', { max: 40, pattern: /^s\d{3}-r\d+(-[0-9a-z]{1,12})?$/ }),
    dept: dept(raw, 'dept', depts),
    decision,
    reason: str(raw, 'reason', { required: decision === 'reject', max: 1000, free: true }) ?? '',
    expectedVersion: int(raw, 'expectedVersion', { min: 1 }),
    newConstraints: undefined,
  };
  if (decision === 'reject') {
    if (raw?.newConstraintsJson === undefined || raw?.newConstraintsJson === '') {
      fail('a reject must include `newConstraintsJson` (the revised constraints) — or ask a person to escalate it from the panel');
    }
    out.newConstraints = parseConstraints(raw.newConstraintsJson);
  }
  return out;
}

export function parseEscalation(raw) {
  return { ...parseProposalRef(raw), reason: str(raw, 'reason', { max: 1000, free: true }) };
}

export function parseEscalationDecision(raw) {
  const decision = str(raw, 'decision', { max: 10 })?.toLowerCase();
  if (!['approve', 'reject', 'reopen'].includes(decision)) fail('`decision` must be "approve", "reject" or "reopen"');
  return { ...parseProposalRef(raw), decision, reason: str(raw, 'reason', { max: 1000, free: true }) };
}
