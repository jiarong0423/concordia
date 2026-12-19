/** Shows the Concordia panel on a new work item: the property key and value are the shape Jira writes; a bad id or key writes nothing. */
import assert from 'node:assert/strict';
import { forgePropertyWriter, panelPropertyKey, panelShownValue, showPanelOnNewWorkItem } from '../src/adapters/panelVisibility.js';

const APP = 'ari:cloud:ecosystem::app/e096a4fb-1eb4-4b6e-9e91-6c3cf02d00c6';
const ENV = 'ari:cloud:ecosystem::environment/e096a4fb-1eb4-4b6e-9e91-6c3cf02d00c6/0c77098a-85fc-4eda-885b-b3a0fe5a2c6b';
const KEY = 'ari:cloud:ecosystem::extension/e096a4fb-1eb4-4b6e-9e91-6c3cf02d00c6/0c77098a-85fc-4eda-885b-b3a0fe5a2c6b/static/concordia-issue-panel';

assert.equal(panelPropertyKey(APP, ENV), KEY, 'the key Jira wrote on a work item where the panel was opened');
assert.equal(panelPropertyKey('', ENV), null);
assert.equal(panelPropertyKey(APP, 'ari:cloud:ecosystem::environment/x/y'), null);
assert.equal(panelPropertyKey('ari:cloud:ecosystem::app/../../x', ENV), null, 'an id that is not a uuid is refused');
assert.deepEqual(panelShownValue(5, 'ab12cd34'), [{ added: 5, id: 'ab12cd34', collapsed: false }]);

const calls = [];
const put = async (...a) => { calls.push(a); };
assert.equal(await showPanelOnNewWorkItem({ put, issueKey: 'KAN-28', appAri: APP, environmentAri: ENV, now: 7, id: 'aa' }), true);
assert.deepEqual(calls, [['KAN-28', KEY, [{ added: 7, id: 'aa', collapsed: false }]]]);

for (const issueKey of [undefined, '', 'kan-1', 'KAN-1/../x', 'KAN-', '../KAN-1']) {
  assert.equal(await showPanelOnNewWorkItem({ put, issueKey, appAri: APP, environmentAri: ENV }), false, `no write for ${issueKey}`);
}
assert.equal(await showPanelOnNewWorkItem({ put, issueKey: 'KAN-3', appAri: APP, environmentAri: 'nope' }), false);
assert.equal(calls.length, 1, 'only the valid call wrote');
await assert.rejects(showPanelOnNewWorkItem({ put: async () => { throw new Error('HTTP 403'); }, issueKey: 'KAN-4', appAri: APP, environmentAri: ENV }), /403/, 'a refused write is reported to the handler, which logs it');

// the production writer: one PUT to the work item's property, the key encoded as one path part
const sent = [];
const fakeApi = async () => ({ default: { asApp: () => ({ requestJira: async (path, opts) => { sent.push([path, opts.method, opts.body]); return { status: 200 }; } }) }, assumeTrustedRoute: (p) => p });
await forgePropertyWriter(fakeApi)('KAN-28', KEY, [{ added: 7, id: 'aa', collapsed: false }]);
assert.deepEqual(sent, [[`/rest/api/3/issue/KAN-28/properties/${encodeURIComponent(KEY)}`, 'PUT', '[{"added":7,"id":"aa","collapsed":false}]']]);
assert.ok(!sent[0][0].slice('/rest/api/3/issue/KAN-28/properties/'.length).includes('/'), 'the key is one path part');
await assert.rejects(forgePropertyWriter(fakeApi)('KAN-28/../x', KEY, []), /refused/);
await assert.rejects(forgePropertyWriter(async () => ({ default: { asApp: () => ({ requestJira: async () => ({ status: 403 }) }) }, assumeTrustedRoute: (p) => p }))('KAN-1', KEY, []), /403/);
console.log('PASS panel.visibility.test.js');
