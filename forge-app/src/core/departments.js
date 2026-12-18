/**
 * Department registry: which departments exist, which Jira group maps to each,
 * how much weight they carry in arbitration, whether their ACK needs a human,
 * and which typed submit actions (capabilities) they may use.
 *
 * Adding a department is adding one entry here (or passing `departments` to the
 * app); no other code changes. Finance is not in the default list because a
 * budget cap needs a constraint type the arbiter does not have yet.
 */
import { ConcordiaError, Codes } from './errors.js';

export const CAPABILITIES = Object.freeze(['release_window', 'required_checks', 'review_requirement']);

export const DEFAULT_DEPARTMENTS = Object.freeze([
  { key: 'product', name: 'Product', nameZh: '產品', group: 'concordia-product', weight: 1, humanConfirm: false, can: ['release_window', 'required_checks'] },
  { key: 'engineering', name: 'Engineering', nameZh: '工程', group: 'concordia-eng', weight: 1, humanConfirm: false, ships: true, can: ['release_window'] },
  { key: 'qa', name: 'QA', nameZh: '品保', group: 'concordia-qa', weight: 1, humanConfirm: false, can: ['required_checks'] },
  { key: 'security', name: 'Security', nameZh: '資安', group: 'concordia-sec', weight: 1, humanConfirm: false, can: ['required_checks'] },
  { key: 'legal', name: 'Legal', nameZh: '法務', group: 'concordia-legal', weight: 1, humanConfirm: true, can: ['review_requirement'] },
  { key: 'marketing', name: 'Marketing', nameZh: '行銷', group: 'concordia-marketing', weight: 1, humanConfirm: false, watchAll: true, prepAfterRelease: true, prepTitle: 'Marketing launch & post-release preparation', can: ['release_window', 'required_checks'] },
  { key: 'support', name: 'Support & Ops', nameZh: '客服營運', group: 'concordia-support', weight: 1, humanConfirm: false, watchAll: true, can: ['release_window', 'required_checks'] },
]);

const KEY = /^[a-z][a-z0-9_]{1,19}$/;
const GROUP = /^[A-Za-z0-9][A-Za-z0-9 _.-]{1,59}$/;

/** What a role does beyond signing. A trait that is not declared is off. */
const FLAGS = Object.freeze(['crossReview', 'coordinator', 'lead', 'publisher', 'releaseOwner', 'ships', 'prepAfterRelease']);
const traitsOf = (d) => ({
  ...Object.fromEntries(FLAGS.map((flag) => [flag, Boolean(d[flag])])),
  prepTitle: d.prepTitle ?? null,
  supplies: Object.freeze((d.supplies ?? []).map((s) => Object.freeze({ key: s.key, label: s.label ?? s.key, agentSeat: Boolean(s.agentSeat) }))),
});

/** Validate a department list and return lookups. Throws a SCHEMA error on a bad list. */
export function createRegistry(list = DEFAULT_DEPARTMENTS) {
  const bad = (m) => {
    throw new ConcordiaError(Codes.SCHEMA, `invalid department registry: ${m}`);
  };
  if (!Array.isArray(list) || list.length < 2) bad('needs at least two departments');
  const keys = new Set();
  const groups = new Set();
  const byKey = new Map();
  for (const d of list) {
    if (!KEY.test(d?.key ?? '')) bad(`department key ${JSON.stringify(d?.key)} must match ${KEY}`);
    if (d?.key === 'chair') bad('department key "chair" is the AI chair\'s own meeting seat: choose another key'); // meetingModel.js AI_CHAIR (red-team round 2, P2)
    if (keys.has(d.key)) bad(`duplicate key ${d.key}`);
    if (!GROUP.test(d.group ?? '')) bad(`department ${d.key} needs a Jira group name`);
    if (groups.has(d.group)) bad(`group ${d.group} is mapped twice`);
    const weight = d.weight ?? 1;
    if (!(typeof weight === 'number' && weight > 0 && weight <= 10)) bad(`weight of ${d.key} must be in (0, 10]`);
    const can = d.can ?? [];
    for (const c of can) if (!CAPABILITIES.includes(c)) bad(`unknown capability ${c} on ${d.key}`);
    keys.add(d.key);
    groups.add(d.group);
    byKey.set(d.key, Object.freeze({ key: d.key, name: d.name ?? d.key, nameZh: d.nameZh ?? d.name ?? d.key, group: d.group, weight, humanConfirm: Boolean(d.humanConfirm), watchAll: Boolean(d.watchAll), can: Object.freeze([...can]), ...traitsOf(d) }));
  }
  for (const entry of byKey.values()) {
    if (entry.supplies.some((s) => byKey.has(s.key))) bad(`department ${entry.key} lists a row under a department key`);
  }
  const order = [...byKey.keys()];
  return Object.freeze({
    keys: order,
    /** The keys that have a trait, in list order. */
    where: (trait) => order.filter((k) => byKey.get(k)[trait]),
    has: (k) => byKey.has(k),
    get: (k) => byKey.get(k),
    humanConfirm: (k) => byKey.get(k)?.humanConfirm ?? false,
    /** Departments that follow every release read-only (they need to know what ships, not to decide). */
    watchAll: (k) => byKey.get(k)?.watchAll ?? false,
    can: (k, capability) => byKey.get(k)?.can.includes(capability) ?? false,
    weights: () => Object.fromEntries(order.map((k) => [k, byKey.get(k).weight])),
    groupMap: () => Object.fromEntries(order.map((k) => [byKey.get(k).group, k])),
    humanConfirmKeys: () => order.filter((k) => byKey.get(k).humanConfirm),
    sortKeys: (arr) => [...arr].sort((a, b) => order.indexOf(a) - order.indexOf(b)),
  });
}

export const DEFAULT_REGISTRY = createRegistry(DEFAULT_DEPARTMENTS);

/** The department whose conditions give the engine its after-release preparation time. */
export const PREP_AFTER_RELEASE_KEY = DEFAULT_REGISTRY.where('prepAfterRelease')[0];

/**
 * Course video release team roles: five sign-off roles in
 * sequential handoff order, followed by the publish record as step 6. Every role signs in person: an assistant may
 * prepare a step, only that person's press counts.
 */
export const COURSE_TEAM_DEPARTMENTS = Object.freeze([
  { key: 'peer_fa', name: 'Peer Instructor', nameZh: '另一位老師（交叉審）', group: 'concordia-peer-fa', weight: 1, humanConfirm: true, can: ['required_checks'], crossReview: true, supplies: [{ key: 'author_fa', label: 'Content instructor', agentSeat: true }] },
  { key: 'pm_review', name: 'PM Review', nameZh: 'PM 審稿', group: 'concordia-pm-review', weight: 1, humanConfirm: true, watchAll: true, can: ['release_window', 'required_checks'], coordinator: true, lead: true, publisher: true, supplies: [{ key: 'video_editor', label: 'Video editor', agentSeat: false }] },
  { key: 'pm_final', name: 'PM Cut & Subtitles', nameZh: 'PM 成片與字幕', group: 'concordia-pm-final', weight: 1, humanConfirm: true, can: ['required_checks'], coordinator: true, supplies: [{ key: 'video_editor', label: 'Video editor', agentSeat: false }] },
  { key: 'director', name: 'Director', nameZh: '總監（上架責任簽核）', group: 'concordia-director', weight: 1, humanConfirm: true, watchAll: true, can: ['review_requirement'], releaseOwner: true },
  { key: 'manager_two', name: 'Second Manager', nameZh: '主管二（雙重審查）', group: 'concordia-manager-two', weight: 1, humanConfirm: true, can: ['review_requirement'] },
]);

export const COURSE_TEAM_REGISTRY = createRegistry(COURSE_TEAM_DEPARTMENTS);

/** Checks the course team asks for before a video goes out. A person attests each one; Concordia compares no files. */
export const COURSE_TEAM_CHECKS = Object.freeze([
  { key: 'content_review', duration_hours: 2 },
  { key: 'final_cut_review', duration_hours: 2 },
  { key: 'subtitle_proofread', duration_hours: 1 },
]);

export const COURSE_CHAIN_LABELS = Object.freeze({
  peer_fa: 'Cross-review',
  pm_review: 'PM draft review',
  pm_final: 'Final cut & subtitles',
  director: 'Release sign-off',
  manager_two: 'Double review',
  publish: 'Publish record',
});

/** The display name of a built-in department; any other key is returned as it is. */
export const defaultDeptName = (key) => DEFAULT_REGISTRY.get(key)?.name ?? COURSE_TEAM_REGISTRY.get(key)?.name ?? key;
