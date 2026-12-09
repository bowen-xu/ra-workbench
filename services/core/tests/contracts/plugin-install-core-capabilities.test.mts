/** Installation contracts use real local RAX packages and the real registry.
 * They do not start a plugin, network listener or model. */
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {mkdir, mkdtemp, readdir, readFile, rm, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {test, type TestContext} from 'node:test';
import {ZipFile} from 'yazl';
import {RuntimePluginCatalog} from '../../src/runtime-plugins/index.mts';
import {installManagedPlugin as importManagedPlugin} from '../../src/runtime-plugins/management/commands.mts';
import {installMarketPlugin} from '../../src/runtime-plugins/market/index.mts';

type Capability = {readonly id: string; readonly version: number; readonly provider?: string};
type PluginDependency = {readonly id: string; readonly apiVersion: number};

async function archive(id: string, version: string, options: {
  readonly required?: readonly Capability[]; readonly optional?: readonly Capability[];
  readonly dependencies?: readonly PluginDependency[]; readonly provides?: readonly {readonly id: string; readonly version: number}[];
  readonly marker?: string; readonly legacy?: boolean;
} = {}): Promise<Buffer> {
  const manifest = {formatVersion: 1, id, version, apiVersion: 1, entry: 'index.js', styles: [],
    uiRuntime: 'react@19.2.8/react-dom@19.2.8', dependencies: {required: options.dependencies ?? [], optional: []}, provides: options.provides ?? [],
    ...(options.legacy ? {} : {consumes: {required: options.required ?? [], optional: options.optional ?? []}})};
  const zip = new ZipFile(), chunks: Buffer[] = [];
  const read = (async () => {for await (const chunk of zip.outputStream) chunks.push(Buffer.from(chunk));})();
  zip.addBuffer(Buffer.from(JSON.stringify(manifest)), 'manifest.json', {compress: false});
  zip.addBuffer(Buffer.from(`export const marker = ${JSON.stringify(options.marker ?? version)};\n`), 'index.js', {compress: false});
  zip.end(); await read; return Buffer.concat(chunks);
}
async function fixture(t: TestContext) {
  const root = await mkdtemp(join(tmpdir(), 'ra-plugin-core-admission-'));
  const managed = join(root, 'managed'), market = join(root, 'market'); await mkdir(market);
  const catalog = new RuntimePluginCatalog(null); await catalog.attachManagedRoot(managed);
  t.after(async () => {await catalog[Symbol.asyncDispose](); await rm(root, {recursive: true, force: true});});
  const writeArchive = async (name: string, bytes: Buffer) => {const file = join(root, name + '.rax'); await writeFile(file, bytes); return file;};
  const publish = async (id: string, version: string, bytes: Buffer) => {
    await mkdir(join(market, id), {recursive: true}); await writeFile(join(market, id, `${version}.rax`), bytes);
    return createHash('sha256').update(bytes).digest('hex');
  };
  const revision = async () => (await catalog.managedPlugins()).revision;
  const snapshot = async () => {
    const installed = await catalog.managedPlugins();
    return {revision: installed.revision, rows: installed.plugins.map(row => ({key: row.package.packageKey,
      manifest: row.package.manifest, enabled: row.enabled, removed: row.removed})),
      packageDirectories: (await readdir(join(managed, 'packages'))).sort()};
  };
  const stagingIsEmpty = async () => assert.deepEqual(await readdir(join(managed, 'staging')), []);
  return {root, managed, market, catalog, writeArchive, publish, revision, snapshot, stagingIsEmpty,
    environment: {RESEARCH_ASSISTANT_PLUGIN_MARKET_DIRECTORY: market}};
}

const supported = {id: 'core.notes', version: 1, provider: 'core'} as const;
const supportedFileResults = {id: 'core.plugin-file-results', version: 1, provider: 'core'} as const;
const missing = {id: 'core.nonexistent-capability', version: 1, provider: 'core'} as const;
const wrongVersion = {id: 'core.notes', version: 2, provider: 'core'} as const;
const rejected = (expected: string) => (cause: unknown): boolean => {
  assert.equal((cause as {code?: unknown}).code, expected); return true;
};

test('a local RAX import checks required Core capabilities before changing an existing installation', async t => {
  const f = await fixture(t);
  const first = await f.writeArchive('existing', await archive('example', '0.1.0', {legacy: true, marker: 'original'}));
  const installed = await importManagedPlugin(f.catalog, first, await f.revision());
  await f.catalog.setManagedPlugin('example', true, false, await f.revision());
  const originalFile = join(f.managed, 'packages', installed.packageKey, 'index.js'), original = await readFile(originalFile);
  const before = await f.snapshot();
  assert.equal(before.rows[0]?.enabled, true);
  for (const [index, required] of [missing, wrongVersion].entries()) {
    const next = await f.writeArchive(`invalid-${index}`, await archive('example', '0.2.0', {required: [required], marker: 'replacement'}));
    await assert.rejects(importManagedPlugin(f.catalog, next, before.revision), rejected(index === 0 ? 'plugin_capability_missing' : 'plugin_capability_incompatible'));
    assert.deepEqual(await f.snapshot(), before); assert.deepEqual(await readFile(originalFile), original); await f.stagingIsEmpty();
  }
  const next = await f.writeArchive('supported', await archive('example', '0.2.0', {required: [supported, supportedFileResults]}));
  const replacement = await importManagedPlugin(f.catalog, next, before.revision);
  assert.notEqual(replacement.packageKey, installed.packageKey); await f.stagingIsEmpty();
});

test('legacy manifests, optional capabilities and non-Core providers retain their local-import behavior', async t => {
  const f = await fixture(t);
  // No provider means workbench resolution, and a plugin provider remains a
  // plugin dependency: neither must be mistaken for a Core requirement.
  const previous = process.env.RESEARCH_ASSISTANT_PLUGIN_MARKET_DIRECTORY;
  process.env.RESEARCH_ASSISTANT_PLUGIN_MARKET_DIRECTORY = f.market;
  t.after(() => {if (previous === undefined) delete process.env.RESEARCH_ASSISTANT_PLUGIN_MARKET_DIRECTORY; else process.env.RESEARCH_ASSISTANT_PLUGIN_MARKET_DIRECTORY = previous;});
  const provider = await f.writeArchive('provider', await archive('provider', '0.1.0', {provides: [{id: 'example.plugin-capability', version: 1}]}));
  await importManagedPlugin(f.catalog, provider, await f.revision());
  for (const [id, options] of [
    ['legacy', {legacy: true}],
    ['optional', {optional: [missing]}],
    ['unnamed', {required: [{id: missing.id, version: 1}]}],
    ['plugin-provider', {required: [{id: 'example.plugin-capability', version: 1, provider: 'provider'}]}],
  ] as const) {
    const file = await f.writeArchive(id, await archive(id, '0.1.0', options));
    const installed = await importManagedPlugin(f.catalog, file, await f.revision());
    assert.equal((installed.manifest as {id: string}).id, id); await f.stagingIsEmpty();
  }
  assert.equal((await f.catalog.managedPlugins()).plugins.length, 5);
});

test('market batch refuses all packages before the first commit if one dependency lacks a Core capability', async t => {
  const f = await fixture(t);
  const existing = await f.writeArchive('existing', await archive('existing', '0.1.0', {legacy: true}));
  const installed = await importManagedPlugin(f.catalog, existing, await f.revision());
  const oldFile = join(f.managed, 'packages', installed.packageKey, 'index.js'), oldBytes = await readFile(oldFile);
  const before = await f.snapshot();
  await f.publish('leaf_good', '1.0.0', await archive('leaf_good', '1.0.0', {required: [supported]}));
  await f.publish('leaf_bad', '1.0.0', await archive('leaf_bad', '1.0.0', {required: [missing]}));
  const rootSha = await f.publish('top', '1.0.0', await archive('top', '1.0.0', {dependencies: [
    {id: 'leaf_good', apiVersion: 1}, {id: 'leaf_bad', apiVersion: 1},
  ]}));
  await assert.rejects(installMarketPlugin(f.catalog, {pluginId: 'top', version: '1.0.0', sha256: rootSha,
    expectedRevision: before.revision}, f.environment), rejected('plugin_capability_missing'));
  assert.deepEqual(await f.snapshot(), before); assert.deepEqual(await readFile(oldFile), oldBytes); await f.stagingIsEmpty();
  // Once the unavailable capability is optional, the same batch can be
  // installed without modifying the unrelated package.
  await f.publish('leaf_bad', '1.0.0', await archive('leaf_bad', '1.0.0', {optional: [missing]}));
  const installedBatch = await installMarketPlugin(f.catalog, {pluginId: 'top', version: '1.0.0', sha256: rootSha,
    expectedRevision: before.revision}, f.environment);
  assert.equal((installedBatch.package.manifest as {id: string}).id, 'top');
  assert.deepEqual(installedBatch.dependencies.map(value => (value.manifest as {id: string}).id), ['leaf_good', 'leaf_bad']);
  assert.deepEqual(await readFile(oldFile), oldBytes); await f.stagingIsEmpty();
});
