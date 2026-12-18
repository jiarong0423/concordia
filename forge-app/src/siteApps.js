/**
 * One app per Jira site inside a warm function process.
 *
 * Forge may reuse a warm process for another site without clearing module-level state, and asks apps to partition every
 * in-memory cache by tenant (Forge shared responsibility model, "Tenant isolation"). The app keeps short caches (roles,
 * administrators, issue permissions, account references), so each site gets its own instance, found by its installation id.
 * A call whose site cannot be told gets a new instance that nobody else ever uses: slower, never someone else's memory.
 */
export function createSiteApps({ build, siteOf, max = 20 }) {
  const kept = new Map(); // installation id -> { app, migratedAt }, least recently used first
  return async function entryFor(ctx) {
    const site = await siteOf(ctx);
    if (typeof site !== 'string' || site === '') {
      console.error('ERROR the site of this call could not be told; nothing is remembered for it');
      return { app: build(), migratedAt: 0 };
    }
    const entry = kept.get(site) ?? { app: build(), migratedAt: 0 };
    kept.delete(site);
    kept.set(site, entry);
    if (kept.size > max) kept.delete(kept.keys().next().value);
    return entry;
  };
}

/** The installation this call belongs to: from the Forge runtime, else from the call's own context. Null when neither says. */
export async function forgeSiteOf(ctx, loadApi = () => import('@forge/api')) {
  try {
    const { getAppContext } = await loadApi();
    const ari = getAppContext()?.installationAri?.toString();
    if (ari) return ari;
  } catch { /* not inside a Forge invocation: the context below decides */ }
  return typeof ctx?.installContext === 'string' && ctx.installContext ? ctx.installContext : null;
}
