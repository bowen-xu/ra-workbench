import {closeFixtureDatabase} from '../../database-fixture-owner.mts';
import {originalSql} from '../../sqlite-hooks.mts';
import {string as requireJsonString} from "../../serde-value.mts";
/** Original service/nal_query/tests.rs all three original cancellation/rejection/unknown-outcome bodies. */
import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import {encodeJsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import {QueryFailure} from '../../../../src/runtime-plugins/literature-nal-query/error.mts';
import {failure as queryFailure} from '../../../../src/runtime-plugins/literature-trace/service/nal-query/errors.mts';
import {failure} from '../native/package-original-fixture.mts';
import {timeout} from './service-original-fixture.mts';
import {QueryFixture, tasks, locked, rows, storedRow, storedRowDecode, SQL, WAIT, Database, openDatabase, migrate} from './service-nal-lifecycle-original-fixture.mts';
const unix = {skip: process.platform === 'win32'};

test('aborted_query_client_keeps_t1_owned_until_shutdown_and_one_cold_reopenable_commit', unix, async t => {
  const fixture = await QueryFixture.prepareSave(t); assert.equal(fixture.db.logged(), true);
  const [enteredTx, enteredRx] = tasks.channel<void>(), [releaseTx, releaseRx] = tasks.channel<void>(), attempts = new BigUint64Array(new SharedArrayBuffer(8));
  await locked(fixture.db, async db => {originalSql(db).createScalarFunction('test_nal_query_save_barrier', 0, {deterministic: false}, async () => {Atomics.add(attempts, 0, 1n); enteredTx.send(undefined); await releaseRx.recv(); return 0n;}); await db.exec(SQL.queryTest[0]!);});
  const service = fixture.service, database = fixture.db, key = fixture.key, content = structuredClone(fixture.content), client = tasks.spawn(() => service.saveNalQueries(database, key, content, 0n));
  await timeout(tasks.spawnBlocking(() => enteredRx.recvTimeout(WAIT)).promise);
  // Only the external wait is aborted; the accepted SQL worker and original host mutex remain owned.
  client.abort(); let cancelled = false; try {await client.promise;} catch (cause) {cancelled = tasks.isCancelled(cause);}
  const hostProbe = fixture.service.hostMutex.tryAcquire(), retainedHostOwner = hostProbe === null; hostProbe?.release();
  const shutdown = fixture.service.shutdown(), pending = await tasks.pollPending(shutdown), stopping = fixture.service.stopping;
  releaseTx.send(undefined); assert.ok(cancelled && retainedHostOwner, 'client abort released the Core-owned query save'); assert.ok(stopping && pending, 'shutdown did not wait for the accepted T1');
  await timeout(shutdown); assert.equal(Atomics.load(attempts, 0), 1n); await fixture.assertCleaned(); const stored = storedRowDecode((await fixture.snapshot())[0]); assert.deepEqual(stored, {revision: 1n, content: fixture.content}); tasks.assertOperationsReleased(fixture.db); tasks.assertOperationsReleased(fixture.service);
  // Preserve the original cold pair reopen after releasing all old SQL/log/service owners.
  const data = fixture.data, db = fixture.db; await fixture.service.shutdown(); await db.shutdown(); await closeFixtureDatabase(db);
  const sql = await openDatabase(path.join(data.path, 'store.sqlite3')); await migrate(sql); await using reopened = await Database.open(sql, path.join(data.path, 'data-log'));
  await locked(reopened, async raw => {assert.deepEqual(storedRowDecode(await storedRow(raw)), stored); assert.equal((await rows(raw, SQL.queryTest[1]!))[0]![0], 1n);}); await reopened.shutdown();
});
test('unequal_raw_query_row_in_a_valid_reply_retires_host_without_any_database_write', unix, async t => {
  const fixture = await QueryFixture.wrongRead(t), before = await fixture.snapshot(), error = await failure(() => timeout(fixture.service.readNalQueries(fixture.db, fixture.key)));
  assert.equal(error.code, 'plugin_host_response_mismatch'); assert.equal(error.pluginId, 'literature_library'); assert.equal(error.packageKey, fixture.key); assert.ok(error.instanceId !== null && error.requestId !== null); assert.ok(error.exitCode !== null || error.signal !== null); assert.equal(error.cleanupError, null, `safe native cleanup diagnostic: ${String(error)}`);
  await fixture.assertCleaned(); assert.deepEqual(await fixture.snapshot(), before, 'read projection performed a database write'); const diagnostic = Buffer.from(encodeJsonValue(error.toJSON())).toString(); for (const privateValue of [' [] ', 'definitionsJson', fixture.data.path]) assert.equal(diagnostic.includes(privateValue), false); await timeout(fixture.service.shutdown()); await fixture.db.shutdown();
});
test('unknown_query_failure_json_keeps_an_observation_without_exposing_a_cas_retry_message', unix, () => {
  const value = queryFailure(new QueryFailure({kind: 'conflict'}, {status: 'unknown', observedRevision: 7n}, null)).toJSON(); assert.equal(value.code, 'storage_error'); assert.deepEqual(value.queryOutcome, {status: 'unknown', observedRevision: 7n}); assert.equal(value.queryErrorKind, 'nal_query_cas_conflict'); assert.equal(requireJsonString(value.message).includes('查询集合已变化'), false); assert.equal(Object.hasOwn(value, 'saveOutcome'), false);
});
