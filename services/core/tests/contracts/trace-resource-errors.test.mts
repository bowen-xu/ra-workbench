import assert from 'node:assert/strict';
import {test, type TestContext} from 'node:test';
import fs from 'node:fs/promises';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {RuntimePluginCatalog, RuntimePluginError, type RuntimePluginListing} from '../../src/runtime-plugins/index.mts';
import {NativeHostError} from '../../src/runtime-plugins/native/diagnostics.mts';
import {NativeProfile} from '../../src/runtime-plugins/native/profile.mts';
import {traceError, traceRuntimeError} from '../../src/runtime-plugins/literature-trace/service-error.mts';
import {LiteratureTraceService} from '../../src/runtime-plugins/literature-trace/service.mts';
import {bibliographyResources} from '../../src/runtime-plugins/literature-trace/service/bibliography.mts';
import {selectUnreviewed} from '../../src/runtime-plugins/literature-trace/service/structured-hbs/selection.mts';

test('catalog resource errors keep the original Trace profile and explicit package binding', () => {
  const source = RuntimePluginError.new('runtime_plugin_resource_changed', '资源字节已变化。').package('source-key').resource('data/synthetic.sql');
  const mapped = traceRuntimeError(source);
  assert.ok(mapped instanceof NativeHostError);
  assert.deepEqual(mapped.toJSON(), traceError(source.code, source.message).toJSON());
  assert.equal(mapped.pluginId, NativeProfile.pluginId(NativeProfile.NoteTraceDecision));
  assert.equal(mapped.packageKey, null);
  assert.equal(mapped.package('selected-key'), mapped);
  assert.equal(mapped.packageKey, 'selected-key');
  assert.equal(source.packageKey, 'source-key');
  assert.equal(source.resourcePath, 'data/synthetic.sql');
});

test('foreign failures and already-owned host diagnostics propagate with their identity intact', () => {
  const native = traceError('plugin_host_capability_unavailable', '缺少所需能力。').package('selected-key');
  native.instanceId = 'existing-instance'; native.requestId = 'existing-request'; native.operationId = 'existing-operation';
  for (const cause of [native, new Error('synthetic programmer error'), {code: 'foreign', message: 'foreign'}, null, undefined, 17]) {
    let caught = false;
    try {traceRuntimeError(cause);} catch (error) {caught = true; assert.equal(error, cause);}
    assert.equal(caught, true);
  }
  assert.equal(native.instanceId, 'existing-instance');
  assert.equal(native.requestId, 'existing-request');
  assert.equal(native.operationId, 'existing-operation');
});

class FailedDiscoveryCatalog extends RuntimePluginCatalog {
  constructor(private readonly failure: unknown) {super(null);}
  override async discover(): Promise<RuntimePluginListing> {throw this.failure;}
}

test('production lazy selection maps catalog discovery failures and preserves unexpected failures', async () => {
  const source = RuntimePluginError.new('runtime_plugin_root_invalid', '插件根目录无效。');
  await using catalog = new FailedDiscoveryCatalog(source);
  await assert.rejects(selectUnreviewed(catalog, null), cause => {
    assert.ok(cause instanceof NativeHostError);
    assert.equal(cause.code, source.code); assert.equal(cause.message, source.message); assert.equal(cause.packageKey, null);
    return true;
  });
  const unexpected = new Error('synthetic discovery invariant');
  await using broken = new FailedDiscoveryCatalog(unexpected);
  await assert.rejects(selectUnreviewed(broken, null), cause => cause === unexpected);
});

async function fixture(t: TestContext, fault: 'missing' | 'digest' | 'changed' | null) {
  const parent = fileURLToPath(new URL('../../../../.tmp/stages-3/trace-resource-errors/cases/', import.meta.url));
  await fs.mkdir(parent, {recursive: true});
  const root = await fs.mkdtemp(path.join(parent, 'case-'));
  t.after(() => fs.rm(root, {recursive: true, force: true}));
  const directory = path.join(root, 'literature');
  await fs.mkdir(directory);
  const resource = 'catalog-bibliography-match-doi.v1.sql';
  await fs.cp(new URL('../../../../tests/fixtures/native-resources-v1/literature/', import.meta.url), path.join(directory, 'data'), {recursive: true});
  await fs.writeFile(path.join(directory, 'host'), 'synthetic unexecuted host');
  await fs.writeFile(path.join(directory, 'manifest.json'), JSON.stringify({
    formatVersion: 2, id: 'literature_library', version: '0.1.0', apiVersion: 1,
    dependencies: {required: [], optional: []}, consumes: {required: [], optional: []},
    provides: [{id: 'literature.note-trace-decision', version: 1}, {id: 'literature.catalog-read', version: 1}],
    native: {protocolVersion: 2, os: process.platform === 'darwin' ? 'macos' : process.platform,
      arch: process.arch === 'arm64' ? 'aarch64' : process.arch === 'x64' ? 'x86_64' : process.arch, entry: 'host'},
  }));
  const file = path.join(directory, 'data', resource);
  if (fault === 'missing') await fs.rm(file);
  if (fault === 'digest') await fs.writeFile(file, 'select 123;');
  const catalog = new RuntimePluginCatalog(root).withNativeWritingPreview(true);
  t.after(() => catalog[Symbol.asyncDispose]());
  const listing = await catalog.discover(), key = listing.packages[0]?.packageKey;
  assert.ok(key);
  if (fault === 'changed') await fs.writeFile(file, 'select 456;');
  const service = new LiteratureTraceService(catalog);
  t.after(() => service.shutdown());
  return {service, key};
}

for (const [fault, code] of [['missing', 'runtime_plugin_resource_unknown'], ['digest', 'runtime_plugin_data_digest_mismatch'], ['changed', 'runtime_plugin_resource_changed']] as const) {
  test(`production resource worker retains ${fault} catalog diagnostics and selected package`, async t => {
    const {service, key} = await fixture(t, fault);
    await assert.rejects(bibliographyResources(service, key), cause => {
      assert.ok(cause instanceof NativeHostError);
      assert.equal(cause.code, code); assert.equal(cause.packageKey, key);
      assert.equal(cause.pluginId, NativeProfile.pluginId(NativeProfile.NoteTraceDecision));
      assert.ok(cause.message.length > 0);
      assert.equal(cause.instanceId, null); assert.equal(cause.requestId, null);
      return true;
    });
    assert.equal(service.host, null);
  });
}

test('production resource worker accepts the original complete fixed SQL without starting a host', async t => {
  const {service, key} = await fixture(t, null);
  const resources = await bibliographyResources(service, key);
  assert.equal(resources.key, key);
  assert.equal(service.host, null);
});
