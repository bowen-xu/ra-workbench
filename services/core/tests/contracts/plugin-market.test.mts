import {test, type TestContext} from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {createServer, type Server} from 'node:http';
import type {AddressInfo} from 'node:net';
import {mkdir, mkdtemp, readdir, rm, symlink, writeFile} from 'node:fs/promises';
import {join, resolve} from 'node:path';
import {crc32} from 'node:zlib';
import {encodeJsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import {RuntimePluginCatalog} from '../../src/runtime-plugins/index.mts';
import {compareVersions, decodeMarketIndex, scanMarket} from '../../src/runtime-plugins/market/archives.mts';
import {decodeMarketInstallation, installMarketPlugin, listPluginMarket, marketSource} from '../../src/runtime-plugins/market/index.mts';
import {isExtensionCommand} from '../../src/app/extension-commands.mts';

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
  readonly plugins: readonly {readonly id: string; readonly versions: readonly {readonly version: string; readonly relation: string; readonly packageKey: string; readonly diagnostic?: {readonly code: string}}[]}[];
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
  assert.equal((await list(catalog, environment)).plugins[0]?.versions[0]?.packageKey, installed.packageKey, 'the scanned identity is the installed identity');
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
  for (const name of ['list_plugin_market', 'install_market_plugin']) assert.equal(isExtensionCommand(name), true);
  assert.equal(isExtensionCommand('list_managed_plugins'), false);
});
