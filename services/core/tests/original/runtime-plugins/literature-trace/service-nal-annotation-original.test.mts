import {closeFixtureDatabase} from '../../database-fixture-owner.mts';
import {object as requireJsonObject} from "../../serde-value.mts";
import {originalSql} from "../../sqlite-hooks.mts";
/** All four original nal_annotation/tests.rs closures and assertions. */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import {failure} from '../native/package-original-fixture.mts';
import {NoteDocumentSerde} from '../../../../src/notes/model.mts';
import {loadDocumentValue} from '../../../../src/notes/index.mts';
import {AnnotationFixture as Fixture, ANNOTATION_PAGE as PAGE, annotation, request, annotationSnapshot, saveNote, tasks, timeout, locked, WAIT, Database, openDatabase, migrate, encodeJsonValue, decodeJsonValue, RESOURCES} from './service-nal-write-original-fixture.mts';
const unix = {skip: process.platform === 'win32'};
test('normal_annotation_admission_waits_and_rechecks_stop_or_cleanup_without_replay', unix, async t => {
  for (const blocked of [null, 'plugin_host_stopping', 'plugin_host_cleanup_blocked']) {
    const fixture = await Fixture.existing(t), observed = tasks.notify(); fixture.service.admissionObserved = observed;
    const held = await fixture.service.hostMutex.acquire(), instance = fixture.service.host!.error('test', 'test').instanceId, service = fixture.service, database = fixture.db, key = fixture.key;
    const pendingRequest = tasks.spawn(() => service.annotationOwned(database, key, request())); await timeout(observed.notified()); const waiting = !tasks.isFinished(pendingRequest);
    const note = await saveNote(fixture.db, PAGE, 'Core Note saved while NAL annotation waits');
    if (blocked === 'plugin_host_stopping') fixture.service.stopping = true; if (blocked === 'plugin_host_cleanup_blocked') fixture.service.cleanupFailed.value = true;
    held.release(); let result: Awaited<ReturnType<typeof service.annotationOwned>> | undefined, error: unknown; try {result = await timeout(pendingRequest.promise);} catch (cause) {error = cause;}
    const slot = await fixture.service.hostMutex.acquire(); try {assert.equal(fixture.service.host!.error('test', 'test').instanceId, instance);} finally {slot.release();}
    fixture.service.stopping = false; fixture.service.cleanupFailed.value = false; await timeout(fixture.service.shutdown()); await fixture.assertCleaned(); assert.ok(waiting, `normal annotation did not wait for its host: ${String(error ?? result)}`);
    if (blocked !== null) {assert.equal((error as {code: string}).code, blocked); assert.deepEqual((await fixture.snapshot()).flags, [0n, 0n, 0n]);} else {if (error) throw error; assert.deepEqual(result, annotation()); assert.deepEqual((await fixture.snapshot()).flags, [1n, 1n, 2n]);}
    const committed = await fixture.snapshot(), data = fixture.data, db = fixture.db; await fixture.service.shutdown(); await db.shutdown(); await closeFixtureDatabase(db);
    const sql = await openDatabase(path.join(data.path, 'store.sqlite3')); await migrate(sql); await using reopened = await Database.open(sql, path.join(data.path, 'data-log'));
    await locked(reopened, async raw => {assert.deepEqual(decodeJsonValue(NoteDocumentSerde.encode(await loadDocumentValue(raw, PAGE))), note); const cold = await annotationSnapshot(raw); assert.deepEqual([cold.flags, cold.notes, cold.annotations], [committed.flags, committed.notes, committed.annotations]);}); await reopened.shutdown();
  }
});
test('invalid_annotation_is_rejected_by_the_first_call_without_any_database_statement', unix, async t => {
  const fixture = await Fixture.invalid(t), before = await fixture.snapshot(), calls = new BigUint64Array(new SharedArrayBuffer(8));
  await locked(fixture.db, async db => {originalSql(db).authorizer(() => {Atomics.add(calls, 0, 1n); return 'allow';});});
  const invalid = {...request(), targetId: ' \t'}, result = timeout(fixture.service.ensureNalAnnotation(fixture.db, fixture.key, invalid)); let error; try {await result; assert.fail('expected rejection');} catch (cause) {error = cause as import('../../../../src/runtime-plugins/native/diagnostics.mts').NativeHostError;}
  const observed = Atomics.load(calls, 0); await locked(fixture.db, async db => {originalSql(db).authorizer(null);});
  assert.equal(error.code, 'invalid_input'); assert.equal(error.message, '笔记目标或标题无效'); assert.equal(observed, 0n, 'invalid input entered R0 or another SQL path'); const diagnostic = error.toJSON(); assert.equal(requireJsonObject(diagnostic.annotationOutcome).status, 'notStarted'); assert.equal(Object.hasOwn(requireJsonObject(diagnostic.annotationOutcome), 'revision'), false); assert.deepEqual(await fixture.snapshot(), before);
  const slot = await fixture.service.hostMutex.acquire(); try {assert.ok(fixture.service.host !== null);} finally {slot.release();} assert.equal((await fs.readdir(fixture.inputDirectory)).length, 0); await timeout(fixture.service.shutdown()); await fixture.assertCleaned(); await fixture.db.shutdown();
});
test('wrong_third_operation_retires_the_host_after_r1_without_t1_writes', unix, async t => {
  const fixture = await Fixture.wrongThirdOperation(t), before = await fixture.snapshot(), error = await failure(() => timeout(fixture.service.ensureNalAnnotation(fixture.db, fixture.key, request())));
  assert.equal(error.code, 'plugin_host_response_mismatch'); assert.equal(error.pluginId, 'literature_library'); assert.equal(error.packageKey, fixture.key); assert.ok(error.instanceId !== null && error.requestId !== null); assert.ok(error.exitCode !== null || error.signal !== null); assert.equal(error.cleanupError, null, `safe native cleanup diagnostic: ${String(error)}`);
  const diagnostic = error.toJSON(); assert.equal(requireJsonObject(diagnostic.annotationOutcome).status, 'notStarted'); assert.equal(Object.hasOwn(requireJsonObject(diagnostic.annotationOutcome), 'revision'), false); assert.equal(Buffer.from(encodeJsonValue(diagnostic)).toString().includes(fixture.data.path), false);
  await fixture.assertCleaned(); assert.deepEqual(await fixture.snapshot(), before, 'R1 rejection entered a write path'); await timeout(fixture.service.shutdown()); await fixture.db.shutdown();
});
test('aborted_existing_annotation_waiter_keeps_startup_t1_owned_until_shutdown_and_cold_reopen', unix, async t => {
  // Original canned Existing/empty-import facts; actual Core startup writer remains owned.
  const fixture = await Fixture.existing(t), observed = tasks.notify(); fixture.service.admissionObserved = observed; const before = await fixture.snapshot(); assert.deepEqual(before.flags, [0n, 0n, 0n]); assert.equal(before.notes.length, 1); assert.equal(before.annotations.length, 1); assert.equal(fixture.db.logged(), true);
  const [enteredTx, enteredRx] = tasks.channel<void>(), [releaseTx, releaseRx] = tasks.channel<void>(), attempts = new BigUint64Array(new SharedArrayBuffer(8));
  await locked(fixture.db, async db => {originalSql(db).createScalarFunction('test_annotation_startup_barrier', 0, {utf8: true, deterministic: false}, async () => {Atomics.add(attempts, 0, 1n); enteredTx.send(undefined); await releaseRx.recv(); return 0n;}); await db.exec(RESOURCES.nal_annotation.testSql[1]);});
  const service = fixture.service, database = fixture.db, key = fixture.key, client = tasks.spawn(() => service.ensureNalAnnotation(database, key, request())); await timeout(tasks.spawnBlocking(() => enteredRx.recvTimeout(WAIT)).promise); await timeout(observed.notified());
  const queued = tasks.spawn(() => service.annotationOwned(database, key, request())); await timeout(observed.notified()); const queuedWaiting = !tasks.isFinished(queued); client.abort(); let cancelled = false; try {await client.promise;} catch (cause) {cancelled = tasks.isCancelled(cause);}
  const hostProbe = fixture.service.hostMutex.tryAcquire(), retainedHost = hostProbe === null; hostProbe?.release(); const shutdown = fixture.service.shutdown(), pending = await tasks.pollPending(shutdown), stopping = fixture.service.stopping; releaseTx.send(undefined);
  assert.ok(cancelled && retainedHost, 'outer abort released accepted T1'); assert.ok(stopping && pending, 'shutdown did not wait for accepted T1'); await timeout(shutdown); const queuedError = await failure(() => timeout(queued.promise)); assert.ok(queuedWaiting, `concurrent annotation did not wait for accepted SQL: ${String(queuedError)}`); assert.equal(queuedError.code, 'plugin_host_stopping'); assert.equal(Atomics.load(attempts, 0), 1n);
  await fixture.assertCleaned(); const committed = await fixture.snapshot(); assert.deepEqual(committed.flags, [1n, 1n, 2n]); assert.deepEqual(committed.notes, before.notes); assert.deepEqual(committed.annotations, before.annotations); tasks.assertOperationsReleased(fixture.db); tasks.assertOperationsReleased(fixture.service);
  // Cancelled client has no receipt; release all old owners and reopen the actual SQL/log pair.
  const data = fixture.data, db = fixture.db; await fixture.service.shutdown(); await db.shutdown(); await closeFixtureDatabase(db); const sql = await openDatabase(path.join(data.path, 'store.sqlite3')); await migrate(sql); await using reopened = await Database.open(sql, path.join(data.path, 'data-log'));
  await locked(reopened, async raw => {const cold = await annotationSnapshot(raw); assert.deepEqual(cold.flags, committed.flags); assert.deepEqual(cold.notes, committed.notes); assert.deepEqual(cold.annotations, committed.annotations);}); await reopened.shutdown();
});
