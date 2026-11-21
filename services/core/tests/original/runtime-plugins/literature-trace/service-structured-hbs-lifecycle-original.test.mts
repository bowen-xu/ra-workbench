import {originalSql} from "../../sqlite-hooks.mts";
/** Original final SQL plus metadata/notification ownership test and entered helper. */
import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import {Fixture, RuntimeEvents, portrait, resources, tasks as sharedTasks, timeout, calls, SQL, scalar, hostAbsent} from './service-structured-hbs-original-fixture.mts';
import type {ReferenceTasks} from './service-reference-original-fixture.mts';
import type {Receiver} from './save-original-task-contract.mts';
import {openDatabase} from './service-nal-lifecycle-original-fixture.mts';
interface StdMutex<T> {lock(): Promise<{value: T; release(): void}>;}
interface HbsTasks extends ReferenceTasks {mutex<T>(value: T): StdMutex<T>;}
const tasks: HbsTasks = sharedTasks, WAIT = 8000;
async function entered(receiver: Receiver<void>): Promise<boolean> {try {await timeout(tasks.spawnBlocking(() => receiver.recvTimeout(WAIT)).promise); return true;} catch {return false;}}
const trySend = (sender: {send(value: void): void}) => {try {sender.send(undefined);} catch { /* Original let _ = send. */ }};
test('aborted_caller_and_shutdown_retain_final_sql_metadata_and_notification', async t => {
  const [notifyEntered, notifyRx] = tasks.channel<void>(), [notifyRelease, notifyReleaseRx] = tasks.channel<void>(), receiver = tasks.mutex(notifyReleaseRx), notifications = new BigUint64Array(new SharedArrayBuffer(8));
  const events = new RuntimeEvents(async name => {if (name === 'research-assistant:structured-resource-changed') {Atomics.add(notifications, 0, 1n); trySend(notifyEntered); let locked; try {locked = await receiver.lock();} catch {throw new Error('synthetic notify lock');} try {try {await locked.value.recvTimeout(WAIT);} catch {throw new Error('synthetic notify release');}} finally {locked.release();}}});
  const values = [portrait(0), portrait(1)], fixture = await Fixture.new(t, values, false, events), [sqlEntered, sqlRx] = tasks.channel<void>(), [sqlRelease, sqlReleaseRx] = tasks.channel<void>(), commits = new BigUint64Array(new SharedArrayBuffer(8));
  await fixture.read(async db => {originalSql(db).updateHook(async (action: string, database: string, table: string, _rowid: bigint) => {if (action === 'insert' && database === 'main' && table === 'hbs_commit_receipts') {Atomics.add(commits, 0, 1n); trySend(sqlEntered); try {await sqlReleaseRx.recvTimeout(WAIT);} catch { /* Original ignored receive error. */ }}});});
  const service = fixture.service, store = fixture.store, id = fixture.id, caller = tasks.spawn(() => service.structuredHbs(store, id, {kind: 'commit', value: {id: 'core-hbs-cancel:1', expectedVersion: 0n, saved: structuredClone(values[0]!), baseline: structuredClone(values[1]!)}}));
  const reached = await entered(sqlRx); if (!reached) {trySend(sqlRelease); trySend(notifyRelease); caller.abort(); try {await timeout(fixture.service.shutdown());} catch { /* Original ignores timeout/close after failure. */ } assert.fail('original final HBS receipt SQL was not reached');}
  caller.abort(); let cancelled = false; try {await caller.promise;} catch (cause) {cancelled = tasks.isCancelled(cause);} const probe = fixture.service.hostMutex.tryAcquire(), heldDuringSql = probe === null; probe?.release(); const shutdown = fixture.service.shutdown(), waitsForSql = await tasks.pollPending(shutdown); trySend(sqlRelease);
  const notified = await entered(notifyRx), waitsForNotify = await tasks.pollPending(shutdown), [revision, receipts] = await fixture.read(async db => [(await resources.get(db, fixture.id)).revision, await scalar(db, SQL['tests/lifecycle.rs'][0]!)] as const); trySend(notifyRelease); const drained = timeout(shutdown);
  assert.ok(cancelled && heldDuringSql && waitsForSql); assert.ok(notified && waitsForNotify, 'owner released before original metadata/notification settled'); assert.deepEqual([revision, receipts], [1n, 1n]); assert.equal(Atomics.load(commits, 0), 1n); assert.equal(Atomics.load(notifications, 0), 1n); await drained; await hostAbsent(fixture); assert.equal(await calls(fixture), 2); assert.ok((await fixture.lifecycle()).endsWith('shutdown\n'));
  const raw = await openDatabase(path.join(fixture.data.path, 'research-assistant.sqlite3')); try {assert.equal(await scalar(raw, SQL['tests/lifecycle.rs'][1]!), 1n);} finally {await raw.close();}
});
