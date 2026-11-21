/** All18 original runtime_plugins/tests.rs cases with complete path/race inputs. */
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdir, writeFile, rm, symlink} from 'node:fs/promises';
import {join} from 'node:path';
import {RuntimePluginListingSerde, MAX_CATALOG_SNAPSHOTS} from '../../../../src/runtime-plugins/index.mts';
import {decodeJsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import {object, json} from '../../ai/provider-original/fixture.mts';
import {TempDir, package_, manifest, fixture, RuntimePluginCatalog, RuntimePluginError, failure} from './fixture.mts';
test('no_configuration_is_empty_without_a_default_directory', async () => {
  const catalog = new RuntimePluginCatalog(null); assert.deepEqual((await catalog.discover()).packages, []); await failure(catalog.resource('0'.repeat(64), 'index.js'), 'runtime_plugin_package_unknown');
});
test('errors_preserve_stable_codes_and_resource_http_statuses', () => {
  for (const [code, status] of [['runtime_plugin_package_unknown',404],['runtime_plugin_resource_missing',404],['runtime_plugin_resource_changed',409],['runtime_plugin_path_invalid',400],['runtime_plugin_resource_unsupported',400],['runtime_plugin_resource_forbidden',403],['runtime_plugin_filesystem_unavailable',500]] as const) {
    const error = RuntimePluginError.new(code, '安全原始原因').package('a'.repeat(64)).resource('assets/chunk.js'); assert.equal(error.httpStatus(), status);
    const wire = object(error.toJSON()); assert.equal(wire.code, code); assert.equal(wire.message, '安全原始原因'); assert.equal(wire.resource, 'assets/chunk.js'); assert.equal(typeof wire.packageKey, 'string');
  }
});
test('configuration_requires_an_existing_absolute_directory_but_new_is_pure', async () => {
  await failure(new RuntimePluginCatalog('plugins').discover(), 'runtime_plugin_root_invalid'); await using root = await TempDir.new();
  await failure(new RuntimePluginCatalog(join(root.path, 'missing')).discover(), 'runtime_plugin_resource_missing'); await writeFile(join(root.path, 'file'), 'content');
  await failure(new RuntimePluginCatalog(join(root.path, 'file')).discover(), 'runtime_plugin_root_invalid');
});
test('ipc_shape_retains_raw_manifest_and_content_identity_without_absolute_paths', async () => {
  await using root = await TempDir.new(); const directory = await package_(root.path, 'notes'), raw = {formatVersion: 999n, id: 'notes', entry: 'index.js', styles: [], unknown: {keep: true}}; await manifest(directory, structuredClone(raw));
  const listing = await new RuntimePluginCatalog(root.path).discover(), first = listing.packages[0]; assert.ok(first); assert.deepEqual(first.manifest, raw); const key = first.packageKey;
  assert.equal(key.length, 64); assert.match(key, /^[0-9a-f]+$/u); const bytes = RuntimePluginListingSerde.encode(listing), serialized = new TextDecoder().decode(bytes); assert.ok(!serialized.includes(root.path));
  const value = object(decodeJsonValue(bytes)), packages = value.packages; assert.ok(Array.isArray(packages)); const item = object(packages[0]); assert.equal(item.packageKey, key); assert.equal(Object.hasOwn(item, 'package_key'), false);
});
test('built_javascript_css_chunks_and_assets_are_read_from_the_snapshot', async () => {
  await using f = await fixture(); const script = await f.catalog.resource(f.key, 'index.js'); assert.deepEqual(Buffer.from(script.bytes), Buffer.from("import './assets/chunk.js';")); assert.equal(script.mimeType, 'text/javascript; charset=utf-8');
  assert.deepEqual(Buffer.from((await f.catalog.resource(f.key, 'assets/chunk.js')).bytes), Buffer.from('export const ready = true;')); assert.equal((await f.catalog.resource(f.key, 'assets/style.css')).mimeType, 'text/css; charset=utf-8');
  await failure(f.catalog.resource(f.key, 'not-found.js'), 'runtime_plugin_resource_unknown');
});
test('key_is_independent_of_absolute_root_and_package_directory_name', async () => {
  await using left = await TempDir.new(); await using right = await TempDir.new(); await package_(left.path, 'a'); const directory = await package_(right.path, 'different');
  const first = await new RuntimePluginCatalog(left.path).discover(), catalog = new RuntimePluginCatalog(right.path), second = await catalog.discover(); assert.equal(first.packages[0]?.packageKey, second.packages[0]?.packageKey);
  await writeFile(join(directory, 'assets/chunk.js'), 'export const ready = false;'); assert.notEqual(first.packages[0]?.packageKey, (await catalog.discover()).packages[0]?.packageKey);
});
test('discovery_does_not_hide_duplicate_manifest_identities_from_the_sdk_resolver', async () => {
  await using root = await TempDir.new(); await package_(root.path, 'a'); await package_(root.path, 'b'); const listing = await new RuntimePluginCatalog(root.path).discover(); assert.equal(listing.packages.length, 2); assert.equal(listing.packages[0]?.packageKey, listing.packages[1]?.packageKey);
});
test('manifest_must_be_json_and_have_a_constructed_entry', async () => {
  await using root = await TempDir.new(); const directory = await package_(root.path, 'notes'), catalog = new RuntimePluginCatalog(root.path); await writeFile(join(directory, 'manifest.json'), '{ broken');
  const error = await failure(catalog.discover(), 'runtime_plugin_manifest_invalid'); assert.ok(error.message.includes('notes'));
  for (const value of [{styles: []}, {entry: null}, {entry: 4n}]) {await manifest(directory, value); await failure(catalog.discover(), 'runtime_plugin_entry_missing');}
});
test('declared_entry_and_styles_must_exist_as_regular_files', async () => {
  await using root = await TempDir.new(); const directory = await package_(root.path, 'notes'), catalog = new RuntimePluginCatalog(root.path);
  for (const value of [{entry: 'missing.js', styles: []}, {entry: 'assets', styles: []}, {entry: 'index.js', styles: ['missing.css']}]) {await manifest(directory, value); await failure(catalog.discover(), 'runtime_plugin_resource_missing');}
});
test('manifest_resource_paths_reject_urls_encodings_and_noncanonical_segments', async () => {
  await using root = await TempDir.new(); const directory = await package_(root.path, 'notes'), catalog = new RuntimePluginCatalog(root.path);
  for (const path of ['/index.js','../index.js','a/../index.js','a//index.js','./index.js','a\\index.js','a%2Findex.js','a%252findex.js','index.js?x','index.js#x','https://example.com/index.js','C:/index.js','index.js/','\x7f']) {
    await manifest(directory, {entry: path, styles: []}); await failure(catalog.discover(), 'runtime_plugin_path_invalid'); await manifest(directory, {entry: 'index.js', styles: [path]}); await failure(catalog.discover(), 'runtime_plugin_path_invalid');
  }
});
test('request_paths_cannot_escape_or_decode_into_the_filesystem', async () => {
  await using f = await fixture(); for (const path of ['../manifest.json','/manifest.json','assets//chunk.js','assets/../index.js','assets%2Fchunk.js','index.js?raw','index.js#fragment','assets\\chunk.js']) await failure(f.catalog.resource(f.key, path), 'runtime_plugin_path_invalid');
  for (const invalid of ['notes','../notes','A'.repeat(64),'0'.repeat(63)]) await failure(f.catalog.resource(invalid, 'index.js'), 'runtime_plugin_package_key_invalid');
});
test('unknown_added_deleted_and_changed_resources_never_fall_back_to_html', async () => {
  await using f = await fixture(); await writeFile(join(f.directory, 'added.js'), "export default 'new';"); await failure(f.catalog.resource(f.key, 'added.js'), 'runtime_plugin_resource_unknown');
  await writeFile(join(f.directory, 'index.js'), "export default 'changed';"); const changed = await failure(f.catalog.resource(f.key, 'index.js'), 'runtime_plugin_resource_changed'); assert.equal(changed.packageKey, f.key); assert.equal(changed.resourcePath, 'index.js');
  await rm(join(f.directory, 'assets/chunk.js')); const missing = await failure(f.catalog.resource(f.key, 'assets/chunk.js'), 'runtime_plugin_resource_missing'); assert.equal(missing.resourcePath, 'assets/chunk.js');
});
test('rescanning_keeps_old_live_package_urls_and_does_not_publish_partial_failure', async () => {
  await using f = await fixture(); const other = await package_(f.root.path, 'other'); assert.equal((await f.catalog.discover()).packages.length, 2); await f.catalog.resource(f.key, 'index.js');
  await writeFile(join(other, 'manifest.json'), '{ broken'); await assert.rejects(f.catalog.discover()); await f.catalog.resource(f.key, 'assets/style.css');
});
test('too_many_package_directories_reject_the_scan_and_retain_existing_snapshots', async () => {
  await using f = await fixture(); for (let i = 0; i < 64; i++) await mkdir(join(f.root.path, `extra-${i}`)); const error = await failure(f.catalog.discover(), 'runtime_plugin_catalog_limit'); assert.equal(error.httpStatus(), 413);
  const held = await f.catalog.shared.snapshots.acquire(); try {assert.equal(held.value.size, 1);} finally {held.release();} await f.catalog.resource(f.key, 'assets/style.css');
});
test('snapshot_limit_rejects_the_whole_new_scan_without_evicting_existing_urls', async () => {
  await using f = await fixture(); for (let version = 1; version < 127; version++) {await writeFile(join(f.directory, 'index.js'), `export const version = ${version};`); await f.catalog.discover();}
  const snapshot = await f.catalog.shared.snapshots.acquire(); assert.equal(snapshot.value.size, 127); snapshot.release();
  const first = await package_(f.root.path, 'extra-a'); await manifest(first, {entry: 'index.js', styles: [], id: 'extra_a'}); const second = await package_(f.root.path, 'extra-b'); await manifest(second, {entry: 'index.js', styles: [], id: 'extra_b'});
  const candidate = await new RuntimePluginCatalog(f.root.path).discover(), guard = await f.catalog.shared.snapshots.acquire(); const newKeys = candidate.packages.filter(item => !guard.value.has(item.packageKey)).map(item => item.packageKey); guard.release(); assert.equal(newKeys.length, 2);
  const error = await failure(f.catalog.discover(), 'runtime_plugin_catalog_limit'); assert.equal(error.httpStatus(), 413); const held = await f.catalog.shared.snapshots.acquire(); assert.equal(held.value.size, 127); held.release();
  for (const key of newKeys) await failure(f.catalog.resource(key, 'index.js'), 'runtime_plugin_package_unknown'); await f.catalog.resource(f.key, 'assets/style.css'); await rm(second, {recursive: true}); await f.catalog.discover();
  const final = await f.catalog.shared.snapshots.acquire(); assert.equal(final.value.size, MAX_CATALOG_SNAPSHOTS); final.release();
});
test('discovery_rejects_package_directory_and_resource_symlinks', {skip: process.platform === 'win32'}, async () => {
  await using outside = await TempDir.new(); const external = await package_(outside.path, 'external'); await using root = await TempDir.new(); await symlink(external, join(root.path, 'linked-package')); const catalog = new RuntimePluginCatalog(root.path);
  await failure(catalog.discover(), 'runtime_plugin_resource_unsupported'); await rm(join(root.path, 'linked-package')); const directory = await package_(root.path, 'notes');
  for (const [target, link] of [[join(external, 'index.js'),join(directory,'external.js')],[join(external,'assets'),join(directory,'external-dir')],[join(directory,'index.js'),join(directory,'internal.js')]] as const) {await symlink(target, link); await failure(catalog.discover(), 'runtime_plugin_resource_unsupported'); await rm(link);}
});
test('requests_reject_file_or_directory_replaced_with_an_external_symlink', {skip: process.platform === 'win32'}, async () => {
  await using f = await fixture(); await using outside = await TempDir.new(); await writeFile(join(outside.path, 'other.js'), 'do not return'); await rm(join(f.directory, 'index.js')); await symlink(join(outside.path, 'other.js'), join(f.directory, 'index.js'));
  await failure(f.catalog.resource(f.key, 'index.js'), 'runtime_plugin_resource_unsupported'); await rm(join(f.directory, 'assets'), {recursive: true}); await symlink(outside.path, join(f.directory, 'assets')); await failure(f.catalog.resource(f.key, 'assets/chunk.js'), 'runtime_plugin_resource_unsupported');
});
test('a_changed_configured_root_cannot_retarget_an_existing_snapshot', {skip: process.platform === 'win32'}, async () => {
  await using first = await TempDir.new(); await using second = await TempDir.new(); await using configuration = await TempDir.new(); await package_(first.path, 'notes'); await package_(second.path, 'notes');
  const root = join(configuration.path, 'controlled'); await symlink(first.path, root); const catalog = new RuntimePluginCatalog(root), key = (await catalog.discover()).packages[0]?.packageKey; assert.ok(key); await rm(root); await symlink(second.path, root); await failure(catalog.resource(key, 'index.js'), 'runtime_plugin_resource_changed');
});
