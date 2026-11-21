import {record} from '../../serde-value.mts';
/** Original structured_hbs/tests/reentry.rs two complete tests. */
import test from 'node:test';
import assert from 'node:assert/strict';
import {HbsOperationError} from '../../../../src/runtime-plugins/literature-hbs/failure.mts';
import {RuntimeHbsSources} from '../../../../src/runtime-plugins/literature-hbs/policy.mts';
import {Fixture, RuntimeEvents, portrait, input, selection, hostAbsent, calls, SQL} from './service-structured-hbs-original-fixture.mts';
import {attempt} from './service-structured-hbs-attempt-original.mts';
test('unsettled_transaction_upgrades_existing_read_failure_to_unknown_and_fences_owner', async t => {
  const fixture = await Fixture.new(t, [], false, new RuntimeEvents(() => {})); await fixture.read(async db => {await db.exec(SQL['tests/reentry.rs'][0]!); assert.equal(db.inTransaction, true);}); let error;
  try {await fixture.service.structuredHbs(fixture.store, '00000000-0000-4000-8000-000000000712', {kind: 'readPreservation'}); assert.fail('missing resource with an unsettled transaction');} catch (cause) {error = cause as HbsOperationError;}
  assert.equal(error.value.kind, 'boundary', 'original read failure must be retained'); if (error.value.kind !== 'boundary') assert.fail('original read failure must be retained'); const boundary = error.value.boundary; assert.ok(boundary.failure.error.startsWith('MODEL_NOT_FOUND')); assert.equal(boundary.failure.cause.kind, 'original'); assert.equal(boundary.phase, 'read'); assert.equal(boundary.rollbackError, null); assert.equal(boundary.outcome, 'unknown'); assert.equal(boundary.needsRecovery(), true); const [, diagnostic] = error.intoWire(); assert.ok(diagnostic, 'unknown settlement keeps its technical marker'); assert.equal(diagnostic.kind, 'technical'); assert.equal(diagnostic.outcome, 'unknown'); assert.equal(diagnostic.nativeRequestId, null); await assert.rejects(fixture.store.connection()); await hostAbsent(fixture); assert.equal(await fixture.lifecycle(), ''); await fixture.service.shutdown();
});
test('durable_receipt_and_cas_take_priority_over_a_pending_cached_rejection', async t => {
  const values = [portrait(0), portrait(1)], fixture = await Fixture.new(t, values, false, new RuntimeEvents(() => {})), request = () => ({id: 'core-reentry:1', expectedVersion: 0n, saved: structuredClone(values[0]!), baseline: structuredClone(values[1]!)}), receipt = await fixture.service.structuredHbs(fixture.store, fixture.id, {kind: 'commit', value: request()});
  const sources = async () => {const value = new RuntimeHbsSources(); value.reading = await selection.select(fixture.service.catalog, fixture.key); assert.equal(value.policy.store(0n, input(values[0]!), {Err: {kind: 'invalidInput', detail: 'cached rejection must remain unused'}}, {packageKey: fixture.key, instanceId: 'synthetic-unused-origin', nativeRequestId: 'synthetic-unused-native:1'}), true); return value;};
  const [, replay] = await attempt(fixture.store, fixture.id, {kind: 'commit', value: request()}, await sources()); assert.equal(replay.ok, true); assert.deepEqual(replay.value, receipt);
  const stale = {...request(), id: 'core-reentry:2'}, [, conflict] = await attempt(fixture.store, fixture.id, {kind: 'commit', value: stale}, await sources()); assert.equal(conflict.ok, true); assert.equal(record(conflict.value).type, 'conflict');
  const reused = {...request(), saved: portrait(99)}, [, refused] = await attempt(fixture.store, fixture.id, {kind: 'commit', value: reused}, await sources()); assert.ok(!refused.ok && refused.error.kind === 'failure', 'request fingerprint refusal before cached policy'); assert.ok(refused.error.failure.failure.error.startsWith('MODEL_REQUEST_ID_REUSED')); assert.equal(await calls(fixture), 2); await fixture.service.shutdown();
});
