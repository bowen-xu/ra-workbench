/** What a package's backend process starts with: the workspace directory the
 * assembly gives it under the plugin's own id, and its own MCP credential
 * resolved under `mcp:plugin-backend/<plugin id>` — never another plugin's. */
import test from 'node:test';
import assert from 'node:assert/strict';
import {join} from 'node:path';
import {fixture, json, sdk, start, writePackage} from './plugin-data-fixture.mts';

const ENV_BACKEND = `#!/usr/bin/env node
import {serveBackend} from ${JSON.stringify(sdk)};
const show = ({payload}) => ({
  workspace: process.env.RESEARCH_ASSISTANT_PLUGIN_DATA ?? null,
  secretPresent: process.env.RESEARCH_ASSISTANT_MCP_SECRET !== undefined,
  secretMatches: process.env.RESEARCH_ASSISTANT_MCP_SECRET === payload.expected,
  pathPresent: typeof process.env.PATH === 'string' && process.env.PATH.length > 0,
});
await serveBackend({show_environment: show}, {input: process.stdin, write: bytes => process.stdout.write(bytes)});
`;

const credentials = {
  resolveMcp: async (handle: string) => {
    if (handle === 'mcp:plugin-backend/sample-notes') return {expose: () => 'secret-one'};
    throw new Error('CredentialMissing');
  },
};

test('a backend starts with its own workspace directory and its own credential', async t => {
  const f = await fixture(t);
  await writePackage(join(f.packages, 'sample-notes'), 'sample-notes', [], {backend: ENV_BACKEND, operations: [['show_environment', 'read']]});
  const run = await start(t, f, 5_000, {backendEnvironment: async (pluginId, store) =>
    ({'RESEARCH_ASSISTANT_PLUGIN_DATA': join(store.pluginWorkspacesDirectory(), pluginId)})});
  run.service.setBackendCredentialResolver(credentials);
  const seen = json(await run.run('show_environment', {expected: 'secret-one'}));
  assert.equal(seen.workspace, join(run.store.pluginWorkspacesDirectory(), 'sample-notes'));
  assert.equal(seen.secretPresent, true);
  assert.equal(seen.secretMatches, true);
  assert.equal(seen.pathPresent, true);
  await run.close();
});

test('another plugin is not given the first credential, and the default starts with neither', async t => {
  const f = await fixture(t);
  await writePackage(join(f.packages, 'sample-notes'), 'sample-notes', [], {backend: ENV_BACKEND, operations: [['show_environment', 'read']]});
  await writePackage(join(f.packages, 'sample-other'), 'sample-other', [], {backend: ENV_BACKEND, operations: [['show_environment', 'read']], capability: 'other.storage'});
  const run = await start(t, f, 5_000, {backendEnvironment: async (pluginId, store) =>
    ({'RESEARCH_ASSISTANT_PLUGIN_DATA': join(store.pluginWorkspacesDirectory(), pluginId)})});
  run.service.setBackendCredentialResolver(credentials);
  const other = json(await run.run('show_environment', {expected: 'secret-one'}, 'request-1', 'sample-other', 'other.storage'));
  assert.equal(other.workspace, join(run.store.pluginWorkspacesDirectory(), 'sample-other'));
  assert.equal(other.secretPresent, false);
  assert.equal(other.secretMatches, false);

  await run.close();
  // Without the assembly's option and resolver, a backend starts with neither.
  const plainFixture = await fixture(t);
  await writePackage(join(plainFixture.packages, 'sample-other'), 'sample-other', [], {backend: ENV_BACKEND, operations: [['show_environment', 'read']], capability: 'other.storage'});
  const plain = await start(t, plainFixture, 5_000, {});
  const bare = json(await plain.run('show_environment', {expected: null}, 'request-2', 'sample-other', 'other.storage'));
  assert.equal(bare.workspace, null);
  assert.equal(bare.secretPresent, false);
  assert.equal(bare.pathPresent, true);
  await plain.close();
});
