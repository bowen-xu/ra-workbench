import {requiredValue as requireFixtureValue} from "../../serde-value.mts";
/** Four original location_tests.rs clone/root/rediscovery cases. */
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {writeFile, rm, rename} from 'node:fs/promises';
import {join} from 'node:path';
import {RuntimePluginListingSerde} from '../../../../src/runtime-plugins/index.mts';
import {TempDir, package_, manifest, fixture, RuntimePluginCatalog, failure} from './fixture.mts';
const encode = (value: Parameters<typeof RuntimePluginListingSerde.encode>[0]) => RuntimePluginListingSerde.encode(value);
test('bundled_root_is_shared_by_catalog_clones_and_keeps_the_first_resource_location', async () => {
  await using root = await TempDir.new(); await package_(root.path, 'bundled'); await using other = await TempDir.new(); const catalog = new RuntimePluginCatalog(null), clone = catalog.clone();
  assert.deepEqual((await catalog.discover()).packages, []); catalog.attachBundledRoot(root.path); const listing = await clone.discover(); assert.equal(listing.packages.length, 1);
  clone.attachBundledRoot(other.path); assert.deepEqual(encode(await catalog.discover()), encode(listing)); assert.deepEqual(Buffer.from((await clone.resource(requireFixtureValue(listing.packages[0]).packageKey, 'index.js')).bytes), Buffer.from("import './assets/chunk.js';"));
});
test('explicit_directory_keeps_precedence_over_bundled_resources_even_when_unavailable', async () => {
  await using bundled = await TempDir.new(); await package_(bundled.path, 'bundled'); await using explicit = await TempDir.new(); await package_(explicit.path, 'explicit'); await writeFile(join(explicit.path, 'explicit/index.js'), 'export const explicit = true;');
  const catalog = new RuntimePluginCatalog(explicit.path); catalog.attachBundledRoot(bundled.path); const expected = await new RuntimePluginCatalog(explicit.path).discover(); assert.deepEqual(encode(await catalog.discover()), encode(expected));
  await rm(explicit.path, {recursive: true}); await failure(catalog.discover(), 'runtime_plugin_resource_missing'); await assert.rejects(catalog.resource(requireFixtureValue(expected.packages[0]).packageKey, 'index.js'));
});
test('rescanning_after_a_directory_rename_refreshes_the_same_content_url', async () => {
  await using f = await fixture(); await rename(f.directory, join(f.root.path, 'renamed')); const listing = await f.catalog.discover(); assert.equal(listing.packages.length, 1); assert.equal(listing.packages[0]?.packageKey, f.key);
  const guard = await f.catalog.shared.snapshots.acquire(); assert.equal(guard.value.size, 1); guard.release(); assert.deepEqual(Buffer.from((await f.catalog.resource(f.key, 'index.js')).bytes), Buffer.from("import './assets/chunk.js';")); await f.catalog.resource(f.key, 'assets/style.css');
});
test('rescanning_after_removing_an_identical_duplicate_keeps_the_content_url_usable', async () => {
  await using root = await TempDir.new(); const first = await package_(root.path, 'a'), second = await package_(root.path, 'b'), raw = {id: 'notes_fixture', entry: 'index.js', styles: ['assets/style.css']};
  await manifest(first, structuredClone(raw)); await manifest(second, raw); const catalog = new RuntimePluginCatalog(root.path), duplicate = await catalog.discover(); assert.equal(duplicate.packages.length, 2);
  const key = requireFixtureValue(duplicate.packages[0]).packageKey; assert.equal(duplicate.packages[1]?.packageKey, key); await rm(first, {recursive: true}); const repaired = await catalog.discover(); assert.equal(repaired.packages.length, 1); assert.equal(repaired.packages[0]?.packageKey, key);
  const guard = await catalog.shared.snapshots.acquire(); assert.equal(guard.value.size, 1); guard.release(); assert.deepEqual(Buffer.from((await catalog.resource(key, 'index.js')).bytes), Buffer.from("import './assets/chunk.js';")); await catalog.resource(key, 'assets/style.css');
});
