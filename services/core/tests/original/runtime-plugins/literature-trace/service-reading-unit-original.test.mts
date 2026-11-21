import {originalSql} from "../../sqlite-hooks.mts";
/** Complete original accepted reading-unit SQL cancellation/shutdown/cold-reopen case. */
import test from 'node:test';
import assert from 'node:assert/strict';
import {failure} from '../native/package-original-fixture.mts';
import {Fixture, request, tasks, locked, WAIT, timeout} from './service-reading-unit-original-fixture.mts';
test('aborted_reading_unit_caller_retains_accepted_sql_until_shutdown_and_cold_reopen', {skip: process.platform === 'win32'}, async t => {
  const fixture = await Fixture.create(t), before = await fixture.snapshot(); assert.equal(fixture.db.logged(), true); assert.deepEqual(before.rows.get('units'), []);
  const [enteredTx, enteredRx] = tasks.channel<void>(), [releaseTx, releaseRx] = tasks.channel<void>(), attempts = new BigUint64Array(new SharedArrayBuffer(8)), timedOut = new Int32Array(new SharedArrayBuffer(4));
  await locked(fixture.db, async db => {originalSql(db).updateHook(async (action: string, database: string, table: string, _rowid: bigint) => {if (action === 'insert' && database === 'main' && table === 'structured_reading_units') {Atomics.add(attempts, 0, 1n); try {enteredTx.send(undefined);} catch { /* Original ignored send result. */ } try {await releaseRx.recvTimeout(WAIT);} catch {Atomics.store(timedOut, 0, 1);}}});});
  const service = fixture.service, database = fixture.db, key = fixture.key, client = tasks.spawn(() => service.readingUnits(database, key, request()));
  try {await timeout(tasks.spawnBlocking(() => enteredRx.recvTimeout(WAIT)).promise);} catch (entered) {try {releaseTx.send(undefined);} catch { /* Original ignored release result. */ } client.abort(); try {await client.promise;} catch { /* Original awaits cancelled task. */ } const cleanup = await timeout(fixture.service.shutdown()).then(() => 'closed', String); assert.fail(`concept SQL barrier was not reached: ${String(entered)}; cleanup: ${cleanup}`);}
  client.abort(); let cancelled = false; try {await timeout(client.promise);} catch (cause) {cancelled = tasks.isCancelled(cause);}
  const hostProbe = fixture.service.hostMutex.tryAcquire(), retainedHost = hostProbe === null; hostProbe?.release(); const shutdown = fixture.service.shutdown(), pending = await tasks.pollPending(shutdown), stopping = fixture.service.stopping;
  const rejected = await failure(() => timeout(fixture.service.readingUnits(fixture.db, fixture.key, {kind: 'list', projectId: null, paperId: null}))); let released = false; try {releaseTx.send(undefined); released = true;} catch { /* Observe before assertions while the accepted worker is held. */ }
  const drained = await timeout(shutdown).then(() => ({ok: true} as const), (error: unknown) => ({ok: false, error} as const)); assert.ok(cancelled && retainedHost, 'caller abort released accepted SQL'); assert.ok(stopping && pending, 'shutdown did not wait for concept SQL'); assert.ok(released && Atomics.load(timedOut, 0) === 0); assert.equal(rejected.code, 'plugin_host_stopping'); if (!drained.ok) throw drained.error;
  assert.equal(Atomics.load(attempts, 0), 1n); await fixture.assertCleaned(); const committed = await fixture.snapshot(); for (const [table, expected] of [['units', 1], ['revisions', 1], ['evidence', 0]] as const) assert.equal(committed.rows.get(table)!.length, expected, table); assert.deepEqual(committed.document, before.document); assert.deepEqual(await fixture.coldSnapshot(), committed);
});
