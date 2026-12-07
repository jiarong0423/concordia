/**
 * Backend for the Custom UI panel, written the way Atlassian documents it:
 *   resolver.define(functionKey, ({ payload, context }) => ...);  export const handler = resolver.getDefinitions();
 * The UI calls these with `invoke(functionKey, payload)` from @forge/bridge.
 */
import ResolverModule from '@forge/resolver';
import { handleUiResolver } from './index.js';
import { UI_CALLS } from './app.js';

// Forge's bundler hands us the class; plain Node ESM hands us the CommonJS exports object that holds it.
const Resolver = ResolverModule.default ?? ResolverModule;
const resolver = new Resolver();
for (const name of UI_CALLS) {
  resolver.define(name, ({ payload, context }) => handleUiResolver({ call: name, payload, context }));
}

export const handler = resolver.getDefinitions();
