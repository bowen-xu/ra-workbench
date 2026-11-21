import {requiredValue as requireFixtureValue} from "../../serde-value.mts";
/** All five original selection_tests.rs bodies, including original ignored timing. */
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {performance} from 'node:perf_hooks';
import {mkdir, readFile, writeFile, rm} from 'node:fs/promises';
import {join} from 'node:path';
import {fixture, RuntimePluginCatalog, failure} from './fixture.mts';
class Barrier {
  private count = 0; private readonly ready = Promise.withResolvers<void>();
  constructor(readonly parties: number) {}
  wait(): Promise<void> {if (++this.count === this.parties) this.ready.resolve(); return this.ready.promise;}
}
test('selected_package_reuses_discovery_and_keeps_resource_hash_checks', async () => {
  await using f = await fixture(); await mkdir(join(f.root.path, 'unrelated')); for (let i = 0; i < 20; i++) {assert.equal((await f.catalog.package(f.key)).packageKey, f.key); await f.catalog.resource(f.key, 'index.js');}
  assert.equal(f.catalog.discoveryCount, 1n); const path = join(f.directory, 'index.js'), original = await readFile(path); await writeFile(path, Buffer.alloc(original.length, 'x'));
  await failure(f.catalog.resource(f.key, 'index.js'), 'runtime_plugin_resource_changed'); await assert.rejects(f.catalog.discover());
});
test('concurrent_first_acceptance_discovers_once_across_catalog_clones', async () => {
  await using f = await fixture(); const catalog = new RuntimePluginCatalog(f.root.path), barrier = new Barrier(8);
  const callers = Array.from({length: 8}, () => {const clone = catalog.clone(), key = f.key; return (async () => {await barrier.wait(); return (await clone.package(key)).packageKey;})();});
  for (const observed of await Promise.all(callers)) assert.equal(observed, f.key); assert.equal(catalog.discoveryCount, 1n);
});
test('changed_manifest_is_rejected_and_explicit_discovery_creates_a_new_identity', async () => {
  await using f = await fixture(); const path = join(f.directory, 'manifest.json'), bytes = await readFile(path); await writeFile(path, Buffer.concat([bytes, Buffer.from(' ')])); const error = await failure(f.catalog.package(f.key), 'runtime_plugin_resource_changed');
  assert.equal(error.packageKey, f.key); assert.equal(f.catalog.discoveryCount, 1n); const replacement = (await f.catalog.discover()).packages[0]; assert.ok(replacement); assert.notEqual(replacement.packageKey, f.key);
  await f.catalog.package(replacement.packageKey); await failure(f.catalog.package(f.key), 'runtime_plugin_resource_changed');
});
test('selected_package_keeps_snapshot_bound_and_unknown_resources_closed', async () => {
  await using f = await fixture(); await writeFile(join(f.directory, 'added.js'), 'export {};'); await f.catalog.package(f.key); await failure(f.catalog.resource(f.key, 'added.js'), 'runtime_plugin_resource_unknown');
  await rm(join(f.directory, 'manifest.json')); await failure(f.catalog.package(f.key), 'runtime_plugin_resource_missing');
});
test('repeated_package_acceptance_timing', {skip: 'synthetic filesystem timing comparison; run explicitly with --nocapture'}, async () => {
  await using f = await fixture(); for (let i = 0; i < 1024; i++) await writeFile(join(f.directory, `assets/${i}.js`), Buffer.alloc(1024, ' ')); await writeFile(join(f.directory, 'assets/large.bin'), Buffer.alloc(8 * 1024 * 1024));
  const catalog = new RuntimePluginCatalog(f.root.path), key = requireFixtureValue((await catalog.discover()).packages[0]).packageKey, CALLS = 20; let before = performance.now();
  for (let i = 0; i < CALLS; i++) assert.equal((await catalog.discover()).packages[0]?.packageKey, key); const rescanning = performance.now() - before; before = performance.now();
  for (let i = 0; i < CALLS; i++) {assert.equal((await catalog.package(key)).packageKey, key); await catalog.resource(key, 'index.js');} const selected = performance.now() - before;
  assert.equal(catalog.discoveryCount, BigInt(CALLS + 1)); console.error(`synthetic package, 1029 files / about 9 MiB, ${CALLS} calls: full discovery ${rescanning}ms, selected manifest + resource ${selected}ms`);
});
