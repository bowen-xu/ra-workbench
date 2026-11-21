import {record as requireFixtureRecord} from "../../serde-value.mts";
import {originalSql} from "../../sqlite-hooks.mts";
/** All four paper_turn_sources.rs tests and original complete submitted-source prefix. */
import test from 'node:test';
import assert from 'node:assert/strict';
import {Fixture, SQL, tasks, timed, awaitOwner, errorOf} from './service-structured-source-original-fixture.mts';
import {prepareTurnSources as prepare, spawnTurnSources as spawn, readingSources} from './service-structured-source-paper-original-fixture.mts';
test('raw_submission_change_after_wait_rejects_before_the_next_native_stage', async t => {
  const f = await Fixture.new(t), [request, conversation, outputs] = await prepare(f); await f.configure(outputs, 0, false); const caller = spawn(f, request); assert.equal(await f.entered(0), true); await f.db(db => db.run(SQL['tests/paper_turn_sources.rs'][3]!, [conversation])); await f.release(); const error = await errorOf(timed(caller.promise)); assert.equal(error, 'conflict'); assert.equal((await f.lifecycle()).includes('call 1'), false); assert.deepEqual(await f.counts(), [1n, 0n]); await f.service.shutdown();
});
test('revoked_binding_after_wait_keeps_the_original_core_rejection_priority', async t => {
  const f = await Fixture.new(t), [request, conversation, outputs] = await prepare(f); await f.configure(outputs, 0, false); const caller = spawn(f, request); assert.equal(await f.entered(0), true); await f.db(db => db.run(SQL['tests/paper_turn_sources.rs'][4]!, [conversation])); await f.release(); const error = await errorOf(timed(caller.promise)); assert.equal(error, 'unbound'); assert.equal((await f.lifecycle()).includes('call 1'), false); assert.deepEqual(await f.counts(), [1n, 0n]); await f.service.shutdown();
});
test('source_sql_failure_precedes_host_exchange_and_retains_safe_sqlite_diagnostics', async t => {
  const f = await Fixture.new(t), [request, , outputs] = await prepare(f); await f.configure(outputs, null, false); await f.db(async db => {originalSql(db).authorizer((context: {action: {kind: string; tableName?: string}}) => context.action.kind === "Read" && context.action.tableName === 'agent_conversation_bindings' ? 'deny' : 'allow');}); const error = await errorOf(readingSources.read(f.store, request)); assert.equal(requireFixtureRecord(error).code, 'unavailable', String(error)); assert.equal(requireFixtureRecord(requireFixtureRecord(requireFixtureRecord(error).nativeFailure).databaseError).sqliteExtendedCode, 23); assert.equal((await f.lifecycle()).includes('call 0'), false); assert.deepEqual(await f.counts(), [1n, 0n]); await f.service.shutdown();
});
test('cancelled_source_waiter_keeps_the_owner_until_read_completion', async t => {
  const f = await Fixture.new(t), [request, , outputs] = await prepare(f); await f.configure(outputs, 0, false); const caller = spawn(f, request); assert.equal(await f.entered(0), true); caller.abort(); assert.equal(tasks.isCancelled(await errorOf(caller.promise)), true); await f.db(async db => {assert.equal(db.inTransaction, false);}); await f.release(); await awaitOwner(f); assert.equal((await f.lifecycle()).includes('call 2'), true); assert.deepEqual(await f.counts(), [1n, 0n]); await f.service.shutdown();
});
