// Entry point bundled for Forge Custom UI (see scripts/build-ui.mjs): the bridge must be bundled into the build.
import { invoke, view, realtime, router, showFlag } from '@forge/bridge';
import { start } from './panel.js';

// Follow Jira's light/dark theme and design tokens: this sets data-color-mode on <html> and defines the --ds-* colours
// styles.css uses. Best effort; the panel starts after it, or after a second and a half, whichever comes first.
let theme = Promise.resolve();
try { theme = Promise.resolve(view.theme?.enable?.()).catch(() => {}); } catch { /* keep the default theme */ }
const themed = Promise.race([theme, new Promise((resolve) => setTimeout(resolve, 1500))]);

// The panel acts on the issue it is shown on. The backend also reads it from its own context when present.
let issueKey;
const context = view.getContext();
// This instance's own id; the panel reads the app's address for outside assistants from it.
const appRef = () => context.then((c) => c?.localId ?? null).catch(() => null);
const currentAccount = () => context.then((c) => c?.accountId ?? '').catch(() => '');
const issueKeyReady = context.then((c) => { issueKey = c?.extension?.issue?.key; return issueKey ?? null; }).catch(() => null);

// Forge Realtime: the backend pushes a change marker when someone changes something from a panel on this issue (the
// channel is scoped to this module and issue). The panel then asks the server at once; polling slows down meanwhile.
// Changes by Rovo agents, MCP clients and the sweeper arrive on the site-wide channel (no issue context there).
const subscribe = async (onChange) => {
  const sub = await realtime.subscribe('concordia-board', (payload, error) => { if (!error) onChange(payload); });
  try { await realtime.subscribeGlobal?.('concordia-changes', (payload, error) => { if (!error) onChange(payload); }); } catch { /* the issue channel and polling still work */ }
  return sub;
};

// Evidence links leave Jira through router.open, which shows Atlassian's external-link prompt (a plain target=_blank
// link can be blocked inside the Custom UI iframe).
const openLink = (url) => router.open(url);

// Jira's own notification for "done", "that did not work" and "still working". A failure stays until closed; a
// "still working" flag stays until the panel closes it (the handle returned here), when the answer has arrived.
let flags = 0;
const notify = (message, error, info) => showFlag({ id: `concordia-${++flags}`, title: message, type: error ? 'error' : info ? 'info' : 'success', isAutoDismiss: !error && !info });

// Another release in the overview opens its own issue in Jira, in place.
const openIssue = (key) => router.navigate(`/browse/${encodeURIComponent(key)}`);

themed.then(() => start({ invoke: async (name, payload = {}) => invoke(name, { ...payload, ...(issueKey ? { issueKey } : {}) }), subscribe, currentIssue: () => issueKeyReady, currentAccount, openLink, notify, openIssue, appRef }));
