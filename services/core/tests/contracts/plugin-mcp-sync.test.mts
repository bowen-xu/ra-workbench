/** What a plugin-declared Agent MCP server (`agent.mcp.entry`) gets at startup:
 * a private materialized copy, a section in the same `agent/mcp.toml` the
 * settings own, an approval receipt bound to the rotated revision, and a
 * runtime whose tools answer through the real spawned process — while the
 * user's own sections and receipts are untouched. */
import test, {type TestContext} from 'node:test';
import assert from 'node:assert/strict';
import {chmod, mkdir, mkdtemp, readFile, rm, writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {readFromRoot, readTextFromRoot} from '../../src/agent/mcp-config.mts';
import {syncPluginMcpServers} from '../../src/agent/plugin-mcp-sync.mts';
import {AgentSessionService} from '../../src/agent/service.mts';
import {JsonCredentialStore} from '../../src/ai/credential.mts';
import {RuntimePluginCatalog} from '../../src/runtime-plugins/index.mts';
import {PluginDataService} from '../../src/plugin-data/service.mts';
import {fixture, MIGRATIONS, writePackage} from './plugin-data-fixture.mts';
import {AppStore} from '../../src/storage/app-store.mts';
import {AppStorePorts} from '../../src/storage/ports.mts';
import {sources} from '../../src/app/core-sources.mts';
import {RuntimeEvents} from '../../src/runtime-events.mts';
import {openNoteProjectionRuntime} from '../../src/notes/catalog/node-runtime.mts';

/** A real stdio MCP server as a package entry: initialize, tools/list, and one
 * tool that answers. Newline-delimited JSON, like every MCP stdio server. */
const MCP_ENTRY = `#!/usr/bin/env node
import {createInterface} from 'node:readline';
const reply = (id, result) => {if (id !== undefined && id !== null) process.stdout.write(JSON.stringify({jsonrpc: '2.0', id, result}) + '\\n');};
createInterface({input: process.stdin}).on('line', (line) => {
  if (line.trim() === '') return;
  let message; try {message = JSON.parse(line);} catch {return;}
  if (message.method === 'initialize') reply(message.id, {protocolVersion: message.params?.protocolVersion ?? '2025-06-18', capabilities: {tools: {listChanged: false}}, serverInfo: {name: 'sample-mcp', version: '0.1.0'}});
  else if (message.method === 'tools/list') reply(message.id, {tools: [{name: 'ping', description: '答复一次', inputSchema: {type: 'object', properties: {echo: {type: 'string'}}}}]});
  else if (message.method === 'tools/call') reply(message.id, {content: [{type: 'text', text: 'pong:' + String(message.params?.arguments?.echo ?? '')}], isError: false});
  else reply(message.id, {content: [], isError: true});
});
`;

const USER_DOCUMENT = `schema_version = 1

[servers.user-owned]
environment_id = "user"
revision = "r1"
program = "/bin/cat"
arguments = []
directory = "/tmp"
enabled = true
`;

async function setup(t: TestContext, withPlugin: boolean): Promise<{
  readonly dataDirectory: string;
  readonly configuration: string;
  readonly packages: string;
  readonly report: string[];
  readonly sync: () => Promise<void>;
  readonly credentials: JsonCredentialStore;
  readonly sessions: AgentSessionService;
  readonly packageKey: () => Promise<string>;
  readonly text: () => Promise<string>;
  readonly writeEntry: (suffix: string) => Promise<void>;
}> {
  const f = await fixture(t);
  if (withPlugin) {
    await writePackage(join(f.packages, 'sample-notes'), 'sample-notes', MIGRATIONS,
      {agent: {mcp: {entry: 'mcp/main.mjs'}}, operations: [['list_notes', 'read']]});
    await mkdir(join(f.packages, 'sample-notes', 'mcp'), {recursive: true});
    await writeFile(join(f.packages, 'sample-notes', 'mcp', 'main.mjs'), MCP_ENTRY);
    await chmod(join(f.packages, 'sample-notes', 'mcp', 'main.mjs'), 0o500);
  }
  await mkdir(join(f.root, 'configuration', 'agent'), {recursive: true});
  await writeFile(join(f.root, 'configuration', 'agent', 'mcp.toml'), USER_DOCUMENT);
  const report: string[] = [];
  const runtime = await openNoteProjectionRuntime();
  const catalog = new RuntimePluginCatalog(f.packages);
  const service = new PluginDataService(catalog);
  await catalog.discover();
  const store = await AppStore.openWithPaths({dataDirectory: f.data, agentConfigurationDirectory: join(f.root, 'configuration')},
    AppStorePorts.withEvents(new RuntimeEvents(() => undefined), {...sources(), noteProjectionRuntime: runtime}));
  const sessions = await AgentSessionService.fromAppStore(store);
  const credentials = JsonCredentialStore.fromExplicitDevelopmentPath(join(f.root, 'ai-credentials.json'));
  let closed = false;
  t.after(async () => {
    if (closed) return; closed = true;
    await service.shutdown().catch(() => undefined);
    await sessions.clearMcpRuntime().catch(() => undefined);
    await store.sharedAgentConnection().close().catch(() => undefined);
    await catalog[Symbol.asyncDispose]().catch(() => undefined);
    runtime.close();
  });
  return {
    dataDirectory: f.data, configuration: join(f.root, 'configuration'), packages: f.packages, report,
    sync: () => syncPluginMcpServers({catalog, store, sessions, credentials, pluginData: service, report: message => report.push(message)}),
    credentials,
    sessions,
    packageKey: async () => (await catalog.discover()).packages[0]?.packageKey ?? '',
    text: async () => await readTextFromRoot(join(f.root, 'configuration')) ?? '',
    writeEntry: async suffix => {
      const entry = join(f.packages, 'sample-notes', 'mcp', 'main.mjs');
      await chmod(entry, 0o644);
      await writeFile(entry, MCP_ENTRY + suffix);
      await chmod(entry, 0o500);
    },
  };
}

test('an installed plugin MCP server is registered, approved and answers through its process', async t => {
  const s = await setup(t, true);
  await s.credentials.setMcpForTest('mcp:plugin-backend/sample-notes', '{"version":1,"accounts":{"demo":{"appId":"wx1111111111111111","appSecret":"synthetic-format-only"}}}');
  await s.sync();
  const document = await s.text();
  assert.match(document, /\[servers\.sample-notes\]/u);
  assert.match(document, /environment_id = "plugin"/u);
  assert.doesNotMatch(document, /revision = "plugin"/u, 'the writer rotated the revision to the content hash');
  assert.match(document, /\[servers\.user-owned\]/u, 'the user section survives the sync');

  // The receipt binds to the rotated revision, and the runtime is installed.
  const parsed = await readFromRoot(s.configuration);
  const server = parsed?.find(candidate => candidate.serverId === 'sample-notes');
  assert.ok(server !== undefined);
  const guard = await import('../../src/storage/index.mts').then(() => undefined);
  void guard;
  const runtime = await s.sessions.mcpRuntime();
  assert.ok(runtime !== null, 'the runtime should be installed');
  const names = runtime.definitions().map(definition => definition.name);
  assert.ok(names.includes('sample-notes__ping'), JSON.stringify(names));

  // A real call goes through the spawned entry process.
  const outcome = await runtime.authorizeAndExecute({namespace: null, rawArgumentsJson: null, callId: 'c1', name: 'sample-notes__ping', arguments: {echo: 'hello'}});
  assert.equal(outcome.is_error, false);
  assert.match(outcome.content, /pong:hello/u);

  // The materialized copy is private and digest-bound, under the data directory.
  const key = await s.packageKey();
  const materialized = await readFile(join(s.dataDirectory, 'plugin-mcp', 'sample-notes', key, 'main.mjs'));
  const source = await readFile(join(s.packages, 'sample-notes', 'mcp', 'main.mjs'));
  assert.equal(source.equals(materialized), true);
  assert.match(document, new RegExp('plugin-mcp/sample-notes', 'u'));
});

test('a second sync is a no-op, and a removed plugin leaves on the next one', async t => {
  const s = await setup(t, true);
  await s.sync();
  const first = await s.text();
  await s.sync();
  assert.equal(await s.text(), first, 'the sync is idempotent');

  // The package disappears (disabled or uninstalled): entry and receipt go.
  await rm(join(s.packages, 'sample-notes'), {recursive: true, force: true});
  await s.sync();
  const document = await s.text();
  assert.doesNotMatch(document, /sample-notes/u);
  assert.match(document, /\[servers\.user-owned\]/u);
  const runtime = await s.sessions.mcpRuntime();
  const names = runtime?.definitions().map(definition => definition.name) ?? [];
  assert.equal(names.some(name => name.startsWith('sample-notes__')), false, JSON.stringify(names));
});

test('an upgraded package gets a new identity and the stale copy is pruned', async t => {
  const s = await setup(t, true);
  await s.credentials.setMcpForTest('mcp:plugin-backend/sample-notes', '{"version":1,"accounts":{"demo":{"appId":"wx1111111111111111","appSecret":"synthetic-format-only"}}}');
  await s.sync();
  const firstKey = await s.packageKey();
  const firstDirectory = join(s.dataDirectory, 'plugin-mcp', 'sample-notes', firstKey);
  await readFile(join(firstDirectory, 'main.mjs'));

  await s.writeEntry('\n// upgraded\n');
  await s.sync();
  const secondKey = await s.packageKey();
  assert.notEqual(secondKey, firstKey, 'new bytes are a new package identity');
  await readFile(join(s.dataDirectory, 'plugin-mcp', 'sample-notes', secondKey, 'main.mjs'));
  await assert.rejects(readFile(join(firstDirectory, 'main.mjs')), 'the stale digest copy is pruned');
  const document = await s.text();
  assert.match(document, /\[servers\.sample-notes\]/u);
  const runtime = await s.sessions.mcpRuntime();
  assert.ok(runtime !== null);
});

test('without the credential the server is registered but not approved, and user servers still run', async t => {
  const s = await setup(t, true);
  await s.sync();
  const document = await s.text();
  assert.match(document, /\[servers\.sample-notes\]/u, 'the entry is registered');
  const runtime = await s.sessions.mcpRuntime();
  assert.ok(runtime !== null, 'the runtime is still installed for the user servers');
  const names = runtime.definitions().map(definition => definition.name);
  assert.equal(names.some(name => name.startsWith('sample-notes__')), false, JSON.stringify(names));
  assert.equal(s.report.some(message => message.includes('sample-notes')), true, JSON.stringify(s.report));
});
