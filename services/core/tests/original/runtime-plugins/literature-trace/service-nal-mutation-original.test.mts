import {requiredValue as requireFixtureValue} from "../../serde-value.mts";
import {object as requireJsonObject} from "../../serde-value.mts";
import {originalSql, type Authorization} from "../../sqlite-hooks.mts";
/** All five original nal_mutation/tests.rs closures, including actual SQL hook/poll ordering. */
import test from 'node:test';
import assert from 'node:assert/strict';
import type {NativeHostError} from '../../../../src/runtime-plugins/native/diagnostics.mts';
import {failure} from '../native/package-original-fixture.mts';
import type {AuthContext} from './service-reference-original-writer.mts';
import {MutationFixture as Fixture, MUTATION_PAGE as PAGE, mutation, saveNote, tasks, timeout, locked, WAIT, encodeJsonValue, RESOURCES} from './service-nal-write-original-fixture.mts';
const unix = {skip: process.platform === 'win32'};
function assertIdentity(error: NativeHostError, fixture: Fixture): void {
  assert.equal(error.pluginId, 'literature_library'); assert.equal(error.packageKey, fixture.key); assert.ok(error.instanceId !== null && error.requestId !== null); assert.equal(error.cleanupError, null, `safe cleanup diagnostic: ${String(error)}`);
  const diagnostic = Buffer.from(encodeJsonValue(error.toJSON())).toString(); for (const private_ of [fixture.data.path, 'Synthetic preserved mutation service Core body', 'synthetic-private-absent-annotation']) assert.equal(diagnostic.includes(private_), false);
}
test('normal_mutation_admission_waits_and_rechecks_stop_or_cleanup_without_replay', unix, async t => {
  for (const blocked of [null, 'plugin_host_stopping', 'plugin_host_cleanup_blocked']) {
    const fixture = await Fixture.new(t, false), observed = tasks.notify(); fixture.service.admissionObserved = observed; const held = await fixture.service.hostMutex.acquire(), instance = fixture.service.host!.error('test', 'test').instanceId, service = fixture.service, database = fixture.db, key = fixture.key;
    const pendingRequest = tasks.spawn(() => service.mutationOwned(database, key, mutation(), 2n)); await timeout(observed.notified()); const waiting = !tasks.isFinished(pendingRequest), note = await saveNote(fixture.db, PAGE, 'Core Note saved while NAL mutation waits');
    if (blocked === 'plugin_host_stopping') fixture.service.stopping = true; if (blocked === 'plugin_host_cleanup_blocked') fixture.service.cleanupFailed.value = true; held.release(); let result, error; try {result = await timeout(pendingRequest.promise);} catch (cause) {error = cause;}
    const slot = await fixture.service.hostMutex.acquire(); try {assert.equal(fixture.service.host!.error('test', 'test').instanceId, instance);} finally {slot.release();} fixture.service.stopping = false; fixture.service.cleanupFailed.value = false;
    await timeout(fixture.service.shutdown()); await fixture.assertCleaned(); assert.ok(waiting, `normal mutation did not wait for its host: ${String(error ?? result)}`);
    if (blocked !== null) {assert.equal((error as NativeHostError).code, blocked); assert.deepEqual((await fixture.snapshot()).flags, [0n, 0n, 0n]);} else {if (error) throw error; assert.equal(requireFixtureValue(result).revision, 3n); assert.deepEqual((await fixture.snapshot()).flags, [1n, 1n, 3n]);}
    const committed = await fixture.snapshot(); assert.deepEqual(committed.document, note); assert.deepEqual(await fixture.coldSnapshot(false), committed);
  }
});
test('wrong_second_reply_retires_before_t1_and_only_explicit_next_call_restarts', unix, async t => {
  const fixture = await Fixture.new(t, true), before = await fixture.snapshot(), changes = await locked(fixture.db, async db => db.totalChanges); let previousInstance: string | null = null;
  // Two explicit caller invocations, retaining original phase rejection on both.
  for (let index = 0; index < 2; index++) {const error = await failure(() => timeout(fixture.service.mutateNalNetwork(fixture.db, fixture.key, mutation(), 2n))); assert.equal(error.code, 'plugin_host_response_mismatch'); assertIdentity(error, fixture); assert.notEqual(error.requestId, fixture.initialIdentity[1]); assert.equal(error.signal, 9); assert.equal(requireJsonObject(error.toJSON().mutationOutcome).status, 'notStarted'); if (previousInstance !== null) assert.notEqual(error.instanceId, previousInstance); previousInstance = error.instanceId; await fixture.assertCleaned(); assert.deepEqual(await fixture.snapshot(), before); assert.equal(await locked(fixture.db, async db => db.totalChanges), changes, 'wrong second phase entered T1');}
  await timeout(fixture.service.shutdown()); await fixture.db.shutdown();
});
test('aborted_noop_waiter_keeps_accepted_t1_owned_until_shutdown_and_cold_reopen', unix, async t => {
  const fixture = await Fixture.new(t, false), observed = tasks.notify(); fixture.service.admissionObserved = observed; const before = await fixture.snapshot(); assert.deepEqual(before.flags, [0n, 0n, 0n]); assert.equal(fixture.db.logged(), true);
  const [enteredTx, enteredRx] = tasks.channel<void>(), [releaseTx, releaseRx] = tasks.channel<void>(), attempts = new BigUint64Array(new SharedArrayBuffer(8)); await locked(fixture.db, async db => {originalSql(db).createScalarFunction('test_mutation_startup_barrier', 0, {utf8: true, deterministic: false}, async () => {Atomics.add(attempts, 0, 1n); enteredTx.send(undefined); await releaseRx.recv(); return 0n;}); await db.exec(RESOURCES.nal_mutation.testSql[1]);});
  const service = fixture.service, database = fixture.db, key = fixture.key, client = tasks.spawn(() => service.mutateNalNetwork(database, key, mutation(), 2n)); await timeout(tasks.spawnBlocking(() => enteredRx.recvTimeout(WAIT)).promise); await timeout(observed.notified()); const queued = tasks.spawn(() => service.mutationOwned(database, key, mutation(), 3n)); await timeout(observed.notified()); const queuedWaiting = !tasks.isFinished(queued); client.abort(); let cancelled = false; try {await client.promise;} catch (cause) {cancelled = tasks.isCancelled(cause);}
  const probe = fixture.service.hostMutex.tryAcquire(), retainedHost = probe === null; probe?.release(); const shutdown = fixture.service.shutdown(), pending = await tasks.pollPending(shutdown), stopping = fixture.service.stopping; releaseTx.send(undefined); assert.ok(cancelled && retainedHost, 'outer abort released accepted mutation T1'); assert.ok(stopping && pending, 'shutdown did not wait for accepted mutation T1'); await timeout(shutdown);
  const queuedError = await failure(() => timeout(queued.promise)); assert.ok(queuedWaiting, `concurrent mutation did not wait for accepted SQL: ${String(queuedError)}`); assert.equal(queuedError.code, 'plugin_host_stopping'); assert.equal(Atomics.load(attempts, 0), 1n); await fixture.assertCleaned(); const committed = await fixture.snapshot(); assert.deepEqual(committed.flags, [1n, 1n, 3n]); assert.deepEqual(committed.document, before.document); assert.deepEqual(committed.counts, before.counts); assert.deepEqual(await fixture.coldSnapshot(false), committed);
});
test('rollback_and_unknown_keep_safe_identity_and_never_acknowledge_uncertain_commit', unix, async t => {
  for (const unknown of [false, true]) {
    const fixture = await Fixture.new(t, false), before = await fixture.snapshot(), commitAttempts = new BigUint64Array(new SharedArrayBuffer(8));
    if (unknown) await locked(fixture.db, async db => {db.function('observe_mutation_final_revision', {deterministic: false}, () => {Atomics.add(commitAttempts, 0, 1n); return 0n;}); await db.exec(RESOURCES.nal_mutation.testSql[2]); originalSql(db).commitHook(() => true);});
    const error = await failure(() => timeout(fixture.service.mutateNalNetwork(fixture.db, fixture.key, mutation(), unknown ? 2n : 99n))); assertIdentity(error, fixture); const diagnostic = error.toJSON();
    if (unknown) {assert.equal(error.code, 'storage_error'); assert.equal(error.message, '关系修改提交或回滚结果未知，禁止自动重试。'); assert.equal(requireJsonObject(diagnostic.mutationOutcome).status, 'unknown'); assert.equal(requireJsonObject(diagnostic.mutationOutcome).observedRevision, 3n); assert.equal(requireJsonObject(diagnostic.mutationProblem).phase, 'commit'); assert.equal(Atomics.load(commitAttempts, 0), 1n); await assert.rejects(fixture.db.lock(), 'unknown commit lost original recovery fence');
      const ownerError = await failure(() => timeout(fixture.service.mutateNalNetwork(fixture.db, fixture.key, mutation(), 2n))); assert.equal(ownerError.code, 'storage_error'); assert.equal(ownerError.packageKey, fixture.key); assert.equal(ownerError.instanceId, error.instanceId); assert.equal(ownerError.requestId, null); assert.equal(ownerError.cleanupError, null, String(ownerError)); assert.equal(requireJsonObject(ownerError.toJSON().mutationOutcome).status, 'notStarted'); assert.equal(Atomics.load(commitAttempts, 0), 1n);
    } else {assert.equal(error.code, 'version_conflict'); assert.equal(error.message, '关系已变化，请刷新后重试'); assert.equal(requireJsonObject(diagnostic.mutationOutcome).status, 'rolledBack'); assert.equal(requireJsonObject(diagnostic.mutationProblem).phase, 'revisionCheck'); assert.deepEqual(await fixture.snapshot(), before);}
    await timeout(fixture.service.shutdown()); await fixture.assertCleaned(); assert.deepEqual(await fixture.coldSnapshot(unknown), before);
  }
});
test('shutdown_before_first_probe_clears_init_request_after_actual_retirement', unix, async t => {
  const fixture = await Fixture.stoppedBeforeProbe(t), before = await fixture.snapshot(), changes = await locked(fixture.db, async db => db.totalChanges), [enteredTx, enteredRx] = tasks.channel<void>(), [releaseTx, releaseRx] = tasks.channel<void>(), reads = new BigUint64Array(new SharedArrayBuffer(8));
  await locked(fixture.db, async db => {originalSql(db).authorizer(async (context: AuthContext): Promise<Authorization> => {const action = context.action; if (action.kind === "Read" && action.tableName === 'nal_state' && action.columnName === 'legacy_imported' && Atomics.add(reads, 0, 1n) === 0n) {enteredTx.send(undefined); await releaseRx.recv();} return 'allow';});});
  const service = fixture.service, database = fixture.db, key = fixture.key, client = tasks.spawn(() => service.mutateNalNetwork(database, key, mutation(), 2n)); await timeout(tasks.spawnBlocking(() => enteredRx.recvTimeout(WAIT)).promise); const shutdown = fixture.service.shutdown(), pending = await tasks.pollPending(shutdown), stopping = fixture.service.stopping; releaseTx.send(undefined); assert.ok(stopping && pending);
  const error = await failure(() => timeout(client.promise)), observedReads = Atomics.load(reads, 0); await locked(fixture.db, async db => {originalSql(db).authorizer(null);}); assert.equal(error.code, 'plugin_host_stopping'); assert.equal(error.packageKey, fixture.key); assert.equal(error.instanceId, fixture.initialIdentity[0]); assert.equal(error.requestId, null); assert.equal(error.signal, 9); assert.equal(error.cleanupError, null, `safe cleanup diagnostic: ${String(error)}`); assert.equal(requireJsonObject(error.toJSON().mutationOutcome).status, 'notStarted'); assert.equal(observedReads, 1n);
  await timeout(shutdown); await fixture.assertCleaned(); assert.deepEqual(await fixture.snapshot(), before); assert.equal(await locked(fixture.db, async db => db.totalChanges), changes); await fixture.db.shutdown();
});
