import assert from 'node:assert/strict';
import {test, type TestContext} from 'node:test';
import {mkdir, mkdtemp, rm} from 'node:fs/promises';
import {fileURLToPath} from 'node:url';
import path from 'node:path';
import {configure, attachNoteTrace, attachWritingContext, purgeExpiredTrashOnStartup, DIRECTORY_VARIABLE, type RuntimePluginPlatform, type CoreAsset} from '../../src/app/runtime-plugins.mts';
import {RuntimePluginError} from '../../src/runtime-plugins/index.mts';
import {Binding} from '../../src/runtime-plugins/writing-projects/context.mts';
import {NativeHostError} from '../../src/runtime-plugins/native/diagnostics.mts';
import {sources} from '../../src/app/core-sources.mts';
import {AppStore} from '../../src/storage/app-store.mts';
import {PRODUCTION_IDENTIFIER} from '../../src/storage/environment.mts';
import {RuntimeEvents} from '../../src/runtime-events.mts';
import {openNoteProjectionRuntime} from '../../src/notes/catalog/node-runtime.mts';

const writingKeyVariable = 'RESEARCH_ASSISTANT_NATIVE_WRITING_PACKAGE_KEY';
function harness(t: TestContext) {
  for (const name of [DIRECTORY_VARIABLE, writingKeyVariable, 'RESEARCH_ASSISTANT_NATIVE_NOTE_TRACE_PACKAGE_KEY']) {
    const prior = process.env[name]; delete process.env[name];
    t.after(() => {if (prior === undefined) delete process.env[name]; else process.env[name] = prior;});
  }
  let handler: ((request: Request) => Promise<Response>) | undefined;
  const reports: string[] = [], resolutions: string[] = [];
  const shared = new Uint8Array(new SharedArrayBuffer(4)); shared.set([0, 255, 128, 1]);
  const asset: CoreAsset = {bytes: shared, mimeType: 'application/octet-stream', cspHeader: "default-src 'none'"};
  const platform: RuntimePluginPlatform = {
    protocol: {handle(scheme, callback) {
      assert.equal(scheme, 'ra-workbench-core'); handler = async request => {const response = await callback(request); assert.ok(response instanceof Response); return response;};
    }},
    resourceDirectory: async () => '/synthetic/unopened/resources', appDataDirectory: async () => '/synthetic/unopened/data',
    async resolveAsset(value) {resolutions.push(value); return value === '/asset.bin' ? asset : null;},
    configuredHeaders: {'x-synthetic-core': 'present'}, report(message) {reports.push(message);},
  };
  const app = configure(platform);
  t.after(async () => {await app.literatureTrace.shutdown(); await app.nativePreview.shutdown(); await app.catalog[Symbol.asyncDispose]();});
  return {app, reports, resolutions, shared, async request(url: string, method = 'GET', headers?: HeadersInit) {
    assert.ok(handler); const init: RequestInit = {method}; if (headers !== undefined) init.headers = headers; return handler(new Request(url, init));
  }};
}

test('production Core asset handler copies exact bytes, keeps headers and returns empty HEAD bodies', async t => {
  const h = harness(t), response = await h.request('ra-workbench-core://localhost/asset.bin');
  h.shared.fill(7);
  assert.deepEqual(new Uint8Array(await response.arrayBuffer()), new Uint8Array([0, 255, 128, 1]));
  assert.equal(response.headers.get('content-type'), 'application/octet-stream');
  assert.equal(response.headers.get('content-security-policy'), "default-src 'none'");
  assert.equal(response.headers.get('access-control-allow-origin'), 'ra-workbench-core://localhost');
  const crossOrigin = await h.request('ra-workbench-core://localhost/asset.bin', 'GET', {origin: 'ra-workbench://app'});
  assert.equal(crossOrigin.headers.get('access-control-allow-origin'), 'ra-workbench://app');
  assert.equal(response.headers.get('x-content-type-options'), 'nosniff');
  assert.equal(response.headers.get('x-synthetic-core'), 'present');
  assert.equal((await h.request('ra-workbench-core://localhost/asset.bin', 'HEAD')).status, 200);
  assert.equal(await (await h.request('ra-workbench-core://localhost/asset.bin', 'HEAD')).text(), '');
  assert.equal((await h.request('https://example.invalid/asset.bin')).status, 403);
  assert.equal((await h.request('ra-workbench-core://localhost/asset.bin', 'POST')).status, 405);
  assert.equal((await h.request('ra-workbench-core://localhost/missing')).status, 404);
});

test('production package handler preserves known resource status and identity and propagates foreign exceptions', async t => {
  const h = harness(t), key = 'a'.repeat(64), cause = RuntimePluginError.new('runtime_plugin_resource_changed', 'safe changed resource').package(key).resource('entry.js');
  const resource = t.mock.method(h.app.catalog, 'resource', async () => {throw cause;});
  const response = await h.request(`ra-workbench-core://localhost/plugins/${key}/entry.js`);
  assert.equal(response.status, 409); assert.deepEqual(await response.json(), cause.toJSON());
  assert.equal(response.headers.get('cache-control'), 'no-store');
  resource.mock.restore(); const unexpected = Symbol('unexpected resource failure');
  t.mock.method(h.app.catalog, 'resource', async () => {throw unexpected;});
  await assert.rejects(h.request(`ra-workbench-core://localhost/plugins/${key}/entry.js`), error => error === unexpected);
});

test('optional startup binding reports known catalog errors and leaves foreign failures intact', async t => {
  const h = harness(t), selected = sources(), known = RuntimePluginError.new('runtime_plugin_root_invalid', 'safe catalog cause');
  const discover = t.mock.method(h.app.catalog, 'discover', async () => {throw known;});
  assert.equal(await attachNoteTrace(h.app, selected), selected);
  assert.match(h.reports[0] ?? '', /runtime_plugin_root_invalid.*safe catalog cause/u);
  discover.mock.restore(); const unknown = new Error('unexpected discovery invariant');
  t.mock.method(h.app.catalog, 'discover', async () => {throw unknown;});
  await assert.rejects(attachNoteTrace(h.app, selected), cause => cause === unknown);
});

test('App composition installs the original writing Binding and startup purge keeps finite catalog errors', async t => {
  const h = harness(t), parent = fileURLToPath(new URL('../../../../.tmp/tests/app-runtime-bindings/', import.meta.url));
  await mkdir(parent, {recursive: true}); const directory = await mkdtemp(path.join(parent, 'case-'));
  using projection = await openNoteProjectionRuntime();
  let store: AppStore | undefined;
  try {
    store = await AppStore.open({identifier: PRODUCTION_IDENTIFIER, isDebugBuild: false, usesDevelopmentData: false,
      appDataDirectory: () => path.join(directory, 'data'), appConfigurationDirectory: () => path.join(directory, 'configuration'),
      runtimeEvents: new RuntimeEvents(() => {}),
    }, {...sources(), noteProjectionRuntime: projection});
    const key = 'b'.repeat(64); process.env[writingKeyVariable] = key;
    const selected = await attachWritingContext(h.app, store), binding = selected.nativeWritingContext();
    assert.ok(binding instanceof Binding); assert.equal(binding.packageKey, key);
    assert.equal(binding.catalog, h.app.catalog); assert.equal(binding.service, h.app.nativePreview);
    assert.equal(binding.clone(), binding); assert.equal(typeof binding.prepareWorkspace, 'function');
    assert.equal(selected.clone().nativeWritingContext(), binding); assert.equal(store.nativeWritingContext(), null);
    assert.deepEqual(await purgeExpiredTrashOnStartup(h.app, store), {kind: 'NoProvider'});
    const known = RuntimePluginError.new('runtime_plugin_root_invalid', 'safe startup cause').package(key);
    t.mock.method(h.app.catalog, 'discover', async () => {throw known;});
    await assert.rejects(purgeExpiredTrashOnStartup(h.app, store), cause => {
      assert.ok(cause instanceof NativeHostError); assert.equal(cause.code, known.code);
      assert.equal(cause.message, known.message); assert.equal(cause.packageKey, key);
      assert.equal(cause.instanceId, null); assert.equal(cause.requestId, null); return true;
    });
  } finally {try {await store?.sharedAgentConnection().close();} finally {await rm(directory, {recursive: true, force: true});}}
});
