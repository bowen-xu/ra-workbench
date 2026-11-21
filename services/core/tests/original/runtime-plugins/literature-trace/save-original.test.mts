import {originalSql} from "../../sqlite-hooks.mts";
/** All original save lifecycle tests and full task/UDF actions. Physical task/channel binding remains explicit. */
import assert from 'node:assert/strict';
import test from 'node:test';
import path from 'node:path';
import {setTimeout as sleep} from 'node:timers/promises';
import {Database} from '../../../../src/data-interface/database.mts';
import {migrate} from '../../../../src/storage/testing-migrations.mts';
import {NativeWaitTimeout} from '../../../../src/runtime-plugins/native/owned-task.mts';
import {NativeHostError} from '../../../../src/runtime-plugins/native/diagnostics.mts';
import {parse} from '../../../../src/runtime/uuid.mts';
import {openDatabase} from '../../notes/document-save-fixture.mts';
import {exists} from '../native/package-original-fixture.mts';
import {row, integer, onConnection} from './data-original-fixture.mts';
import {Fixture} from './save-original-fixture.mts';
import {timeout, WAIT} from './service-original-fixture.mts';
import {saveSql as SQL} from './foundations-original-resources.mts';
import type {SaveTaskPlatform} from './save-original-task-contract.mts';
// Missing pure Node worker/owned-task/channel binding is a later physical gate, not a replacement action.
import {platform} from './save-original-platform-node.mts';
const tasks: SaveTaskPlatform = platform;
const unix = {skip: process.platform === 'win32'};
async function probe<T>(pending: Promise<T>, milliseconds: number): Promise<{timedOut: true} | {timedOut: false; value: T}> {try {return {timedOut: false, value: await timeout(pending, milliseconds)};} catch (cause) {if (cause instanceof NativeWaitTimeout) return {timedOut: true}; throw cause;}}

test('real_project_exit_after_commit_keeps_the_committed_outcome_and_never_replays', unix, async t => {
  const fixture = await Fixture.create(t, null); assert.equal(fixture.db.logged(), true); assert.equal(await exists(path.join(fixture.data.path, 'store.sqlite3')), true);
  const {service, db: database, key, draft} = fixture;
  // Complete original spawned closure: actual public save, no finite fake command/return.
  const client = tasks.spawn(() => service.saveCatalog(database, key, draft)); await fixture.prepareSeen();
  // The real production materialize/admission owner must be available during Native prepare wait.
  const access = tasks.spawnBlocking(() => onConnection(database, db => integer(db, SQL[0]))), accessible = await probe(access.promise, 2000);
  await fixture.releasePrepare(); assert.equal(accessible.timedOut, false, 'DB/admission guard crossed native await'); if (accessible.timedOut) assert.fail('DB/admission guard crossed native await'); assert.equal(accessible.value, 0n);
  let error: NativeHostError; try {await timeout(client.promise); assert.fail('original project should exit');} catch (cause) {assert.ok(cause instanceof NativeHostError); error = cause;}
  assert.equal(error.code, 'plugin_host_exited'); assert.equal(error.exitCode, 41); assert.ok(error.saveOutcome); assert.equal(error.saveOutcome.status, 'committed'); if (error.saveOutcome.status !== 'committed') assert.fail(`expected known committed output failure: ${error}`);
  const itemId = error.saveOutcome.itemId; parse(itemId); assert.equal(error.packageKey, fixture.key); assert.ok(error.instanceId !== null && error.requestId !== null); assert.equal(error.cleanupError, null, `safe cleanup diagnostic: ${error}`); assert.equal(fixture.service.host, null); assert.equal(await exists(fixture.directory) || await exists(fixture.executable), false);
  await onConnection(fixture.db, async db => {assert.deepEqual(await row(db, SQL[1]), [itemId, 'Committed synthetic title']); for (const sql of [SQL[2], SQL[3], SQL[4]]) assert.equal(await integer(db, sql), 1n);});
  await timeout(fixture.service.shutdown()); await fixture.db.shutdown(); await fixture.db.raw.run(async raw => {if (raw.open) await raw.close();});
});

test('aborted_client_does_not_abort_t1_and_shutdown_waits_for_one_reopenable_commit', unix, async t => {
  const fixture = await Fixture.create(t, 'lifecycle-synthetic-id'), [enteredTx, enteredRx] = tasks.channel<void>(), [releaseTx, releaseRx] = tasks.channel<void>(), attempts = new BigUint64Array(new SharedArrayBuffer(8));
  {
    const guard = await fixture.db.lock();
    try {
      // Full original connection-local scalar callback: observe, notify, block, return i64 zero.
      // The physical producer must execute this callback on its owned SQL thread.
      await originalSql(guard.raw).createScalarFunction('test_catalog_save_barrier', 0, {utf8: true}, async () => {Atomics.add(attempts, 0, 1n); enteredTx.send(undefined); await releaseRx.recv(); return 0n;});
      await guard.raw.exec(SQL[5]);
    } finally {await guard.close();}
  }
  const {service, db: database, key, draft} = fixture, client = tasks.spawn(() => service.saveCatalog(database, key, draft)); await fixture.prepareSeen(); await fixture.releasePrepare();
  const entered = tasks.spawnBlocking(() => enteredRx.recvTimeout(WAIT)); await timeout(entered.promise);
  // The trigger proves T1 active; only the client's wait is cancelled, Core save retains host mutex.
  client.abort(); const cancelled = await client.promise.then(value => ({ok: true, value}) as const, (error: unknown) => ({ok: false, error}) as const);
  const hostProbe = fixture.service.hostMutex.tryAcquire(), retainedHostOwner = hostProbe === null; hostProbe?.release();
  const shutdown = tasks.spawn(() => service.shutdown()); await timeout((async () => {while (!fixture.service.stopping) await sleep(5);})());
  const observation = await probe(shutdown.promise, 100); releaseTx.send(undefined);
  const waitedForT1 = observation.timedOut; if (observation.timedOut) await timeout(shutdown.promise);
  assert.equal(cancelled.ok, false); if (cancelled.ok) assert.fail('client did not cancel'); assert.equal(tasks.isCancelled(cancelled.error), true); assert.equal(retainedHostOwner, true, 'client abort released the Core-owned save'); assert.equal(waitedForT1, true, 'shutdown completed before the active SQL was released');
  assert.equal(Atomics.load(attempts, 0), 1n); assert.equal(fixture.service.host, null); assert.equal(await exists(fixture.directory) || await exists(fixture.executable), false);
  await fixture.db.shutdown(); await fixture.db.raw.run(async raw => {if (raw.open) await raw.close();});
  const sql = await openDatabase(path.join(fixture.data.path, 'store.sqlite3')); await migrate(sql); const reopened = await Database.open(sql, path.join(fixture.data.path, 'data-log'));
  await onConnection(reopened, async db => {assert.deepEqual(await row(db, SQL[6]), ['lifecycle-synthetic-id', 'Committed synthetic title']); assert.equal(await integer(db, SQL[7]), 1n); assert.equal(await integer(db, SQL[8]), 1n);});
  await reopened.shutdown(); if (sql.open) await sql.close();
});
