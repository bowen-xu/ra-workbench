import {originalSql} from "../../sqlite-hooks.mts";
/** Complete original reading_evidence/tests/sources.rs helper and both source-error/shutdown cases. */
import test from 'node:test';
import assert from 'node:assert/strict';
import {encodeJsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import type {Connection} from '../../../../src/storage/connection.mts';
import {failure} from '../native/package-original-fixture.mts';
import type {SqlReadContext} from './service-lifecycle-original-contract.mts';
import {Fixture, tasks, locked, rows, timeout, WAIT, SQL} from './service-reading-evidence-original-fixture.mts';
const unix = {skip: process.platform === 'win32'};
async function source(db: Connection): Promise<string> {
  const sha = 'a'.repeat(64); for (let index = 0; index < 5; index++) await db.run(SQL.sources[index]!, [sha]); const id = (await rows(db, SQL.sources[5]!))[0]![0] as string;
  const content = Buffer.from(encodeJsonValue({fields: [{field: 'question', statements: [{evidenceItemIds: ['P1-T1']}]}]})).toString(); await db.run(SQL.sources[6]!, [id, content]); await db.run(SQL.sources[7]!, [id]); return id;
}
test('actual_selected_source_getter_uses_original_core_projection_and_safe_sql_errors', unix, async t => {
  const fixture = await Fixture.create(t, true), imported = await fixture.service.structuredLegacy(fixture.db, fixture.key, Fixture.legacy()); assert.ok(imported.some(r => r.kind === 'structuredReading')); assert.equal(await fixture.imported(), 1n); const id = await locked(fixture.db, source), get = () => fixture.service.structuredSources(fixture.db, fixture.key, id), sources = await get();
  assert.ok(Array.isArray(sources)); assert.equal(sources.length, 1); assert.equal(sources[0].quoteExact, 'Original frozen text.'); assert.deepEqual(sources[0].fieldIds, ['question']); assert.equal(sources[0].currentAnchorStatus, 'page_level'); await locked(fixture.db, db => db.run(SQL.sources[8]!));
  const error = await failure(get); assert.equal(error.code, 'invalid_input'); assert.equal(error.message, '无法读取冻结原文'); assert.equal(error.packageKey, fixture.key); assert.notEqual(error.instanceId, null); assert.equal(error.requestId, null); const cause = error.dataError!; assert.equal(cause.resourceId, 'literature.reading-evidence.snapshot-rows'); assert.equal(cause.packageKey, fixture.key); assert.notEqual(cause.safeCause, '');
  await locked(fixture.db, db => db.run(SQL.sources[9]!)); assert.deepEqual(await get(), sources); await fixture.assertNoCatalogRpc(); const body = await fixture.body(); await fixture.service.shutdown(); await fixture.assertClosed(); assert.deepEqual(await fixture.coldReopen(), [1n, body]);
});
test('source_sql_failure_during_shutdown_never_borrows_initialize_request_id', unix, async t => {
  const fixture = await Fixture.create(t, true); await fixture.service.structuredLegacy(fixture.db, fixture.key, Fixture.legacy()); const id = await locked(fixture.db, source), hostGuard = await fixture.service.hostMutex.acquire(); try {assert.ok(fixture.service.host!.requestIdentity());} finally {hostGuard.release();}
  const [enteredTx, enteredRx] = tasks.channel<void>(), [releaseTx, releaseRx] = tasks.channel<void>(), expired = new Int32Array(new SharedArrayBuffer(4));
  await locked(fixture.db, async db => {originalSql(db).authorizer(async (context: SqlReadContext) => {if (context.action.kind === "Read" && context.action.tableName === 'paper_context_items') {try {enteredTx.send(undefined);} catch { /* Original ignored send result. */ } try {await releaseRx.recvTimeout(WAIT);} catch {Atomics.store(expired, 0, 1);} return 'deny';} return 'allow';});});
  const owner = fixture.service, db = fixture.db, key = fixture.key, client = tasks.spawn(() => owner.structuredSources(db, key, id));
  try {await timeout(tasks.spawnBlocking(() => enteredRx.recvTimeout(WAIT)).promise);} catch (entered) {try {releaseTx.send(undefined);} catch { /* Original ignored send result. */ } const result = await timeout(client.promise).then(String, String), closed = await timeout(fixture.service.shutdown()).then(() => 'closed', String); assert.fail(`actual source SQL barrier not reached: ${String(entered)}; operation ${result}; cleanup ${closed}`);}
  const shutdown = fixture.service.shutdown(), pending = await tasks.pollPending(shutdown), stopping = fixture.service.stopping; let released = false; try {releaseTx.send(undefined); released = true;} catch { /* Observe release result before assertions. */ }
  const result = await timeout(client.promise).then(value => ({ok: true, value} as const), (error: unknown) => ({ok: false, error} as const)), drained = await timeout(shutdown).then(() => ({ok: true} as const), (error: unknown) => ({ok: false, error} as const));
  assert.ok(pending && stopping && released && Atomics.load(expired, 0) === 0); if (result.ok) assert.fail('original source SQL must fail'); const error = await failure(() => Promise.reject(result.error)); assert.equal(error.code, 'invalid_input'); assert.equal(error.message, '无法读取冻结原文'); assert.equal(error.packageKey, fixture.key); assert.notEqual(error.instanceId, null); assert.equal(error.requestId, null, 'failed-host cleanup rebound the unrelated initialize frame'); const cause = error.dataError!; assert.equal(cause.resourceId, 'literature.reading-evidence.snapshot-rows'); assert.equal(cause.packageKey, fixture.key); assert.notEqual(cause.safeCause, ''); if (!drained.ok) throw drained.error;
  await fixture.assertClosed(); await locked(fixture.db, async db => {originalSql(db).authorizer(null);}); const body = await fixture.body(); assert.deepEqual(await fixture.coldReopen(), [1n, body]);
});
