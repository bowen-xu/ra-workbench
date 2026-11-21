import {record as requireFixtureRecord} from "../../serde-value.mts";
import {originalSql} from "../../sqlite-hooks.mts";
/** All four paper_preview.rs tests and exact rollback/identity semantics. */
import test from 'node:test';
import assert from 'node:assert/strict';
import {Fixture, SQL, tasks, timed, awaitOwner, errorOf} from './service-structured-source-original-fixture.mts';
import {preparePreview as prepare, spawnPreview as spawn, previews} from './service-structured-source-paper-original-fixture.mts';
test('changed_prefix_after_native_wait_rejects_without_later_queries_or_writes', async t => {
  const f = await Fixture.new(t), [request, outputs] = await prepare(f); await f.configure(outputs, 0, false); const caller = spawn(f, request); assert.equal(await f.entered(0), true); await f.db(async db => {assert.equal(db.inTransaction, false); await db.run(SQL['tests/paper_preview.rs'][0]!);}); await f.release(); const error = await errorOf(timed(caller.promise)); assert.equal(error, 'conflict'); assert.deepEqual(await f.counts(), [1n, 0n]); assert.equal((await f.lifecycle()).includes('call 1'), false); await f.service.shutdown();
});
test('cancelled_preview_waiter_retains_owner_and_releases_database_before_exchange', async t => {
  const f = await Fixture.new(t), [request, outputs] = await prepare(f); await f.configure(outputs, 0, false); const caller = spawn(f, request); assert.equal(await f.entered(0), true); caller.abort(); assert.equal(tasks.isCancelled(await errorOf(caller.promise)), true); await f.db(async db => {assert.equal(db.inTransaction, false); await db.run(SQL['tests/paper_preview.rs'][1]!);}); await f.release(); await awaitOwner(f); assert.equal((await f.lifecycle()).includes('call 2'), true); assert.deepEqual(await f.counts(), [1n, 0n]); await f.service.shutdown();
});
test('shutdown_during_preview_keeps_actual_frame_identity_and_no_snapshot_writes', async t => {
  const f = await Fixture.new(t), [request, outputs] = await prepare(f); await f.configure(outputs, 0, false); const caller = spawn(f, request); assert.equal(await f.entered(0), true); const identity = (await f.lifecycle()).split(/\r?\n/).find(line => line.startsWith('request '))?.slice(8); assert.ok(identity); const drained = timed(f.service.shutdown()); await f.release(); const error = await errorOf(timed(caller.promise)); await drained; assert.equal(requireFixtureRecord(error).requestId, identity); assert.equal(requireFixtureRecord(error).packageKey, f.key); assert.deepEqual(await f.counts(), [1n, 0n]); await f.db(async db => {assert.equal(db.inTransaction, false);});
});
test('unconfirmed_preview_rollback_fences_owner_before_host_exchange', async t => {
  const f = await Fixture.new(t), [request, outputs] = await prepare(f); await f.configure(outputs, null, false); await f.db(async db => {originalSql(db).authorizer((context: {action: {kind: string; operation?: string}}) => context.action.kind === "Transaction" && context.action.operation === "Rollback" ? 'deny' : 'allow');}); const error = await errorOf(previews.previewContext(f.store, request)); assert.equal(requireFixtureRecord(requireFixtureRecord(error).nativeFailure).outcome, 'unknown', String(error)); assert.ok(typeof requireFixtureRecord(requireFixtureRecord(error).nativeFailure).rollbackError === 'object' && requireFixtureRecord(requireFixtureRecord(error).nativeFailure).rollbackError !== null, String(error)); await assert.rejects(f.store.connection()); assert.equal((await f.lifecycle()).includes('call 0'), false); await f.service.shutdown();
});
