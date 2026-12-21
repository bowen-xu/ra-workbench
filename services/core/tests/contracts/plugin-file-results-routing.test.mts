/** Internal routing contracts only: production manifest admission remains closed. */
import assert from 'node:assert/strict';
import {mkdir, writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {test} from 'node:test';
import {isJsonObject} from '@research-assistant/workbench-backend-sdk/json-wire';
import {PluginBackend} from '../../src/plugin-data/backend.mts';
import {PluginDataError} from '../../src/plugin-data/errors.mts';
import {findReadProvider, type NestedReadHost} from '../../src/plugin-data/nested-read.mts';
import {FILE_BACKEND, fileFixture} from './plugin-file-results-fixture.mts';
import {AppStore} from '../../src/storage/app-store.mts';
import {AppStorePorts} from '../../src/storage/ports.mts';
import {sources} from '../../src/app/core-sources.mts';
import {RuntimeEvents} from '../../src/runtime-events.mts';
import {openNoteProjectionRuntime} from '../../src/notes/catalog/node-runtime.mts';
import {attachPluginData, type RuntimePluginPlatform} from '../../src/app/runtime-plugins.mts';
import {RuntimePluginCatalog} from '../../src/runtime-plugins/index.mts';
import {PluginDataService} from '../../src/plugin-data/service.mts';
import {writePackage} from './plugin-data-fixture.mts';

const file = {name:'fixture_file', capability:'sample.storage', operation:'file_list', statement:'source'};
const error = (code: string) => (cause: unknown) => cause instanceof PluginDataError && cause.code === code && cause.outcome === 'notStarted';

test('service selects declared exact file operation and keeps an ordinary operation on its original route', async t => {
  const f = await fileFixture(t), data = {...f.data, fileResults:[file]};
  const original = f.app.service.declaration.bind(f.app.service);
  const declaration = t.mock.method(f.app.service, 'declaration', async (key: string) => key === data.packageKey ? data : original(key));
  const request = {packageKey:data.packageKey, capability:file.capability, operation:file.operation, payload:{}, valueFormat:'exact-json' as const};
  try {
    await f.insert('one', '{"large":9007199254740993,"zero":-0.0}');
    const result = await f.app.service.run(request);
    assert.ok(Array.isArray(result)); assert.ok(isJsonObject(result[0]));
    assert.equal(result[0].large, 9007199254740993n); assert.ok(Object.is(result[0].zero, -0));
    const ordinary = await f.app.service.run({...request, operation:'ping'});
    assert.ok(isJsonObject(ordinary)); assert.equal(ordinary.files, 1);
    await assert.rejects(f.app.service.run({packageKey:request.packageKey, capability:request.capability, operation:request.operation, payload:{}}), error('plugin_transport_encoding_mismatch'));
    await assert.rejects(f.app.service.runBackgroundPhase(request), error('plugin_operation_unavailable'));
    let called = false;
    await assert.rejects(f.app.service.withReadScope({packageKey:data.packageKey, capability:file.capability, operation:file.operation, valueFormat:'exact-json'},
      async () => {called = true;}), error('plugin_operation_unavailable'));
    assert.equal(called, false);
    const host = {catalog:f.app.catalog, declaration:f.app.service.declaration.bind(f.app.service)} as unknown as NestedReadHost;
    assert.equal(await findReadProvider(host, [], file.capability, file.operation, 'exact-json'), undefined);
  } finally {declaration.mock.restore();}
});

test('file routing rejects stale identity, missing schema and wrong capability before backend startup', async t => {
  const f = await fileFixture(t), data = {...f.data, fileResults:[file]}, staleKey = 'a'.repeat(64);
  const original = f.app.service.declaration.bind(f.app.service);
  const declaration = t.mock.method(f.app.service, 'declaration', async (key: string) => key === staleKey ? {...data, packageKey:staleKey} : key === data.packageKey ? data : original(key));
  const start = t.mock.method(PluginBackend, 'start', async () => {assert.fail('rejected requests must not start a backend');});
  const request = {packageKey:data.packageKey, capability:file.capability, operation:file.operation, payload:{}, valueFormat:'exact-json' as const};
  try {
    await assert.rejects(f.app.service.run({...request, packageKey:staleKey}), error('plugin_file_operation_unavailable'));
    await assert.rejects(f.app.service.run({...request, capability:'other'}), error('plugin_operation_unavailable'));
    const schema = t.mock.method(f.app.store, 'pluginSchema', () => undefined);
    try {await assert.rejects(f.app.service.run(request), error('plugin_data_not_migrated'));} finally {schema.mock.restore();}
    const refused = new PluginDataError('schema_refused', 'fixture refusal', 'notStarted');
    const refusal = t.mock.method(f.app.store, 'pluginSchema', () => ({kind:'refused', error:refused}));
    try {await assert.rejects(f.app.service.run(request), cause => cause === refused);} finally {refusal.mock.restore();}
    assert.equal(start.mock.callCount(), 0);
  } finally {start.mock.restore(); declaration.mock.restore();}
});

test('startup package identity is a value snapshot and incomplete discovery fails closed', async t => {
  const good = await fileFixture(t), id = good.data.pluginId, key = good.data.packageKey;
  assert.equal(good.app.store.pluginDataPackageKey(id), key);
  good.pluginData.splice(0, good.pluginData.length, {...good.data, packageKey:'b'.repeat(64)});
  assert.equal(good.app.store.pluginDataPackageKey(id), key);
  const incomplete = await fileFixture(t, FILE_BACKEND, false), data = {...incomplete.data, fileResults:[file]};
  assert.equal(incomplete.app.store.pluginDataPackageKey(data.pluginId), null);
  const original = incomplete.app.service.declaration.bind(incomplete.app.service);
  const declaration = t.mock.method(incomplete.app.service, 'declaration', async (key: string) => key === data.packageKey ? data : original(key));
  try {await assert.rejects(incomplete.app.service.run({packageKey:data.packageKey, capability:file.capability, operation:file.operation, payload:{}, valueFormat:'exact-json'}), error('plugin_file_operation_unavailable'));}
  finally {declaration.mock.restore();}
});

test('a real startup with two same-id selections refuses an ambiguous file owner', async t => {
  const f = await fileFixture(t), runtime = await openNoteProjectionRuntime();
  const paths = {dataDirectory:join(f.f.root,'ambiguous'), agentConfigurationDirectory:join(f.f.root,'ambiguous-config')};
  const data = [f.data, {...f.data, packageKey:'b'.repeat(64)}];
  const store = await AppStore.openWithPaths(paths, AppStorePorts.withEvents(new RuntimeEvents(() => {}),
    {...sources(), noteProjectionRuntime:runtime, pluginData:data, pluginDataSelectionComplete:true}));
  try {
    assert.equal(store.pluginDataPackageKey(f.data.pluginId), null);
    assert.equal(store.pluginSchema(f.data.pluginId)?.kind, 'refused');
  } finally {await store.sharedAgentConnection().close(); runtime.close();}
});

test('an empty actual discovery does not attest inherited plugin data as selected', async t => {
  const f = await fileFixture(t), directory = join(f.f.root, 'empty-packages'); await mkdir(directory);
  const catalog = new RuntimePluginCatalog(directory), service = new PluginDataService(catalog);
  const inherited = [f.data], platform = {report() {}} as unknown as RuntimePluginPlatform;
  try {
    const attached = await attachPluginData({catalog, platform, pluginData:service}, {...sources(), pluginData:inherited});
    assert.equal(attached.pluginData, inherited); // Preserve the prior migration source.
    assert.equal(attached.pluginDataSelectionComplete, false);
  } finally {await service.shutdown(); await catalog[Symbol.asyncDispose]();}
});

test('actual discovery rejects a same-id frontend/data pair without blocking another id', async t => {
  const f = await fileFixture(t), frontend = join(f.f.packages, 'frontend'), other = join(f.f.packages, 'other');
  await mkdir(frontend); await writeFile(join(frontend, 'entry.js'), 'export default null;');
  await writeFile(join(frontend, 'manifest.json'), JSON.stringify({formatVersion:1, id:f.data.pluginId, entry:'entry.js'}));
  await writePackage(other, 'other_plugin', [], {statements:{}, operations:[]});
  const catalog = new RuntimePluginCatalog(f.f.packages), service = new PluginDataService(catalog);
  const platform = {report() {}} as unknown as RuntimePluginPlatform, runtime = await openNoteProjectionRuntime();
  try {
    const attached = await attachPluginData({catalog, platform, pluginData:service}, sources());
    assert.equal(attached.pluginDataSelectionComplete, true);
    assert.deepEqual(attached.pluginDataSelectionConflicts, [f.data.pluginId]);
    assert.equal(attached.pluginData?.length, 2); // Old data selection/migrations are unchanged.
    const paths = {dataDirectory:join(f.f.root,'selected'), agentConfigurationDirectory:join(f.f.root,'selected-config')};
    const store = await AppStore.openWithPaths(paths, AppStorePorts.withEvents(new RuntimeEvents(() => {}), {...attached,noteProjectionRuntime:runtime}));
    try {
      assert.equal(store.pluginDataPackageKey(f.data.pluginId), null);
      const selected = attached.pluginData?.find(value => value.pluginId === 'other_plugin'); assert.ok(selected);
      assert.equal(store.pluginDataPackageKey('other_plugin'), selected.packageKey);
      assert.equal(store.pluginSchema(f.data.pluginId)?.kind, 'ready');
    } finally {await store.sharedAgentConnection().close();}
  } finally {runtime.close(); await service.shutdown(); await catalog[Symbol.asyncDispose]();}
});

test('actual discovery with an invalid selected id cannot attest a complete identity snapshot', async t => {
  const f = await fileFixture(t), frontend = join(f.f.packages, 'invalid-frontend');
  await mkdir(frontend); await writeFile(join(frontend, 'entry.js'), 'export default null;');
  await writeFile(join(frontend, 'manifest.json'), JSON.stringify({formatVersion:1, entry:'entry.js'}));
  const catalog = new RuntimePluginCatalog(f.f.packages), service = new PluginDataService(catalog);
  try {
    const attached = await attachPluginData({catalog, platform:{report() {}} as unknown as RuntimePluginPlatform, pluginData:service}, sources());
    assert.equal(attached.pluginDataSelectionComplete, false);
    assert.equal(attached.pluginIdentitySelectionComplete, false);
    assert.equal(attached.pluginData?.length, 1);
  } finally {await service.shutdown(); await catalog[Symbol.asyncDispose]();}
});

test('an unrelated package with an invalid data declaration does not revoke confirmed fileResults package identity', async t => {
  const f = await fileFixture(t), broken = join(f.f.packages, 'broken-other');
  await mkdir(join(broken, 'backend'), {recursive: true});
  await writeFile(join(broken, 'entry.js'), 'export default null;');
  await writeFile(join(broken, 'backend', 'main.mjs'), 'export {};');
  // Simulates a sibling package with a valid manifest ID whose `data` omits `migrations`.
  await writeFile(join(broken, 'manifest.json'), JSON.stringify({
    formatVersion: 3,
    id: 'broken_other',
    entry: 'entry.js',
    backend: {protocolVersion: 1, entry: 'backend/main.mjs'},
    data: {operations: [{name: 'mcp', capability: 'broken.backend', access: 'write'}]},
  }));
  const reports: string[] = [];
  const catalog = new RuntimePluginCatalog(f.f.packages), service = new PluginDataService(catalog);
  const platform = {report(message: string) {reports.push(message);}} as unknown as RuntimePluginPlatform;
  const runtime = await openNoteProjectionRuntime();
  try {
    const attached = await attachPluginData({catalog, platform, pluginData: service}, sources());
    assert.equal(attached.pluginDataSelectionComplete, false);
    assert.equal(attached.pluginIdentitySelectionComplete, true);
    assert.ok(reports.some(message => message.includes('data.migrations')));
    const healthy = attached.pluginData?.find(value => value.pluginId === f.data.pluginId);
    assert.ok(healthy);
    const withFile = {...healthy, fileResults: [file]};
    const paths = {dataDirectory: join(f.f.root, 'isolated'), agentConfigurationDirectory: join(f.f.root, 'isolated-config')};
    const store = await AppStore.openWithPaths(paths, AppStorePorts.withEvents(new RuntimeEvents(() => {}), {
      ...attached,
      pluginData: [withFile],
      noteProjectionRuntime: runtime,
    }));
    service.attach(store);
    const original = service.declaration.bind(service);
    const declaration = t.mock.method(service, 'declaration', async (key: string) => key === withFile.packageKey ? withFile : original(key));
    try {
      assert.equal(store.pluginDataPackageKey('broken_other'), null);
      assert.equal(store.pluginDataPackageKey(withFile.pluginId), withFile.packageKey);
      const guard = await store.connection();
      try {await guard.raw.run('insert into sample_file__items(id, scope, body) values (?, ?, ?)', ['ok-1', 'one', '{"isolated":true}']);}
      finally {await guard.close();}
      const result = await service.run({
        packageKey: withFile.packageKey,
        capability: file.capability,
        operation: file.operation,
        payload: {},
        valueFormat: 'exact-json',
      });
      assert.deepEqual(result, [{isolated: true}]);
    } finally {
      declaration.mock.restore();
      await store.sharedAgentConnection().close();
    }
  } finally {
    runtime.close();
    await service.shutdown();
    await catalog[Symbol.asyncDispose]();
  }
});

test('worker backend host keeps serving when a plugin entry calls serveBackend without top-level await', async t => {
  const nonTopLevelAwaitBackend = FILE_BACKEND.replace('await serveBackend({', 'void serveBackend({');
  const f = await fileFixture(t, nonTopLevelAwaitBackend);
  const reply = await f.app.service.run({
    packageKey: f.data.packageKey,
    capability: file.capability,
    operation: 'ping',
    payload: {},
    valueFormat: 'exact-json',
  });
  assert.ok(isJsonObject(reply));
  assert.equal(reply.pings, 1);
});
