import {test, type TestContext} from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {mkdir, mkdtemp, readdir, readFile, rm, stat, writeFile} from 'node:fs/promises';
import {join, resolve} from 'node:path';
import {dispatchCoreCommand} from '../../src/app/command-dispatch.mts';
import {executeCoreCommand} from '../../src/app/command-execution.mts';
import type {CommandContext} from '../../src/app/command-context.mts';
import {NodeApplicationHandle} from '../../src/runtime/app-handle.mts';
import {RuntimeEvents} from '../../src/runtime-events.mts';
import {RuntimePluginCatalog} from '../../src/runtime-plugins/index.mts';
import {PLUGIN_OPERATION_COMMAND} from '../../src/runtime-plugins/host-operations/index.mts';
import {PluginCacheService} from '../../src/runtime-plugins/cache/service.mts';
import {PluginCacheStore, PLUGIN_CACHE_LIMITS} from '../../src/runtime-plugins/cache/store.mts';
import type {PluginDataService} from '../../src/plugin-data/service.mts';
import {decodeJsonValue, type JsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';

const encode = (value: unknown): Uint8Array => Buffer.from(JSON.stringify(value));
// JSON text is the actual renderer wire; domain integers stay exact below it.
const parse = (bytes: Uint8Array): Record<string, unknown> => JSON.parse(Buffer.from(bytes).toString()) as Record<string, unknown>;
const fileName = (key: string): string => createHash('sha256').update(key, 'utf8').digest('hex');
const entryBytes = (key: string, payload: number[]): number => Buffer.byteLength(JSON.stringify({format: 1, key, type: 'x', length: payload.length})) + 1 + payload.length;

async function isolated(t: TestContext): Promise<string> {
  const parent = resolve('.tmp/plugin-cache'); await mkdir(parent, {recursive: true});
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
    download: {downloadDirectory: unavailable}, noteExport: {assetResolver: unavailable}, // No command here compiles; the port is present only for the context's shape.
    confirmQuit: unavailable};
}
async function plugin(root: string, id: string, capabilities: readonly string[]): Promise<void> {
  const directory = join(root, 'packages', id); await mkdir(directory, {recursive: true});
  await writeFile(join(directory, 'entry.js'), 'export function activate() {}\n');
  await writeFile(join(directory, 'manifest.json'), JSON.stringify({formatVersion: 1, id, version: '0.1.0', apiVersion: 1,
    dependencies: {required: [], optional: []}, provides: capabilities.map(capability => ({id: capability, version: 1})),
    consumes: {required: [], optional: []}, entry: 'entry.js', styles: [], uiRuntime: 'react@19.2.8/react-dom@19.2.8'}));
}
const names = async (directory: string): Promise<string[]> => (await readdir(directory)).sort();
/** One transport request; a failure comes back as its declared value or runtime code. */
type Reply = {readonly result: Record<string, unknown>; readonly error?: undefined}
  | {readonly error: Record<string, unknown>; readonly result?: undefined};
const send = async (ctx: CommandContext, value: Record<string, unknown>): Promise<Reply> => {
  const reply = await dispatchCoreCommand(ctx, 'request', PLUGIN_OPERATION_COMMAND, encode(value));
  assert.equal(reply.command, PLUGIN_OPERATION_COMMAND); assert.equal(reply.requestId, 'request');
  if (reply.ok) return {result: parse(reply.result.bytes)};
  return {error: reply.error.kind === 'declared' ? parse(reply.error.bytes) : {code: reply.error.failure.code}};
};

test('the cache store keeps bytes, media types and keys exactly, per plugin', async t => {
  const root = await isolated(t); let clock = 1_700_000_000_000;
  const store = new PluginCacheStore({root, now: () => clock});
  const key = 'thumb\n"quoted"\u2028é:1';
  const bytes = Uint8Array.from([0, 10, 13, 34, 92, 128, 255]);
  await store.put('diagram', key, {type: 'image/webp', bytes});
  assert.deepEqual(await store.get('diagram', key), {type: 'image/webp', bytes});
  // One file, named by the key's digest: a header line, then the bytes themselves.
  const file = join(root, 'diagram', fileName(key)), stored = await readFile(file);
  assert.deepEqual(await names(join(root, 'diagram')), [fileName(key)]);
  assert.deepEqual(stored.subarray(stored.indexOf(0x0a) + 1), Buffer.from(bytes));
  assert.equal(JSON.parse(stored.subarray(0, stored.indexOf(0x0a)).toString()).key, key);

  // The same key under another plugin is another entry.
  assert.equal(await store.get('timeline', key), undefined);
  await store.put('timeline', key, {type: 'text/plain', bytes: Uint8Array.of(7)});
  clock += 1000;
  await store.put('diagram', key, {type: 'text/plain', bytes: Uint8Array.of(1, 2, 3)});
  assert.deepEqual(await store.get('diagram', key), {type: 'text/plain', bytes: Uint8Array.of(1, 2, 3)});
  assert.deepEqual(await store.get('timeline', key), {type: 'text/plain', bytes: Uint8Array.of(7)});

  await store.remove('diagram', key);
  assert.equal(await store.get('diagram', key), undefined);
  assert.deepEqual(await names(join(root, 'diagram')), []);
  assert.deepEqual(await store.get('timeline', key), {type: 'text/plain', bytes: Uint8Array.of(7)});
  // Removing an absent key is not an error.
  await store.remove('diagram', key);

  // The directory name is a plugin id; nothing else can be addressed.
  for (const pluginId of ['core', '../diagram', '/tmp/x', 'Diagram', 'a/b', ''])
    await assert.rejects(store.put(pluginId, 'k', {type: '', bytes: Uint8Array.of(1)}),
      (cause: unknown) => (cause as {code: string}).code === 'plugin_cache_entry_invalid');
  assert.deepEqual(await names(root), ['diagram', 'timeline']);
});

test('an entry that fails its header or length is a miss and is not kept', async t => {
  const root = await isolated(t);
  const writer = new PluginCacheStore({root, now: () => 1_700_000_000_000});
  await writer.put('diagram', 'good', {type: 'x', bytes: Uint8Array.of(1, 2, 3)});
  const directory = join(root, 'diagram');
  await writeFile(join(directory, fileName('damaged')), 'not a header\nabc');
  await writeFile(join(directory, fileName('short')), JSON.stringify({format: 1, key: 'short', type: 'x', length: 10}) + '\nabc');
  await writeFile(join(directory, fileName('empty')), '');
  await writeFile(join(directory, fileName('format')), JSON.stringify({format: 2, key: 'format', type: 'x', length: 1}) + '\na');
  await writeFile(join(directory, fileName('oversized')), Buffer.alloc(PLUGIN_CACHE_LIMITS.valueMaxBytes + 8192));
  const store = new PluginCacheStore({root, now: () => 1_700_000_000_000});
  for (const key of ['damaged', 'short', 'empty', 'format', 'oversized']) assert.equal(await store.get('diagram', key), undefined, key);
  assert.deepEqual(await names(directory), [fileName('good')]);
  assert.deepEqual(await store.get('diagram', 'good'), {type: 'x', bytes: Uint8Array.of(1, 2, 3)});
});

test('a scan drops leftovers, foreign files and idle entries, then the least recently used above the quota', async t => {
  const root = await isolated(t); let clock = 1_700_000_000_000;
  const quota = {pluginMaxBytes: entryBytes('a', [1]) * 2 + 20, idleMs: 60_000};
  const first = new PluginCacheStore({root, now: () => clock, limits: quota});
  await first.put('diagram', 'idle', {type: 'x', bytes: Uint8Array.of(9)});
  // Left by an interrupted write, by something else, and idle since the last run.
  const directory = join(root, 'diagram');
  await writeFile(join(directory, `.${fileName('a')}.abcdef.tmp`), 'partial');
  await writeFile(join(directory, 'README'), 'not an entry');
  await mkdir(join(directory, 'nested'), {recursive: true}); await writeFile(join(directory, 'nested', 'file'), 'x');
  clock += quota.idleMs + 1;

  const store = new PluginCacheStore({root, now: () => clock, limits: quota});
  assert.equal(await store.get('diagram', 'idle'), undefined);
  await store.put('diagram', 'a', {type: 'x', bytes: Uint8Array.of(1)}); clock += 1000;
  assert.deepEqual(await names(directory), [fileName('a')]);
  await store.put('diagram', 'b', {type: 'x', bytes: Uint8Array.of(2)}); clock += 1000;
  await store.put('diagram', 'c', {type: 'x', bytes: Uint8Array.of(3)}); clock += 1000;
  // Three entries exceed the quota of two; the oldest goes.
  assert.deepEqual(await names(directory), [fileName('b'), fileName('c')].sort());
  assert.equal(await store.get('diagram', 'a'), undefined);

  // Reading counts as use, so `b` outlives the unread `c`.
  assert.deepEqual(await store.get('diagram', 'b'), {type: 'x', bytes: Uint8Array.of(2)}); clock += 1000;
  await store.put('diagram', 'd', {type: 'x', bytes: Uint8Array.of(4)});
  assert.deepEqual(await names(directory), [fileName('b'), fileName('d')].sort());
  // A replacement is one entry and takes the place of the old bytes.
  clock += 1000;
  await store.put('diagram', 'd', {type: 'y', bytes: Uint8Array.of(5, 6)});
  assert.deepEqual(await store.get('diagram', 'd'), {type: 'y', bytes: Uint8Array.of(5, 6)});
  assert.deepEqual(await names(directory), [fileName('b'), fileName('d')].sort());
  // The access time is what the next run reads back.
  assert.ok(Math.abs((await stat(join(directory, fileName('b')))).mtimeMs - (clock - 2000)) < 5);
});

test('a file removed outside this process makes the file list be read again', async t => {
  const root = await isolated(t); let clock = 1_700_000_000_000;
  const quota = {pluginMaxBytes: entryBytes('a', [1]) * 2 + 20};
  const store = new PluginCacheStore({root, now: () => clock, limits: quota});
  await store.put('diagram', 'a', {type: 'x', bytes: Uint8Array.of(1)}); clock += 1000;
  await store.put('diagram', 'b', {type: 'x', bytes: Uint8Array.of(2)}); clock += 1000;
  await rm(join(root, 'diagram', fileName('a')));
  assert.equal(await store.get('diagram', 'a'), undefined);
  // Still counted, the removed entry would have evicted `b` here.
  await store.put('diagram', 'c', {type: 'x', bytes: Uint8Array.of(3)});
  assert.deepEqual(await names(join(root, 'diagram')), [fileName('b'), fileName('c')].sort());
});

test('removing a plugin removes its directory and nothing else', async t => {
  const root = await isolated(t);
  const store = new PluginCacheStore({root, now: () => 1_700_000_000_000});
  await store.put('diagram', 'k', {type: '', bytes: Uint8Array.of(1)});
  await store.put('timeline', 'k', {type: '', bytes: Uint8Array.of(2)});
  await store.removePlugin('diagram');
  assert.deepEqual(await names(root), ['timeline']);
  assert.deepEqual(await store.get('timeline', 'k'), {type: '', bytes: Uint8Array.of(2)});
  // A later write starts the plugin over.
  await store.put('diagram', 'k', {type: '', bytes: Uint8Array.of(3)});
  assert.deepEqual(await store.get('diagram', 'k'), {type: '', bytes: Uint8Array.of(3)});
});

test('the service validates the wire values and names the entry space by the verified package', async t => {
  const root = await isolated(t), cacheRoot = join(root, 'cache');
  const read: string[] = [];
  const service = new PluginCacheService({store: new PluginCacheStore({root: cacheRoot}),
    catalog: {package: async (packageKey: string) => {read.push(packageKey); return {manifest: {id: packageKey === 'a'.repeat(64) ? 'diagram' : 'timeline'}};}}});
  // JSON integers reach the service as exact bigint, exactly as the wire decodes them.
  const wire = (value: unknown): JsonValue => decodeJsonValue(Buffer.from(JSON.stringify(value)));
  const run = (packageKey: string, operation: string, payload: Record<string, unknown>) =>
    service.run(packageKey, operation, wire(payload) as Record<string, JsonValue>);
  const plain = (value: unknown): unknown => JSON.parse(JSON.stringify(value));
  const key = 'a'.repeat(64);
  assert.deepEqual(plain(await run(key, 'put', {key: 'thumb', type: 'image/webp', bytes: [1, 2, 255]})), {});
  assert.deepEqual(plain(await run(key, 'get', {key: 'thumb'})), {found: true, type: 'image/webp', bytes: [1, 2, 255]});
  assert.deepEqual(plain(await run(key, 'get', {key: 'absent'})), {found: false});
  assert.deepEqual(plain(await run(key, 'remove', {key: 'thumb'})), {});
  assert.deepEqual(plain(await run(key, 'get', {key: 'thumb'})), {found: false});
  // The package is read once; its content key never changes meaning.
  assert.deepEqual(read, [key]);
  assert.deepEqual(await names(cacheRoot), ['diagram']);

  const failure = async (packageKey: string, operation: string, payload: Record<string, unknown>) => {
    try {await run(packageKey, operation, payload);} catch (cause) {return cause as {code: string; details: Record<string, JsonValue>};}
    throw new Error('expected a rejection');
  };
  assert.equal((await failure(key, 'clear', {key: 'x'})).code, 'plugin_cache_operation_unknown');
  for (const bad of ['', 'k'.repeat(PLUGIN_CACHE_LIMITS.keyMaxLength + 1), 'a\u0000b', 'a\nb']) {
    const cause = await failure(key, 'put', {key: bad, type: '', bytes: [1]});
    assert.deepEqual([cause.code, cause.details], ['plugin_cache_entry_invalid', {field: 'key'}]);
  }
  for (const bad of ['t'.repeat(PLUGIN_CACHE_LIMITS.typeMaxLength + 1), 'a\u001fb'])
    assert.deepEqual((await failure(key, 'put', {key: 'k', type: bad, bytes: [1]})).details, {field: 'type'});
  for (const bad of [[], [256], [1.5], ['1'], [null]])
    assert.deepEqual((await failure(key, 'put', {key: 'k', type: '', bytes: bad})).details, {field: 'bytes'});
  assert.deepEqual((await failure(key, 'put', {key: 'k', type: ''})).details, {field: 'bytes'});
  // A value above the limit is refused before anything is written.
  const tooLarge = new Array(PLUGIN_CACHE_LIMITS.valueMaxBytes + 1).fill(0n);
  await assert.rejects(service.run(key, 'put', {key: 'k', type: '', bytes: tooLarge}),
    (cause: unknown) => (cause as {details: {field: string}}).details.field === 'bytes');
  assert.deepEqual(await names(join(cacheRoot, 'diagram')), []);
  const largest = new Array(PLUGIN_CACHE_LIMITS.valueMaxBytes).fill(0n);
  assert.deepEqual(plain(await service.run(key, 'put', {key: 'largest', type: '', bytes: largest})), {});
  assert.deepEqual(plain(await service.run(key, 'get', {key: 'largest'})), {found: true, type: '', bytes: new Array(PLUGIN_CACHE_LIMITS.valueMaxBytes).fill(0)});

  const invalid = new PluginCacheService({store: new PluginCacheStore({root: cacheRoot}), catalog: {package: async () => ({manifest: {id: 'Diagram'}})}});
  await assert.rejects(invalid.run(key, 'get', {key: 'k'}), (cause: unknown) => (cause as {code: string}).code === 'plugin_cache_entry_invalid');
});

test('the transport serves core.cache before anything a package declares, by package identity', async t => {
  const root = await isolated(t), ctx = context(root), cacheRoot = join(root, 'cache', 'plugins');
  await plugin(root, 'renamed-timeline', ['core.cache', 'example.read']); await plugin(root, 'other-plugin', ['example.read']);
  await using catalog = new RuntimePluginCatalog(join(root, 'packages')); ctx.application.manage('RuntimePluginCatalog', catalog);
  const service = new PluginCacheService({store: new PluginCacheStore({root: cacheRoot}), catalog});
  ctx.application.manage('PluginCacheService', service);
  // A package that declares the Core name still never receives its requests.
  const data = {serves: async () => true, run: async () => {throw new Error('TEST_PACKAGE_MUST_NOT_SERVE_CORE_CACHE');}};
  ctx.application.manage('PluginDataService', data as unknown as PluginDataService);
  const listing = await catalog.discover();
  const key = (id: string): string => listing.packages.find(value => (value.manifest as {id?: JsonValue}).id === id)!.packageKey;
  const request = (value: Record<string, unknown>) => send(ctx, value);
  const target = {packageKey: key('renamed-timeline'), capability: 'core.cache'};
  assert.deepEqual((await request({...target, operation: 'put', payload: {key: 'thumb', type: 'image/webp', bytes: [3, 1, 4]}})).result, {});
  assert.deepEqual((await request({...target, operation: 'get', payload: {key: 'thumb'}})).result, {found: true, type: 'image/webp', bytes: [3, 1, 4]});
  // The directory follows the manifest id of the package, not a value in the request.
  assert.deepEqual(await names(cacheRoot), ['renamed-timeline']);
  assert.equal((await request({...target, operation: 'get', payload: {key: 'thumb', packageKey: key('other-plugin')}})).error!.code, 'plugin_transport_payload_invalid');
  assert.equal((await request({...target, operation: 'get', payload: {key: ''}})).error!.code, 'plugin_cache_entry_invalid');
  assert.equal((await request({...target, operation: 'compact'})).error!.code, 'plugin_cache_operation_unknown');
  assert.equal((await request({...target, packageKey: '0'.repeat(64), operation: 'get', payload: {key: 'thumb'}})).error!.code, 'runtime_plugin_package_unknown');
  // Another capability still reaches the package's own data operations.
  assert.equal((await request({packageKey: key('other-plugin'), capability: 'example.read', operation: 'list'})).error!.code, 'CORE_PLUGIN_OPERATION_FAILED');
  assert.deepEqual((await request({packageKey: key('other-plugin'), capability: 'core.cache', operation: 'get', payload: {key: 'thumb'}})).result, {found: false});
  // A miss creates nothing.
  assert.deepEqual(await names(cacheRoot), ['renamed-timeline']);

  // Without the owner the capability is explicitly unavailable.
  const bare = context(root);
  const reply = await dispatchCoreCommand(bare, 'request', PLUGIN_OPERATION_COMMAND, encode({...target, operation: 'get', payload: {key: 'thumb'}}));
  assert.equal(reply.ok, false);
  if (!reply.ok && reply.error.kind === 'declared') assert.equal(parse(reply.error.bytes).code, 'plugin_operation_unavailable');
});

test('scheduling a plugin for removal deletes its cache, and a failed deletion does not block it', async t => {
  const root = await isolated(t), ctx = context(root), cacheRoot = join(root, 'cache', 'plugins');
  await plugin(root, 'renamed-timeline', []); await plugin(root, 'other-plugin', []);
  await using catalog = new RuntimePluginCatalog(join(root, 'packages')); await catalog.attachManagedRoot(join(root, 'managed'));
  ctx.application.manage('RuntimePluginCatalog', catalog);
  ctx.application.manage('PluginCacheService', new PluginCacheService({store: new PluginCacheStore({root: cacheRoot}), catalog}));
  const listing = await catalog.discover();
  const key = (id: string): string => listing.packages.find(value => (value.manifest as {id?: JsonValue}).id === id)!.packageKey;
  const request = (value: Record<string, unknown>) => send(ctx, value);
  for (const id of ['renamed-timeline', 'other-plugin'])
    assert.deepEqual((await request({packageKey: key(id), capability: 'core.cache', operation: 'put', payload: {key: 'thumb', type: '', bytes: [1]}})).result, {});
  assert.deepEqual(await names(cacheRoot), ['other-plugin', 'renamed-timeline']);
  await executeCoreCommand(ctx, 'uninstall_managed_plugin',
    encode({pluginId: 'renamed-timeline', expectedRevision: (await catalog.managedPlugins()).revision}));
  assert.deepEqual(await names(cacheRoot), ['other-plugin']);
  // The plugin stays listed until the next start, so it cannot refill its cache either.
  const retired = await request({packageKey: key('renamed-timeline'), capability: 'core.cache', operation: 'put',
    payload: {key: 'again', type: '', bytes: [1]}});
  assert.equal(retired.error!.code, 'plugin_cache_retired');
  assert.deepEqual(await names(cacheRoot), ['other-plugin']);

  // The cache is disposable: losing it does not undo the removal.
  const other = await isolated(t), fragile = context(other);
  await plugin(other, 'sample-plugin', []);
  await using fragileCatalog = new RuntimePluginCatalog(join(other, 'packages')); await fragileCatalog.attachManagedRoot(join(other, 'managed'));
  fragile.application.manage('RuntimePluginCatalog', fragileCatalog);
  fragile.application.manage('PluginCacheService', {removePlugin: async () => {throw new Error('TEST_DISK_UNAVAILABLE');}} as unknown as PluginCacheService);
  const reported: unknown[] = [], original = console.error;
  console.error = (value: unknown) => {reported.push(value);};
  try {
    await executeCoreCommand(fragile, 'uninstall_managed_plugin',
      encode({pluginId: 'sample-plugin', expectedRevision: (await fragileCatalog.managedPlugins()).revision}));
  } finally {console.error = original;}
  assert.equal(reported.length, 1); assert.match(String(reported[0]), /plugin cache removal failed: sample-plugin/u);
});

test('ordinary misses do not invalidate the index or rescan the directory; external deletion still rescans', async t => {
  const root = await isolated(t); let clock = 1_700_000_000_000;
  const store = new PluginCacheStore({root, now: () => clock});
  for (let i = 0; i < 10; i++) {
    await store.put('diagram', `k${i}`, {type: 'image/webp', bytes: Uint8Array.of(i + 1)});
    clock += 100;
  }
  const directory = join(root, 'diagram');
  // A foreign file would be removed immediately if scan() ran again.
  const sentinel = 'scan-detector-foreign-file';
  await writeFile(join(directory, sentinel), 'untouched');

  for (let i = 0; i < 20; i++) assert.equal(await store.get('diagram', `missing-${i}`), undefined);
  const hasResult = await store.hasMany('diagram', ['k0', 'missing-a', 'k9', 'k0']);
  assert.deepEqual([...hasResult.entries()], [['k0', fileName('k0')], ['k9', fileName('k9')]]);
  const batchResult = await store.getMany('diagram', ['k1', 'missing-b', 'k2']);
  assert.equal(batchResult.truncated, false);
  assert.deepEqual([...batchResult.entries.keys()], ['k1', 'k2']);
  assert.equal(await store.getByHash('diagram', fileName('missing-c')), undefined);
  assert.ok((await names(directory)).includes(sentinel), 'ordinary misses must never trigger directory rescan');

  // External removal of an indexed entry invalidates the index and triggers rescan on the next read.
  await rm(join(directory, fileName('k0')));
  assert.equal(await store.get('diagram', 'k0'), undefined);
  assert.deepEqual(await store.get('diagram', 'k1'), {type: 'image/webp', bytes: Uint8Array.of(2)});
  assert.ok(!(await names(directory)).includes(sentinel), 'rescan after external deletion must run');
});

test('store hasMany, getMany batch limits and getByHash enforce isolation and validation', async t => {
  const root = await isolated(t); let clock = 1_700_000_000_000;
  const store = new PluginCacheStore({root, now: () => clock, limits: {batchMaxKeys: 3, batchMaxBytes: 5}});
  await store.put('diagram', 'a', {type: 'image/webp', bytes: Uint8Array.of(1, 2, 3)}); clock += 1000;
  await store.put('diagram', 'b', {type: 'image/png', bytes: Uint8Array.of(4, 5)}); clock += 1000;
  await store.put('diagram', 'c', {type: 'image/jpeg', bytes: Uint8Array.of(6, 7)}); clock += 1000;
  await store.put('diagram', 'd', {type: 'image/webp', bytes: Uint8Array.of(8)}); clock += 1000;
  await store.put('timeline', 'a', {type: 'text/plain', bytes: Uint8Array.of(99)});

  // Key-count truncation (batchMaxKeys = 3).
  const byKeys = await store.getMany('diagram', ['missing', 'd', 'missing2', 'a']);
  assert.equal(byKeys.truncated, true);
  assert.deepEqual([...byKeys.entries.keys()], ['d']);

  // Byte-budget truncation (3 + 2 = 5 fits; + 2 = 7 exceeds 5).
  const byBytes = await store.getMany('diagram', ['a', 'b', 'c']);
  assert.equal(byBytes.truncated, true);
  assert.deepEqual([...byBytes.entries.keys()], ['a', 'b']);
  assert.deepEqual(byBytes.entries.get('a'), {type: 'image/webp', bytes: Uint8Array.of(1, 2, 3)});
  assert.deepEqual(byBytes.entries.get('b'), {type: 'image/png', bytes: Uint8Array.of(4, 5)});

  // getByHash reads exact bytes and rejects invalid hash names.
  assert.deepEqual(await store.getByHash('diagram', fileName('a')), {type: 'image/webp', bytes: Uint8Array.of(1, 2, 3)});
  assert.equal(await store.getByHash('timeline', fileName('b')), undefined);
  for (const badHash of ['', '../a', 'A'.repeat(64), '0'.repeat(63), 'g'.repeat(64), `${fileName('a')}/x`]) {
    await assert.rejects(store.getByHash('diagram', badHash),
      (cause: unknown) => (cause as {code: string}).code === 'plugin_cache_entry_invalid');
  }
});

test('service supports hasMany, getMany, base64 put and readByHash with isolation and retirement checks', async t => {
  const root = await isolated(t), cacheRoot = join(root, 'cache');
  const keyA = 'a'.repeat(64), keyB = 'b'.repeat(64);
  const service = new PluginCacheService({
    store: new PluginCacheStore({root: cacheRoot, limits: {batchMaxKeys: 2, batchMaxBytes: 4}}),
    catalog: {
      package: async (packageKey: string) => {
        if (packageKey === keyA) return {manifest: {id: 'diagram'}};
        if (packageKey === keyB) return {manifest: {id: 'timeline'}};
        throw Object.assign(new Error('unknown'), {code: 'runtime_plugin_package_unknown'});
      },
    },
  });
  const wire = (value: unknown): JsonValue => decodeJsonValue(Buffer.from(JSON.stringify(value)));
  const run = (packageKey: string, operation: string, payload: Record<string, unknown>) =>
    service.run(packageKey, operation, wire(payload) as Record<string, JsonValue>);
  const plain = (value: unknown): unknown => JSON.parse(JSON.stringify(value));

  // Base64 put round-trips binary data losslessly alongside legacy bytes put.
  const binary = Uint8Array.from([0, 1, 127, 128, 254, 255]);
  const b64 = Buffer.from(binary).toString('base64');
  assert.deepEqual(plain(await run(keyA, 'put', {key: 'bin', type: 'image/webp', base64: b64})), {});
  assert.deepEqual(plain(await run(keyA, 'get', {key: 'bin'})), {found: true, type: 'image/webp', bytes: [...binary]});
  assert.deepEqual(plain(await run(keyA, 'put', {key: '__proto__', type: 'image/png', base64: Buffer.from([1, 2]).toString('base64')})), {});
  assert.deepEqual(plain(await run(keyA, 'put', {key: 'small', type: 'image/png', bytes: [9, 8]})), {});

  // hasMany returns sha256 hashes only for hits under this package.
  const hasManyReply = await run(keyA, 'hasMany', {keys: ['bin', 'absent', '__proto__', 'small']}) as {found: Record<string, string>};
  assert.equal(Object.prototype.hasOwnProperty.call(hasManyReply.found, '__proto__'), true);
  assert.equal(hasManyReply.found.bin, fileName('bin'));
  assert.equal(hasManyReply.found.small, fileName('small'));
  assert.equal(hasManyReply.found['__proto__'], fileName('__proto__'));
  assert.equal('absent' in hasManyReply.found, false);
  assert.deepEqual(plain(await run(keyB, 'hasMany', {keys: ['bin', 'small']})), {found: {}});

  // getMany returns base64 payloads and honors truncation limits.
  const batch1 = plain(await run(keyA, 'getMany', {keys: ['small', '__proto__', 'bin']})) as {
    entries: Record<string, {type: string; base64: string}>; truncated?: boolean;
  };
  assert.equal(batch1.truncated, true);
  assert.deepEqual(Object.keys(batch1.entries).sort(), ['__proto__', 'small']);
  assert.equal(batch1.entries.small!.base64, Buffer.from([9, 8]).toString('base64'));
  const batch2 = plain(await run(keyA, 'getMany', {keys: ['bin']})) as {
    entries: Record<string, {type: string; base64: string}>; truncated?: boolean;
  };
  assert.equal(batch2.truncated, undefined);
  assert.equal(batch2.entries.bin!.base64, b64);

  // Invalid base64 / dual encoding / invalid keys are rejected.
  for (const badPayload of [
    {key: 'k', type: '', base64: ''},
    {key: 'k', type: '', base64: 'not*valid*base64'},
    {key: 'k', type: '', base64: 'abc'},
    {key: 'k', type: '', base64: 'AQ==', bytes: [1]},
  ]) {
    await assert.rejects(run(keyA, 'put', badPayload),
      (cause: unknown) => (cause as {code: string}).code === 'plugin_cache_entry_invalid');
  }
  await assert.rejects(run(keyA, 'hasMany', {keys: 'not-an-array'}),
    (cause: unknown) => (cause as {code: string}).code === 'plugin_cache_entry_invalid');
  await assert.rejects(run(keyA, 'getMany', {keys: ['']}),
    (cause: unknown) => (cause as {code: string}).code === 'plugin_cache_entry_invalid');

  // readByHash enforces package isolation and retirement.
  assert.deepEqual(await service.readByHash(keyA, fileName('bin')), {type: 'image/webp', bytes: binary});
  assert.equal(await service.readByHash(keyB, fileName('bin')), undefined);
  await assert.rejects(service.readByHash('bad-key', fileName('bin')),
    (cause: unknown) => (cause as {code: string}).code === 'plugin_cache_entry_invalid');
  await assert.rejects(service.readByHash(keyA, 'bad-hash'),
    (cause: unknown) => (cause as {code: string}).code === 'plugin_cache_entry_invalid');

  await service.removePlugin('diagram');
  await assert.rejects(service.readByHash(keyA, fileName('bin')),
    (cause: unknown) => (cause as {code: string}).code === 'plugin_cache_retired');
  await assert.rejects(run(keyA, 'hasMany', {keys: ['bin']}),
    (cause: unknown) => (cause as {code: string}).code === 'plugin_cache_retired');
});
