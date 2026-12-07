/**
 * Tamper-evident audit chain. Every event stores the hash of the event before it
 * (per proposal), so editing, deleting or reordering a past row breaks every hash
 * after it. This detects changes made outside the app; it does not stop someone
 * who can rewrite the whole chain, so the head hash should also be published
 * somewhere the database owner does not control (e.g. a Jira comment).
 */
import { createHash } from 'node:crypto';

export const GENESIS = '0'.repeat(64);

const fields = (e) => [e.id, e.proposalId ?? null, e.at, e.actor, e.via, e.tool, e.result, e.version ?? null];

export function chainHash(prevHash, event) {
  return createHash('sha256').update(`${prevHash}\n${JSON.stringify(fields(event))}`).digest('hex');
}

/** @returns {{ valid: boolean, length: number, head: string, brokenAt: number | null, reason?: string }} */
export function verifyChain(events) {
  let prev = GENESIS;
  for (let i = 0; i < events.length; i++) {
    const e = events[i];
    if (e.prevHash !== prev) return { valid: false, length: events.length, head: prev, brokenAt: i, reason: 'prev_hash does not match the previous event' };
    if (chainHash(prev, e) !== e.hash) return { valid: false, length: events.length, head: prev, brokenAt: i, reason: 'event content does not match its hash' };
    prev = e.hash;
  }
  return { valid: true, length: events.length, head: prev, brokenAt: null };
}

/**
 * verifyChain plus anchors: remembered (eventId, hash) pairs taken from the chain earlier.
 * A chain can look perfectly linked after its newest entries are cut off, or after the whole chain is
 * rewritten and re-hashed; an anchor catches both because the anchored event must still be there with the same hash.
 * @param {object[]} events
 * @param {{ eventId: string, hash: string, source: string }[]} anchors
 */
export function verifyWithAnchors(events, anchors) {
  const base = verifyChain(events);
  if (!base.valid) return base;
  for (const a of anchors ?? []) {
    if (!a?.eventId || !a?.hash) continue;
    const at = events.findIndex((e) => e.id === a.eventId);
    if (at === -1) {
      return { ...base, valid: false, brokenAt: events.length, reason: `entries were removed: the entry recorded in the ${a.source} anchor is missing`, anchor: a.source };
    }
    if (events[at].hash !== a.hash) {
      return { ...base, valid: false, brokenAt: at, reason: `history was rewritten: an entry no longer matches the ${a.source} anchor`, anchor: a.source };
    }
  }
  return base;
}
