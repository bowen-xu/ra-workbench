import {originalSql} from "../../sqlite-hooks.mts";
/** Full original Unix concept accepted-SQL cancellation/shutdown/cold-reopen test. */
import test from 'node:test';
import assert from 'node:assert/strict';
import {Fixture, request} from './service-concepts-original-fixture.mts';
import {timeout, WAIT} from './service-original-fixture.mts';
import {failure} from '../native/package-original-fixture.mts';
import type {ServiceLifecyclePlatform} from './service-lifecycle-original-contract.mts';
import {platform} from './save-original-platform-node.mts';
const tasks: ServiceLifecyclePlatform = platform;
test('aborted_concept_caller_retains_accepted_sql_until_shutdown_and_cold_reopen', {skip: process.platform === 'win32'}, async t => {
  const fixture = await Fixture.create(t), before = await fixture.snapshot(); assert.equal(fixture.db.logged(), true); assert.deepEqual(before.rows.get('concepts'), []);
  const [enteredTx, enteredRx] = tasks.channel<void>(), [releaseTx, releaseRx] = tasks.channel<void>(), attempts = new BigUint64Array(new SharedArrayBuffer(8)), timedOut = new Int32Array(new SharedArrayBuffer(4));
  const guard = await fixture.db.lock(); try {originalSql(guard.raw).updateHook(async (action: string, database: string, table: string, _rowid: bigint) => {if (action === 'insert' && database === 'main' && table === 'concepts') {Atomics.add(attempts, 0, 1n); enteredTx.send(undefined); try {await releaseRx.recvTimeout(WAIT);} catch {Atomics.store(timedOut, 0, 1);}}});} finally {await guard.close();}
  const client = tasks.spawn(() => fixture.service.concepts(fixture.db, fixture.key, request()));
  try {await timeout(tasks.spawnBlocking(() => enteredRx.recvTimeout(WAIT)).promise);} catch (entered) {releaseTx.send(undefined); client.abort(); try {await client.promise;} catch { /* Original cleanup awaits the cancelled join. */ } let cleanup: unknown; try {await timeout(fixture.service.shutdown());} catch (cause) {cleanup = cause;} assert.fail(`concept SQL barrier was not reached: ${String(entered)}; cleanup: ${String(cleanup)}`);}
  client.abort(); let cancelled = false; try {await timeout(client.promise);} catch (cause) {cancelled = tasks.isCancelled(cause);} const hostProbe = fixture.service.hostMutex.tryAcquire(), retainedHost = hostProbe === null; hostProbe?.release();
  let ended = false; const shutdown = fixture.service.shutdown().finally(() => {ended = true;}); await Promise.resolve(); const pending = !ended, stopping = fixture.service.stopping;
  const rejected = failure(() => timeout(fixture.service.concepts(fixture.db, fixture.key, {kind: 'search', query: ''}))); let released = false; try {releaseTx.send(undefined); released = true;} catch { /* Observed after releasing the actual held transaction. */ }
  const drained = await timeout(shutdown).then(() => ({ok: true} as const), (error: unknown) => ({ok: false, error} as const)); assert.ok(cancelled && retainedHost, 'caller abort released accepted SQL'); assert.ok(stopping && pending, 'shutdown did not wait for concept SQL'); assert.ok(released && Atomics.load(timedOut, 0) === 0);
  assert.equal((await rejected).code, 'plugin_host_stopping'); if (!drained.ok) throw drained.error; assert.equal(Atomics.load(attempts, 0), 1n); await fixture.assertCleaned(); const committed = await fixture.snapshot();
  for (const [table, expected] of [['concepts', 1], ['terms', 1], ['links', 1], ['revisions', 2], ['representations', 1], ['records', 0], ['jobs', 0]] as const) assert.equal(committed.rows.get(table)!.length, expected, table);
  assert.deepEqual(committed.document, before.document); assert.deepEqual(await fixture.coldSnapshot(), committed);
});
