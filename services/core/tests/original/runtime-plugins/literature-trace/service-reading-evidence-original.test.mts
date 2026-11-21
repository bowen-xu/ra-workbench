import {originalSql} from "../../sqlite-hooks.mts";
/** All original reading_evidence/tests.rs tests, including both accepted provider branches. */
import test from 'node:test';
import assert from 'node:assert/strict';
import {unavailable} from '../../../../src/runtime-plugins/literature-trace/service/reading-evidence.mts';
import {failure} from '../native/package-original-fixture.mts';
import {Fixture, tasks, locked, rows, timeout, WAIT, SQL} from './service-reading-evidence-original-fixture.mts';
const unix = {skip: process.platform === 'win32'};
test('accepted_legacy_and_provider_absent_startup_drain_after_caller_abort', unix, async t => {
  for (const provider of [true, false]) {
    const fixture = await Fixture.create(t, provider), table = provider ? 'structured_resource_legacy_imports' : 'structured_resources', [enteredTx, enteredRx] = tasks.channel<void>(), [releaseTx, releaseRx] = tasks.channel<void>(), attempts = new BigUint64Array(new SharedArrayBuffer(8)), expired = new Int32Array(new SharedArrayBuffer(4));
    await locked(fixture.db, async db => {originalSql(db).updateHook(async (action: string, database: string, found: string, _rowid: bigint) => {if (action === 'insert' && database === 'main' && found === table && Atomics.add(attempts, 0, 1n) === 0n) {try {enteredTx.send(undefined);} catch { /* Original ignored send result. */ } try {await releaseRx.recvTimeout(WAIT);} catch {Atomics.store(expired, 0, 1);}}});});
    const owner = fixture.service, db = fixture.db, key = fixture.key, client = tasks.spawn(async () => {if (provider) {await owner.structuredLegacy(db, key, Fixture.legacy());} else {const draft = Fixture.startup(); draft.catalog = {some: {templates: [{id: 'synthetic-catalog', label: 'Synthetic template', fields: [{id: 'question', title: 'Question', question: 'What was studied?'}]}]}}; await owner.structuredStartup(db, null, draft, null);}});
    try {await timeout(tasks.spawnBlocking(() => enteredRx.recvTimeout(WAIT)).promise);} catch (entered) {try {releaseTx.send(undefined);} catch { /* Original ignored release result. */ } client.abort(); try {await client.promise;} catch { /* Original awaits cancellation. */ } const closed = await timeout(fixture.service.shutdown()).then(() => 'closed', String); assert.fail(`original Core transaction not reached: ${String(entered)}; cleanup ${closed}`);}
    client.abort(); let cancelled = false; try {await timeout(client.promise);} catch (cause) {cancelled = tasks.isCancelled(cause);}
    const gateProbe = fixture.service.doiOperations.tryWrite(), gateRetained = gateProbe === null; gateProbe?.release(); const hostProbe = provider ? fixture.service.hostMutex.tryAcquire() : null, hostRetained = !provider || hostProbe === null; hostProbe?.release();
    const shutdown = fixture.service.shutdown(), pending = await tasks.pollPending(shutdown), stopping = fixture.service.stopping;
    const rejected = await failure(() => timeout(fixture.service.structuredSources(fixture.db, null, 'unknown'))); let released = false; try {releaseTx.send(undefined); released = true;} catch { /* Record before original assertions. */ }
    const drained = await timeout(shutdown).then(() => ({ok: true} as const), (error: unknown) => ({ok: false, error} as const)); assert.ok(cancelled && gateRetained && hostRetained, 'accepted Core owner was released on caller abort'); assert.ok(pending && stopping, 'shutdown failed to drain accepted Core work'); assert.ok(released && Atomics.load(expired, 0) === 0); assert.equal(rejected.code, 'plugin_host_stopping'); if (!drained.ok) throw drained.error; await fixture.assertClosed();
    if (provider) {assert.equal(Atomics.load(attempts, 0), 1n); assert.equal(await fixture.imported(), 1n); const body = await fixture.body(); assert.ok(body.includes('Original manual body.')); assert.deepEqual(await fixture.coldReopen(), [1n, body]);}
    else {assert.equal(await fixture.imported(), 0n); const importedCatalog = await locked(fixture.db, async db => (await rows(db, SQL.tests[0]!))[0]![0]); assert.equal(importedCatalog, 1n); assert.deepEqual(await fixture.coldReopen(), [0n, '']);}
  }
});
test('core_static_causes_and_provider_absent_errors_keep_original_codes', unix, async t => {
  const absent = await Fixture.create(t, false);
  for (const action of [() => absent.service.structuredLegacy(absent.db, null, Fixture.legacy()), () => absent.service.structuredSources(absent.db, null, 'missing')]) {const error = await failure(action), original = unavailable(); assert.deepEqual([error.code, error.message], [original.code, original.message]); assert.ok(error.instanceId === null && error.requestId === null);}
  await absent.service.shutdown(); await absent.assertClosed(); assert.deepEqual(await absent.coldReopen(), [0n, '']); const fixture = await Fixture.create(t, true), error = await failure(() => fixture.service.structuredSources(fixture.db, fixture.key, 'missing'));
  assert.equal(error.code, 'not_found'); assert.equal(error.message, '找不到结构化资源'); assert.equal(error.packageKey, fixture.key); assert.notEqual(error.instanceId, null); assert.equal(error.requestId, null, 'initialize request is not a source lookup request'); await fixture.assertNoCatalogRpc(); await fixture.service.shutdown(); await fixture.assertClosed(); assert.deepEqual(await fixture.coldReopen(), [0n, '']);
});
