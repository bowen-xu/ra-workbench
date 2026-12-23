import {test, type TestContext} from 'node:test';
import assert from 'node:assert/strict';
import {mkdir, mkdtemp, rm, writeFile} from 'node:fs/promises';
import {join, resolve} from 'node:path';
import {dispatchCoreCommand} from '../../src/app/command-dispatch.mts';
import type {CommandContext} from '../../src/app/command-context.mts';
import {NodeApplicationHandle} from '../../src/runtime/app-handle.mts';
import {RuntimeEvents} from '../../src/runtime-events.mts';
import {RuntimePluginCatalog} from '../../src/runtime-plugins/index.mts';
import type {PluginDataService} from '../../src/plugin-data/service.mts';
import {dispatchPluginOperation, PLUGIN_OPERATION_COMMAND} from '../../src/runtime-plugins/host-operations/index.mts';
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
    updates: {check: unavailable, emit: unavailable, restart: unavailable}, dictionary: {get: unavailable},
    download: {downloadDirectory: unavailable}, noteExport: {assetResolver: unavailable}, confirmQuit: unavailable};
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
const load = {capability: 'source.catalog-read', operation: 'list_runtime_sources'};

test('the generic boundary only accepts runtime commands', () => {
  for (const command of ['list_projects', 'install_managed_plugin', 'confirm_app_quit']) assert.ok(!command.includes('_runtime_'));
});

test('requests route by capability and the package declaration, never by plugin id', async t => {
  const root = await isolated(t), ctx = context(root);
  await plugin(root, 'renamed-catalog', ['source.catalog-read']); await plugin(root, 'other-plugin', ['example.read']);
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
  assert.equal((await request({...load, operation: 'list_projects', packageKey: key('renamed-catalog')})).error!.code, 'plugin_operation_unavailable');
  assert.equal((await request({...load, packageKey: '0'.repeat(64)})).error!.code, 'runtime_plugin_package_unknown');
  // The host identity cannot be replaced from inside a payload.
  assert.equal((await request({...load, packageKey: key('renamed-catalog'), payload: {packageKey: key('other-plugin')}})).error!.code, 'plugin_transport_payload_invalid');
  assert.equal((await request({...load, packageKey: key('renamed-catalog'), command: 'list_projects'})).error!.code, 'plugin_transport_payload_invalid');
  assert.equal((await request({...load, packageKey: key('other-plugin'), preparationObservations: {resourceId: 'forged', selections: [], labels: {}}})).error!.code, 'plugin_transport_payload_invalid');
  assert.equal((await request({...load, packageKey: key('renamed-catalog'), payload: []})).error!.code, 'plugin_transport_payload_invalid');
});

test('native-only package operations are refused without legacy Core command fallback', async t => {
  const root = await isolated(t), ctx = context(root);
  await nativePlugin(root, 'declared-native', ['example.read'], ['list_runtime_example']);
  await using catalog = new RuntimePluginCatalog(join(root, 'packages')); ctx.application.manage('RuntimePluginCatalog', catalog);
  const packageKey = (await catalog.discover()).packages[0]!.packageKey;
  const reply = await dispatchPluginOperation(ctx, 'id', encode({
    packageKey, capability: 'example.read', operation: 'list_runtime_example', payload: {},
  }));
  assert.equal(reply.ok, false);
  assert.equal(reply.error.kind, 'declared');
  assert.equal(parse(reply.error.bytes).code, 'plugin_operation_unavailable');
  const undeclaredCap = await dispatchPluginOperation(ctx, 'id', encode({
    packageKey, capability: 'example.missing', operation: 'list_runtime_example', payload: {},
  }));
  assert.equal(undeclaredCap.ok, false);
  assert.equal(undeclaredCap.error.kind, 'declared');
  assert.equal(parse(undeclaredCap.error.bytes).code, 'plugin_capability_unavailable');
});

test('declared data operations route through PluginDataService with exact capability and encoding', async t => {
  const root = await isolated(t), ctx = context(root);
  await plugin(root, 'data-plugin', ['example.data']);
  await using catalog = new RuntimePluginCatalog(join(root, 'packages')); ctx.application.manage('RuntimePluginCatalog', catalog);
  const packageKey = (await catalog.discover()).packages[0]!.packageKey;
  const calls: unknown[] = [];
  ctx.application.manage('PluginDataService', {
    async serves(key: string, capability: string, operation: string) {
      return key === packageKey && capability === 'example.data' && operation === 'run_example_exact';
    },
    async run(call: unknown) {
      calls.push(call);
      return {ok: true};
    },
  } as unknown as PluginDataService);

  const reply = await dispatchPluginOperation(ctx, 'req-data', encode({
    packageKey,
    capability: 'example.data',
    operation: 'run_example_exact',
    payload: {count: 1},
    requestId: 'op-req-1',
    valueFormat: 'exact-json',
  }));
  assert.equal(reply.ok, true);
  assert.equal(reply.result.kind, 'json');
  assert.deepEqual(parse(reply.result.bytes), {ok: true});
  assert.deepEqual(calls, [{
    packageKey,
    capability: 'example.data',
    operation: 'run_example_exact',
    payload: {count: 1n},
    requestId: 'op-req-1',
    valueFormat: 'exact-json',
  }]);
});

test('dispatchPluginOperation preserves native binary replies from PluginDataService.runTransport', async t => {
  const root = await isolated(t), ctx = context(root);
  await plugin(root, 'binary-plugin', ['example.binary']);
  await using catalog = new RuntimePluginCatalog(join(root, 'packages')); ctx.application.manage('RuntimePluginCatalog', catalog);
  const packageKey = (await catalog.discover()).packages[0]!.packageKey;
  const payload = Uint8Array.from([0x25, 0x50, 0x44, 0x46, 0x2d]);
  ctx.application.manage('PluginDataService', {
    async serves(key: string, capability: string, operation: string) {
      return key === packageKey && capability === 'example.binary' && operation === 'read_binary';
    },
    async runTransport() {
      return {kind: 'bytes', bytes: payload};
    },
  } as unknown as PluginDataService);

  const reply = await dispatchPluginOperation(ctx, 'req-bin', encode({
    packageKey,
    capability: 'example.binary',
    operation: 'read_binary',
    payload: {},
  }));
  assert.equal(reply.ok, true);
  assert.equal(reply.result.kind, 'bytes');
  assert.deepEqual(Array.from(reply.result.bytes), Array.from(payload));
});

test('dispatchPluginOperation surfaces sanitized cause codes without leaking raw error messages', async t => {
  const root = await isolated(t), ctx = context(root);
  await plugin(root, 'failing-plugin', ['example.fail']);
  await using catalog = new RuntimePluginCatalog(join(root, 'packages')); ctx.application.manage('RuntimePluginCatalog', catalog);
  const packageKey = (await catalog.discover()).packages[0]!.packageKey;
  ctx.application.manage('PluginDataService', {
    async serves() {return true;},
    async runTransport() {
      throw Object.assign(new Error('secret-token-should-not-leak /private/var/folders/...'), {code: 'ENOTEMPTY'});
    },
  } as unknown as PluginDataService);

  const reply = await dispatchPluginOperation(ctx, 'req-fail', encode({
    packageKey,
    capability: 'example.fail',
    operation: 'boom',
    payload: {},
  }));
  assert.equal(reply.ok, false);
  assert.equal(reply.error.kind, 'runtime');
  assert.equal(reply.error.failure.code, 'CORE_PLUGIN_OPERATION_FAILED');
  assert.equal(reply.error.failure.message, 'Core plugin operation failed (ENOTEMPTY)');
  assert.ok(!reply.error.failure.message.includes('secret-token-should-not-leak'));
});
