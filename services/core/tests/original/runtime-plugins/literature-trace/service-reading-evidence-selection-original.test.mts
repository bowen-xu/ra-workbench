import {requiredValue as requireFixtureValue} from "../../serde-value.mts";
/** Original reading_evidence/tests/selection.rs all three exact-provider/identity tests. */
import test from 'node:test';
import assert from 'node:assert/strict';
import {select} from '../../../../src/runtime-plugins/literature-trace/service/reading-evidence.mts';
import {failure} from '../native/package-original-fixture.mts';
import {Fixture, package_, fs, path, TempDir, RuntimePluginCatalog, LiteratureTraceService, timeout} from './service-reading-evidence-original-fixture.mts';
import {WRONG_INITIALIZE} from './service-reading-evidence-original-resources.mts';
const unix = {skip: process.platform === 'win32'};
test('lazy_selection_observes_later_packages_and_refuses_explicit_missing_or_ambiguous', unix, async t => {
  const root = await TempDir.create(t), catalog = new RuntimePluginCatalog(root.path).withNativeWritingPreview(true); assert.equal(await select(catalog, null), null); const {root: source} = await package_(t);
  const copy = async (name: string) => {const target = path.join(root.path, name); await fs.mkdir(path.join(target, 'data'), {recursive: true}); for (const file of ['host', 'manifest.json']) await fs.copyFile(path.join(source.path, 'writing', file), path.join(target, file)); for (const file of await fs.readdir(path.join(source.path, 'writing/data'))) await fs.copyFile(path.join(source.path, 'writing/data', file), path.join(target, 'data', file));};
  await copy('one'); const accepted = await select(catalog, null); assert.ok(accepted); const key = accepted.packageKey(); assert.equal((await select(catalog, key))!.packageKey(), key);
  for (const explicit of ['', 'missing-key']) await assert.rejects(select(catalog, explicit), undefined, 'explicit selection cannot fall back'); await copy('two'); await fs.writeFile(path.join(root.path, 'two/host'), '#!/bin/sh\n# distinct provider\nexit 0\n');
  assert.equal((await failure(() => select(catalog, null))).code, 'plugin_host_package_ambiguous'); assert.equal((await select(catalog, key))!.packageKey(), key); await fs.rm(path.join(root.path, 'one'), {recursive: true}); await assert.rejects(select(catalog, key), undefined, 'removed exact provider cannot bind the surviving provider'); assert.notEqual((await select(catalog, null))!.packageKey(), key);
});
test('another_selected_snapshot_never_replaces_live_instance', unix, async t => {
  const fixture = await Fixture.create(t, true); await fs.writeFile(path.join(fixture.package_.path, 'writing/host'), '#!/bin/sh\n# replacement cannot reuse live identity\nexit 0\n'); const key = requireFixtureValue((await fixture.service.catalog.discover()).packages[0]).packageKey; assert.notEqual(key, fixture.key);
  const error = await failure(() => fixture.service.structuredLegacy(fixture.db, key, Fixture.legacy())); assert.equal(error.code, 'plugin_host_restart_required'); assert.equal(error.packageKey, key); assert.equal(await fixture.imported(), 0n); await fixture.assertNoCatalogRpc(); await fixture.service.shutdown(); await fixture.assertClosed(); assert.deepEqual(await fixture.coldReopen(), [0n, '']);
});
test('actual_initialize_failure_keeps_its_real_request_identity', unix, async t => {
  const data = await Fixture.create(t, false), {root, catalog} = await package_(t); await fs.writeFile(path.join(root.path, 'writing/host'), WRONG_INITIALIZE); const key = requireFixtureValue((await catalog.discover()).packages[0]).packageKey, service = new LiteratureTraceService(catalog), error = await failure(() => timeout(service.structuredSources(data.db, key, 'missing')));
  assert.equal(error.packageKey, key); assert.ok(error.instanceId !== null && error.requestId !== null, 'the failed initialize really sent a request'); assert.notEqual(error.code, 'not_found', 'Core SQL must not run after failed handshake'); await service.shutdown(); const slot = await service.hostMutex.acquire(); try {assert.equal(service.host, null);} finally {slot.release();} assert.equal(service.cleanupFailed.value, false); await data.service.shutdown(); await data.assertClosed(); assert.deepEqual(await data.coldReopen(), [0n, '']);
});
