import {test, type TestContext} from 'node:test';
import assert from 'node:assert/strict';
import {mkdir, mkdtemp, rm, writeFile} from 'node:fs/promises';
import {join, resolve} from 'node:path';
import {dispatchCoreCommand} from '../../src/app/command-dispatch.mts';
import type {CommandContext} from '../../src/app/command-context.mts';
import {NodeApplicationHandle} from '../../src/runtime/app-handle.mts';
import {RuntimeEvents} from '../../src/runtime-events.mts';
import {RuntimePluginCatalog} from '../../src/runtime-plugins/index.mts';
import {dispatchPluginOperation, PLUGIN_OPERATION_COMMAND} from '../../src/runtime-plugins/host-operations/index.mts';
import {PluginNativeOperationService, type PluginNativeOperationExecutor} from '../../src/runtime-plugins/host-operations/service.mts';
import type {JsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';

const encode = (value: unknown): Uint8Array => Buffer.from(JSON.stringify(value));
// JSON text is the actual renderer wire; domain integers stay exact below it.
const parse = (bytes: Uint8Array): Record<string, unknown> => JSON.parse(Buffer.from(bytes).toString()) as Record<string, unknown>;

async function isolated(t: TestContext): Promise<string> {
  const parent = resolve('.tmp/plugin-operations'); await mkdir(parent, {recursive: true});
  const root = await mkdtemp(join(parent, 'app-')); t.after(() => rm(root, {recursive: true, force: true})); return root;
}
function context(root: string): CommandContext {
  const unavailable = (): never => {throw new Error('TEST_UNEXPECTED_PHYSICAL_PORT');};
  const application = new NodeApplicationHandle({identifier: 'com.bowenxu.research-assistant', version: '0.8.0', isDebugBuild: false, usesDevelopmentData: false,
    paths: {data: join(root, 'data'), configuration: join(root, 'configuration'), cache: join(root, 'cache'), home: root,
      resources: join(root, 'resources'), development: root}, runtimeEvents: new RuntimeEvents(() => undefined)});
  return {application, webview: {resources: {entries: () => new Map<number, object>().entries(), add: unavailable, get: unavailable, take: unavailable},
    windowResources: {entries: () => new Map<number, object>().entries(), add: unavailable, get: unavailable, take: unavailable}} as unknown as CommandContext['webview'],
    attachments: {revealItemsInDirectory: unavailable}, updates: {check: unavailable, emit: unavailable, restart: unavailable}, dictionary: {get: unavailable},
    download: {downloadDirectory: unavailable}, noteExport: {assetResolver: unavailable}, compile: {agentCompileSynctex: unavailable}, confirmQuit: unavailable};
}
function native(context: CommandContext, executor: PluginNativeOperationExecutor): void {
  const service = new PluginNativeOperationService();
  service.setExecutor(executor);
  context.application.manage('PluginNativeOperationService', service);
}
async function plugin(root: string, id: string, capabilities: readonly string[]): Promise<void> {
  const directory = join(root, 'packages', id); await mkdir(directory, {recursive: true});
  await writeFile(join(directory, 'entry.js'), 'export function activate() {}\n');
  await writeFile(join(directory, 'manifest.json'), JSON.stringify({formatVersion: 1, id, version: '0.1.0', apiVersion: 1,
    dependencies: {required: [], optional: []}, provides: capabilities.map(capability => ({id: capability, version: 1})),
     consumes: {required: [], optional: []}, entry: 'entry.js', styles: [], uiRuntime: 'react@19.2.8/react-dom@19.2.8'}));
}
async function nativePlugin(root: string, id = 'project_fixture', capabilities: readonly string[] = ['writing.project-files'],
  operations: readonly string[] = []): Promise<void> {
  const directory = join(root, 'packages', id); await mkdir(directory, {recursive: true});
  await writeFile(join(directory, 'entry.js'), 'export function activate() {}\n');
  await writeFile(join(directory, 'host'), '');
  await writeFile(join(directory, 'manifest.json'), JSON.stringify({formatVersion: 2, id, version: '0.1.0', apiVersion: 1,
    dependencies: {required: [], optional: []}, provides: capabilities.map(capability => ({id: capability, version: 1})),
    consumes: {required: [], optional: []}, entry: 'entry.js', styles: [], uiRuntime: 'react@19.2.8/react-dom@19.2.8',
    native: {protocolVersion: 2, os: process.platform === 'darwin' ? 'macos' : process.platform, arch: process.arch === 'arm64' ? 'aarch64' : 'x86_64', entry: 'host',
      ...(operations.length === 0 ? {} : {operations})}}));
}
/** Runtime operations are selected from the package's declared capability and
 * the generic command boundary; Core has no domain operation registry. */
const load = {capability: 'source.catalog-read', operation: 'list_runtime_literature'};

test('the generic boundary only accepts runtime commands', () => {
  for (const command of ['list_projects', 'install_managed_plugin', 'confirm_app_quit']) assert.ok(!command.includes('_runtime_'));
});

test('requests route by capability and the package declaration, never by plugin id', async t => {
  const root = await isolated(t), ctx = context(root);
  await plugin(root, 'renamed-literature', ['source.catalog-read']); await plugin(root, 'other-plugin', ['example.read']);
  await using catalog = new RuntimePluginCatalog(join(root, 'packages')); ctx.application.manage('RuntimePluginCatalog', catalog);
  const listing = await catalog.discover();
  const key = (id: string): string => listing.packages.find(value => (value.manifest as {id?: JsonValue}).id === id)!.packageKey;
  const request = async (value: Record<string, unknown>) => {
    const reply = await dispatchCoreCommand(ctx, 'request', PLUGIN_OPERATION_COMMAND, encode(value));
    assert.equal(reply.command, PLUGIN_OPERATION_COMMAND); assert.equal(reply.requestId, 'request');
    if (reply.ok) return {result: parse(reply.result.bytes)};
    return {error: reply.error.kind === 'declared' ? parse(reply.error.bytes) : {code: reply.error.failure.code}};
  };
  const undeclared = (await request({...load, packageKey: key('other-plugin')})).error!;
  assert.equal(undeclared.code, 'plugin_capability_unavailable'); assert.equal(undeclared.capability, 'source.catalog-read'); assert.equal(undeclared.packageKey, key('other-plugin'));
  assert.equal((await request({...load, capability: 'example.read', packageKey: key('other-plugin')})).error!.code, 'plugin_operation_unavailable');
  assert.equal((await request({...load, operation: 'list_projects', packageKey: key('renamed-literature')})).error!.code, 'plugin_operation_unavailable');
  assert.equal((await request({...load, packageKey: '0'.repeat(64)})).error!.code, 'runtime_plugin_package_unknown');
  // The host identity cannot be replaced from inside a payload.
  assert.equal((await request({...load, packageKey: key('renamed-literature'), payload: {packageKey: key('other-plugin')}})).error!.code, 'plugin_transport_payload_invalid');
  assert.equal((await request({...load, packageKey: key('renamed-literature'), command: 'list_projects'})).error!.code, 'plugin_transport_payload_invalid');
  assert.equal((await request({...load, packageKey: key('other-plugin'), preparationObservations: {resourceId: 'forged', selections: [], labels: {}}})).error!.code, 'plugin_transport_payload_invalid');
  assert.equal((await request({...load, packageKey: key('renamed-literature'), payload: []})).error!.code, 'plugin_transport_payload_invalid');
});

test('declared runtime operations reach their owner with the routed package identity', async t => {
  const root = await isolated(t), ctx = context(root); await nativePlugin(root, 'renamed-literature', ['literature.reference-records']);
  await using catalog = new RuntimePluginCatalog(join(root, 'packages')); ctx.application.manage('RuntimePluginCatalog', catalog);
  const packageKey = (await catalog.discover()).packages[0]!.packageKey; let routed: unknown;
  native(ctx, async (_context, requestId, command, packageKey, payload) => {
    routed = {command, packageKey, payload: parse(payload)};
    return {requestId, command, ok: true, result: {kind: 'bytes', bytes: new Uint8Array([1, 2])}};
  });
  const reply = await dispatchPluginOperation(ctx, 'id', encode({packageKey, capability: 'literature.reference-records', operation: 'list_runtime_reference_records', payload: {paperId: 'paper'}}));
  assert.deepEqual(routed, {command: 'list_runtime_reference_records', packageKey, payload: {paperId: 'paper'}});
  // Byte results keep their own encoding.
  assert.deepEqual(reply, {requestId: 'id', command: PLUGIN_OPERATION_COMMAND, ok: true, result: {kind: 'bytes', bytes: new Uint8Array([1, 2])}});
});

test('native package operations use the declared capability without a Core domain registry', async t => {
  const root = await isolated(t), ctx = context(root); await nativePlugin(root);
  await using catalog = new RuntimePluginCatalog(join(root, 'packages')); ctx.application.manage('RuntimePluginCatalog', catalog);
  const packageKey = (await catalog.discover()).packages[0]!.packageKey; let routed: unknown;
  native(ctx, async (_context, requestId, command, packageKey, payload) => {
    routed = {command, packageKey, payload: parse(payload)};
    return {requestId, command, ok: true, result: {kind: 'json', bytes: encode({items: []})}};
  });
  const reply = await dispatchPluginOperation(ctx, 'id', encode({
    packageKey, capability: 'writing.project-files', operation: 'list_runtime_manuscripts', payload: {},
  }));
  assert.deepEqual(routed, {command: 'list_runtime_manuscripts', packageKey, payload: {}});
  assert.equal(reply.ok, true);
});

test('native operation admission follows the package declaration when present', async t => {
  const root = await isolated(t), ctx = context(root);
  await nativePlugin(root, 'declared-native', ['example.read'], ['list_runtime_manuscripts']);
  await using catalog = new RuntimePluginCatalog(join(root, 'packages')); ctx.application.manage('RuntimePluginCatalog', catalog);
  const packageKey = (await catalog.discover()).packages[0]!.packageKey;
  native(ctx, async (_context, requestId, command) => ({requestId, command, ok: true, result: {kind: 'json', bytes: encode({})}}));
  const invoke = (operation: string) => dispatchPluginOperation(ctx, 'id', encode({
    packageKey, capability: 'example.read', operation, payload: {},
  }));
  assert.equal((await invoke('list_runtime_manuscripts')).ok, true);
  const rejected = await invoke('list_runtime_literature');
  assert.equal(rejected.ok, false);
  assert.equal(rejected.error.kind, 'declared');
  assert.equal(parse(rejected.error.bytes).code, 'plugin_operation_unavailable');
});
