/**
 * Hot values in Forge key-value storage, so the frequent "has anything changed?" questions do not cost Forge SQL time
 * (the free tier is one hour and 100,000 SQL requests a month per app, all environments together). Forge SQL stays the
 * record; these values only say when it is worth reading it again.
 *
 *   change:site   bumped on every audited change anywhere on the site (any value, it only has to differ)
 *   sweep:idle    the change:site value at which the sweeper last found no open proposal
 *
 *   usage:YYYY-MM how much database work this site did in that UTC month (counts only, no people)
 *
 * get() and set() fail open: on any storage error get() returns null and set() is skipped, and callers then read SQL.
 * read() and add() are for totals: read() throws, so add() never writes a fresh total over one it could not read.
 */
export const HOT_KEYS = Object.freeze({ change: 'change:site', idle: 'sweep:idle' });
export const usageKey = (ms) => `usage:${new Date(ms).toISOString().slice(0, 7)}`;

/** Add numbers to a stored total. Not atomic: two calls at the same moment can lose one, so totals are approximate. */
async function addTo(read, write, key, delta, firstSeen) {
  try {
    const total = { ...((await read(key)) ?? { since: firstSeen }) };
    for (const [field, n] of Object.entries(delta)) total[field] = (total[field] ?? 0) + n;
    await write(key, total);
  } catch (e) {
    console.error(`ERROR hot store add failed (${key}): ${e?.message ?? e}`);
  }
}

/** Production store: Forge key-value storage (`@forge/kvs` is imported lazily so tests never load it). */
export function createHotStore(kv = null) {
  // @forge/api 7+ no longer exports `storage`; the same key-value store is `kvs` in @forge/kvs (2026-11-09).
  const store = async () => kv ?? (await import('@forge/kvs')).kvs;
  const read = async (key) => (await (await store()).get(key)) ?? null;
  const write = async (key, value) => { await (await store()).set(key, value); };
  return {
    read,
    add: (key, delta, firstSeen) => addTo(read, write, key, delta, firstSeen),
    async get(key) {
      try { return (await (await store()).get(key)) ?? null; } catch (e) { console.error(`ERROR hot store read failed (${key}): ${e?.message ?? e}`); return null; }
    },
    async set(key, value) {
      try { await (await store()).set(key, value); } catch (e) { console.error(`ERROR hot store write failed (${key}): ${e?.message ?? e}`); }
    },
  };
}

/** In-memory version for tests and the local sandbox. */
export function createMemoryHotStore() {
  const m = new Map();
  const read = async (k) => (m.has(k) ? m.get(k) : null);
  const write = async (k, v) => { m.set(k, v); };
  return { read, get: read, set: write, add: (k, delta, firstSeen) => addTo(read, write, k, delta, firstSeen), _map: m };
}

/**
 * Forge Realtime publisher. `@forge/realtime` is imported lazily (tests never load it); a failed publish is logged and
 * ignored: the panels' polling still finds the change.
 */
export function createRealtimePublisher(impl = null) {
  return {
    async publish(channel, payload) {
      try {
        const { publish } = impl ?? (await import('@forge/realtime'));
        const r = await publish(channel, payload);
        if (r?.errors?.length) console.warn(`WARN realtime publish refused: ${JSON.stringify(r.errors).slice(0, 200)}`);
      } catch (e) {
        console.error(`ERROR realtime publish failed: ${e?.message ?? e}`);
      }
    },
    /** Site-wide channel (no issue context needed): used for changes made by agents, MCP clients and the sweeper. */
    async publishGlobal(channel, payload) {
      try {
        const { publishGlobal } = impl ?? (await import('@forge/realtime'));
        if (typeof publishGlobal !== 'function') return;
        const r = await publishGlobal(channel, payload);
        if (r?.errors?.length) console.warn(`WARN realtime global publish refused: ${JSON.stringify(r.errors).slice(0, 200)}`);
      } catch (e) {
        console.error(`ERROR realtime global publish failed: ${e?.message ?? e}`);
      }
    },
  };
}
