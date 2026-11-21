import {test, type TestContext} from 'node:test';
import assert from 'node:assert/strict';
import {mkdir, mkdtemp, rm} from 'node:fs/promises';
import {join, resolve} from 'node:path';
import {setImmediate, setTimeout} from 'node:timers/promises';
import {WorkerConnection} from '../../services/core/src/storage/native-sqlite/worker-connection.mts';
import {NativeConnection} from '../../services/core/src/storage/native-sqlite/connection.mts';
import {NativeSqliteError,type Authorization} from '../../services/core/src/storage/native-sqlite/types.mts';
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

function callbackGate() {
  let release!:()=>void;
  return {promise:new Promise<void>(resolve=>{release=resolve;}),release:()=>release()};
}
function callbackReentry(cause:unknown):boolean {
  return cause instanceof NativeSqliteError&&cause.operation==='callback_reentry';
}

test('explicit async scalar waits retain SQLite while external SQL queues and callback reentry is refused',{timeout:30000},async()=>{
  const db=await WorkerConnection.open(':memory:',{libraryPath,integerMode:'bigint'}),entered=callbackGate(),released=callbackGate();
  await db.exec('pragma trusted_schema=off;create table async_input(value integer);create table async_output(value integer);');
  db.asyncFunction('original_waiting_scalar',{innocuous:true,directOnly:false},1,async(value:unknown)=>{
    assert.equal(typeof value,'bigint');entered.release();await released.promise;
    await assert.rejects(db.get('select 1'),callbackReentry);
    assert.throws(()=>db.function('reentry',{},()=>0n),callbackReentry);
    assert.throws(()=>db.close(),callbackReentry);
    assert.ok(typeof value==='bigint');return value+1n;
  });
  await db.exec('create trigger async_result after insert on async_input begin insert into async_output values(original_waiting_scalar(new.value));end;');
  const writing=db.run('insert into async_input values(?)',9007199254740993n);
  try {
    await entered.promise;
    let readFinished=false,closed=false;
    const reading=db.get('select value from async_output').then(value=>{readFinished=true;return value;}),closing=db.close().then(()=>{closed=true;});
    await setImmediate();assert.equal(readFinished,false);assert.equal(closed,false);
    released.release();await writing;assert.deepEqual(await reading,{value:9007199254740994n});await closing;assert.equal(db.open,false);
  }finally{released.release();await writing.catch(()=>undefined);await db.close();}
});

test('the synchronous scalar contract still rejects Promise results and async failures retain their original local cause',{timeout:30000},async()=>{
  const db=await factory(':memory:');
  try {
    db.function('still_synchronous',{},async()=>5n);
    await assert.rejects(db.get('select still_synchronous()'),cause=>cause instanceof NativeSqliteError&&cause.cause instanceof TypeError&&cause.cause.message==='SQLITE_FUNCTION_RESULT_INVALID');
    const original=new Error('private synthetic async callback cause');
    db.asyncFunction('original_async_failure',{},0,async()=>{await setImmediate();throw original;});
    await assert.rejects(db.get('select original_async_failure()'),cause=>{
      assert.ok(cause instanceof NativeSqliteError);assert.equal(cause.cause,original);
      assert.equal(cause.message.includes('private synthetic'),false);assert.equal(JSON.stringify(cause).includes('private synthetic'),false);return true;
    });
    assert.deepEqual(await db.get('select 9 as value'),{value:9});
    assert.throws(()=>db.asyncFunction('invalid_timeout',{},0,()=>0n,0),/SQLITE_WORKER_CALLBACK_TIMEOUT_INVALID/);
    assert.deepEqual(await db.get('select 10 as value'),{value:10});
  }finally{await db.close();}
});

test('dynamic async authorizers preserve native denial, read gates, replacement, ignore and exception identity',{timeout:30000},async()=>{
  const db=await factory(':memory:'),entered=callbackGate(),released=callbackGate();
  try {
    await db.exec("create table original_authorized(value text);insert into original_authorized values('synthetic value');");
    let begins=0;
    db.authorizer(async(context):Promise<Authorization>=>{await setImmediate();if(context.code===22&&context.argument1==='BEGIN'){begins++;return 'deny';}return 'allow';});
    await assert.rejects(db.transaction(async tx=>{await tx.run("insert into original_authorized values('must not write')");}),failure('SQLITE_AUTH'));assert.equal(begins,1);
    let gateSeen=false;
    db.authorizer(async(context):Promise<Authorization>=>{
      if(context.code===20&&context.argument1==='original_authorized'&&!gateSeen){gateSeen=true;entered.release();await released.promise;await assert.rejects(db.get('select 1'),callbackReentry);}
      return context.code===20&&context.argument1==='original_authorized'&&context.argument2==='value'?'ignore':'allow';
    });
    const reading=db.get('select value from original_authorized');
    try{await entered.promise;released.release();assert.deepEqual(await reading,{value:null});}finally{released.release();await reading.catch(()=>undefined);}
    const original=new Error('private synthetic authorizer cause');
    db.authorizer(async(context):Promise<Authorization>=>{if(context.code===20){await setImmediate();throw original;}return 'allow';});
    await assert.rejects(db.get('select value from original_authorized'),cause=>cause instanceof NativeSqliteError&&cause.code==='SQLITE_AUTH'&&cause.cause===original);
    db.authorizer(null);assert.deepEqual(await db.get('select value from original_authorized'),{value:'synthetic value'});
    await observeSql(db,[{action:22,argument1:'BEGIN',decision:'deny'}]);await assert.rejects(db.exec('begin'),failure('SQLITE_AUTH'));
    await observeSql(db,null);assert.deepEqual(await db.get('select count(*) as count from original_authorized'),{count:1});
  }finally{released.release();await db.close();}
});

test('callback deadlines cannot substitute a stale reply or confirm close before accepted Node callbacks settle',{timeout:30000},async()=>{
  const db=await factory(':memory:'),entered=callbackGate(),released=callbackGate(),secondEntered=callbackGate(),secondReleased=callbackGate(),held=callbackGate();let calls=0;
  db.asyncFunction('original_callback_deadline',{},0,async()=>{
    const call=++calls;
    if(call===1){entered.release();await released.promise;}else{secondEntered.release();await secondReleased.promise;}
    return BigInt(call);
  },1000);
  const first=db.get('select original_callback_deadline() as value');
  try {
    await entered.promise;await assert.rejects(first,cause=>cause instanceof NativeSqliteError);
    const second=db.get('select original_callback_deadline() as value');await secondEntered.promise;
    released.release();await setImmediate();secondReleased.release();assert.deepEqual(await second,{value:2});
    const started=callbackGate();
    db.asyncFunction('original_close_deadline',{},0,async()=>{started.release();await held.promise;return 3n;},1000);
    const third=db.get('select original_close_deadline() as value');await started.promise;await assert.rejects(third,cause=>cause instanceof NativeSqliteError);
    let closed=false;const closing=db.close().then(()=>{closed=true;});await setImmediate();assert.equal(closed,false);
    held.release();await closing;assert.equal(db.open,false);
  }finally{released.release();secondReleased.release();held.release();await first.catch(()=>undefined);await db.close();}
});

test('physical commit vetoes retain SQLite extended errors, rollback notifications and hook replacement', {timeout: 30000}, async () => {
  for (const open of [(file: string) => NativeConnection.open(file, {libraryPath}), factory]) {
    await using db = await open(':memory:');
    await db.exec('create table hooked(id integer primary key,value integer)');
    const events: string[] = [];
    db.commitHook(() => {events.push('commit'); return true;});
    db.rollbackHook(() => {events.push('rollback');});
    await db.exec('begin;insert into hooked values(1,10)');
    await assert.rejects(db.exec('commit'), cause => cause instanceof NativeSqliteError && cause.errno === 531);
    assert.deepEqual(events, ['commit', 'rollback']); assert.equal(db.inTransaction, false);
    assert.deepEqual(await db.get('select count(*) as count from hooked'), {count: 0});
    db.commitHook(() => {events.push('replacement'); return false;});
    await db.run('insert into hooked values(2,20)');
    db.commitHook(null); db.rollbackHook(null);
    await db.exec('begin;insert into hooked values(3,30);rollback');
    assert.deepEqual(events, ['commit', 'rollback', 'replacement']);
    assert.deepEqual(await db.all('select id from hooked'), [{id: 2}]);
  }
});

test('physical update notifications retain exact rowids, trigger writes and original SQLite exclusions', {timeout: 30000}, async () => {
  for (const open of [(file: string) => NativeConnection.open(file, {libraryPath}), factory]) {
    await using db = await open(':memory:');
    await db.exec('create table hooked(id integer primary key,value integer);create table audit(id integer primary key);create table no_rowid(id integer primary key) without rowid;create trigger track after insert on hooked begin insert into audit values(new.id);end;');
    const events: unknown[] = [];
    db.updateHook((action, database, table, rowid) => {events.push([action, database, table, rowid]);});
    await db.run('insert into hooked values(?,10)', 9007199254740993n);
    await db.exec('update hooked set value=20;delete from hooked where value=20;insert into no_rowid values(1)');
    assert.deepEqual(events, [
      ['insert', 'main', 'hooked', 9007199254740993n], ['insert', 'main', 'audit', 9007199254740993n],
      ['update', 'main', 'hooked', 9007199254740993n], ['delete', 'main', 'hooked', 9007199254740993n],
    ]);
    db.updateHook(null); await db.exec('insert into hooked values(1,10)'); assert.equal(events.length, 4);
  }
});

test('hook exceptions retain their owner identity without inventing rollback for notification failures', {timeout: 30000}, async () => {
  for (const open of [(file: string) => NativeConnection.open(file, {libraryPath}), factory]) {
    await using db = await open(':memory:');
    await db.exec('create table hooked(id integer primary key)');
    const commitCause = new Error('synthetic commit cause'), updateCause = new Error('synthetic update cause'), rollbackCause = new Error('synthetic rollback cause');
    db.commitHook(() => {throw commitCause;});
    db.rollbackHook(() => {throw rollbackCause;});
    await assert.rejects(db.run('insert into hooked values(1)'), cause => cause instanceof NativeSqliteError && cause.errno === 531 && cause.cause === commitCause);
    db.commitHook(null); db.rollbackHook(null);
    db.updateHook(() => {throw updateCause;});
    await assert.rejects(db.run('insert into hooked values(2)'), cause => cause === updateCause);
    db.updateHook(null);
    assert.equal(db.inTransaction, false); assert.deepEqual(await db.all('select id from hooked'), [{id: 2}]);
    db.rollbackHook(() => {throw rollbackCause;});
    await db.exec('begin;insert into hooked values(3)');
    await assert.rejects(db.exec('rollback'), cause => cause === rollbackCause);
    db.rollbackHook(null); assert.equal(db.inTransaction, false);
    assert.deepEqual(await db.all('select id from hooked'), [{id: 2}]);
  }
});

test('async update and commit hooks retain the physical statement, callback reentry fence and queued SQL', {timeout: 30000}, async () => {
  const db = await factory(':memory:'), entered = callbackGate(), released = callbackGate();
  let writing: Promise<unknown> | undefined;
  try {
    await db.exec('create table hooked(id integer primary key)');
    const events: string[] = [];
    db.updateHook(async () => {
      events.push('update'); entered.release(); await released.promise;
      await assert.rejects(db.get('select 1'), callbackReentry);
      assert.throws(() => db.commitHook(null), callbackReentry);
    });
    db.commitHook(async () => {await setImmediate(); events.push('commit'); return false;});
    writing = db.run('insert into hooked values(1)'); await entered.promise;
    let read = false; const reading = db.get('select count(*) as count from hooked').then(value => {read = true; return value;});
    await setImmediate(); assert.equal(read, false); assert.deepEqual(events, ['update']);
    released.release(); await writing; assert.deepEqual(await reading, {count: 1});
    assert.deepEqual(events, ['update', 'commit']);
  } finally {released.release(); await writing?.catch(() => undefined); await db.close();}
});

test('commit hook deadlines veto the actual commit and close still drains the accepted Node callback', {timeout: 30000}, async () => {
  const db = await factory(':memory:'), entered = callbackGate(), released = callbackGate();
  try {
    await db.exec('create table hooked(id integer primary key)');
    db.commitHook(async () => {entered.release(); await released.promise; return false;}, 1000);
    const writing = db.run('insert into hooked values(1)'); await entered.promise;
    await assert.rejects(writing, cause => cause instanceof NativeSqliteError && cause.errno === 531 && cause.cause instanceof Error && cause.cause.message === 'SQLITE_WORKER_SCALAR_TIMEOUT');
    assert.equal(db.inTransaction, false);
    db.commitHook(null); assert.deepEqual(await db.get('select count(*) as count from hooked'), {count: 0});
    let closed = false; const closing = db.close().then(() => {closed = true;});
    await setImmediate(); assert.equal(closed, false); released.release(); await closing;
  } finally {released.release(); await db.close();}
});
