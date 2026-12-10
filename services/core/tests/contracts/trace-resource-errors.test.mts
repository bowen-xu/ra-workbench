import assert from 'node:assert/strict';
import {test} from 'node:test';
import {RuntimePluginCatalog, RuntimePluginError, type RuntimePluginListing} from '../../src/runtime-plugins/index.mts';
import {NativeHostError} from '../../src/runtime-plugins/native/diagnostics.mts';
import {NativeProfile} from '../../src/runtime-plugins/native/profile.mts';
import {traceError, traceRuntimeError} from '../../src/runtime-plugins/literature-trace/service-error.mts';
import {selectEditableTemplate} from '../../src/runtime-plugins/literature-trace/service/structured-hbs/selection.mts';

test('catalog resource errors keep the original Trace profile and explicit package binding', () => {
  const source = RuntimePluginError.new('runtime_plugin_resource_changed', '资源字节已变化。').package('source-key').resource('data/synthetic.sql');
  const mapped = traceRuntimeError(source);
  assert.ok(mapped instanceof NativeHostError);
  assert.deepEqual(mapped.toJSON(), traceError(source.code, source.message).toJSON());
  assert.equal(mapped.pluginId, NativeProfile.pluginId(NativeProfile.SourceTrace));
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
  await assert.rejects(selectEditableTemplate(catalog, null), cause => {
    assert.ok(cause instanceof NativeHostError);
    assert.equal(cause.code, source.code); assert.equal(cause.message, source.message); assert.equal(cause.packageKey, null);
    return true;
  });
  const unexpected = new Error('synthetic discovery invariant');
  await using broken = new FailedDiscoveryCatalog(unexpected);
  await assert.rejects(selectEditableTemplate(broken, null), cause => cause === unexpected);
});
