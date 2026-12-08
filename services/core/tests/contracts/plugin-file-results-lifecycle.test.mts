import assert from 'node:assert/strict';
import {test} from 'node:test';
import {isJsonObject} from '@research-assistant/workbench-backend-sdk/json-wire';
import {PluginDataError, PluginDeclaredError} from '../../src/plugin-data/errors.mts';
import {RequestFileLease} from '../../src/plugin-data/file-results/lease.mts';
import {PluginDataError as StatementError} from '../../src/data-interface/plugin-resources.mts';
import type {PluginDataPolicy} from '../../src/storage/plugin-data-policy.mts';
import {WorkerConnection} from '../../src/storage/native-sqlite/worker-connection.mts';
import {WorkerStatement} from '../../src/storage/native-sqlite/worker-cursors.mts';
import {fileFixture} from './plugin-file-results-fixture.mts';

/** Follow existing owned errors rather than inferring a failure from text. */
function contains(cause: unknown, expected: Error, depth = 0): boolean {
  if (cause === expected) return true;
  if (depth > 8 || !(cause instanceof Error)) return false;
  return contains(cause.cause, expected, depth + 1)
    || cause instanceof AggregateError && cause.errors.some((error: unknown) => contains(error, expected, depth + 1));
}

test('retained request owner rejects a new operation before close or SQL admission', async t => {
  const f = await fileFixture(t), before = await f.ping(); assert.ok(isJsonObject(before));
  const lease = await RequestFileLease.create(f.app.catalog, {inputBytes: 1024, outputBytes: 1024});
  f.slot.fileLease = lease;
  const closing = t.mock.method(lease, 'close', async () => {assert.fail('new request must not wait for an old unknown owner');});
  const admission = t.mock.method(f.app.store, 'connection', async () => {assert.fail('new request must not borrow SQL');});
  try {
    await assert.rejects(f.run(), error => error instanceof PluginDataError
      && error.code === 'plugin_file_cleanup_unconfirmed' && error.outcome === 'notStarted');
    assert.equal(closing.mock.callCount(), 0); assert.equal(admission.mock.callCount(), 0);
    assert.equal(f.slot.fileLease, lease);
  } finally {closing.mock.restore(); admission.mock.restore(); await lease.close(); f.slot.fileLease = undefined;}
  const after = await f.ping(); assert.ok(isJsonObject(after)); assert.equal(after.pid, before.pid); assert.equal(after.files, 0);
});

test('confirmed cleanup of a failed initialization clears the same slot owner and permits a later request', async t => {
  const f = await fileFixture(t), before = await f.ping(); assert.ok(isJsonObject(before));
  const create = RequestFileLease.create, initializationFailure = new Error('controlled initialization budget failure');
  const failing = t.mock.method(RequestFileLease, 'create', async (...args: Parameters<typeof RequestFileLease.create>) => {
    const [catalog, budget, publish, check] = args;
    return create(catalog, budget, publish, () => {check?.(); throw initializationFailure;});
  });
  try {await assert.rejects(f.run(), error => error === initializationFailure); assert.equal(f.slot.fileLease, undefined);}
  finally {failing.mock.restore();}
  assert.deepEqual(await f.run(), []); assert.equal(f.slot.fileLease, undefined);
  const after = await f.ping(); assert.ok(isJsonObject(after)); assert.equal(after.pid, before.pid); assert.equal(after.files, 1);
});

for (const refused of [false, true]) test(`${refused ? 'declared failure' : 'committed result'} plus guard release failure keeps both execution and release evidence`, async t => {
  const f = await fileFixture(t), before = await f.ping(); assert.ok(isJsonObject(before));
  const connection = f.app.store.connection.bind(f.app.store), releaseFailure = new Error('controlled released guard diagnostic');
  const restorers: (() => void)[] = [];
  const admission = t.mock.method(f.app.store, 'connection', async (...args: Parameters<typeof f.app.store.connection>) => {
    const guard = await connection(...args), close = guard.close.bind(guard);
    const failing = t.mock.method(guard, 'close', async () => {await close(); throw releaseFailure;});
    restorers.push(() => failing.mock.restore()); return guard;
  });
  try {
    await assert.rejects(f.run(refused ? {mode: 'fail'} : {}), error => {
      assert.ok(error instanceof PluginDataError); assert.equal(error.outcome, 'unknown');
      assert.equal(error.details.executionOutcome, refused ? 'rolledBack' : 'committed');
      assert.ok(contains(error, releaseFailure));
      if (refused) {
        assert.equal(error.code, 'sample_refused'); assert.equal(error.message, 'original refusal');
        assert.ok(error.cause instanceof AggregateError);
        assert.ok(error.cause.errors.some((cause: unknown) => cause instanceof PluginDeclaredError && cause.code === 'sample_refused'));
      } else assert.equal(error.code, 'plugin_data_storage_error');
      return true;
    });
    assert.equal(f.slot.fileLease, undefined);
  } finally {admission.mock.restore(); for (const restore of restorers) restore();}
  const after = await f.ping(); assert.ok(isJsonObject(after)); assert.equal(after.pid, before.pid);
});

test('fileOpen stream and actual statement finalization failures retain both original causes', async t => {
  const f = await fileFixture(t), guard = await f.app.store.connection(), db = guard.raw; await guard.close();
  const prepare = db.prepare.bind(db), source = f.data.statements.get('source'); assert.ok(source);
  const streamFailure = new Error('controlled physical stream failure'), finalizeFailure = new Error('controlled finalized statement failure');
  const restorers: (() => void)[] = [];
  const preparing = t.mock.method(db, 'prepare', async (...args: Parameters<typeof db.prepare>) => {
    const statement = await prepare(...args);
    if (args[0] === source.sql()) {
      assert.ok(statement instanceof WorkerStatement);
      assert.ok(statement.streamTextColumn);
      const streaming = t.mock.method(statement, 'streamTextColumn', async () => {throw streamFailure;});
      const finalize = statement.finalize.bind(statement);
      const finalizing = t.mock.method(statement, 'finalize', async () => {await finalize(); throw finalizeFailure;});
      restorers.push(() => streaming.mock.restore(), () => finalizing.mock.restore());
    }
    return statement;
  });
  try {
    await assert.rejects(f.run(), error => {
      assert.ok(error instanceof PluginDataError && error.outcome === 'rolledBack');
      assert.equal(error.code, 'plugin_data_sql_failed'); assert.ok(error.cause instanceof AggregateError);
      assert.ok(error.cause.errors.includes(finalizeFailure));
      assert.ok(error.cause.errors.some((cause: unknown) => cause instanceof StatementError
        && cause.originalSqlFailure?.message() === streamFailure.message));
      return true;
    });
    assert.equal(f.slot.fileLease, undefined); assert.equal(f.slot.backend?.usable, false);
  } finally {preparing.mock.restore(); for (const restore of restorers) restore();}
});

for (const phase of ['beforeSend', 'awaitingReady', 'terminalFail'] as const) test(`real rollback then diagnostic failure preserves unknown and ${phase} backend ownership`, async t => {
  const f = await fileFixture(t), before = await f.ping(); assert.ok(isJsonObject(before));
  f.expectRecoveryClose();
  const guard = await f.app.store.connection(), db = guard.raw; await guard.close();
  assert.ok(db instanceof WorkerConnection);
  const backend = f.slot.backend; assert.ok(backend);
  const exec = db.exec.bind(db), policy = db.pluginPolicy?.bind(db), send = backend.send.bind(backend); assert.ok(policy);
  const rollbackFailure = new Error('controlled diagnostic after actual rollback'), triggerFailure = new Error(`controlled ${phase} failure`);
  const rollback = t.mock.method(db, 'exec', async (sql: string) => {await exec(sql); if (sql === 'rollback') throw rollbackFailure;});
  const trigger = phase === 'beforeSend'
    ? t.mock.method(db, 'pluginPolicy', async (value: PluginDataPolicy | null) => {if (value !== null) throw triggerFailure; await policy(value);})
    : phase === 'awaitingReady'
      ? t.mock.method(backend, 'send', async (...args: Parameters<typeof backend.send>) => {
        if (args[0].type === 'fileReady') throw triggerFailure; await send(...args);
      }) : undefined;
  try {
    await assert.rejects(f.run(phase === 'terminalFail' ? {mode: 'fail'} : {}), error => {
      assert.ok(error instanceof PluginDataError); assert.equal(error.outcome, 'unknown');
      assert.ok(contains(error, rollbackFailure));
      if (phase !== 'terminalFail') assert.ok(contains(error, triggerFailure));
      else {
        assert.ok(error.cause instanceof AggregateError);
        const declared = error.cause.errors.find((cause: unknown) => cause instanceof PluginDeclaredError);
        assert.ok(declared instanceof PluginDeclaredError);
        assert.equal(declared.code, 'sample_refused'); assert.equal(declared.message, 'original refusal');
        assert.deepEqual(declared.details, {safe: 'retained'});
      }
      return true;
    });
    assert.equal(db.inTransaction, false); assert.equal(f.slot.fileLease, undefined);
    assert.equal(backend.usable, phase !== 'awaitingReady');
  } finally {trigger?.mock.restore(); rollback.mock.restore();}
  if (phase !== 'awaitingReady') {
    const after = await f.ping(); assert.ok(isJsonObject(after)); assert.equal(after.pid, before.pid);
    assert.equal(after.files, phase === 'terminalFail' ? 1 : 0);
  }
});
