import test from 'node:test';
import assert from 'node:assert/strict';
import {setImmediate} from 'node:timers/promises';
import {createConcurrency} from '../original/runtime-plugins/writing-projects/concurrency-original-node.mts';
import {Gate} from '../original/runtime-plugins/writing-projects/retained-file-original-fixture.mts';
import {createPreparationConcurrency} from '../original/agent/writing-submission-original/prepare-model-retention-original-node.mts';
import {WorkerConnection} from '../../src/storage/native-sqlite/worker-connection.mts';
import {NativeSqliteError} from '../../src/storage/native-sqlite/types.mts';
import {waitOwned} from '../../src/runtime-plugins/native/owned-task.mts';
import {WorkerRetention} from '../../src/agent/repository/catalog/worker-retention.mts';

const runtime = createConcurrency();
const libraryPath = process.platform === 'darwin' ? '/usr/lib/libsqlite3.dylib' : 'libsqlite3.so.0';
const within = <T,>(pending: Promise<T>) => runtime.timeout(5000, pending);

test('original channels preserve FIFO and undefined values and remove canceled receivers', async () => {
  const [send, receive] = runtime.channel<number | undefined>();
  send.send(undefined); send.send(1);
  assert.equal(await receive.recv(), undefined); assert.equal(await receive.recv(), 1);
  const controller = new AbortController(), reason = new Error('synthetic receiver left');
  const first = receive.recv(), canceled = receive.recv(controller.signal), third = receive.recv();
  controller.abort(reason); await assert.rejects(canceled, cause => cause === reason);
  send.send(2); send.send(3);
  assert.deepEqual(await within(Promise.all([first, third])), [2, 3]);
  await assert.rejects(receive.recv(controller.signal), cause => cause === reason);
  send.send(4); assert.equal(await within(receive.recv()), 4);
});

test('a channel receive deadline removes only its own waiter', async () => {
  const [send, receive] = runtime.channel<string>();
  await assert.rejects(receive.recvTimeout(10), cause => runtime.isElapsed(cause));
  send.send('after timeout'); assert.equal(await within(receive.recv()), 'after timeout');
  const controller = new AbortController(), reason = new Error('outer receive stopped');
  const pending = receive.recvTimeout(5000, controller.signal);
  controller.abort(reason); await assert.rejects(pending, cause => cause === reason);
  send.send('after abort'); assert.equal(await within(receive.recv()), 'after abort');
});

test('the original broadcast gate releases all waiters and stays open without blocking Node', async () => {
  const gate = new Gate(), controller = new AbortController(), reason = new Error('gate observer left');
  const first = gate.wait(), second = gate.wait(), canceled = gate.wait(controller.signal);
  controller.abort(reason); await assert.rejects(canceled, cause => cause === reason);
  await runtime.yieldNow(); gate.releaseAll();
  await within(Promise.all([first, second, gate.wait()]));
  await assert.rejects(gate.wait(controller.signal), cause => cause === reason);
});

test('task adapters cancel before start and preserve explicit panic and domain error identities', async () => {
  let started = false;
  const canceled = runtime.spawn(async () => {started = true;});
  canceled.abort(); await assert.rejects(canceled.join(), cause => runtime.isCancelled(cause));
  await setImmediate(); assert.equal(started, false); assert.equal(canceled.isFinished(), true);
  await assert.rejects(runtime.spawn(async () => runtime.panic('synthetic panic')).join(), cause => runtime.isPanic(cause));
  const original = new Error('synthetic ordinary failure');
  await assert.rejects(runtime.spawn(async () => {throw original;}).join(), cause => cause === original && !runtime.isPanic(cause));
});

test('canceling a task observer preserves actual work until its explicit gate releases', async () => {
  const [entered, started] = runtime.channel<void>(), [release, released] = runtime.channel<void>();
  const [completed, completion] = runtime.channel<void>();
  let settled = false;
  const task = runtime.spawnBlocking(async () => {
    entered.send(undefined); await released.recv(); settled = true; completed.send(undefined);
  });
  try {
    await within(started.recv()); task.abort();
    await assert.rejects(task.join(), cause => runtime.isCancelled(cause));
    assert.equal(settled, false); assert.equal(task.isFinished(), false);
  } finally {release.send(undefined); await within(completion.recv());}
  await setImmediate(); assert.equal(settled, true); assert.equal(task.isFinished(), true);
});

test('preparation scalars keep UTF8 flags, exact i64 reads and real SQL work after observer cancellation', async () => {
  await using db = await WorkerConnection.open(':memory:', {libraryPath});
  const preparation = createPreparationConcurrency(), gate = new Gate();
  const [entered, started] = runtime.channel<void>();
  preparation.scalarFunction(db, 'original_model_gate', 1, 'utf8', async args => {
    entered.send(undefined); await gate.wait(); return args.integer(0);
  });
  await db.exec('create table original_providers(enabled integer);insert into original_providers values(9007199254740993);create view original_model_settings as select original_model_gate(enabled) as enabled from original_providers');
  const physical = db.get('select enabled from original_model_settings');
  const observer = runtime.spawn(() => physical);
  try {
    await within(started.recv()); observer.abort();
    await assert.rejects(observer.join(), cause => runtime.isCancelled(cause));
    let queried = false;
    const queued = db.get('select 7 as next').then(value => {queried = true; return value;});
    await setImmediate(); assert.equal(queried, false);
    gate.releaseAll();
    assert.deepEqual(await within(physical), {enabled: 9007199254740993n});
    assert.deepEqual(await within(queued), {next: 7});
  } finally {gate.releaseAll(); await physical;}
});

test('original finite authorizers preserve actual insert denial and transaction rollback', async () => {
  await using db = await WorkerConnection.open(':memory:', {libraryPath});
  await db.exec('create table original_allowed(value integer);create table original_blocked(value integer)');
  const seen: string[] = [];
  runtime.authorizer(db, async action => {
    await setImmediate();
    if (action.kind === 'transaction') seen.push(action.operation);
    if (action.kind === 'insert') {seen.push(action.tableName); if (action.tableName === 'original_blocked') return 'deny';}
    return 'allow';
  });
  await assert.rejects(db.transaction(async tx => {
    await tx.run('insert into original_allowed values(1)');
    await tx.run('insert into original_blocked values(2)');
  }), cause => cause instanceof NativeSqliteError && cause.code === 'SQLITE_AUTH');
  assert.deepEqual(seen, ['begin', 'original_allowed', 'original_blocked', 'rollback']);
  assert.equal(db.inTransaction, false);
  db.authorizer(null);
  assert.deepEqual(await db.get('select count(*) as n from original_allowed'), {n: 0});
});

test('preparation integer decoding rejects fractional SQL values without losing its local cause', async () => {
  await using db = await WorkerConnection.open(':memory:', {libraryPath});
  createPreparationConcurrency().scalarFunction(db, 'original_integer', 1, 'utf8', args => args.integer(0));
  await assert.rejects(db.get('select original_integer(1.5)'), cause => cause instanceof NativeSqliteError
    && cause.cause instanceof TypeError && cause.cause.message === 'SQLITE_INTEGER_REQUIRED');
  assert.deepEqual(await db.get('select original_integer(-9007199254740993) as value'), {value: -9007199254740993n});
});

test('an already canceled observer still observes late rejection of accepted work', async () => {
  const controller = new AbortController(), reason = new Error('observer already left');
  const [release, released] = runtime.channel<void>();
  const original = new Error('synthetic accepted work failure');
  const pending = (async () => {await released.recv(); throw original;})();
  controller.abort(reason);
  await assert.rejects(waitOwned(pending, controller.signal), cause => cause === reason);
  release.send(undefined);
  // node:test treats an unobserved accepted rejection as a test failure.
  await setImmediate();
});

test('retained work releases exactly once after cancellation during its synchronous start', async () => {
  const controller = new AbortController(), reason = new Error('observer left during start');
  const [release, released] = runtime.channel<void>(), [closed, closing] = runtime.channel<void>();
  let closes = 0, started = 0;
  await using owner = new WorkerRetention({async [Symbol.asyncDispose]() {closes++; closed.send(undefined);}});
  const pending = owner.spawn(async () => {
    started++; controller.abort(reason); await released.recv();
    throw new Error('synthetic retained work rejection');
  }, controller.signal);
  await assert.rejects(pending, cause => cause === reason);
  await owner[Symbol.asyncDispose](); assert.equal(closes, 0);
  release.send(undefined); await within(closing.recv()); await setImmediate();
  assert.equal(started, 1); assert.equal(closes, 1);
  assert.throws(() => owner.spawn(() => {started++;}, controller.signal), cause => cause === reason);
  assert.equal(started, 1);
});
