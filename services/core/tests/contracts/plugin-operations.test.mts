import {test, type TestContext} from 'node:test';
import assert from 'node:assert/strict';
import {mkdir, mkdtemp, rm, writeFile} from 'node:fs/promises';
import {join, resolve} from 'node:path';
import {dispatchCoreCommand} from '../../src/app/command-dispatch.mts';
import {commandExecutors} from '../../src/app/commands/execution.mts';
import type {CommandContext} from '../../src/app/command-context.mts';
import {BootstrapResources} from '../../src/app/bootstrap-resources.mts';
import {sources} from '../../src/app/core-sources.mts';
import {NodeApplicationHandle} from '../../src/runtime/app-handle.mts';
import {RuntimeEvents} from '../../src/runtime-events.mts';
import {RuntimePluginCatalog} from '../../src/runtime-plugins/index.mts';
import {hostOperations, PLUGIN_OPERATION_COMMAND} from '../../src/runtime-plugins/host-operations/index.mts';
import {commitKnowledgeMaps, loadKnowledgeMaps} from '../../src/knowledge-map/store.mts';
import {KnowledgeMapError} from '../../src/knowledge-map/model.mts';
import {decodeJsonValue, encodeJsonValue, type JsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';

const encode = (value: unknown): Uint8Array => Buffer.from(JSON.stringify(value));
// JSON text is the actual renderer wire; the domain's integers stay exact below it.
const parse = (bytes: Uint8Array): Record<string, unknown> => JSON.parse(Buffer.from(bytes).toString()) as Record<string, unknown>;
const json = (value: unknown): JsonValue => decodeJsonValue(encode(value));
const read = async (store: Parameters<typeof loadKnowledgeMaps>[0]): Promise<Record<string, unknown>> => parse(encodeJsonValue(await loadKnowledgeMaps(store)));
const commit = async (store: Parameters<typeof loadKnowledgeMaps>[0], request: unknown): Promise<Record<string, unknown>> => parse(encodeJsonValue(await commitKnowledgeMaps(store, json(request))));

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
async function plugin(root: string, id: string, capabilities: readonly string[]): Promise<void> {
  const directory = join(root, 'packages', id); await mkdir(directory, {recursive: true});
  await writeFile(join(directory, 'entry.js'), 'export function activate() {}\n');
  await writeFile(join(directory, 'manifest.json'), JSON.stringify({formatVersion: 1, id, version: '0.1.0', apiVersion: 1,
    dependencies: {required: [], optional: []}, provides: capabilities.map(capability => ({id: capability, version: 1})),
    consumes: {required: [], optional: []}, entry: 'entry.js', styles: [], uiRuntime: 'react@19.2.8/react-dom@19.2.8'}));
}
const map = (id: string, title = '问题树'): Record<string, unknown> => ({id, title, description: '说明', accent: '#2f6f68',
  createdAt: '2026-12-01T00:00:00.000Z', updatedAt: '2026-12-01T00:00:00.000Z',
  nodes: [{id: 'root', parentId: null, label: title, x: 500, y: 260.5, style: {shape: 'ellipse', bold: true}},
    {id: 'child', parentId: 'root', label: '证据', x: -20, y: 0, expanded: false, pinned: true, position: {x: 1.5, y: -2}, branch: {shape: 'curve', width: 2}}],
  references: [{id: 'ref', kind: 'note', targetId: 'note-1', label: '阅读笔记', createdAt: '2026-12-01T00:00:00.000Z'}],
  associations: [{id: 'link', from: 'child', to: 'root'}], layout: 'graph', settings: {showRootLinks: true},
  thumbnail: {layout: 'graph', x: 0, y: 0, width: 320.25}, favorite: true, theme: {id: 'theme', name: '主题', style: {background: '#ffffff', palette: ['#112233']}}});

test('every routed operation is an existing command or a fixed Core service', () => {
  const operations = hostOperations();
  assert.equal(new Set(operations.map(value => value.operation)).size, operations.length);
  for (const {operation, capabilities} of operations) {
    assert.ok(capabilities.length > 0, operation);
    assert.ok(['load_knowledge_maps', 'commit_knowledge_maps'].includes(operation) || Object.hasOwn(commandExecutors, operation), operation);
  }
  // Core-wide commands never become plugin operations.
  for (const command of ['list_projects', 'install_managed_plugin', 'confirm_app_quit']) assert.ok(!operations.some(value => value.operation === command));
});

test('requests route by capability and the package declaration, never by plugin id', async t => {
  const root = await isolated(t), ctx = context(root);
  await plugin(root, 'any-map-plugin', ['knowledge-map.storage']); await plugin(root, 'other-plugin', ['example.read']);
  await using catalog = new RuntimePluginCatalog(join(root, 'packages')); ctx.application.manage('RuntimePluginCatalog', catalog);
  await using resources = new BootstrapResources(); const store = await resources.openStore(ctx.application, sources()); ctx.application.manage('AppStore', store);
  const listing = await catalog.discover();
  const key = (id: string): string => listing.packages.find(value => (value.manifest as {id?: JsonValue}).id === id)!.packageKey;
  const request = async (value: Record<string, unknown>) => {
    const reply = await dispatchCoreCommand(ctx, 'request', PLUGIN_OPERATION_COMMAND, encode(value));
    assert.equal(reply.command, PLUGIN_OPERATION_COMMAND); assert.equal(reply.requestId, 'request');
    if (reply.ok) return {result: parse(reply.result.bytes)};
    return {error: reply.error.kind === 'declared' ? parse(reply.error.bytes) : {code: reply.error.failure.code}};
  };
  const load = {capability: 'knowledge-map.storage', operation: 'load_knowledge_maps'};
  assert.deepEqual((await request({...load, packageKey: key('any-map-plugin')})).result, {legacyImported: false, themes: {revision: 0, themes: []}, maps: []});
  const undeclared = (await request({...load, packageKey: key('other-plugin')})).error!;
  assert.equal(undeclared.code, 'plugin_capability_unavailable'); assert.equal(undeclared.capability, 'knowledge-map.storage'); assert.equal(undeclared.packageKey, key('other-plugin'));
  assert.equal((await request({...load, capability: 'example.read', packageKey: key('other-plugin')})).error!.code, 'plugin_operation_unavailable');
  assert.equal((await request({...load, operation: 'list_projects', packageKey: key('any-map-plugin')})).error!.code, 'plugin_operation_unavailable');
  assert.equal((await request({...load, packageKey: '0'.repeat(64)})).error!.code, 'runtime_plugin_package_unknown');
  // The host identity cannot be replaced from inside a payload.
  assert.equal((await request({...load, packageKey: key('any-map-plugin'), payload: {packageKey: key('other-plugin')}})).error!.code, 'plugin_transport_payload_invalid');
  assert.equal((await request({...load, packageKey: key('any-map-plugin'), command: 'list_projects'})).error!.code, 'plugin_transport_payload_invalid');
  assert.equal((await request({...load, packageKey: key('any-map-plugin'), payload: []})).error!.code, 'plugin_transport_payload_invalid');
  // Two plugins may hold different capabilities in the same Core at once.
  const saved = await request({capability: 'knowledge-map.storage', operation: 'commit_knowledge_maps', packageKey: key('any-map-plugin'),
    payload: {requestId: 'first', changes: [{kind: 'save', map: map('map-1'), expectedRevision: 0}]}});
  assert.deepEqual(saved.result, {saved: [{id: 'map-1', revision: 1}], deleted: [], themesRevision: 0, legacyImported: false});
  const conflict = (await request({capability: 'knowledge-map.storage', operation: 'commit_knowledge_maps', packageKey: key('any-map-plugin'),
    payload: {requestId: 'second', changes: [{kind: 'save', map: map('map-1'), expectedRevision: 0}]}})).error!;
  assert.deepEqual(conflict, {code: 'knowledge_map_revision_conflict', message: '知识地图已在别处更新，本次修改未写入。', outcome: 'rolledBack', mapId: 'map-1', expectedRevision: 0, currentRevision: 1});
});

test('literature operations reach their original owner with the routed package identity', async t => {
  const root = await isolated(t), ctx = context(root); await plugin(root, 'renamed-literature', ['literature.reference-records']);
  await using catalog = new RuntimePluginCatalog(join(root, 'packages')); ctx.application.manage('RuntimePluginCatalog', catalog);
  const packageKey = (await catalog.discover()).packages[0]!.packageKey; let routed: unknown;
  const {dispatchPluginOperation} = await import('../../src/runtime-plugins/host-operations/index.mts');
  const reply = await dispatchPluginOperation(ctx, 'id', encode({packageKey, capability: 'literature.reference-records', operation: 'list_runtime_reference_records', payload: {paperId: 'paper'}}),
    async (_context, requestId, command, payload) => {routed = {command, payload: parse(payload)}; return {requestId, command, ok: true, result: {kind: 'bytes', bytes: new Uint8Array([1, 2])}};});
  assert.deepEqual(routed, {command: 'list_runtime_reference_records', payload: {paperId: 'paper', packageKey}});
  // Byte results keep their own encoding.
  assert.deepEqual(reply, {requestId: 'id', command: PLUGIN_OPERATION_COMMAND, ok: true, result: {kind: 'bytes', bytes: new Uint8Array([1, 2])}});
});

test('maps, nodes, associations, references and themes round-trip, replay and survive a cold reopen', async t => {
  const root = await isolated(t), request = {requestId: 'create', changes: [{kind: 'save', map: map('map-1'), expectedRevision: 0}],
    themes: {themes: [{id: 'theme', name: '主题', style: {background: '#ffffff'}}], expectedRevision: 0}};
  {
    const ctx = context(root); await using resources = new BootstrapResources(); const store = await resources.openStore(ctx.application, sources());
    const first = await commit(store, request);
    assert.deepEqual(first, {saved: [{id: 'map-1', revision: 1}], deleted: [], themesRevision: 1, legacyImported: false});
    assert.deepEqual(await commit(store, request), first, 'a lost reply is answered by its receipt');
    await assert.rejects(commit(store, {...request, changes: []}), error => error instanceof KnowledgeMapError && error.code === 'knowledge_map_request_reused');
    await commit(store, {requestId: 'update', changes: [{kind: 'save', map: {...map('map-1', '改名'), favorite: undefined, theme: undefined, associations: undefined, thumbnail: undefined}, expectedRevision: 1}]});
  }
  const ctx = context(root); await using resources = new BootstrapResources(); const store = await resources.openStore(ctx.application, sources());
  const {favorite: _favorite, theme: _theme, associations: _associations, thumbnail: _thumbnail, ...expected} = map('map-1', '改名');
  assert.deepEqual(await read(store), {legacyImported: false, themes: {revision: 1, themes: [{id: 'theme', name: '主题', style: {background: '#ffffff'}}]},
    maps: [{revision: 2, map: expected}]});
  await store.query(async sql => {
    assert.equal((await sql.get('pragma integrity_check'))?.integrity_check, 'ok'); assert.deepEqual(await sql.all('pragma foreign_key_check'), []);
    assert.equal(Number((await sql.get('select version from schema_migrations order by version desc limit 1'))?.version), 235);
  });
  assert.deepEqual(await commit(store, {requestId: 'delete', changes: [{kind: 'delete', id: 'map-1', expectedRevision: 2}]}),
    {saved: [], deleted: ['map-1'], themesRevision: 1, legacyImported: false});
  await store.query(async sql => {for (const table of ['knowledge_map_nodes', 'knowledge_map_associations', 'knowledge_map_references'])
    assert.equal(Number((await sql.get(`select count(*) as count from ${table}`))?.count), 0, table);});
});

test('a commit is atomic across maps and themes, and a stale revision writes nothing', async t => {
  const root = await isolated(t), ctx = context(root); await using resources = new BootstrapResources(); const store = await resources.openStore(ctx.application, sources());
  await commit(store, {requestId: 'create', changes: [{kind: 'save', map: map('map-1'), expectedRevision: 0}, {kind: 'save', map: map('map-2'), expectedRevision: 0}]});
  const before = await read(store);
  for (const [requestId, changes, themes] of [
    ['stale-map', [{kind: 'save', map: map('map-1', '先写'), expectedRevision: 1}, {kind: 'save', map: map('map-2', '后写'), expectedRevision: 9}], undefined],
    ['stale-theme', [{kind: 'save', map: map('map-1', '先写'), expectedRevision: 1}], {themes: [], expectedRevision: 7}],
    ['missing', [{kind: 'delete', id: 'map-1', expectedRevision: 1}, {kind: 'delete', id: 'absent', expectedRevision: 1}], undefined],
  ] as const) {
    await assert.rejects(commit(store, {requestId, changes, ...(themes ? {themes} : {})}), error => error instanceof KnowledgeMapError
      && error.code === 'knowledge_map_revision_conflict' && error.outcome === 'rolledBack');
    assert.deepEqual(await read(store), before, requestId);
  }
  // A failed request id stays free, so the corrected request can use it.
  await commit(store, {requestId: 'stale-map', changes: [{kind: 'save', map: map('map-2', '后写'), expectedRevision: 1}]});
});

test('a physical write failure rolls back with its safe cause and leaves the store usable', async t => {
  const root = await isolated(t), ctx = context(root); await using resources = new BootstrapResources(); const store = await resources.openStore(ctx.application, sources());
  await store.query(sql => sql.exec("create trigger deny_reference before insert on knowledge_map_references begin select raise(abort, 'PRIVATE_SENTINEL'); end"));
  await assert.rejects(commit(store, {requestId: 'denied', changes: [{kind: 'save', map: map('map-1'), expectedRevision: 0}]}), error => {
    assert.ok(error instanceof KnowledgeMapError); assert.equal(error.code, 'knowledge_map_storage_error'); assert.equal(error.outcome, 'rolledBack');
    assert.doesNotMatch(JSON.stringify(error.toJSON(), (_key, value: unknown) => typeof value === 'bigint' ? String(value) : value), /PRIVATE_SENTINEL/u); return true;
  });
  assert.deepEqual((await read(store)).maps, []);
  await store.query(sql => sql.exec('drop trigger deny_reference'));
  await commit(store, {requestId: 'denied', changes: [{kind: 'save', map: map('map-1'), expectedRevision: 0}]});
  assert.equal(((await read(store)).maps as unknown[]).length, 1);
});

test('browser content is adopted once and invalid requests never reach storage', async t => {
  const root = await isolated(t), ctx = context(root); await using resources = new BootstrapResources(); const store = await resources.openStore(ctx.application, sources());
  for (const [field, request] of [
    ['request.extra', {requestId: 'x', changes: [], extra: true}],
    ['changes[0].map.nodes[0].link', {requestId: 'x', changes: [{kind: 'save', expectedRevision: 0, map: {...map('m'), nodes: [{id: 'r', parentId: null, label: '', x: 0, y: 0, link: 'a'}]}}]}],
    ['changes[0].map.nodes', {requestId: 'x', changes: [{kind: 'save', expectedRevision: 0, map: {...map('m'), nodes: [{id: 'r', parentId: 'q', label: '', x: 0, y: 0}]}}]}],
    ['changes[0].map.nodes.id', {requestId: 'x', changes: [{kind: 'save', expectedRevision: 0, map: {...map('m'), nodes: [0, 1].map(() => ({id: 'r', parentId: null, label: '', x: 0, y: 0}))}}]}],
    ['changes[0].expectedRevision', {requestId: 'x', changes: [{kind: 'delete', id: 'm', expectedRevision: -1}]}],
    ['changes.id', {requestId: 'x', changes: [{kind: 'delete', id: 'm', expectedRevision: 1}, {kind: 'delete', id: 'm', expectedRevision: 1}]}],
  ] as const) await assert.rejects(commit(store, request), error => error instanceof KnowledgeMapError && error.code === 'knowledge_map_invalid'
    && error.outcome === 'notStarted' && error.details.field === field, field);
  const imported = {requestId: 'import', legacyImport: true, changes: [{kind: 'save', map: map('legacy'), expectedRevision: 0}]};
  assert.equal((await commit(store, imported)).legacyImported, true);
  await commit(store, {requestId: 'removed', changes: [{kind: 'delete', id: 'legacy', expectedRevision: 1}]});
  await assert.rejects(commit(store, {...imported, requestId: 'again'}), error => error instanceof KnowledgeMapError && error.code === 'knowledge_map_already_imported');
  assert.deepEqual((await read(store)).maps, [], 'a deleted map does not come back');
});

test('receipts are bounded without affecting the latest retry', async t => {
  const root = await isolated(t), ctx = context(root); await using resources = new BootstrapResources(); const store = await resources.openStore(ctx.application, sources());
  for (let index = 0; index < 260; index++) await commit(store, {requestId: `r-${index}`, changes: []});
  await store.query(async sql => {assert.equal(Number((await sql.get('select count(*) as count from knowledge_map_commit_receipts'))?.count), 256);});
  assert.deepEqual(await commit(store, {requestId: 'r-259', changes: []}), {saved: [], deleted: [], themesRevision: 0, legacyImported: false});
});
