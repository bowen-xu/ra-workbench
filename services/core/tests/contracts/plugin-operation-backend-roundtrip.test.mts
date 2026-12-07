/** The wire a plugin's renderer sends reaches its backend process and its
 * answer comes back as the operation result: one round trip over the generic
 * command boundary with a real backend process behind it. */
import test, {type TestContext} from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {join, resolve} from 'node:path';
import {dispatchCoreCommand} from '../../src/app/command-dispatch.mts';
import type {CommandContext} from '../../src/app/command-context.mts';
import {NodeApplicationHandle} from '../../src/runtime/app-handle.mts';
import {RuntimeEvents} from '../../src/runtime-events.mts';
import {RuntimePluginCatalog} from '../../src/runtime-plugins/index.mts';
import {PLUGIN_OPERATION_COMMAND} from '../../src/runtime-plugins/host-operations/index.mts';
import {PluginDataService} from '../../src/plugin-data/service.mts';
import {loadPluginData} from '../../src/plugin-data/declaration.mts';
import {BACKEND, fixture, MIGRATIONS, start, STATEMENTS, writePackage, type Statement} from './plugin-data-fixture.mts';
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

test('transport isolates packages with the same capability and write request id', async t => {
  const f = await fixture(t);
  // Both independently supplied packages expose the same capability and API,
  // but own separate physical tables in Core's one SQLite database.
  const otherStatements: Record<string, Statement> = Object.fromEntries(
    Object.entries(STATEMENTS).map(([name, [access, sql, parameters, columns]]) =>
      [name, [access, sql.replaceAll('sample_notes__', 'sample_other__'), parameters, columns]]));
  const callLog = join(f.root, 'other-backend-calls');
  const otherBackend = BACKEND.replace('import {serveBackend', "import {appendFile} from 'node:fs/promises';\nimport {serveBackend")
    .replace('async list_notes({read}) {', `async list_notes({read}) {await appendFile(${JSON.stringify(callLog)}, 'list\\n');`)
    .replace('async peek_core({read}) {', `async peek_core({read}) {await appendFile(${JSON.stringify(callLog)}, 'peek\\n');`);
  await writePackage(join(f.packages, 'sample-notes'), 'sample-notes', MIGRATIONS,
    {operations: [['list_notes', 'read'], ['put_note', 'write'], ['peek_core', 'read']]});
  await writePackage(join(f.packages, 'sample-other'), 'sample-other', MIGRATIONS.map(sql => sql.replaceAll('sample_notes__', 'sample_other__')),
    {backend: otherBackend, statements: otherStatements, operations: [['list_notes', 'read'], ['put_note', 'write']]});
  let app = await start(t, f), ctx = context(f.root);
  ctx.application.manage('RuntimePluginCatalog', app.catalog);
  ctx.application.manage('PluginDataService', app.service);
  const key = (id: string) => app.packages.find(item => (item.manifest as {id: string}).id === id)!.packageKey;
  const invoke = async (id: string, capability: string, operation: string, payload: Record<string, unknown> = {}, requestId?: string) => {
    const reply = await dispatchCoreCommand(ctx, 'wire-request', PLUGIN_OPERATION_COMMAND, encode({
      packageKey: key(id), capability, operation, payload, ...(requestId === undefined ? {} : {requestId}),
    }));
    assert.equal(reply.command, PLUGIN_OPERATION_COMMAND);
    assert.equal(reply.requestId, 'wire-request');
    if (reply.ok) return {result: parse(reply.result.bytes)};
    assert.equal(reply.error.kind, 'declared');
    return {error: parse(reply.error.bytes)};
  };
  const put = (id: string, body: string, requestId?: string) => invoke(id, 'sample.storage', 'put_note',
    {id: 'same-note', body, expectedRevision: 0}, requestId);
  assert.equal((await put('sample-notes', 'first')).error?.code, 'plugin_operation_request_id_required');
  assert.deepEqual((await put('sample-notes', 'first', 'same-request')).result, {id: 'same-note', revision: 1});
  assert.deepEqual((await put('sample-other', 'second', 'same-request')).result, {id: 'same-note', revision: 1});
  // A replay returns the original result without attempting the stale write;
  // changing its payload in that package is rejected.
  assert.deepEqual((await put('sample-notes', 'first', 'same-request')).result, {id: 'same-note', revision: 1});
  assert.equal((await put('sample-notes', 'changed', 'same-request')).error?.code, 'plugin_operation_request_reused');
  assert.deepEqual((await invoke('sample-notes', 'sample.storage', 'list_notes')).result,
    {notes: [{id: 'same-note', body: 'first', revision: 1}]});
  assert.deepEqual((await invoke('sample-other', 'sample.storage', 'list_notes')).result,
    {notes: [{id: 'same-note', body: 'second', revision: 1}]});
  // Declaring the capability does not grant an operation declared by another
  // package, and the caller cannot substitute an undeclared capability.
  const callsBeforeRefusal = await readFile(callLog, 'utf8');
  assert.equal((await invoke('sample-other', 'sample.storage', 'peek_core')).error?.code, 'plugin_operation_unavailable');
  assert.equal((await invoke('sample-other', 'sample.secret', 'list_notes')).error?.code, 'plugin_capability_unavailable');
  assert.equal(await readFile(callLog, 'utf8'), callsBeforeRefusal);

  // The same isolation and receipt behavior survives a cold database reopen.
  await app.close();
  app = await start(t, f);
  ctx = context(f.root);
  ctx.application.manage('RuntimePluginCatalog', app.catalog);
  ctx.application.manage('PluginDataService', app.service);
  assert.deepEqual((await put('sample-other', 'second', 'same-request')).result, {id: 'same-note', revision: 1});
  assert.equal((await put('sample-other', 'changed', 'same-request')).error?.code, 'plugin_operation_request_reused');
  assert.deepEqual((await invoke('sample-notes', 'sample.storage', 'list_notes')).result,
    {notes: [{id: 'same-note', body: 'first', revision: 1}]});
  assert.deepEqual((await invoke('sample-other', 'sample.storage', 'list_notes')).result,
    {notes: [{id: 'same-note', body: 'second', revision: 1}]});
});
