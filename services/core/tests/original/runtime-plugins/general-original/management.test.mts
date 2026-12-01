/** All seven original management/tests.rs install/registry/ZIP fixtures. */
import {test, type TestContext} from 'node:test';
import assert from 'node:assert/strict';
import {mkdir, writeFile, readFile, rm, symlink} from 'node:fs/promises';
import {createWriteStream} from 'node:fs';
import {pipeline} from 'node:stream/promises';
import {join} from 'node:path';
import {ZipFile} from 'yazl';
import {TempDir, RuntimePluginCatalog, manifest, failure, exists} from './fixture.mts';
async function package_(root: string, name: string): Promise<string> {
  const path = join(root, name); await mkdir(path, {recursive: true}); await writeFile(join(path, 'index.js'), 'export function activate() {};');
  await manifest(path, {formatVersion: 1n, id: name, version: '0.1.0', apiVersion: 1n, entry: 'index.js', styles: [], uiRuntime: 'react@19.2.8/react-dom@19.2.8', dependencies: {required: [], optional: []}, provides: [], consumes: {required: [], optional: []}}); return path;
}
async function catalog(base: string | null, managed: string, context: TestContext): Promise<RuntimePluginCatalog> {const value = new RuntimePluginCatalog(base); await value.attachManagedRoot(managed); context.after(() => value[Symbol.asyncDispose]()); return value;}
test('standalone_install_enable_restart_and_uninstall_keep_admitted_resources', async t => {
  await using source = await TempDir.new(); await using managed = await TempDir.new(); const original = await package_(source.path, 'notes'), first = await catalog(null, managed.path, t), revision = (await first.managedPlugins()).revision;
  const installed = await first.installManagedPlugin(join(original, 'manifest.json'), revision); await rm(original, {recursive: true}); assert.deepEqual((await first.discover()).packages, []);
  const list = await first.managedPlugins(); assert.equal(list.plugins[0]?.enabled, false); await first.setManagedPlugin('notes', true, false, list.revision); assert.deepEqual((await first.discover()).packages, []);
  const second = await catalog(null, managed.path, t); assert.equal((await second.discover()).packages[0]?.packageKey, installed.packageKey); await second.setManagedPlugin('notes', false, true, (await second.managedPlugins()).revision);
  assert.equal((await second.managedPlugins()).plugins[0]?.removed, true); const third = await catalog(null, managed.path, t); assert.deepEqual((await third.discover()).packages, []); assert.deepEqual((await third.managedPlugins()).plugins, []); await second.resource(installed.packageKey, 'index.js');
  await second[Symbol.asyncDispose](); await first[Symbol.asyncDispose](); const fourth = await catalog(null, managed.path, t); assert.deepEqual((await fourth.discover()).packages, []); assert.equal(await exists(join(managed.path, 'packages', installed.packageKey)), false);
});
test('bundled_disable_reenable_and_uninstall_tombstone_survive_reopen', async t => {
  await using base = await TempDir.new(); await using managed = await TempDir.new(); await package_(base.path, 'notes'); const open = () => catalog(base.path, managed.path, t), first = await open();
  await first.setManagedPlugin('notes', false, false, (await first.managedPlugins()).revision); assert.equal((await first.discover()).packages.length, 1); const second = await open(); assert.deepEqual((await second.discover()).packages, []);
  const list = await second.managedPlugins(); assert.equal(list.plugins[0]?.enabled, false); await second.setManagedPlugin('notes', true, false, list.revision); const third = await open(); assert.equal((await third.discover()).packages.length, 1);
  await third.setManagedPlugin('notes', false, true, (await third.managedPlugins()).revision); const fourth = await open(); assert.deepEqual((await fourth.managedPlugins()).plugins, []); assert.equal(await exists(join(base.path, 'notes/manifest.json')), true);
});
test('stale_revision_rejects_write_and_does_not_replace_selection', async t => {
  await using base = await TempDir.new(); await using managed = await TempDir.new(); await package_(base.path, 'notes'); const owner = await catalog(base.path, managed.path, t), revision = (await owner.managedPlugins()).revision;
  await owner.setManagedPlugin('notes', false, false, revision); await failure(owner.setManagedPlugin('notes', true, false, revision), 'plugin_registry_conflict'); assert.equal((await owner.managedPlugins()).plugins[0]?.enabled, false);
});
test('zip_import_uses_same_catalog_and_rejects_traversal_without_registration', async t => {
  await using source = await TempDir.new(); await using managed = await TempDir.new(); const original = await package_(source.path, 'notes'), zip = join(source.path, 'notes.rax');
  const archive = new ZipFile(), done = pipeline(archive.outputStream, createWriteStream(zip)); for (const file of ['manifest.json', 'index.js']) archive.addBuffer(await readFile(join(original, file)), file); archive.end(); await done;
  const owner = await catalog(null, managed.path, t); await owner.installManagedPlugin(zip, (await owner.managedPlugins()).revision);
  // The original Rust ZipWriter permits the intentionally invalid entry.
  // yazl validates paths: create the same-length controlled header name, then
  // replace that exact name in both ZIP headers, retaining the real payload CRC.
  const malformed = new ZipFile(), rewritten = pipeline(malformed.outputStream, createWriteStream(zip)); malformed.addBuffer(Buffer.from('bad'), 'xxxescape.js'); malformed.end(); await rewritten;
  const bytes = await readFile(zip), authored = Buffer.from('xxxescape.js'), traversal = Buffer.from('../escape.js'); assert.equal(authored.length, traversal.length);
  let count = 0, at = 0; while ((at = bytes.indexOf(authored, at)) >= 0) {traversal.copy(bytes, at); at += traversal.length; count++;} assert.equal(count, 2); await writeFile(zip, bytes);
  const before = await owner.managedPlugins(); await failure(owner.installManagedPlugin(zip, before.revision), 'runtime_plugin_path_invalid'); assert.equal((await owner.managedPlugins()).revision, before.revision); assert.equal(await exists(join(managed.path, 'escape.js')), false);
});
test('symbolic_link_source_is_rejected_without_installing', {skip: process.platform === 'win32'}, async t => {
  await using source = await TempDir.new(); await using managed = await TempDir.new(); const original = await package_(source.path, 'notes'); await symlink(join(source.path, 'notes/index.js'), join(original, 'link.js')); const owner = await catalog(null, managed.path, t);
  await failure(owner.installManagedPlugin(original, (await owner.managedPlugins()).revision), 'runtime_plugin_resource_unsupported'); assert.deepEqual((await owner.managedPlugins()).plugins, []);
});
test('missing_installed_bytes_can_be_diagnosed_and_uninstalled', async t => {
  await using source = await TempDir.new(); await using managed = await TempDir.new(); const original = await package_(source.path, 'notes'), first = await catalog(null, managed.path, t), installed = await first.installManagedPlugin(original, (await first.managedPlugins()).revision);
  await rm(join(managed.path, 'packages', installed.packageKey, 'index.js')); const list = await first.managedPlugins(); assert.notEqual(list.plugins[0]?.diagnostic, null); await first.setManagedPlugin('notes', false, true, list.revision); assert.deepEqual((await first.managedPlugins()).plugins, []);
});
test('corrupt_registry_is_preserved_and_is_not_treated_as_an_empty_installation', async t => {
  await using managed = await TempDir.new(); const path = join(managed.path, 'registry.json'); await writeFile(path, ''); const first = await catalog(null, managed.path, t); await failure(first.managedPlugins(), 'plugin_registry_invalid'); assert.deepEqual(await readFile(path), Buffer.alloc(0));
});
