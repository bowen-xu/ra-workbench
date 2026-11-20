import {test, type TestContext} from 'node:test';
import assert from 'node:assert/strict';
import {mkdir, mkdtemp, rm} from 'node:fs/promises';
import {join, resolve} from 'node:path';
import {setImmediate, setTimeout} from 'node:timers/promises';
import {WorkerConnection} from '../../services/core/src/storage/native-sqlite/worker-connection.mts';
import {NativeSqliteError} from '../../services/core/src/storage/native-sqlite/types.mts';
import {observeSql} from '../../services/core/src/storage/sql-authorizer.mts';
import {allArrays} from '../../services/core/src/storage/positional-sql.mts';
import {BootstrapResources} from '../../services/core/src/app/bootstrap-resources.mts';
import {sources} from '../../services/core/src/app/core-sources.mts';
import {MIGRATIONS} from '../../services/core/src/storage/migrations.mts';
import {createConversation} from '../../services/core/src/agent/repository/journal.mts';
import {projectionRuntimeFor} from '../../services/core/src/notes/catalog/text-projection.mts';
import {RuntimeEvents} from '../../services/core/src/runtime-events.mts';
import sqlite3 from '@appthreat/sqlite3';
import {sharedCandidateCompleted} from '../../services/core/src/ai/candidate-recovery.mts';

const libraryPath = process.platform === 'darwin' ? '/usr/lib/libsqlite3.dylib' : 'libsqlite3.so.0';
const factory = (filename: string) => WorkerConnection.open(filename, {libraryPath});
async function directory(t: TestContext) {
  const parent = resolve('.tmp/stages-3/core-sql-connection'); await mkdir(parent, {recursive: true});
  const path = await mkdtemp(join(parent, 'store-')); t.after(() => rm(path, {recursive: true, force: true})); return path;
}
const failure = (code: string) => (cause: unknown) => cause instanceof NativeSqliteError && cause.code === code;

test('Core positional reads retain duplicate columns on both physical adapters', {timeout: 30000}, async () => {
  for (const open of [(file: string) => sqlite3.open(file), factory]) {
    const db = await open(':memory:');
    try {
      const statement = await db.prepare('select ?1 as value,?2 as value', {integerMode: 'bigint'});
      try {assert.deepEqual(await allArrays(statement, [7, 9007199254740993n]), [[7n, 9007199254740993n]]);}
      finally {await statement.finalize();}
      assert.equal(await sharedCandidateCompleted(db, '20000000-0000-4000-8000-000000000001'), true);
    } finally {await db.close();}
  }
});

test('one SQL worker retains original scalar closures, positional metadata and exact integers', {timeout: 30000}, async () => {
  await using db = await factory(':memory:');
  db.function('identity', {deterministic: true, innocuous: true, directOnly: false}, (value: unknown) => value);
  db.function('zero', {innocuous: true, directOnly: false}, () => 9007199254740993n);
  await db.exec("pragma trusted_schema=off; create table input(value text check(identity(value)=value)); insert into input values('合成🙂')");
  assert.deepEqual(await db.get('select identity(?) as value,zero() as n', 'a\0b'), {value: 'a\0b', n: 9007199254740993n});
  db.function('blob_size', {}, (value: unknown) => {if (!(value instanceof Uint8Array)) throw new Error('expected BLOB'); return value.buffer.byteLength;});
  const source = Buffer.allocUnsafe(3).fill(7), blob = await db.get<{bytes: Uint8Array; size: number}>('select ?1 as bytes,blob_size(?1) as size', source);
  assert.ok(blob); assert.deepEqual(Array.from(blob.bytes), [7, 7, 7]); assert.equal(blob.bytes.buffer.byteLength, 3); assert.equal(blob.size, 3);
  assert.deepEqual(Array.from(source), [7, 7, 7]);
  const statement = await db.prepare('select ?1 as value, ?2 as value', {integerMode: 'bigint'});
  try {
    assert.equal(statement.readonly, true); assert.equal(statement.parameterCount, 2);
    assert.deepEqual(statement.columns, [{name: 'value'}, {name: 'value'}]);
    assert.deepEqual(await allArrays(statement, [7, 9007199254740993n]), [[7n, 9007199254740993n]]);
  } finally {await statement.finalize();}
  const cause = new Error('synthetic original scalar failure');
  db.function('fails', {}, () => {throw cause;});
  await assert.rejects(db.get('select fails()'), error => failure('SQLITE_ERROR')(error) && error instanceof Error && error.cause === cause);
  assert.deepEqual(await db.get('select identity(value) as value from input'), {value: '合成🙂'});
});

test('worker authorizers count actual BEGIN and FTS callbacks and rollback the same connection', {timeout: 30000}, async () => {
  await using db = await factory(':memory:');
  await db.exec('create table input(id integer primary key,value integer);create virtual table literature_search using fts5(body)');
  const counts = new BigUint64Array(new SharedArrayBuffer(16));
  await observeSql(db, [{action: 22, argument1: 'BEGIN', decision: 'deny', count: {buffer: counts.buffer, index: 0}}]);
  assert.equal(Atomics.load(counts, 0), 0n);
  await assert.rejects(db.transaction(async tx => {await tx.run('insert into input(value) values(1)');}), failure('SQLITE_AUTH'));
  assert.equal(Atomics.load(counts, 0), 1n);
  await observeSql(db, [{action: 18, argument1: 'literature_search', decision: 'deny', count: {buffer: counts.buffer, index: 1}}]);
  await assert.rejects(db.transaction(async tx => {await tx.run('insert into input(value) values(1)'); await tx.run('insert into literature_search values(?)', 'synthetic');}), failure('SQLITE_AUTH'));
  assert.equal(Atomics.load(counts, 1), 1n); assert.equal(db.inTransaction, false);
  await observeSql(db, null); assert.deepEqual(await db.get('select count(*) as count from input'), {count: 0});
  const results = await db.transaction(tx => Promise.all([1, 2, 3].map(value => tx.run('insert into input(value) values(?)', value))), {mode: 'deferred'});
  assert.deepEqual(results.map(result => result.lastID), [1, 2, 3]);
  assert.ok(results.every(result => result.changes === 1));
});

test('an original observation-only READ gate records timeout without introducing a SQL denial', {timeout: 30000}, async () => {
  await using db = await factory(':memory:');
  await db.exec('create table reading_states(zoom real);insert into reading_states values(3.0)');
  const words = new Int32Array(new SharedArrayBuffer(12));
  await observeSql(db, [{action: 20, argument1: 'reading_states', gate: {buffer: words.buffer, entered: 0, released: 1, timedOut: 2, timeoutMs: 15}}]);
  assert.deepEqual(await db.get('select zoom from reading_states'), {zoom: 3});
  assert.equal(Atomics.load(words, 0), 1); assert.equal(Atomics.load(words, 2), 1);
});

test('failed worker scalar registration still closes the physical connection and joins its owner', {timeout: 30000}, async () => {
  const db = await factory(':memory:');
  db.function('invalid\0name', {}, () => 1);
  await assert.rejects(db.get('select 1'), failure('SQLITE_MISUSE'));
  const closing = db.close();
  await assert.rejects(closing, AggregateError);
  assert.equal(db.open, false); assert.equal(db.close(), closing);
});

test('worker query cancellation and page backup keep the physical database usable', {timeout: 30000}, async t => {
  const root = await directory(t), filename = join(root, 'source.sqlite');
  await using db = await factory(filename);
  await db.exec('pragma journal_mode=wal;create table input(value integer);insert into input values(9007199254740993)');
  const query = db.get('with recursive n(x) as (values(0) union all select x+1 from n where x<1000000000) select sum(x) as total from n');
  const cancelled = assert.rejects(query, failure('SQLITE_INTERRUPT'));
  await setTimeout(20); db.interrupt(); await cancelled;
  const copy = join(root, 'snapshot.sqlite'), backup = db.backup(copy);
  try {while (!await backup.step(1)) { /* bounded physical backup pages */ }} finally {await backup.finish();}
  await using reopened = await factory(copy);
  assert.deepEqual(await reopened.get('select value from input'), {value: 9007199254740993n});
  assert.deepEqual(await reopened.get('pragma integrity_check'), {integrity_check: 'ok'});
});

test('the real AppStore migrates, drains a worker read before projection disposal, and reopens its SQL/log pair', {timeout: 60000}, async t => {
  const root = await directory(t);
  const app = {identifier: 'com.bowenxu.research-assistant', isDebugBuild: false, usesDevelopmentData: false,
    appDataDirectory: () => join(root, 'data'), appConfigurationDirectory: () => join(root, 'configuration'), runtimeEvents: new RuntimeEvents(() => undefined)};
  const input = {...sources(), sqlConnectionFactory: factory}, resources = new BootstrapResources();
  let guard: Awaited<ReturnType<Awaited<ReturnType<typeof resources.openStore>>['connection']>> | undefined;
  const words = new Int32Array(new SharedArrayBuffer(12));
  const conversation = '20000000-0000-4000-8000-000000000001';
  try {
    const store = await resources.openStore(app, input); guard = await store.connection();
    assert.ok(guard.raw instanceof WorkerConnection);
    assert.deepEqual(await guard.raw.get('select count(*) as count from schema_migrations'), {count: MIGRATIONS.length});
    assert.deepEqual(await guard.raw.get('select count(*) as count from migration_checksums'), {count: MIGRATIONS.length});
    await createConversation(guard.raw, conversation, 'worker persisted conversation');
    const projection = projectionRuntimeFor(guard.raw);
    await observeSql(guard.raw, [{action: 20, argument1: 'agent_conversations', gate: {buffer: words.buffer, entered: 0, released: 1, timedOut: 2, timeoutMs: 20000}}]);
    const read = guard.raw.get('select title,ra_note_fold_v1(title) as folded from agent_conversations where id=?1', conversation);
    let closed = false, closing: Promise<void> | undefined;
    try {
      assert.notEqual(await Atomics.waitAsync(words, 0, 0, 10000).value, 'timed-out');
      closing = resources[Symbol.asyncDispose]().then(() => {closed = true;});
      await setImmediate(); assert.equal(closed, false); assert.equal(projection.text.fold('LIVE'), 'live');
    } finally {Atomics.store(words, 1, 1); Atomics.notify(words, 1);}
    assert.deepEqual(await read, {title: 'worker persisted conversation', folded: 'worker persisted conversation'});
    await guard.close(); guard = undefined; await closing;
    assert.equal(closed, true); assert.equal(Atomics.load(words, 2), 0);
    assert.throws(() => projection.text.fold('later'), /note_query_runtime_closed/);
  } finally {Atomics.store(words, 1, 1); Atomics.notify(words, 1); await guard?.close(); await resources[Symbol.asyncDispose]();}
  await using reopenedOwner = new BootstrapResources();
  const reopened = await reopenedOwner.openStore(app, input), db = await reopened.connection();
  try {
    assert.deepEqual(await db.raw.get('select title from agent_conversations where id=?1', conversation), {title: 'worker persisted conversation'});
    assert.deepEqual(await db.raw.get('select count(*) as count from schema_migrations'), {count: MIGRATIONS.length});
    assert.equal(db.raw.inTransaction, false);
  } finally {await db.close();}
});
