/**
 * Scope renegotiation, pure part: validate a proposed change and compute what applying it does.
 * No I/O here, so every rule is unit-testable.
 *
 * A scope change can:
 *   add      - bring a department into the proposal
 *   remove   - take a department out (its constraints are archived, not lost)
 *   handover - move one required check from one department to another
 */
import { ConcordiaError, Codes } from './errors.js';

const fail = (message, details) => {
  throw new ConcordiaError(Codes.SCHEMA, message, details);
};

/**
 * @param {object} a
 * @param {string[]} a.current       current requiredDepts
 * @param {string[]} a.add
 * @param {string[]} a.remove
 * @param {{check:string, from:string, to:string}[]} a.handover
 * @param {{dept:string, constraints:object[]}[]} a.submissions  constraints on file
 * @param {object} a.registry        department registry
 * @param {string[]} a.catalogue     valid check keys
 * @returns {{ newDepts: string[], affected: string[], moves: object[] }}
 */
export function planScope({ current, add, remove, handover, submissions, registry, catalogue }) {
  if (add.length + remove.length + handover.length === 0) fail('a scope change must add, remove or hand over something');
  for (const d of [...add, ...remove]) if (!registry.has(d)) fail(`unknown department \`${d}\``);
  for (const d of add) if (remove.includes(d)) fail(`${d} cannot be both added and removed`);
  for (const d of add) if (current.includes(d)) fail(`${d} is already part of this proposal`);
  for (const d of remove) if (!current.includes(d)) fail(`${d} is not part of this proposal`);

  const newDepts = registry.sortKeys([...current.filter((d) => !remove.includes(d)), ...add]);
  if (newDepts.length < 2) fail('a proposal needs at least two departments after the change');

  const moves = [];
  const seen = new Set();
  for (const h of handover) {
    if (!catalogue.includes(h.check)) fail(`unknown check \`${h.check}\``, { catalogue });
    if (h.from === h.to) fail('a handover needs two different departments');
    if (!current.includes(h.from)) fail(`${h.from} does not hold ${h.check} on this proposal`);
    if (!newDepts.includes(h.to)) fail(`${h.to} must be part of the proposal to take over ${h.check}`);
    if (!registry.can(h.to, 'required_checks')) fail(`${h.to} is not allowed to own required checks`);
    const key = `${h.check}`;
    if (seen.has(key)) fail(`${h.check} is handed over twice`);
    seen.add(key);
    const held = submissions.find((s) => s.dept === h.from)?.constraints.find((c) => c.type === 'required_check' && c.key === h.check);
    if (!held) fail(`${h.from} has not required ${h.check}, so there is nothing to hand over`);
    moves.push({ check: h.check, from: h.from, to: h.to, constraint: { kind: held.kind, type: 'required_check', key: h.check, weight: held.weight ?? 1 } });
  }

  const affected = registry.sortKeys([...new Set([...add, ...remove, ...moves.flatMap((m) => [m.from, m.to])])]);
  return { newDepts, affected, moves };
}

/**
 * What applying the plan does to the constraints on file. Returns the new list per department,
 * and a snapshot of everything removed, for the archive.
 */
export function applyToConstraints({ submissions, remove, moves }) {
  const byDept = new Map(submissions.map((s) => [s.dept, structuredClone(s.constraints)]));
  const archive = {};
  for (const d of remove) {
    if (byDept.has(d)) archive[d] = byDept.get(d);
    byDept.delete(d);
  }
  for (const m of moves) {
    const from = byDept.get(m.from);
    if (from) {
      const kept = from.filter((c) => !(c.type === 'required_check' && c.key === m.check));
      (archive[m.from] ??= []).push(...from.filter((c) => c.type === 'required_check' && c.key === m.check));
      if (kept.length) byDept.set(m.from, kept);
      else byDept.delete(m.from);
    }
    const to = byDept.get(m.to) ?? [];
    if (!to.some((c) => c.type === 'required_check' && c.key === m.check)) to.push(m.constraint);
    byDept.set(m.to, to);
  }
  return { byDept, archive };
}

/** One-line description used in requests and Jira comments. */
export function describeScope({ add, remove, moves, reason }, nameOf = (d) => d) {
  const parts = [];
  if (add.length) parts.push(`add ${add.map(nameOf).join(', ')}`);
  if (remove.length) parts.push(`remove ${remove.map(nameOf).join(', ')}`);
  for (const m of moves) parts.push(`move ${m.check} from ${nameOf(m.from)} to ${nameOf(m.to)}`);
  return `${parts.join('; ')}${reason ? ` — ${reason}` : ''}`;
}
