/**
 * Jira hides a Forge issue panel on every work item until someone opens it from the apps button next to the title
 * (Jira then keeps a per-work-item property named after the panel). A person who creates a work item and does not know
 * that sees no Concordia. This module sets that same property when a work item is created, so the panel is shown.
 *
 * The property key and value have the shape Jira itself writes (read back from a work item where the panel was opened):
 *   key   ari:cloud:ecosystem::extension/<app id>/<environment id>/static/<module key>
 *   value [{ "added": <ms>, "id": "<short id>", "collapsed": false }]
 * It is Jira's own display setting, not Concordia data; if Jira changes it, the work item simply keeps Jira's default.
 */
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const ISSUE_KEY = /^[A-Z][A-Z0-9_]*-\d+$/;
export const PANEL_MODULE_KEY = 'concordia-issue-panel';

/** The last uuid of an ARI such as ari:cloud:ecosystem::app/<id> or ari:cloud:ecosystem::environment/<app id>/<environment id>. */
const lastUuid = (ari) => {
  const m = /^ari:cloud:ecosystem::[a-z-]+\/(?:[0-9a-f-]{36}\/)?([0-9a-f-]{36})$/i.exec(String(ari));
  return m && UUID.test(m[1]) ? m[1] : null;
};

/** The property key for this app and environment, or null when either ARI is not of that plain shape. */
export function panelPropertyKey(appAri, environmentAri) {
  const app = lastUuid(appAri);
  const env = lastUuid(environmentAri);
  return app && env ? `ari:cloud:ecosystem::extension/${app}/${env}/static/${PANEL_MODULE_KEY}` : null;
}

export const panelShownValue = (now, id) => [{ added: now, id, collapsed: false }];

/** `put(issueKey, propertyKey, value)` writes a Jira work item property as the app. Returns true when it was written. */
export async function showPanelOnNewWorkItem({ put, issueKey, appAri, environmentAri, now = Date.now(), id = Math.random().toString(16).slice(2, 10) }) {
  if (!ISSUE_KEY.test(String(issueKey ?? ''))) return false;
  const key = panelPropertyKey(appAri, environmentAri);
  if (!key) return false;
  await put(issueKey, key, panelShownValue(now, id));
  return true;
}

/**
 * Production writer: Forge asApp Jira REST. The issue key and the property key were checked above (a plain issue key; a key built
 * only from uuids and fixed words), and the property key is encoded, so neither can change which endpoint is called.
 * `route` refuses the encoded slashes the key needs, hence assumeTrustedRoute. `load` is replaceable for tests.
 */
export function forgePropertyWriter(load = () => import('@forge/api')) {
  return async (issueKey, propertyKey, value) => {
    if (!ISSUE_KEY.test(String(issueKey))) throw new Error('refused work item key');
    const { default: api, assumeTrustedRoute } = await load();
    const res = await api.asApp().requestJira(assumeTrustedRoute(`/rest/api/3/issue/${issueKey}/properties/${encodeURIComponent(propertyKey)}`), {
      method: 'PUT',
      headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
      body: JSON.stringify(value),
    });
    if (res.status < 200 || res.status >= 300) throw new Error(`panel property -> HTTP ${res.status}`);
  };
}
