/** All four original structured_hbs/tests.rs preservation/source tests. */
import test from 'node:test';
import assert from 'node:assert/strict';
import {Fixture, RuntimeEvents, portrait, checkpoint, SQL, scalar, resources, hostAbsent, calls, decodeJsonValue, type JsonValue} from './service-structured-hbs-original-fixture.mts';
test('all_null_preservation_accepts_resources_without_starting_a_host_or_pure_frame', async t => {
  const fixture = await Fixture.new(t, [], false, new RuntimeEvents(() => {})), value = checkpoint(Array<JsonValue>(6).fill(null)), result = await fixture.service.structuredHbs(fixture.store, fixture.id, {kind: 'savePreservation', value: structuredClone(value)}); assert.ok(result !== null && typeof result === 'object' && 'revision' in result); assert.ok(result !== null && typeof result === 'object' && 'revision' in result); assert.equal(result.revision, 1n); await hostAbsent(fixture); assert.equal(await fixture.lifecycle(), '');
  const restored = await fixture.service.structuredHbs(fixture.store, fixture.id, {kind: 'readPreservation'}); assert.deepEqual(restored, value); await fixture.service.shutdown();
});
test('six_native_needs_replay_the_full_stable_prefix_and_preserve_the_original_checkpoint', async t => {
  const values = Array.from({length: 6}, (_, i) => portrait(i)), fixture = await Fixture.new(t, values, false, new RuntimeEvents(() => {})), value = checkpoint(values); await fixture.service.structuredHbs(fixture.store, fixture.id, {kind: 'savePreservation', value: structuredClone(value)}); assert.equal(await calls(fixture), 6);
  await fixture.read(async db => {const raw = await scalar(db, SQL['tests.rs'][0]!, [fixture.id]); assert.ok(typeof raw === 'string'); assert.deepEqual(decodeJsonValue(Buffer.from(raw)), value); assert.equal((await resources.get(db, fixture.id)).revision, 0n);}); await fixture.service.shutdown();
});
test('native_rejected_frame_keeps_the_matched_origin_and_does_not_write_a_checkpoint', async t => {
  const values = Array.from({length: 6}, (_, i) => portrait(i)), fixture = await Fixture.new(t, values.slice(0, 1), true, new RuntimeEvents(() => {})); let error;
  try {await fixture.service.structuredHbs(fixture.store, fixture.id, {kind: 'savePreservation', value: checkpoint(values)}); assert.fail('original pure rejection');} catch (cause) {error = cause as import('../../../../src/runtime-plugins/literature-hbs/failure.mts').HbsOperationError;}
  const [message, diagnostic] = error.intoWire(); assert.ok(message.startsWith('MODEL_RECOVERY_INVALID')); assert.ok(diagnostic); assert.equal(diagnostic.kind, 'pureRejected'); assert.equal(diagnostic.outcome, 'rolledBack'); assert.equal(diagnostic.packageKey, fixture.key); assert.ok(diagnostic.instanceId !== null); assert.ok(diagnostic.nativeRequestId !== null);
  await fixture.read(async db => {assert.equal(await scalar(db, SQL['tests.rs'][1]!, [fixture.id]), 0n); assert.equal(db.inTransaction, false);}); await fixture.service.shutdown();
});
test('latest_source_codec_failure_is_data_not_policy_and_does_not_initialize', async t => {
  const fixture = await Fixture.new(t, [], false, new RuntimeEvents(() => {})); await fixture.read(db => db.run(SQL['tests.rs'][2]!, ['d'.repeat(64)])); const values = Array.from({length: 6}, (_, i) => portrait(i)); let error;
  try {await fixture.service.structuredHbs(fixture.store, fixture.id, {kind: 'savePreservation', value: checkpoint(values)}); assert.fail('source codec failure');} catch (cause) {error = cause as import('../../../../src/runtime-plugins/literature-hbs/failure.mts').HbsOperationError;}
  const [, diagnostic] = error.intoWire(); assert.ok(diagnostic); assert.equal(diagnostic.kind, 'sourceData'); assert.equal(diagnostic.dataError!.resourceId, 'literature.reading-evidence.validation-latest'); assert.equal(diagnostic.nativeRequestId, null); await hostAbsent(fixture); assert.equal(await fixture.lifecycle(), ''); await fixture.service.shutdown();
});
