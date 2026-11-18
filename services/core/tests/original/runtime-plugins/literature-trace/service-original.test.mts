/** All five Unix original service/tests.rs cases. FutureDrop still requires actual decide signal wiring. */
import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs/promises';
import path from 'node:path';
import {decodeJsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import {ORIGINAL_MARK_SENT} from '@research-assistant/workbench-backend-sdk/retrieval-trace';
import {LiteratureTraceService} from '../../../../src/runtime-plugins/literature-trace/service.mts';
import {RuntimePluginCatalog} from '../../../../src/runtime-plugins/index.mts';
import {OwnedOperation} from '../../../../src/agent/cancellation/owned-operation.mts';
import {literatureFixture, fixture, failure, exists, object} from '../native/package-original-fixture.mts';
import {timeout, warm, input, inputs, waitForRequest} from './service-original-fixture.mts';
import {service_READ as READ, service_REJECT as REJECT, service_READY as READY, service_SHUTDOWN as SHUTDOWN} from './foundations-original-resources.mts';
const unix = {skip: process.platform === 'win32'};

test('explicit_accept_refreshes_a_fresh_catalog_without_spawning_or_selecting_another_key', unix, async t => {
  const {root, key} = await literatureFixture(t, Buffer.from('not an executable')), service = new LiteratureTraceService(new RuntimePluginCatalog(root.path));
  await service.accept(key); assert.equal(service.host, null);
  const error = await failure(() => service.accept('b'.repeat(64))); assert.equal(error.code, 'plugin_host_package_unavailable'); assert.equal(error.pluginId, 'literature_library'); assert.equal(error.packageKey, 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb');
  const writing = await fixture(t, Buffer.from('writing')), wrongProfile = new LiteratureTraceService(writing.catalog);
  assert.equal((await failure(() => wrongProfile.accept(writing.key))).code, 'plugin_host_profile_unsupported');
});
test('domain_rejection_and_ready_clear_inputs_and_keep_the_same_healthy_child', unix, async t => {
  const {service, key, directory, executable} = await warm(t, READ + REJECT + READ + READY + SHUTDOWN), first = await timeout(service.decide(key, input()));
  let actual = object(decodeJsonValue(await fs.readFile(path.join(directory, 'seen-identity'))));
  assert.equal(first.instanceId, actual.instanceId); assert.equal(first.requestId, actual.requestId); assert.deepEqual(first.decision, {status: 'rejected', reason: 'expired'}); assert.deepEqual(await inputs(directory), []); assert.ok(service.host); assert.equal(service.host.isFailed(), false);
  const second = await timeout(service.decide(key, input())); actual = object(decodeJsonValue(await fs.readFile(path.join(directory, 'seen-identity'))));
  assert.equal(second.instanceId, actual.instanceId); assert.equal(second.requestId, actual.requestId); assert.equal(first.instanceId, second.instanceId); assert.notEqual(first.requestId, second.requestId); assert.deepEqual(second.decision, {status: 'ready', markSent: ORIGINAL_MARK_SENT}); assert.deepEqual(await inputs(directory), []);
  await timeout(service.shutdown()); assert.equal(await exists(directory), false); assert.equal(await exists(executable), false);
});
test('dropping_pending_request_removes_input_poisons_host_and_rejects_parallel_work', unix, async t => {
  const {service, key, directory, executable} = await warm(t, READ + ': > seen-request\nIFS= read -r another\nexit 0'), operation = new OwnedOperation(signal => service.decide(key, input(), signal)), pending = operation.run(new AbortController().signal); pending.catch(() => undefined);
  await waitForRequest(pending, directory); assert.equal((await inputs(directory)).length, 1);
  const busy = await failure(() => service.decide(key, input())); assert.equal(busy.code, 'plugin_host_busy'); assert.equal(busy.pluginId, 'literature_library');
  await operation[Symbol.asyncDispose](); assert.deepEqual(await inputs(directory), []); assert.ok(service.host); assert.equal(service.host.isFailed(), true);
  await timeout(service.shutdown()); assert.equal(await exists(directory), false); assert.equal(await exists(executable), false);
});
test('shutdown_cancels_pending_request_and_reaps_without_a_lost_notification', unix, async t => {
  const {service, key, directory, executable} = await warm(t, READ + ': > seen-request\nIFS= read -r another\nexit 0'), pending = service.decide(key, input());
  await waitForRequest(pending, directory);
  const [result] = await timeout(Promise.all([pending.then(value => ({ok: true, value}) as const, (error: unknown) => ({ok: false, error}) as const), service.shutdown()]));
  assert.equal(result.ok, false); if (result.ok) assert.fail('pending request unexpectedly completed');
  const error = await failure(async () => {throw result.error;}); assert.equal(error.code, 'plugin_host_stopping');
  assert.equal(await exists(directory), false); assert.equal(await exists(executable), false);
});
test('valid_ready_with_failed_input_unlink_is_an_error_and_blocks_continuation', unix, async t => {
  const {service, key, directory} = await warm(t, READ + '/bin/chmod 500 .\n' + READY + 'IFS= read -r another\nexit 0'), error = await failure(() => timeout(service.decide(key, input())));
  if (await exists(directory)) {await fs.chmod(directory, 0o700); await fs.rm(directory, {recursive: true});}
  assert.equal(error.code, 'plugin_host_input_cleanup_failed'); assert.equal(error.pluginId, 'literature_library'); assert.ok(error.instanceId !== null && error.requestId !== null); assert.ok(error.cleanupError); assert.equal(error.cleanupError.includes('PermissionDenied'), true);
  assert.equal((await failure(() => service.decide(key, input()))).code, 'plugin_host_cleanup_blocked'); assert.equal((await failure(() => service.shutdown())).code, 'plugin_host_cleanup_blocked');
});
