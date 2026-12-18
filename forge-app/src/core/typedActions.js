/**
 * Department-specific typed actions. Each one takes native-typed inputs (no JSON
 * strings for the LLM to assemble) and is translated into the same constraint
 * objects the generic `submit-constraints` path accepts, so schema checks,
 * admission, identity and arbitration are unchanged.
 */
import { ConcordiaError, Codes } from './errors.js';
import * as S from './schema.js';

const fail = (message, details) => {
  throw new ConcordiaError(Codes.SCHEMA, message, details);
};

/** urgency -> [release_asap horizon hours, weight] */
export const URGENCY = Object.freeze({
  hotfix: [24, 1],
  normal: [72, 0.6],
  low: [168, 0.3],
});

const common = (raw) => ({
  proposalId: S.str(raw, 'proposalId', { max: 80, pattern: /^(prp)_[A-Za-z0-9-]{6,64}$/ }),
  expectedVersion: S.int(raw, 'expectedVersion', { min: 1 }),
  rationale: S.str(raw, 'rationale', { required: false, max: 1000, free: true }) ?? '',
});

/** Release window and urgency (engineering, product, marketing, support, ...). */
export function buildReleaseWindow(raw) {
  const base = common(raw);
  const earliest = S.str(raw, 'earliestIso', { required: false, max: 40 });
  const latest = S.str(raw, 'latestIso', { required: false, max: 40 });
  const urgency = (S.str(raw, 'urgency', { required: false, max: 10 }) ?? 'normal').toLowerCase();
  if (!Object.hasOwn(URGENCY, urgency) && urgency !== 'planned') fail('`urgency` must be one of low, normal, hotfix, planned');
  if (Boolean(earliest) !== Boolean(latest)) fail('give both `earliestIso` and `latestIso`, or neither');
  const constraints = [];
  if (earliest) {
    const a = Date.parse(earliest);
    const b = Date.parse(latest);
    if (Number.isNaN(a) || Number.isNaN(b)) fail('`earliestIso` and `latestIso` must be ISO-8601 times');
    if (!(a < b)) fail('`earliestIso` must be before `latestIso`');
    constraints.push({ kind: 'hard', type: 'release_window', earliest, latest });
  }
  // Hours this department needs after the release and before the deadline (marketing's video, a launch post): the release
  // must leave them. The deadline is latestIso if given, otherwise the Jira due date, so it never moves the deadline order.
  const prep = S.int(raw, 'prepHours', { required: false, min: 1, max: 24 * 60 });
  if (prep) constraints.push({ kind: 'hard', type: 'prep_after_release', prep_hours: prep });
  if (urgency !== 'planned' && S.int(raw, 'bufferHours', { required: false, min: 0, max: 24 * 60 }) != null) fail('`bufferHours` only applies with urgency "planned" (aim for the deadline minus that buffer)');
  if (urgency === 'planned') {
    // Plan toward the deadline: aim for the deadline minus a buffer instead of as soon as possible (Deadline-Aware Scheduling: a release
    // due 12-22 was planned for 11-10).
    const buffer = S.int(raw, 'bufferHours', { required: false, min: 0, max: 24 * 60 }) ?? 48;
    constraints.push({ kind: 'soft', type: 'release_target', buffer_hours: buffer, weight: 0.6 });
  } else {
    const [defaultHorizon, weight] = URGENCY[urgency];
    const horizon = S.int(raw, 'horizonHours', { required: false, min: 1, max: 24 * 60 }) ?? defaultHorizon;
    constraints.push({ kind: 'soft', type: 'release_asap', horizon_hours: horizon, weight });
  }
  return { capability: 'release_window', ...base, constraints };
}

/** Required checks (security, QA, ...), validated against the catalogue. */
export function buildRequiredChecks(raw, catalogue) {
  const base = common(raw);
  const list = [
    ...new Set(
      (S.str(raw, 'checks', { max: 300, free: true }) ?? '')
        .split(',')
        .map((x) => x.trim().toLowerCase())
        .filter(Boolean),
    ),
  ];
  if (list.length === 0) fail('`checks` needs at least one check key');
  const unknown = list.filter((k) => !catalogue.includes(k));
  if (unknown.length) fail(`unknown check(s): ${unknown.join(', ')}. Call list-check-catalogue first`, { catalogue });
  const blocking = S.bool(raw, 'blocking', { fallback: true });
  const constraints = list.map((key) => ({ kind: blocking ? 'hard' : 'soft', type: 'required_check', key, ...(blocking ? {} : { weight: 0.8 }) }));
  return { capability: 'required_checks', ...base, constraints };
}

/** Review duration and privacy checks (legal). */
export function buildReviewRequirement(raw) {
  const base = common(raw);
  const min = S.int(raw, 'minReviewHours', { min: 0, max: 24 * 60 });
  const preferred = S.int(raw, 'preferredReviewHours', { required: false, min: 0, max: 24 * 60 }) ?? min;
  if (preferred < min) fail('`preferredReviewHours` must be at least `minReviewHours`');
  const constraints = [{ kind: 'hard', type: 'review_duration', min_hours: min, preferred_hours: min }];
  if (preferred > min) constraints.push({ kind: 'soft', type: 'review_duration', min_hours: min, preferred_hours: preferred, weight: 1 });
  if (S.bool(raw, 'gdprImpact', { fallback: false })) constraints.push({ kind: 'hard', type: 'required_check', key: 'gdpr_impact_review' });
  if (S.bool(raw, 'dpia', { fallback: false })) constraints.push({ kind: 'hard', type: 'required_check', key: 'dpia' });
  return { capability: 'review_requirement', ...base, constraints };
}

/** The inputs each kind of typed submit accepts: only these are kept in a draft. */
const DRAFT_FIELDS = Object.freeze({
  release_window: ['urgency', 'earliestIso', 'latestIso', 'horizonHours', 'bufferHours', 'prepHours', 'rationale'],
  required_checks: ['checks', 'blocking', 'rationale'],
  review_requirement: ['minReviewHours', 'preferredReviewHours', 'gdprImpact', 'dpia', 'rationale'],
});

export function draftFields(kind, raw) {
  const out = {};
  for (const k of DRAFT_FIELDS[kind] ?? []) if (raw?.[k] !== undefined && raw[k] !== null && raw[k] !== '') out[k] = raw[k];
  return out;
}

/** Same builders the real submit uses, so a draft that validates here submits unchanged. */
export function buildByKind(kind, raw, catalogue) {
  if (kind === 'release_window') return buildReleaseWindow(raw);
  if (kind === 'required_checks') return buildRequiredChecks(raw, catalogue);
  if (kind === 'review_requirement') return buildReviewRequirement(raw);
  return fail(`unknown draft kind ${kind}`);
}
