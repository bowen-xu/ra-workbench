import {test, type TestContext} from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {createServer, type Server} from 'node:http';
import type {AddressInfo} from 'node:net';
import {mkdir, mkdtemp, readdir, rm, symlink, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join, resolve} from 'node:path';
import {crc32} from 'node:zlib';
import {decodeJsonValue, encodeJsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import {RuntimePluginCatalog} from '../../src/runtime-plugins/index.mts';
import {compareVersions, decodeMarketIndex, scanMarket} from '../../src/runtime-plugins/market/archives.mts';
import {decodeDependencyInstallation, decodeMarketInstallation, installMarketPlugin, installMissingDependencies, listPluginMarket, marketSource} from '../../src/runtime-plugins/market/index.mts';
import {isExtensionCommand} from '../../src/app/extension-commands.mts';
import {installManagedPlugin as importManagedPlugin, setManagedPluginEnabled} from '../../src/runtime-plugins/management/commands.mts';

/** A stored ZIP, so the fixture does not depend on a packaging tool. */
function zip(files: Readonly<Record<string, string>>): Buffer {
  const local: Buffer[] = [], central: Buffer[] = [];
  let offset = 0;
  for (const [name, text] of Object.entries(files)) {
    const path = Buffer.from(name), data = Buffer.from(text), head = Buffer.alloc(30), entry = Buffer.alloc(46);
    head.writeUInt32LE(0x04034b50, 0); head.writeUInt16LE(20, 4); head.writeUInt16LE(0x800, 6); head.writeUInt32LE(crc32(data), 14);
    head.writeUInt32LE(data.length, 18); head.writeUInt32LE(data.length, 22); head.writeUInt16LE(path.length, 26);
    entry.writeUInt32LE(0x02014b50, 0); entry.writeUInt16LE(20, 4); entry.writeUInt16LE(20, 6); entry.writeUInt16LE(0x800, 8); entry.writeUInt32LE(crc32(data), 16);
    entry.writeUInt32LE(data.length, 20); entry.writeUInt32LE(data.length, 24); entry.writeUInt16LE(path.length, 28); entry.writeUInt32LE(offset, 42);
    local.push(head, path, data); central.push(entry, path); offset += head.length + path.length + data.length;
  }
  const directory = Buffer.concat(central), end = Buffer.alloc(22), count = Object.keys(files).length;
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(count, 8); end.writeUInt16LE(count, 10); end.writeUInt32LE(directory.length, 12); end.writeUInt32LE(offset, 16);
  return Buffer.concat([...local, directory, end]);
}
const archive = (id: string, version: string, marker = version, extra: Record<string, unknown> = {}): Buffer => zip({
  'manifest.json': JSON.stringify({formatVersion: 1, id, version, apiVersion: 1, entry: 'index.js', styles: [], uiRuntime: 'react@19.2.8/react-dom@19.2.8',
    dependencies: {required: [], optional: []}, provides: [], consumes: {required: [], optional: []}, ...extra}),
  'index.js': `export const marker = ${JSON.stringify(marker)};\n`});
async function publish(market: string, id: string, version: string, bytes: Buffer = archive(id, version)): Promise<string> {
  await mkdir(join(market, id), {recursive: true});
  await writeFile(join(market, id, version + '.rax'), bytes);
  return createHash('sha256').update(bytes).digest('hex');
}
async function fixture(t: TestContext) {
  const parent = resolve('.tmp/plugin-market'); await mkdir(parent, {recursive: true});
  const root = await mkdtemp(join(parent, 'case-')), market = join(root, 'plugins'), managed = join(root, 'managed');
  await mkdir(market);
  const catalog = new RuntimePluginCatalog(null); await catalog.attachManagedRoot(managed);
  t.after(async () => {await catalog[Symbol.asyncDispose](); await rm(root, {recursive: true, force: true});});
  return {root, market, managed, catalog, environment: {RESEARCH_ASSISTANT_PLUGIN_MARKET_DIRECTORY: market}};
}
async function serve(t: TestContext, reply: (path: string) => Buffer | number | undefined): Promise<string> {
  const server: Server = createServer((request, response) => {
    const value = reply(request.url ?? '');
    if (Buffer.isBuffer(value)) {response.writeHead(200); response.end(value);} else {response.writeHead(value ?? 404); response.end();}
  });
  await new Promise<void>(done => server.listen(0, '127.0.0.1', done));
  t.after(() => new Promise<void>(done => {server.close(() => done()); server.closeAllConnections();}));
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}/plugins/`;
}
interface Listing {
  readonly source: {readonly kind: string};
  readonly plugins: readonly {readonly id: string; readonly versions: readonly {readonly version: string; readonly relation: string; readonly packageKey: string;
    readonly dependencies: readonly {readonly id: string; readonly requirement: string; readonly optional: boolean; readonly state: string}[];
    readonly additions: readonly {readonly pluginId: string; readonly version: string; readonly sha256: string}[];
    readonly dependencyDiagnostic?: {readonly code: string; message: string}; readonly diagnostic?: {readonly code: string}}[]}[];
  readonly issues: readonly {readonly file: string; readonly code: string}[];
}
const list = async (catalog: RuntimePluginCatalog, environment: NodeJS.ProcessEnv) => JSON.parse(Buffer.from(encodeJsonValue(await listPluginMarket(catalog, environment))).toString()) as Listing;
const relations = (listing: Listing) => listing.plugins.map(item => [item.id, item.versions.map(entry => [entry.version, entry.relation])]);
const revision = async (catalog: RuntimePluginCatalog) => (await catalog.managedPlugins()).revision;
const code = (expected: string) => (cause: unknown) => {assert.equal((cause as {code?: unknown}).code, expected); return true;};

test('the market source prefers the directory, then the configured service, then the local service', () => {
  assert.deepEqual(marketSource({RESEARCH_ASSISTANT_PLUGIN_MARKET_DIRECTORY: '/a/b', RESEARCH_ASSISTANT_PLUGIN_MARKET_URL: 'https://x.test/'}), {kind: 'directory', location: '/a/b'});
  assert.deepEqual(marketSource({RESEARCH_ASSISTANT_PLUGIN_MARKET_URL: 'https://x.test/market'}), {kind: 'service', location: 'https://x.test/market/'});
  assert.deepEqual(marketSource({RESEARCH_ASSISTANT_UPDATE_MANIFEST_URL: 'http://127.0.0.1:5000/latest.json'}), {kind: 'service', location: 'http://127.0.0.1:5000/plugins/'});
  assert.deepEqual(marketSource({}), {kind: 'service', location: 'http://127.0.0.1:4174/plugins/'});
  for (const environment of [{RESEARCH_ASSISTANT_PLUGIN_MARKET_DIRECTORY: 'relative'}, {RESEARCH_ASSISTANT_PLUGIN_MARKET_URL: 'http://x.test/'},
    {RESEARCH_ASSISTANT_PLUGIN_MARKET_URL: 'https://u:p@x.test/'}, {RESEARCH_ASSISTANT_PLUGIN_MARKET_URL: 'no url'}])
    assert.throws(() => marketSource(environment), code('plugin_market_source_invalid'));
});
test('versions follow SemVer precedence', () => {
  const ordered = ['1.0.0-alpha', '1.0.0-alpha.1', '1.0.0-beta.2', '1.0.0-beta.11', '1.0.0', '1.2.0', '1.10.0'];
  assert.deepEqual([...ordered].reverse().sort(compareVersions), ordered);
});
test('a market folder offers several versions and reports unusable files separately', async t => {
  const {market, root, catalog, environment} = await fixture(t);
  assert.deepEqual(await scanMarket(join(root, 'absent')), {formatVersion: 1, plugins: [], issues: []});
  for (const version of ['0.2.0', '0.10.0', '0.9.0-beta']) await publish(market, 'notes', version);
  await publish(market, 'writing', '1.0.0', archive('other', '1.0.0'));
  await publish(market, 'broken', '1.0.0', Buffer.from('not a zip'));
  await publish(market, 'notes', 'latest', archive('notes', '0.2.0'));
  await symlink(join(market, 'notes', '0.2.0.rax'), join(market, 'notes', '3.0.0.rax'));
  await mkdir(join(market, 'expanded')); await writeFile(join(market, 'expanded', 'manifest.json'), '{}'); await writeFile(join(market, 'README.txt'), 'x');
  const listing = await list(catalog, environment);
  assert.equal(listing.source.kind, 'directory');
  assert.deepEqual(relations(listing), [['notes', [['0.10.0', 'available'], ['0.9.0-beta', 'available'], ['0.2.0', 'available']]]]);
  assert.deepEqual(listing.issues.map(issue => [issue.file, issue.code]).sort(), [['broken/1.0.0.rax', 'plugin_archive_invalid'], ['notes/3.0.0.rax', 'runtime_plugin_resource_unsupported'],
    ['notes/latest.rax', 'plugin_market_version_invalid'], ['writing/1.0.0.rax', 'plugin_market_identity_mismatch']]);
});
test('a native package of another platform is listed but marked incompatible', async t => {
  const {market, catalog, environment} = await fixture(t);
  await publish(market, 'notes', '1.0.0', archive('notes', '1.0.0', 'x', {native: {protocolVersion: 2, os: 'plan9', arch: 'mips', entry: 'x'}}));
  assert.equal((await list(catalog, environment)).plugins[0]?.versions[0]?.diagnostic?.code, 'plugin_native_platform_incompatible');
});
test('installation from a folder tracks install, update, rebuild and downgrade', async t => {
  const {market, managed, catalog, environment} = await fixture(t);
  const first = await publish(market, 'notes', '0.1.0');
  const installed = await installMarketPlugin(catalog, {pluginId: 'notes', version: '0.1.0', sha256: first, expectedRevision: await revision(catalog)}, environment);
  assert.equal((await list(catalog, environment)).plugins[0]?.versions[0]?.packageKey, installed.package.packageKey, 'the scanned identity is the installed identity');
  const rows = (await catalog.managedPlugins()).plugins;
  assert.deepEqual(rows.map(row => [row.enabled, row.removed]), [[false, false]], 'a new plugin starts disabled');
  const second = await publish(market, 'notes', '0.2.0');
  assert.deepEqual(relations(await list(catalog, environment)), [['notes', [['0.2.0', 'update'], ['0.1.0', 'installed']]]]);
  await publish(market, 'notes', '0.1.0', archive('notes', '0.1.0', 'rebuilt'));
  assert.deepEqual(relations(await list(catalog, environment)), [['notes', [['0.2.0', 'update'], ['0.1.0', 'rebuilt']]]]);
  await installMarketPlugin(catalog, {pluginId: 'notes', version: '0.2.0', sha256: second, expectedRevision: await revision(catalog)}, environment);
  assert.deepEqual(relations(await list(catalog, environment)), [['notes', [['0.2.0', 'installed'], ['0.1.0', 'older']]]]);
  assert.deepEqual((await readdir(join(managed, 'staging'))).filter(name => name.startsWith('market-')), [], 'no downloaded copy remains');
  const reopened = new RuntimePluginCatalog(null); await reopened.attachManagedRoot(managed);
  try {assert.deepEqual(relations(await list(reopened, environment)), [['notes', [['0.2.0', 'installed'], ['0.1.0', 'older']]]]);}
  finally {await reopened[Symbol.asyncDispose]();}
});
test('changed, mislabelled and stale installations leave nothing installed', async t => {
  const {market, managed, catalog, environment} = await fixture(t), current = await revision(catalog);
  const sha256 = await publish(market, 'notes', '0.1.0'), request = {pluginId: 'notes', version: '0.1.0', sha256, expectedRevision: current};
  await publish(market, 'notes', '0.1.0', archive('notes', '0.1.0', 'replaced'));
  await assert.rejects(installMarketPlugin(catalog, request, environment), code('plugin_market_package_changed'));
  const wrong = await publish(market, 'notes', '0.1.0', archive('other', '0.1.0'));
  await assert.rejects(installMarketPlugin(catalog, {...request, sha256: wrong}, environment), code('plugin_market_identity_mismatch'));
  const valid = await publish(market, 'notes', '0.1.0');
  await assert.rejects(installMarketPlugin(catalog, {...request, sha256: valid, expectedRevision: '0'.repeat(64)}, environment), cause => {assert.match(String((cause as {code?: unknown}).code), /conflict|revision/u); return true;});
  await assert.rejects(installMarketPlugin(catalog, {...request, version: '9.9.9'}, environment), code('plugin_market_unavailable'));
  assert.deepEqual((await catalog.managedPlugins()).plugins, []);
  assert.deepEqual((await readdir(join(managed, 'staging'))).filter(name => name.startsWith('market-')), []);
  for (const value of [null, {}, {...request, extra: 1}, {...request, pluginId: '../x'}, {...request, version: '1'}, {...request, sha256: 'x'}])
    assert.throws(() => decodeMarketInstallation(value as never), code('plugin_market_request_invalid'));
});
test('a service is listed, downloaded and verified like a folder', async t => {
  const {market, catalog} = await fixture(t);
  const sha256 = await publish(market, 'notes', '0.1.0'), bytes = archive('notes', '0.1.0');
  let body = Buffer.from(JSON.stringify(await scanMarket(market))), file: Buffer | number = bytes;
  const environment = {RESEARCH_ASSISTANT_PLUGIN_MARKET_URL: await serve(t, path => path === '/plugins/index.json' ? body : path === '/plugins/notes/0.1.0.rax' ? file : undefined)};
  assert.deepEqual(relations(await list(catalog, environment)), [['notes', [['0.1.0', 'available']]]]);
  const request = {pluginId: 'notes', version: '0.1.0', sha256, expectedRevision: await revision(catalog)};
  file = archive('notes', '0.1.0', 'tampered');
  await assert.rejects(installMarketPlugin(catalog, request, environment), code('plugin_market_package_changed'));
  file = 503;
  await assert.rejects(installMarketPlugin(catalog, request, environment), code('plugin_market_http_error'));
  file = bytes;
  await installMarketPlugin(catalog, request, environment);
  assert.deepEqual(relations(await list(catalog, environment)), [['notes', [['0.1.0', 'installed']]]]);
  body = Buffer.from('<html>');
  await assert.rejects(list(catalog, environment), code('plugin_market_response_invalid'));
  await assert.rejects(list(catalog, {RESEARCH_ASSISTANT_PLUGIN_MARKET_URL: 'http://127.0.0.1:9/plugins/'}), code('plugin_market_unreachable'));
});
test('a service cannot redirect files or repeat identities', async t => {
  const {market} = await fixture(t); await publish(market, 'notes', '0.1.0');
  const index = JSON.parse(JSON.stringify(await scanMarket(market))) as {plugins: {id: string; versions: Record<string, unknown>[]}[]}, entry = index.plugins[0]!, version = entry.versions[0]!;
  assert.deepEqual(decodeMarketIndex(index), index);
  for (const value of [{...index, formatVersion: 2}, {...index, plugins: [entry, entry]}, {...index, plugins: [{...entry, versions: [version, version]}]},
    {...index, plugins: [{...entry, versions: [{...version, file: 'https://other.test/x.rax'}]}]}, {...index, plugins: [{...entry, versions: []}]}])
    assert.throws(() => decodeMarketIndex(value), code('plugin_market_response_invalid'));
});
test('market commands are explicit and separate from the original command inventory', () => {
  for (const name of ['list_plugin_market', 'install_market_plugin', 'install_plugin_dependencies']) assert.equal(isExtensionCommand(name), true);
  assert.equal(isExtensionCommand('list_managed_plugins'), false);
});

test('one damaged installed package is diagnosed alone while the other installed package stays selectable', async t => {
  const {market, managed, catalog, environment} = await fixture(t);
  let broken = '';
  for (const id of ['healthy', 'broken']) {
    const sha256 = await publish(market, id, '1.0.0');
    const installed = await installMarketPlugin(catalog, {pluginId: id, version: '1.0.0', sha256, expectedRevision: await revision(catalog)}, environment);
    await catalog.setManagedPlugin(id, true, false, await revision(catalog));
    if (id === 'broken') {broken = installed.package.packageKey; await rm(join(managed, 'packages', broken, 'index.js'));}
  }
  const restarted = new RuntimePluginCatalog(null); await restarted.attachManagedRoot(managed);
  try {
    const selected = (await restarted.discover()).packages;
    assert.deepEqual(selected.map(package_ => (package_.manifest as {id: string}).id), ['healthy'], 'the damaged package alone is left out');
    const rows = (await restarted.managedPlugins()).plugins;
    assert.deepEqual(rows.map(row => [row.package.packageKey === broken, row.enabled, row.removed, row.diagnostic?.code]),
      [[true, true, false, 'runtime_plugin_resource_missing'], [false, true, false, undefined]]);
    // The damaged package stays manageable: as with the original damaged-package
    // contract, a removal of a package that never started completes at once.
    await restarted.setManagedPlugin('broken', false, true, (await restarted.managedPlugins()).revision);
    assert.deepEqual((await restarted.managedPlugins()).plugins.map(row => row.package.packageKey !== broken), [true]);
    assert.deepEqual((await restarted.discover()).packages.map(package_ => (package_.manifest as {id: string}).id), ['healthy']);
  } finally {await restarted[Symbol.asyncDispose]();}
});
/** Required plugin dependencies; optional ones ride along only when present. */
const requiring = (id: string, version: string, required: {id: string; apiVersion: number}[], extra: Record<string, unknown> = {}): Buffer =>
  archive(id, version, version, {dependencies: {required, optional: []}, ...extra});
const installedRows = async (catalog: RuntimePluginCatalog) => (await catalog.managedPlugins()).plugins
  .map(row => [(row.package.manifest as {id: string}).id, row.enabled, row.removed]).sort();
const stagedCopies = async (managed: string) => (await readdir(join(managed, 'staging'))).filter(name => name.startsWith('market-'));
const dependencyFailure = (code: string, pattern: RegExp) => (cause: unknown) => {
  assert.equal((cause as {code?: unknown}).code, code); assert.match((cause as {message?: unknown}).message as string, pattern); return true;
};
const version = async (catalog: RuntimePluginCatalog, environment: NodeJS.ProcessEnv, id: string) => {
  const entry = (await list(catalog, environment)).plugins.find(plugin => plugin.id === id)?.versions[0];
  return entry && {version: entry.version, relation: entry.relation, additions: entry.additions, dependencies: entry.dependencies,
    ...(entry.dependencyDiagnostic === undefined ? {} : {diagnostic: entry.dependencyDiagnostic})};
};

test('a market installation adds the required dependencies this machine lacks, before the chosen package', async t => {
  const {market, managed, catalog, environment} = await fixture(t);
  await publish(market, 'leaf', '1.0.0');
  await publish(market, 'middle', '2.0.0', requiring('middle', '2.0.0', [{id: 'leaf', apiVersion: 1}]));
  const sha256 = await publish(market, 'top', '0.3.0', requiring('top', '0.3.0', [{id: 'middle', apiVersion: 1}]));
  const result = await installMarketPlugin(catalog, {pluginId: 'top', version: '0.3.0', sha256, expectedRevision: await revision(catalog)}, environment);
  assert.deepEqual(result.dependencies.map(package_ => (package_.manifest as {id: string}).id), ['leaf', 'middle'], 'each missing dependency once, dependencies first');
  assert.equal((result.package.manifest as {id: string}).id, 'top');
  assert.deepEqual(await installedRows(catalog), [['leaf', false, false], ['middle', false, false], ['top', false, false]], 'every added package starts disabled');
  assert.deepEqual(await stagedCopies(managed), []);
  // The management command enables what the plugin cannot start without.
  await setManagedPluginEnabled(catalog, 'top', true, await revision(catalog));
  assert.deepEqual(await installedRows(catalog), [['leaf', true, false], ['middle', true, false], ['top', true, false]]);
  // Disabling stays a per-plugin decision, as before.
  await setManagedPluginEnabled(catalog, 'top', false, await revision(catalog));
  assert.deepEqual(await installedRows(catalog), [['leaf', true, false], ['middle', true, false], ['top', false, false]]);
  // A dependency the user removed is neither restored nor enabled behind the
  // user's back. Nothing runs in this fixture, so that removal completes at once.
  await setManagedPluginEnabled(catalog, 'top', false, await revision(catalog));
  await setManagedPluginEnabled(catalog, 'middle', false, await revision(catalog));
  await catalog.setManagedPlugin('leaf', false, true, await revision(catalog));
  await setManagedPluginEnabled(catalog, 'top', true, await revision(catalog));
  assert.deepEqual(await installedRows(catalog), [['middle', true, false], ['top', true, false]], 'the dependency still installed is enabled with it');
});

test('a dependency this machine already has is neither replaced nor re-enabled', async t => {
  const {market, catalog, environment} = await fixture(t);
  const first = await publish(market, 'base', '1.0.0');
  await publish(market, 'base', '2.0.0');
  await installMarketPlugin(catalog, {pluginId: 'base', version: '1.0.0', sha256: first, expectedRevision: await revision(catalog)}, environment);
  await catalog.setManagedPlugin('base', true, false, await revision(catalog));
  const before = (await catalog.managedPlugins()).plugins.find(row => (row.package.manifest as {id: string}).id === 'base');
  const user = await publish(market, 'user', '1.0.0', requiring('user', '1.0.0', [{id: 'base', apiVersion: 1}]));
  const result = await installMarketPlugin(catalog, {pluginId: 'user', version: '1.0.0', sha256: user, expectedRevision: await revision(catalog)}, environment);
  assert.deepEqual(result.dependencies, []);
  const base = (await catalog.managedPlugins()).plugins.find(row => (row.package.manifest as {id: string}).id === 'base');
  assert.deepEqual([base?.package.packageKey, base?.enabled, (base?.package.manifest as {version: string}).version],
    [before?.package.packageKey, true, '1.0.0'], 'the installed 1.0.0 stays, enabled, although the market offers 2.0.0');
});

test('one unmet required dependency refuses the whole installation and leaves nothing staged', async t => {
  const {market, managed, catalog, environment} = await fixture(t);
  await publish(market, 'leaf', '1.0.0');
  await publish(market, 'middle', '1.0.0', requiring('middle', '1.0.0', [{id: 'leaf', apiVersion: 1}]));
  const sha256 = await publish(market, 'top', '1.0.0', requiring('top', '1.0.0', [{id: 'middle', apiVersion: 1}, {id: 'absent', apiVersion: 1}]));
  await assert.rejects(installMarketPlugin(catalog, {pluginId: 'top', version: '1.0.0', sha256, expectedRevision: await revision(catalog)}, environment),
    dependencyFailure('plugin_dependency_missing', /top 需要依赖 absent/u));
  assert.deepEqual((await catalog.managedPlugins()).plugins, []);
  assert.deepEqual(await stagedCopies(managed), []);
});

test('a dependency present with another API version is reported instead of replaced', async t => {
  const {market, catalog, environment} = await fixture(t);
  const other = await publish(market, 'base', '1.0.0', archive('base', '1.0.0', 'base', {apiVersion: 2}));
  await publish(market, 'base', '1.1.0');
  await installMarketPlugin(catalog, {pluginId: 'base', version: '1.0.0', sha256: other, expectedRevision: await revision(catalog)}, environment);
  const user = await publish(market, 'user', '1.0.0', requiring('user', '1.0.0', [{id: 'base', apiVersion: 1}]));
  await assert.rejects(installMarketPlugin(catalog, {pluginId: 'user', version: '1.0.0', sha256: user, expectedRevision: await revision(catalog)}, environment),
    dependencyFailure('plugin_dependency_incompatible', /本机已有的 base 1\.0\.0/u));
  assert.deepEqual(await installedRows(catalog), [['base', false, false]]);
});

test('the newest dependency version that fits the API and this platform is the one added', async t => {
  const {market, catalog, environment} = await fixture(t);
  const elsewhere = {protocolVersion: 1, os: 'plan9', arch: 'mips', entry: 'x'};
  await publish(market, 'base', '3.0.0', archive('base', '3.0.0', 'base', {apiVersion: 2}));
  await publish(market, 'base', '2.0.0', archive('base', '2.0.0', 'base', {native: elsewhere}));
  await publish(market, 'base', '1.5.0');
  const user = await publish(market, 'user', '1.0.0', requiring('user', '1.0.0', [{id: 'base', apiVersion: 1}]));
  const result = await installMarketPlugin(catalog, {pluginId: 'user', version: '1.0.0', sha256: user, expectedRevision: await revision(catalog)}, environment);
  assert.deepEqual(result.dependencies.map(package_ => (package_.manifest as {version: string}).version), ['1.5.0']);
});

test('mutual and repeated requirements install each plugin once', async t => {
  const {market, catalog, environment} = await fixture(t);
  await publish(market, 'cycle_a', '1.0.0', requiring('cycle_a', '1.0.0', [{id: 'cycle_b', apiVersion: 1}, {id: 'cycle_a', apiVersion: 1}]));
  await publish(market, 'cycle_b', '1.0.0', requiring('cycle_b', '1.0.0', [{id: 'cycle_a', apiVersion: 1}]));
  const sha256 = await publish(market, 'cycle_a', '1.0.0', requiring('cycle_a', '1.0.0', [{id: 'cycle_b', apiVersion: 1}, {id: 'cycle_a', apiVersion: 1}]));
  const result = await installMarketPlugin(catalog, {pluginId: 'cycle_a', version: '1.0.0', sha256, expectedRevision: await revision(catalog)}, environment);
  assert.deepEqual(result.dependencies.map(package_ => (package_.manifest as {id: string}).id), ['cycle_b']);
  assert.deepEqual(await installedRows(catalog), [['cycle_a', false, false], ['cycle_b', false, false]]);
});

test('a required capability that names its plugin provider is a dependency on that plugin', async t => {
  const {market, catalog, environment} = await fixture(t);
  const consuming = (id: string) => ({consumes: {required: [{id: 'feature.gate', version: 1, provider: 'gate'}], optional: []}});
  await publish(market, 'gate', '2.0.0', archive('gate', '2.0.0', 'gate', {provides: [{id: 'feature.gate', version: 2}]}));
  await publish(market, 'gate', '1.0.0', archive('gate', '1.0.0', 'gate', {provides: [{id: 'feature.gate', version: 1}]}));
  const user = await publish(market, 'user', '1.0.0', archive('user', '1.0.0', 'user', consuming('user')));
  const result = await installMarketPlugin(catalog, {pluginId: 'user', version: '1.0.0', sha256: user, expectedRevision: await revision(catalog)}, environment);
  assert.deepEqual(result.dependencies.map(package_ => (package_.manifest as {version: string}).version), ['1.0.0'], 'the version that provides the required capability');
  assert.deepEqual((await version(catalog, environment, 'user'))?.dependencies, [{id: 'gate', requirement: '提供 feature.gate · v1', optional: false, state: 'installed'}]);
});

test('the listing names what an installation adds and why a version cannot be installed', async t => {
  const {market, catalog, environment} = await fixture(t);
  await publish(market, 'user', '1.0.0', archive('user', '1.0.0', 'user', {dependencies: {required: [{id: 'base', apiVersion: 1}], optional: [{id: 'extra', apiVersion: 1}]}}));
  await publish(market, 'blocked', '1.0.0', requiring('blocked', '1.0.0', [{id: 'absent', apiVersion: 1}]));
  const required = {id: 'base', requirement: 'API 1', optional: false}, optional = {id: 'extra', requirement: 'API 1', optional: true, state: 'absent'};
  // Nothing offers the dependency yet.
  assert.deepEqual(await version(catalog, environment, 'user'), {version: '1.0.0', relation: 'available', additions: [],
    dependencies: [{...required, state: 'unavailable'}, optional],
    diagnostic: {code: 'plugin_dependency_missing', message: 'user 需要依赖 base（API 1），插件市场没有提供满足该要求的版本。'}});
  assert.deepEqual(await version(catalog, environment, 'blocked'), {version: '1.0.0', relation: 'available', additions: [],
    dependencies: [{id: 'absent', requirement: 'API 1', optional: false, state: 'unavailable'}],
    diagnostic: {code: 'plugin_dependency_missing', message: 'blocked 需要依赖 absent（API 1），插件市场没有提供满足该要求的版本。'}});
  const base = await publish(market, 'base', '1.0.0');
  const offered = {version: '1.0.0', relation: 'available', additions: [{pluginId: 'base', version: '1.0.0', sha256: base}],
    dependencies: [{...required, state: 'install'}, optional]};
  assert.deepEqual(await version(catalog, environment, 'user'), offered);
  await publish(market, 'extra', '1.0.0');
  assert.deepEqual(await version(catalog, environment, 'user'), offered, 'an optional dependency is offered but never added');
  // Installed here by any route, the dependency satisfies the requirement without an addition.
  await installMarketPlugin(catalog, {pluginId: 'base', version: '1.0.0', sha256: base, expectedRevision: await revision(catalog)}, environment);
  assert.deepEqual(await version(catalog, environment, 'user'), {version: '1.0.0', relation: 'available', additions: [],
    dependencies: [{...required, state: 'installed'}, optional]});
});

test('a dependency other than the one the listing showed installs nothing', async t => {
  const {market, managed, catalog, environment} = await fixture(t);
  await publish(market, 'base', '1.0.0');
  const user = await publish(market, 'user', '1.0.0', requiring('user', '1.0.0', [{id: 'base', apiVersion: 1}]));
  const listed = (await version(catalog, environment, 'user'))?.additions ?? [];
  assert.deepEqual(listed.map(item => item.pluginId), ['base']);
  const request = {pluginId: 'user', version: '1.0.0', sha256: user, expectedRevision: await revision(catalog), dependencies: listed};
  await publish(market, 'base', '1.0.0', archive('base', '1.0.0', 'rebuilt'));
  await assert.rejects(installMarketPlugin(catalog, request, environment), dependencyFailure('plugin_market_package_changed', /依赖与列表不一致/u));
  assert.deepEqual((await catalog.managedPlugins()).plugins, []);
  assert.deepEqual(await stagedCopies(managed), []);
  for (const dependencies of ['base', [{pluginId: 'base', version: '1.0.0'}], [{pluginId: 'base', version: '1.0.0', sha256: 'x'}],
    [{pluginId: '../x', version: '1.0.0', sha256: user}]])
    assert.throws(() => decodeMarketInstallation({...request, dependencies} as never), code('plugin_market_request_invalid'));
  // The current listing is accepted, but a stale registry revision still changes nothing.
  const current = (await version(catalog, environment, 'user'))?.additions ?? [];
  await assert.rejects(installMarketPlugin(catalog, {...request, dependencies: current, expectedRevision: '0'.repeat(64)}, environment),
    dependencyFailure('plugin_registry_conflict', /插件配置已被其他窗口或应用实例修改/u));
  assert.deepEqual((await catalog.managedPlugins()).plugins, []);
  await installMarketPlugin(catalog, {...request, dependencies: current}, environment);
  assert.deepEqual(await installedRows(catalog), [['base', false, false], ['user', false, false]]);
});

test('a local import brings the dependencies the market has and succeeds without the others', async t => {
  const {root, market, catalog, environment} = await fixture(t);
  const previous = process.env.RESEARCH_ASSISTANT_PLUGIN_MARKET_DIRECTORY, reported = console.error, messages: string[] = [];
  console.error = (message?: unknown) => {messages.push(String(message));};
  try {
    process.env.RESEARCH_ASSISTANT_PLUGIN_MARKET_DIRECTORY = environment.RESEARCH_ASSISTANT_PLUGIN_MARKET_DIRECTORY;
    await publish(market, 'base', '1.0.0');
    const source = join(root, 'local'); await mkdir(source);
    const write = async (id: string, required: {id: string; apiVersion: number}[]) => {
      await writeFile(join(source, 'index.js'), `export const marker = ${JSON.stringify(id)};\n`);
      await writeFile(join(source, 'manifest.json'), JSON.stringify({formatVersion: 1, id, version: '0.1.0', apiVersion: 1, entry: 'index.js', styles: [],
        uiRuntime: 'react@19.2.8/react-dom@19.2.8', dependencies: {required, optional: []}, provides: [], consumes: {required: [], optional: []}}));
    };
    await write('imported', [{id: 'base', apiVersion: 1}]);
    const installed = await importManagedPlugin(catalog, source, await revision(catalog));
    assert.equal((installed.manifest as {id: string}).id, 'imported');
    assert.deepEqual(await installedRows(catalog), [['base', false, false], ['imported', false, false]], 'the import plus its dependency');
    assert.deepEqual(messages, []);
    await write('orphan', [{id: 'nowhere', apiVersion: 1}]);
    await importManagedPlugin(catalog, source, await revision(catalog));
    assert.deepEqual(await installedRows(catalog), [['base', false, false], ['imported', false, false], ['orphan', false, false]], 'the import itself is kept');
    assert.equal(messages.length, 1); assert.match(messages[0] ?? '', /orphan 的依赖未能自动安装 \[plugin_dependency_missing\]/u);
    // No market at all is the same outcome: reported, never a failed import.
    messages.length = 0; process.env.RESEARCH_ASSISTANT_PLUGIN_MARKET_DIRECTORY = join(root, 'no-market');
    await write('third', [{id: 'nowhere', apiVersion: 1}]);
    await importManagedPlugin(catalog, source, await revision(catalog));
    assert.equal(messages.length, 1); assert.match(messages[0] ?? '', /third 的依赖未能自动安装 \[plugin_dependency_missing\]/u);
    assert.equal((await catalog.managedPlugins()).plugins.length, 4);
  } finally {console.error = reported; if (previous === undefined) delete process.env.RESEARCH_ASSISTANT_PLUGIN_MARKET_DIRECTORY; else process.env.RESEARCH_ASSISTANT_PLUGIN_MARKET_DIRECTORY = previous;}
});

/** A plugin installed before dependencies were brought along: its own version
 * is current, so only what it requires can still be added. */
async function installedWithoutDependencies(t: TestContext) {
  const {market, managed, catalog, environment} = await fixture(t);
  await publish(market, 'leaf', '1.0.0');
  await publish(market, 'middle', '2.0.0', requiring('middle', '2.0.0', [{id: 'leaf', apiVersion: 1}]));
  const sha256 = await publish(market, 'top', '0.3.0', requiring('top', '0.3.0', [{id: 'middle', apiVersion: 1}]));
  const own = await catalog.installManagedPlugin(join(market, 'top', '0.3.0.rax'), await revision(catalog));
  const shown = await version(catalog, environment, 'top');
  assert.deepEqual([shown?.relation, shown?.additions.map(item => [item.pluginId, item.version])],
    ['installed', [['leaf', '1.0.0'], ['middle', '2.0.0']]], 'the installed version names what it still needs, dependencies first');
  return {market, managed, catalog, environment, own, sha256, shown: shown!};
}

test('an installed version adds only the dependencies it lacks and keeps its own record', async t => {
  const {managed, catalog, environment, own, sha256, shown} = await installedWithoutDependencies(t);
  const result = await installMarketPlugin(catalog, {pluginId: 'top', version: '0.3.0', sha256, dependencies: shown.additions, expectedRevision: await revision(catalog)}, environment);
  assert.deepEqual([result.package.packageKey, result.dependencies.map(package_ => (package_.manifest as {id: string}).id)],
    [own.packageKey, ['leaf', 'middle']], 'the installed package is reported as it is');
  assert.deepEqual(await installedRows(catalog), [['leaf', false, false], ['middle', false, false], ['top', false, false]], "a disabled plugin's dependencies start disabled");
  assert.deepEqual((await version(catalog, environment, 'top'))?.additions, [], 'nothing is left to add');
  assert.deepEqual(await stagedCopies(managed), []);
});
test("an enabled plugin's added dependencies start enabled with it", async t => {
  const {catalog, environment, sha256, shown} = await installedWithoutDependencies(t);
  await setManagedPluginEnabled(catalog, 'top', true, await revision(catalog));
  await installMarketPlugin(catalog, {pluginId: 'top', version: '0.3.0', sha256, dependencies: shown.additions, expectedRevision: await revision(catalog)}, environment);
  assert.deepEqual(await installedRows(catalog), [['leaf', true, false], ['middle', true, false], ['top', true, false]]);
});
test('an installed plugin gains no dependency other than the one the listing showed', async t => {
  const {catalog, environment, sha256} = await installedWithoutDependencies(t);
  await assert.rejects(installMarketPlugin(catalog, {pluginId: 'top', version: '0.3.0', sha256, expectedRevision: await revision(catalog),
    dependencies: [{pluginId: 'leaf', version: '1.0.0', sha256: '0'.repeat(64)}]}, environment), code('plugin_market_package_changed'));
  assert.deepEqual(await installedRows(catalog), [['top', false, false]]);
});

/** An installed plugin that lacks what it requires, as an import or an earlier
 * installation leaves it. */
async function installedRequiring(t: TestContext) {
  const {market, managed, catalog, environment} = await fixture(t);
  await publish(market, 'leaf', '1.0.0');
  await publish(market, 'middle', '2.0.0', requiring('middle', '2.0.0', [{id: 'leaf', apiVersion: 1}]));
  await publish(market, 'top', '0.3.0', requiring('top', '0.3.0', [{id: 'middle', apiVersion: 1}]));
  await catalog.installManagedPlugin(join(market, 'middle', '2.0.0.rax'), await revision(catalog));
  await catalog.installManagedPlugin(join(market, 'top', '0.3.0.rax'), await revision(catalog));
  return {market, managed, catalog, environment};
}

test('enabling preparation adds what an installed plugin requires, through the dependencies it already has', async t => {
  const {managed, catalog, environment} = await installedRequiring(t);
  // The listing of `top` names the chain's missing end, although `top` itself requires only `middle`.
  assert.deepEqual((await version(catalog, environment, 'top'))?.additions.map(item => [item.pluginId, item.version]), [['leaf', '1.0.0']]);
  const brought = await installMissingDependencies(catalog, 'top', environment, await revision(catalog));
  assert.deepEqual(brought.map(package_ => (package_.manifest as {id: string}).id), ['leaf']);
  assert.deepEqual(await installedRows(catalog), [['leaf', false, false], ['middle', false, false], ['top', false, false]], 'the added package starts disabled; nothing else moves');
  assert.deepEqual(await stagedCopies(managed), []);
  // Nothing is left to add, and then the registry revision is not even consulted.
  assert.deepEqual(await installMissingDependencies(catalog, 'top', environment, 'f'.repeat(64)), []);
});
test('an installed dependency that does not fit the chain is reported instead of worked around', async t => {
  const {market, catalog, environment} = await fixture(t);
  await publish(market, 'base', '1.0.0', archive('base', '1.0.0', 'base', {apiVersion: 2}));
  await publish(market, 'middle', '2.0.0', requiring('middle', '2.0.0', [{id: 'base', apiVersion: 1}]));
  await publish(market, 'top', '0.3.0', requiring('top', '0.3.0', [{id: 'middle', apiVersion: 1}]));
  for (const [id, version] of [['base', '1.0.0'], ['middle', '2.0.0'], ['top', '0.3.0']] as const)
    await catalog.installManagedPlugin(join(market, id, version + '.rax'), await revision(catalog));
  // `top` requires `middle`, which fits; `middle` requires an API this machine's `base` does not have.
  await assert.rejects(installMissingDependencies(catalog, 'top', environment, await revision(catalog)),
    dependencyFailure('plugin_dependency_incompatible', /middle 需要依赖 base（API 1），本机已有的 base 1\.0\.0/u));
  assert.deepEqual(await installedRows(catalog), [['base', false, false], ['middle', false, false], ['top', false, false]]);
});
test('the dependency request names an installed plugin and the revision the caller read', async t => {
  const {catalog, environment} = await installedRequiring(t);
  // Requests arrive as the command dispatcher decodes their bytes.
  const request = (value: unknown) => decodeJsonValue(Buffer.from(JSON.stringify(value)));
  assert.deepEqual(decodeDependencyInstallation(request({pluginId: 'top', expectedRevision: 'a'.repeat(64)})), {pluginId: 'top', expectedRevision: 'a'.repeat(64)});
  for (const invalid of [{pluginId: 'core', expectedRevision: 'a'.repeat(64)}, {pluginId: 'top'}, {pluginId: 'top', expectedRevision: 'a'}, {pluginId: 'top', expectedRevision: 'a'.repeat(64), extra: 1}, 'top'])
    assert.throws(() => decodeDependencyInstallation(request(invalid)), code('plugin_market_request_invalid'));
  await assert.rejects(installMissingDependencies(catalog, 'top', environment, 'f'.repeat(64)), code('plugin_registry_conflict'));
  await assert.rejects(installMissingDependencies(catalog, 'absent', environment, await revision(catalog)), code('plugin_not_installed'));
  assert.deepEqual(await installMissingDependencies(catalog, 'absent', environment), [], 'a local import of an unknown plugin simply adds nothing');
  assert.deepEqual(await installedRows(catalog), [['middle', false, false], ['top', false, false]]);
});

test('a valid sidecar .rax.json accelerates scanMarket without decompressing, and stale sidecars fall back to unpacking', async t => {
  const {market} = await fixture(t);
  const originalBytes = archive('notes', '0.1.0', 'v1');
  await publish(market, 'notes', '0.1.0', originalBytes);
  const scanned = await scanMarket(market);
  const entry = scanned.plugins[0]!.versions[0]!;

  // Write a matching sidecar for non-ZIP bytes to prove scanMarket trusts a
  // sha256-verified sidecar without attempting ZIP decompression.
  const opaqueBytes = Buffer.from('opaque-verified-bytes-not-a-zip');
  const opaqueSha = await publish(market, 'fast', '0.1.0', opaqueBytes);
  await writeFile(join(market, 'fast', '0.1.0.rax.json'), JSON.stringify({
    formatVersion: 1,
    version: '0.1.0',
    file: 'fast/0.1.0.rax',
    bytes: opaqueBytes.length,
    sha256: opaqueSha,
    packageKey: entry.packageKey,
    manifest: {id: 'fast', version: '0.1.0', formatVersion: 1, apiVersion: 1, entry: 'index.js', styles: [], uiRuntime: 'react@19.2.8/react-dom@19.2.8', dependencies: {required: [], optional: []}, provides: [], consumes: {required: [], optional: []}},
  }));
  const withSidecar = await scanMarket(market);
  assert.equal(withSidecar.issues.length, 0);
  const fastEntry = withSidecar.plugins.find(p => p.id === 'fast')?.versions[0];
  assert.equal(fastEntry?.sha256, opaqueSha);
  assert.equal(fastEntry?.packageKey, entry.packageKey);

  // Overwrite the .rax without updating .rax.json: sha256 mismatch forces full unpack.
  const replacedBytes = archive('fast', '0.1.0', 'replaced');
  const replacedSha = await publish(market, 'fast', '0.1.0', replacedBytes);
  const afterReplace = await scanMarket(market);
  const refreshed = afterReplace.plugins.find(p => p.id === 'fast')?.versions[0];
  assert.equal(refreshed?.sha256, replacedSha);
  assert.notEqual(refreshed?.packageKey, entry.packageKey);
});

