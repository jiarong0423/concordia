/**
 * Who may do what, asked of the team's traits and never of a role's name. Pure: the registry is passed in, nothing
 * is read or written. Traits are declared on the department entries (departments.js).
 *
 * Two fallbacks keep earlier behaviour:
 *  - a team list that declares no trait at all borrows the traits of the built-in role with the same key;
 *  - a team that has no coordinator, lead, publisher or release owner still recognises the built-in course keys,
 *    because stored requests can come from another setup.
 */
import { ConcordiaError, Codes } from './errors.js';
import { COURSE_TEAM_REGISTRY, DEFAULT_REGISTRY } from './departments.js';

const FLAGS = Object.freeze(['crossReview', 'coordinator', 'lead', 'publisher', 'releaseOwner', 'ships', 'prepAfterRelease']);
const declaresNone = (registry) => registry.keys.every((k) => !registry.get(k).supplies.length && !FLAGS.some((f) => registry.get(k)[f]));

/** The team's entries as the policy reads them. */
function entriesOf(registry) {
  const borrow = declaresNone(registry);
  return new Map(registry.keys.map((k) => [k, (borrow ? COURSE_TEAM_REGISTRY.get(k) ?? DEFAULT_REGISTRY.get(k) : null) ?? registry.get(k)]));
}

/** Rows that sign nothing, each with the roles of this team that look after it. */
function suppliesOf(entries) {
  const rows = new Map();
  for (const [key, entry] of entries) {
    for (const s of entry.supplies) {
      const row = rows.get(s.key) ?? { key: s.key, label: s.label, agentSeat: s.agentSeat, keepers: [] };
      row.keepers.push(key);
      rows.set(s.key, row);
    }
  }
  return rows;
}

const BUILT_IN_SUPPLIES = suppliesOf(entriesOf(COURSE_TEAM_REGISTRY));
const builtIn = (trait) => [...COURSE_TEAM_REGISTRY.where(trait), ...DEFAULT_REGISTRY.where(trait)];

/** True for a team that is spoken of in roles rather than departments: it has a cross-reviewing role. */
export function speaksOfRoles(registry) {
  return [...entriesOf(registry).values()].some((entry) => entry.crossReview);
}

export function createPolicy(registry) {
  if (typeof registry?.where !== 'function') throw new ConcordiaError(Codes.SCHEMA, 'a policy needs a department registry');
  const entries = entriesOf(registry);
  const own = (trait) => [...entries.keys()].filter((k) => entries.get(k)[trait]);
  const keys = (trait) => (own(trait).length ? own(trait) : builtIn(trait));
  const first = (trait) => keys(trait)[0] ?? null;
  const supplies = suppliesOf(entries);
  const roleWords = speaksOfRoles(registry);
  const prep = first('prepAfterRelease');
  const publisher = first('publisher');
  return Object.freeze({
    speaksOfRoles: roleWords,
    /** This role may not approve a request its own holder opened, while someone else holds the role. */
    isCrossReview: (key) => Boolean(entries.get(key)?.crossReview),
    /** The roles that arrange cover and may move or take up a sent-back request. */
    coordinators: Object.freeze(keys('coordinator')),
    /** The one coordinator who is told and may close. */
    lead: first('lead'),
    publisher,
    releaseOwner: first('releaseOwner'),
    /** Task and capacity rules apply to these keys whether or not this team lists them. */
    taskRoles: Object.freeze({
      publisher,
      shipper: first('ships'),
      prep,
      prepTitle: registry.get(prep)?.prepTitle ?? DEFAULT_REGISTRY.get(prep)?.prepTitle,
    }),
    /** A row of a team that speaks of roles, or null. */
    supply: (key) => (roleWords ? supplies.get(key) ?? BUILT_IN_SUPPLIES.get(key) ?? null : null),
    /** A row of this team, else the built-in one of that name. */
    knownSupply: (key) => supplies.get(key) ?? BUILT_IN_SUPPLIES.get(key) ?? null,
  });
}

/** For callers that have no team list (task building in isolation). */
export const BUILT_IN_TASK_ROLES = createPolicy(DEFAULT_REGISTRY).taskRoles;
