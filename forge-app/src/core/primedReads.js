/**
 * Reads that answer from rows one call has already read. The board reads each open request's conditions, plan, answers,
 * questions and settings in one batch; working out "who owes what" for the same request used to read them all again
 * (12 Forge SQL statements per panel opening, 2026-12-03). Inside `withPrimed(known, fn)` those reads are answered from
 * `known`; anything not in it, and every call outside, goes to the repository as before. Nothing is kept between calls.
 *
 * known = { byId: Map(proposalId -> board bundle), settings: Map(key -> value), prefixes: [setting key prefixes that
 *           `settings` holds completely], delegations: the board's list of current stand-ins, or null }
 */
import { AsyncLocalStorage } from 'node:async_hooks';

const KNOWN = new AsyncLocalStorage();
export const withPrimed = (known, fn) => KNOWN.run(known, fn);

const covered = (known, key) => known.prefixes.some((p) => key.startsWith(p));

/** Per method: the answer from `known`, or undefined when it does not hold it. */
const ANSWERS = {
  listConstraints: (k, id) => k.byId.get(id)?.constraints,
  getLatestArbitration: (k, id) => (k.byId.has(id) ? k.byId.get(id).arbitration : undefined),
  listRequests: (k, q = {}) => (Object.keys(q).every((x) => x === 'proposalId' || x === 'status') ? k.byId.get(q.proposalId)?.requests.filter((r) => !q.status || r.status === q.status) : undefined),
  listDelegations: (k) => k.delegations ?? undefined,
  listSignoffs: (k, arbitrationId) => [...k.byId.values()].find((b) => b.arbitration?.id === arbitrationId)?.signoffs,
  getSetting: (k, key) => (covered(k, key) ? k.settings.get(key) ?? null : undefined),
  listSettingsPrefix: (k, prefix) => (covered(k, prefix) ? new Map([...k.settings].filter(([key]) => key.startsWith(prefix))) : undefined),
};

export function primedRepo(repo) {
  return new Proxy(repo, {
    get(target, name) {
      const value = target[name];
      if (typeof value !== 'function') return value;
      return (...args) => {
        const known = KNOWN.getStore();
        const held = known && Object.hasOwn(ANSWERS, name) ? ANSWERS[name](known, ...args) : undefined;
        return held === undefined ? value.apply(target, args) : Promise.resolve(structuredClone(held));
      };
    },
  });
}
