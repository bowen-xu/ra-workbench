import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {mkdir, mkdtemp, rm} from 'node:fs/promises';
import {join, resolve} from 'node:path';
import {test, type TestContext} from 'node:test';
import {configure, DIRECTORY_VARIABLE, type RuntimePluginPlatform, type CoreAsset} from '../../src/app/runtime-plugins.mts';
import {RuntimePluginError} from '../../src/runtime-plugins/index.mts';
import {PluginCacheService} from '../../src/runtime-plugins/cache/service.mts';
import {PluginCacheStore} from '../../src/runtime-plugins/cache/store.mts';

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

test('production plugin-cache handler streams immutable bytes with package isolation and strict validation', async t => {
  const h = harness(t);
  const keyA = 'a'.repeat(64), keyB = 'b'.repeat(64), unknownKey = 'c'.repeat(64);
  const hash = createHash('sha256').update('thumb:1', 'utf8').digest('hex');
  const emptyTypeHash = createHash('sha256').update('raw:1', 'utf8').digest('hex');

  // Before pluginCache is attached, requests fail with 503.
  const unavailable = await h.request(`ra-workbench-core://localhost/plugin-cache/${keyA}/${hash}`);
  assert.equal(unavailable.status, 503);
  assert.equal(unavailable.headers.get('cache-control'), 'no-store');

  const parent = resolve('.tmp/plugin-cache-protocol'); await mkdir(parent, {recursive: true});
  const cacheRoot = await mkdtemp(join(parent, 'cache-'));
  t.after(() => rm(cacheRoot, {recursive: true, force: true}));
  const store = new PluginCacheStore({root: cacheRoot});
  const service = new PluginCacheService({
    store,
    catalog: {
      package: async (packageKey: string) => {
        if (packageKey === keyA) return {manifest: {id: 'alpha'}};
        if (packageKey === keyB) return {manifest: {id: 'beta'}};
        throw RuntimePluginError.new('runtime_plugin_package_unknown', 'unknown package').package(packageKey);
      },
    },
  });
  h.app.pluginCache = service;

  const bytes = Uint8Array.from([82, 73, 70, 70, 1, 2, 3, 4]);
  await store.put('alpha', 'thumb:1', {type: 'image/webp', bytes});
  await store.put('alpha', 'raw:1', {type: '', bytes: Uint8Array.of(42)});

  // Valid GET streams exact bytes with immutable cache headers and safe CORS/CSP.
  const ok = await h.request(`ra-workbench-core://localhost/plugin-cache/${keyA}/${hash}`, 'GET', {origin: 'ra-workbench://app'});
  assert.equal(ok.status, 200);
  assert.deepEqual(new Uint8Array(await ok.arrayBuffer()), bytes);
  assert.equal(ok.headers.get('content-type'), 'image/webp');
  assert.equal(ok.headers.get('cache-control'), 'public, max-age=31536000, immutable');
  assert.equal(ok.headers.get('content-security-policy'), "default-src 'none'");
  assert.equal(ok.headers.get('x-content-type-options'), 'nosniff');
  assert.equal(ok.headers.get('access-control-allow-origin'), 'ra-workbench://app');

  // Empty stored MIME type falls back to application/octet-stream.
  const raw = await h.request(`ra-workbench-core://localhost/plugin-cache/${keyA}/${emptyTypeHash}`);
  assert.equal(raw.status, 200);
  assert.equal(raw.headers.get('content-type'), 'application/octet-stream');

  // HEAD returns headers and empty body.
  const head = await h.request(`ra-workbench-core://localhost/plugin-cache/${keyA}/${hash}`, 'HEAD');
  assert.equal(head.status, 200);
  assert.equal(head.headers.get('cache-control'), 'public, max-age=31536000, immutable');
  assert.equal((await head.arrayBuffer()).byteLength, 0);

  // Cross-plugin isolation: beta cannot read alpha's hash.
  const cross = await h.request(`ra-workbench-core://localhost/plugin-cache/${keyB}/${hash}`);
  assert.equal(cross.status, 404);
  assert.equal(cross.headers.get('cache-control'), 'no-store');

  // Unknown packageKey -> 404; missing hash -> 404.
  const unknownPkg = await h.request(`ra-workbench-core://localhost/plugin-cache/${unknownKey}/${hash}`);
  assert.equal(unknownPkg.status, 404);
  assert.equal((await unknownPkg.json()).code, 'runtime_plugin_package_unknown');
  assert.equal((await h.request(`ra-workbench-core://localhost/plugin-cache/${keyA}/${'0'.repeat(64)}`)).status, 404);

  // Retired plugin -> 403.
  await service.removePlugin('alpha');
  const retired = await h.request(`ra-workbench-core://localhost/plugin-cache/${keyA}/${hash}`);
  assert.equal(retired.status, 403);
  assert.equal(retired.headers.get('cache-control'), 'no-store');
  assert.equal((await retired.json()).code, 'plugin_cache_retired');

  // Malformed paths, extra segments, query strings, methods, foreign origins are rejected.
  for (const badPath of [
    '/plugin-cache',
    `/plugin-cache/${keyA}`,
    `/plugin-cache/not-a-key/${hash}`,
    `/plugin-cache/${keyA}/not-a-hash`,
    `/plugin-cache/${keyA}/${hash}/extra`,
    `/plugin-cache/${keyA}/${hash}?v=1`,
    `/plugin-cache/${keyA}/../${hash}`,
  ]) {
    assert.equal((await h.request(`ra-workbench-core://localhost${badPath}`)).status, 400, badPath);
  }
  assert.equal((await h.request(`ra-workbench-core://localhost/plugin-cache/${keyA}/${hash}`, 'POST')).status, 405);
  assert.equal((await h.request(`https://example.invalid/plugin-cache/${keyA}/${hash}`)).status, 403);
});
