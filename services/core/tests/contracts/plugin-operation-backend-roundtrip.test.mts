/** The wire a plugin's renderer sends reaches its backend process and its
 * answer comes back as the operation result: one round trip over the generic
 * command boundary with a real backend process behind it. */
import test, {type TestContext} from 'node:test';
import assert from 'node:assert/strict';
import {join, resolve} from 'node:path';
import {dispatchCoreCommand} from '../../src/app/command-dispatch.mts';
import type {CommandContext} from '../../src/app/command-context.mts';
import {NodeApplicationHandle} from '../../src/runtime/app-handle.mts';
import {RuntimeEvents} from '../../src/runtime-events.mts';
import {RuntimePluginCatalog} from '../../src/runtime-plugins/index.mts';
import {PLUGIN_OPERATION_COMMAND} from '../../src/runtime-plugins/host-operations/index.mts';
import {PluginDataService} from '../../src/plugin-data/service.mts';
import {loadPluginData} from '../../src/plugin-data/declaration.mts';
import {fixture, MIGRATIONS, writePackage} from './plugin-data-fixture.mts';
import {openNoteProjectionRuntime} from '../../src/notes/catalog/node-runtime.mts';

const encode = (value: unknown): Uint8Array => Buffer.from(JSON.stringify(value));
const parse = (bytes: Uint8Array): Record<string, unknown> => JSON.parse(Buffer.from(bytes).toString()) as Record<string, unknown>;

function context(root: string): CommandContext {
  const unavailable = (): never => {throw new Error('TEST_UNEXPECTED_PHYSICAL_PORT');};
  const application = new NodeApplicationHandle({identifier: 'com.bowenxu.research-assistant', version: '0.8.0', isDebugBuild: false, usesDevelopmentData: false,
    paths: {data: join(root, 'data'), configuration: join(root, 'configuration'), cache: join(root, 'cache'), home: root,
      resources: join(root, 'resources'), development: root}, runtimeEvents: new RuntimeEvents(() => undefined)});
  return {application, webview: {resources: {entries: () => new Map<number, object>().entries(), add: unavailable, get: unavailable, take: unavailable},
    windowResources: {entries: () => new Map<number, object>().entries(), add: unavailable, get: unavailable, take: unavailable}} as unknown as CommandContext['webview'],
    attachments: {revealItemsInDirectory: unavailable}, updates: {check: unavailable, emit: unavailable, restart: unavailable}, dictionary: {get: unavailable},
    download: {downloadDirectory: unavailable}, noteExport: {assetResolver: unavailable}, compile: new Proxy({} as CommandContext['compile'], {get: unavailable}), confirmQuit: unavailable};
}

test('a renderer operation request runs in the package backend and returns its result', async t => {
  const f = await fixture(t);
  await writePackage(join(f.packages, 'sample-notes'), 'sample-notes', MIGRATIONS, {operations: [['list_notes', 'read']]});
  const ctx = context(f.root);
  assert.throws(() => Reflect.get(ctx.compile, 'unexpected'), /TEST_UNEXPECTED_PHYSICAL_PORT/);
  const catalog = new RuntimePluginCatalog(f.packages);
  ctx.application.manage('RuntimePluginCatalog', catalog);
  const listing = await catalog.discover();
  const declaration = await loadPluginData(catalog, listing.packages[0]!);
  assert.ok(declaration !== undefined);
  // The environment the assembly configures; this sample backend ignores it.
  const service = new PluginDataService(catalog, {backendEnvironment: async (pluginId, store) =>
    ({'RESEARCH_ASSISTANT_PLUGIN_DATA': join(store.pluginWorkspacesDirectory(), pluginId)})});
  ctx.application.manage('PluginDataService', service);
  const {AppStore} = await import('../../src/storage/app-store.mts');
  const {AppStorePorts} = await import('../../src/storage/ports.mts');
  const {sources} = await import('../../src/app/core-sources.mts');
  const runtime = await openNoteProjectionRuntime();
  const store = await AppStore.openWithPaths({dataDirectory: f.data, agentConfigurationDirectory: join(f.root, 'configuration')},
    AppStorePorts.withEvents(new RuntimeEvents(() => undefined), {...sources(), noteProjectionRuntime: runtime, pluginData: [declaration!]}));
  service.attach(store);
  // The fixture's own hook runs first and walks its closers, so the shutdown
  // happens there — the same order the application uses: backends first, then
  // the SQL/log owner, then the catalog and the projection runtime.
  f.closers.push(async () => {
    await service.shutdown();
    await store.sharedAgentConnection().close();
    await catalog[Symbol.asyncDispose]();
    runtime.close();
  });
  const packageKey = listing.packages[0]!.packageKey;

  // The wire the renderer sends: one JSON command frame, package identity on top.
  const reply = await dispatchCoreCommand(ctx, 'request-1', PLUGIN_OPERATION_COMMAND, encode({
    packageKey, capability: 'sample.storage', operation: 'list_notes', payload: {},
  }));
  assert.equal(reply.ok, true, JSON.stringify(reply));
  if (!reply.ok) throw new Error('the round trip failed');
  const {bytes} = (reply as {result: {bytes: Uint8Array}}).result;
  assert.equal((parse(bytes).notes as unknown[]).length, 0);

  // An undeclared operation is refused by the declaration, not by Core code.
  const refused = await dispatchCoreCommand(ctx, 'request-2', PLUGIN_OPERATION_COMMAND, encode({
    packageKey, capability: 'sample.storage', operation: 'other', payload: {},
  }));
  if (refused.ok) throw new Error('the undeclared operation ran');
  const failure = (refused as {error: {kind: string; bytes?: Uint8Array; failure?: {code: string; message?: string}}}).error;
  assert.equal(failure.kind === 'declared' && failure.bytes !== undefined ? parse(failure.bytes).code : '', 'plugin_operation_unavailable');
});
