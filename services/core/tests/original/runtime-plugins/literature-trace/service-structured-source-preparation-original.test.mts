import {record as requireFixtureRecord} from "../../serde-value.mts";
import {originalSql} from "../../sqlite-hooks.mts";
/** All five paper_preparation.rs tests, original precise SQL authorization failures and real Native waits. */
import test from 'node:test';
import assert from 'node:assert/strict';
import {decodePayload} from '@research-assistant/workbench-backend-sdk/paper-context-wire';
import {Fixture, context, SQL, scalar, tasks, timed, awaitOwner, errorOf} from './service-structured-source-original-fixture.mts';
import {preparationOutputs as outputs, spawnPreparation as spawn, preparation} from './service-structured-source-paper-original-fixture.mts';
interface AuthContext {readonly action: {readonly kind: string; readonly tableName?: string; readonly columnName?: string};}
test('snapshot_preparation_keeps_owner_and_database_available_after_waiter_cancels', async t => {
  const f = await Fixture.new(t), expected = await outputs(f); assert.equal(expected[2]!.kind, 'paperContext', 'projected output'); const decision = expected[2]!.outcome.decision; assert.equal(decision.status, 'projected', 'projection'); const projection = decodePayload(decision.projectionCborBase64, context.SnapshotProjectionV1Serde); await f.configure(expected, 0, false); const caller = spawn(f); assert.equal(await f.entered(0), true); caller.abort(); assert.equal(tasks.isCancelled(await errorOf(caller.promise)), true);
  await f.db(async db => {assert.equal(db.inTransaction, false); await db.run(SQL['tests/paper_preparation.rs'][0]!);}); await f.release(); await awaitOwner(f); assert.deepEqual(await f.counts(), [1n, 0n]); assert.equal(await f.db(db => scalar(db, SQL['tests/paper_preparation.rs'][1]!)), projection.snapshotId); await f.service.shutdown();
});
test('raw_parse_changes_before_native_build_returns_reject_before_image_or_snapshot_work', async t => {
  const f = await Fixture.new(t), expected = await outputs(f); await f.configure(expected, 0, false); const caller = spawn(f); assert.equal(await f.entered(0), true); await f.db(db => db.run(SQL['tests/paper_preparation.rs'][2]!)); await f.release(); const error = await errorOf(timed(caller.promise)); assert.equal(requireFixtureRecord(error).code, 'conflict', String(error)); assert.deepEqual(await f.counts(), [0n, 0n]); assert.equal((await f.lifecycle()).includes('call 1'), false); await f.service.shutdown();
});
test('primary_model_failure_precedes_legacy_session_reads_and_keeps_sql_diagnostics', async t => {
  const f = await Fixture.new(t), expected = await outputs(f); await f.configure(expected.slice(0, 1), null, false); const reads = new BigUint64Array(new SharedArrayBuffer(8)); await f.db(async db => {originalSql(db).authorizer((context: AuthContext) => {const action = context.action; if (action.kind === "Read" && action.tableName === 'llm_model_routes') return 'deny'; if (action.kind === "Read" && action.tableName === 'paper_ai_reading_sessions') Atomics.add(reads, 0, 1n); return 'allow';});});
  const error = await errorOf(preparation.prepareReadingContext(f.store, 'paper', ['selected'])); assert.equal(requireFixtureRecord(error).code, 'storage_error', String(error)); assert.equal(requireFixtureRecord(requireFixtureRecord(requireFixtureRecord(error).nativeFailure).databaseError).sqliteExtendedCode, 23); assert.equal(Atomics.load(reads, 0), 0n); assert.deepEqual(await f.counts(), [0n, 0n]); await f.service.shutdown();
});
test('fallback_model_failure_stays_ignored_in_native_reading_preparation', async t => {
  const f = await Fixture.new(t), expected = await outputs(f); await f.configure(expected.slice(0, 1), null, false); await f.db(db => db.run(SQL['tests/paper_preparation.rs'][3]!)); const reads = new BigUint64Array(new SharedArrayBuffer(8)); await f.db(async db => {originalSql(db).authorizer((context: AuthContext) => {const action = context.action; return action.kind === "Read" && action.tableName === 'llm_model_routes' && action.columnName === 'route_kind' && Atomics.add(reads, 0, 1n) === 1n ? 'deny' : 'allow';});});
  const prepared = await preparation.prepareReadingContext(f.store, 'paper', ['selected']); assert.equal(prepared.model, null); assert.equal(Atomics.load(reads, 0), 2n); assert.deepEqual(await f.counts(), [0n, 0n]); await f.service.shutdown();
});
test('legacy_session_sql_failure_keeps_original_storage_code_and_resource_diagnostics', async t => {
  const f = await Fixture.new(t), expected = await outputs(f); await f.configure(expected.slice(0, 1), null, false); await f.db(async db => {originalSql(db).authorizer((context: AuthContext) => context.action.kind === "Read" && context.action.tableName === 'paper_ai_reading_sessions' ? 'deny' : 'allow');}); const error = await errorOf(preparation.prepareReadingContext(f.store, 'paper', ['selected'])); assert.equal(requireFixtureRecord(error).code, 'storage_error', String(error)); assert.equal(requireFixtureRecord(requireFixtureRecord(requireFixtureRecord(error).nativeFailure).dataError).resourceId, 'literature.paper-context.session-latest'); assert.equal(requireFixtureRecord(requireFixtureRecord(requireFixtureRecord(error).nativeFailure).dataError).sqliteExtendedCode, 23); assert.deepEqual(await f.counts(), [0n, 0n]); assert.equal((await f.lifecycle()).includes('call 1'), false); await f.service.shutdown();
});
