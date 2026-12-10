import assert from 'node:assert/strict';
import {test, type TestContext} from 'node:test';
import {configure, DIRECTORY_VARIABLE, type RuntimePluginPlatform, type CoreAsset} from '../../src/app/runtime-plugins.mts';
import {RuntimePluginError} from '../../src/runtime-plugins/index.mts';

function harness(t: TestContext) {
  for (const name of [DIRECTORY_VARIABLE]) {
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
  t.after(async () => {await app.catalog[Symbol.asyncDispose]();});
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
