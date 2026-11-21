import {closeFixtureDatabase} from '../../database-fixture-owner.mts';
import {originalSql} from '../../sqlite-hooks.mts';
import {object as requireJsonObject} from "../../serde-value.mts";
/** Original service/nal_bootstrap/tests.rs all four case bodies. No platform bridge executes during source transfer. */
import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import {encodeJsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import {BootstrapFailure, BootstrapProblem} from '../../../../src/runtime-plugins/literature-nal-bootstrap/outcome.mts';
import {SafeDatabaseError} from '../../../../src/runtime-plugins/native/safe-database-error.mts';
import {failure as bootstrapFailure} from '../../../../src/runtime-plugins/literature-trace/service/nal-bootstrap/errors.mts';
import {failure} from '../native/package-original-fixture.mts';
import {timeout} from './service-original-fixture.mts';
import {BootstrapFixture, tasks, locked, flags, domainCounts, SQL, WAIT, Database, openDatabase, migrate} from './service-nal-lifecycle-original-fixture.mts';
const unix = {skip: process.platform === 'win32'};

test('aborted_bootstrap_waiter_keeps_t1_owned_and_shutdown_waits_for_one_cold_reopenable_commit', unix, async t => {
  const fixture = await BootstrapFixture.twoPhases(t); assert.equal(fixture.db.logged(), true); assert.deepEqual((await fixture.snapshot())[0], [0n, 0n, 0n]);
  const [enteredTx, enteredRx] = tasks.channel<void>(), [releaseTx, releaseRx] = tasks.channel<void>(), attempts = new BigUint64Array(new SharedArrayBuffer(8));
  await locked(fixture.db, async db => {
    originalSql(db).createScalarFunction('test_bootstrap_flag_barrier', 0, {deterministic: false}, async () => {Atomics.add(attempts, 0, 1n); enteredTx.send(undefined); await releaseRx.recv(); return 0n;});
    await db.exec(SQL.bootstrapTest[0]!);
  });
  const service = fixture.service, database = fixture.db, key = fixture.key, client = tasks.spawn(() => service.readNalBootstrap(database, key));
  await timeout(tasks.spawnBlocking(() => enteredRx.recvTimeout(WAIT)).promise);
  client.abort(); let cancelled = false; try {await client.promise;} catch (cause) {cancelled = tasks.isCancelled(cause);}
  const hostProbe = fixture.service.hostMutex.tryAcquire(), retainedHost = hostProbe === null; hostProbe?.release();
  const shutdown = fixture.service.shutdown(), pending = await tasks.pollPending(shutdown), stopping = fixture.service.stopping;
  releaseTx.send(undefined);
  assert.ok(cancelled && retainedHost, 'aborted waiter released the owned bootstrap'); assert.ok(stopping && pending, 'shutdown completed before accepted T1 was released');
  await timeout(shutdown); assert.equal(Atomics.load(attempts, 0), 1n); await fixture.assertCleaned(); const committed = await fixture.snapshot();
  assert.deepEqual(committed[0], [1n, 1n, 2n]); assert.ok(committed[1].every(count => count === 0n)); tasks.assertOperationsReleased(fixture.db); tasks.assertOperationsReleased(fixture.service);
  // No success receipt comes from the cancelled waiter. Drop every old service/SQL/log owner before reopening.
  const data = fixture.data, db = fixture.db; await fixture.service.shutdown(); await db.shutdown(); await closeFixtureDatabase(db);
  const sql = await openDatabase(path.join(data.path, 'store.sqlite3')); await migrate(sql); await using reopened = await Database.open(sql, path.join(data.path, 'data-log'));
  await locked(reopened, async raw => {assert.deepEqual(await flags(raw), committed[0]); assert.deepEqual(await domainCounts(raw), committed[1]);}); await reopened.shutdown();
});
test('a_wrong_first_operation_retires_the_exact_host_and_inputs_without_persistent_writes', unix, async t => {
  const fixture = await BootstrapFixture.wrongFirstOperation(t), before = await fixture.snapshot(), error = await failure(() => timeout(fixture.service.readNalBootstrap(fixture.db, fixture.key)));
  assert.equal(error.code, 'plugin_host_response_mismatch'); assert.equal(error.pluginId, 'literature_library'); assert.equal(error.packageKey, fixture.key); assert.ok(error.instanceId !== null && error.requestId !== null); assert.ok(error.exitCode !== null || error.signal !== null); assert.deepEqual(error.bootstrapOutcome, {status: 'notStarted'}); assert.equal(error.cleanupError, null, `safe native cleanup diagnostic: ${String(error)}`);
  await fixture.assertCleaned(); assert.deepEqual(await fixture.snapshot(), before, 'R0 response rejection caused a durable write'); const diagnostic = Buffer.from(encodeJsonValue(error.toJSON())).toString(); assert.equal(diagnostic.includes(fixture.data.path), false); await timeout(fixture.service.shutdown()); await fixture.db.shutdown();
});
test('unknown_bootstrap_error_retains_safe_problem_and_observation_without_claiming_commit_or_replay', unix, () => {
  const error = bootstrapFailure(new BootstrapFailure(new BootstrapProblem('importFlag', 'network', {kind: 'invalidBinding', diagnostic: 'fixed_safe_binding_problem'}), {status: 'unknown', observedRevision: 2n}, SafeDatabaseError.invariant('bootstrap_transaction_unsettled', 'rollback')));
  const value = error.toJSON(); assert.equal(value.code, 'storage_error'); assert.equal(value.message, '关系网络提交或回滚结果未知，禁止自动重试。'); assert.deepEqual(value.bootstrapOutcome, {status: 'unknown', observedRevision: 2n}); assert.equal(requireJsonObject(value.bootstrapProblem).phase, 'importFlag'); assert.equal(requireJsonObject(requireJsonObject(value.bootstrapProblem).cause).kind, 'invalidBinding'); assert.equal(requireJsonObject(requireJsonObject(value.bootstrapProblem).cause).diagnostic, 'fixed_safe_binding_problem'); assert.equal(requireJsonObject(value.bootstrapRollbackError).safeCause, 'bootstrap_transaction_unsettled'); assert.equal(Object.hasOwn(value.bootstrapOutcome, 'revision'), false); assert.equal(Object.hasOwn(value, 'saveOutcome'), false);
});
test('a_typed_maximum_statement_count_is_rejected_before_identity_allocation_or_t1', unix, async t => {
  const fixture = await BootstrapFixture.impossibleCount(t), before = await fixture.snapshot(), error = await failure(() => timeout(fixture.service.readNalBootstrap(fixture.db, fixture.key)));
  assert.equal(error.code, 'plugin_host_response_mismatch'); assert.deepEqual(error.bootstrapOutcome, {status: 'notStarted'}); assert.equal(error.packageKey, fixture.key); assert.ok(error.instanceId !== null && error.requestId !== null); assert.ok(error.exitCode !== null || error.signal !== null); assert.equal(error.cleanupError, null, `safe native cleanup diagnostic: ${String(error)}`); await fixture.assertCleaned(); assert.deepEqual(await fixture.snapshot(), before, 'impossible count entered a write path'); await timeout(fixture.service.shutdown()); await fixture.db.shutdown();
});
