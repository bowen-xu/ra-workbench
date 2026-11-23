import {test, type TestContext} from 'node:test';
import assert from 'node:assert/strict';
import {mkdir, mkdtemp, rm, stat} from 'node:fs/promises';
import {join, resolve} from 'node:path';
import {setImmediate, setTimeout} from 'node:timers/promises';
import {Worker} from 'node:worker_threads';
import {NativeConnection} from '../../services/core/src/storage/native-sqlite/connection.mts';
import {NativeSqliteError} from '../../services/core/src/storage/native-sqlite/types.mts';
import {openNoteProjectionRuntime} from '../../services/core/src/notes/catalog/node-runtime.mts';
import {registerProjectionFunctions} from '../../services/core/src/notes/projection-functions.mts';
import {registerFunctions} from '../../services/core/src/storage/schema-compat.mts';
import {register as registerIdentity, journalOperationId} from '../../services/core/src/data-interface/operation-identity.mts';
import {register as registerValues} from '../../services/core/src/data-interface/value-functions.mts';
import {Account} from '@research-assistant/data-runtime';

// An explicit capability-test resource, not the production library selection.
const libraryPath = process.platform === 'darwin' ? '/usr/lib/libsqlite3.dylib' : 'libsqlite3.so.0';
function deferred<T>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  const promise = new Promise<T>(yes => {resolve = yes;});
  return {promise, resolve};
}
async function fixture(t: TestContext) {
  const parent = resolve('.tmp/stages-3/native-sqlite-adapter'); await mkdir(parent, {recursive: true});
  const directory = await mkdtemp(join(parent, 'connection-'));
  const filename = join(directory, 'core.sqlite');
  const db = await NativeConnection.open(filename, {libraryPath});
  t.after(async () => {try {await db.close();} finally {await rm(directory, {recursive: true, force: true});}});
  return {db, filename, directory};
}
const code = (expected: string) => (cause: unknown) => cause instanceof NativeSqliteError && cause.code === expected;

test('native connection binds typed SQLite values, cursor resets and preserves byte and integer fidelity', {timeout: 30000}, async t => {
  const {db, filename} = await fixture(t);
  await db.exec('pragma journal_mode=wal; create table input(id integer primary key, text_value text, blob_value blob, real_value real)');
  const id = 9007199254740993n, text = '合成🙂\0文献�', bytes = Buffer.from([0, 255, 42]);
  assert.deepEqual(await db.run('insert into input values (?1,?2,?3,?4)', [id, text, bytes, 3.5]), {lastID: id, changes: 1});
  assert.deepEqual(await db.get('select * from input where id=:id', {id}), {id, text_value: text, blob_value: bytes, real_value: 3.5});
  assert.deepEqual(await db.get('select typeof(?1) as kind, length(?1) as size, ?2 as empty', Buffer.alloc(0), ''), {kind: 'blob', size: 0, empty: ''});
  assert.deepEqual(await db.get('select ?1 as n, ?2 as flag', undefined, true), {n: null, flag: 1});
  const statement = await db.prepare('select text_value from input where id=?1');
  await statement.bind(id);
  assert.deepEqual(statement.columns, [{name: 'text_value'}]);
  assert.deepEqual(await statement.get({rowMode: 'array'}), [text]);
  assert.equal(await statement.get(), undefined);
  await statement.reset(); assert.deepEqual(await statement.get(), {text_value: text});
  await statement.finalize(); await assert.rejects(statement.get(), code('SQLITE_MISUSE'));
  await assert.rejects(db.get('select cast(x\'ff\' as text)'), cause => code('SQLITE_MISMATCH')(cause) && cause instanceof NativeSqliteError && cause.operation === 'invalid_column_type');
  await assert.rejects(db.get('select ?1', 1n << 63n), /SQLITE_INTEGER_OUT_OF_RANGE/);
  await assert.rejects(db.get('select ?1, ?2', 1), code('SQLITE_RANGE'));
  await db.close();
  const reopened = await NativeConnection.open(filename, {libraryPath, readonly: true, integerMode: 'bigint'});
  try {
    assert.deepEqual(await reopened.get('select id,text_value,blob_value,typeof(real_value) as kind from input'), {id, text_value: text, blob_value: bytes, kind: 'real'});
    await assert.rejects(reopened.exec('delete from input'), code('SQLITE_READONLY'));
  } finally {await reopened.close();}
});

test('native connection invokes original-style innocuous callbacks and fails closed on callback exceptions', {timeout: 30000}, async t => {
  const {db} = await fixture(t);
  db.function('identity', {deterministic: true, innocuous: true, directOnly: false}, (value: unknown) => value);
  db.function('zero', {innocuous: true, directOnly: false}, () => 9007199254740993n);
  await db.exec('pragma trusted_schema=off; create table input(value text check(identity(value)=value)); insert into input values(\'synthetic\')');
  assert.deepEqual(await db.get('select zero() as n, identity(?) as value', 'a\0b'), {n: 9007199254740993n, value: 'a\0b'});
  const original = new Error('synthetic callback cause');
  db.function('fails', {}, () => {throw original;});
  await assert.rejects(db.get('select fails()'), cause => code('SQLITE_ERROR')(cause) && cause instanceof Error && cause.cause === original);
  db.authorizer(context => {if (context.code === 20) throw original; return 'allow';});
  await assert.rejects(db.get('select value from input'), cause => code('SQLITE_AUTH')(cause) && cause instanceof Error && cause.cause === original);
  db.authorizer(null);
  assert.deepEqual(await db.get('select value from input'), {value: 'synthetic'});
  db.function('reentry', {}, () => {db.exec('select 1'); return 1;});
  await assert.rejects(db.get('select reentry()'), cause => code('SQLITE_ERROR')(cause) && cause instanceof Error && cause.cause instanceof NativeSqliteError && cause.cause.operation === 'callback_reentry');
  assert.deepEqual(await db.get('select 1 as resumed'), {resumed: 1});
});

test('transaction admission retains one connection through awaited operations, rollback and queued close', {timeout: 30000}, async t => {
  const {db} = await fixture(t); await db.exec('create table input(value integer)');
  const entered = deferred<void>(), release = deferred<void>();
  const transaction = db.transaction(async tx => {
    await tx.run('insert into input values(1)'); entered.resolve(); await release.promise;
    await tx.run('insert into input values(2)');
  });
  await entered.promise;
  let readDone = false, closed = false;
  const read = db.all('select value from input order by value').then(value => {readDone = true; return value;});
  const closing = db.close().then(() => {closed = true;});
  try {await setImmediate(); assert.equal(readDone, false); assert.equal(closed, false); await assert.rejects(db.exec('select 1'), code('SQLITE_MISUSE'));}
  finally {release.resolve();}
  await transaction; assert.deepEqual(await read, [{value: 1}, {value: 2}]); await closing;
  assert.equal(closed, true); assert.equal(db.open, false);
});

test('real authorizer counts BEGIN and FTS on the physical connection, with replacement and rollback', {timeout: 30000}, async t => {
  const {db} = await fixture(t);
  await db.exec('create table input(value integer); create virtual table literature_search using fts5(body)');
  const counts = new BigUint64Array(new SharedArrayBuffer(16));
  db.authorizer(context => {if (context.code === 22 && context.argument1 === 'BEGIN') {Atomics.add(counts, 0, 1n); return 'deny';} return 'allow';});
  await assert.rejects(db.transaction(async tx => {await tx.run('insert into input values(1)');}), code('SQLITE_AUTH'));
  assert.equal(Atomics.load(counts, 0), 1n);
  db.authorizer(context => {if (context.code === 18 && context.argument1 === 'literature_search') {Atomics.add(counts, 1, 1n); return 'deny';} return 'allow';});
  await assert.rejects(db.transaction(async tx => {await tx.run('insert into input values(2)'); await tx.run('insert into literature_search values(?)', 'synthetic');}), code('SQLITE_AUTH'));
  assert.equal(Atomics.load(counts, 1), 1n);
  db.authorizer(null);
  assert.deepEqual(await db.get('select count(*) as count from input'), {count: 0});
  assert.equal(db.inTransaction, false);
  await db.run('insert into input values(?)', 3);
  assert.deepEqual(await db.get('select value from input'), {value: 3});
});

test('worker-owned connection drains an authorized read and its cursors before physical close', {timeout: 30000}, async t => {
  const words = new Int32Array(new SharedArrayBuffer(12));
  const worker = new Worker(new URL('./native-sqlite-owner.worker.mts', import.meta.url), {workerData: {libraryPath, buffer: words.buffer}});
  const exited = new Promise<number>(resolve => worker.once('exit', resolve));
  const outcome = new Promise<unknown>((resolve, reject) => {worker.once('message', resolve); worker.once('error', reject);});
  t.after(async () => {Atomics.store(words, 1, 1); Atomics.notify(words, 1); await worker.terminate(); await exited;});
  try {assert.notEqual(await Atomics.waitAsync(words, 0, 0, 10000).value, 'timed-out'); assert.equal(Atomics.load(words, 0), 1); await setImmediate(); assert.equal(Atomics.load(words, 2), 0);}
  finally {Atomics.store(words, 1, 1); Atomics.notify(words, 1);}
  assert.deepEqual(await outcome, {row: {zoom: 3}, closed: true}); assert.equal(await exited, 0); assert.equal(Atomics.load(words, 2), 0);
});

test('native interrupt cancels an active statement and leaves the same connection usable', {timeout: 30000}, async t => {
  const {db} = await fixture(t);
  const query = db.get('with recursive n(x) as (values(0) union all select x+1 from n where x<1000000000) select sum(x) as total from n');
  const rejected = assert.rejects(query, code('SQLITE_INTERRUPT'));
  await setTimeout(20); db.interrupt(); await rejected;
  assert.deepEqual(await db.get('select 1 as resumed'), {resumed: 1});
});

test('physical backup survives WAL reopen and close releases unfinished backup ownership', {timeout: 30000}, async t => {
  const {db, directory} = await fixture(t);
  await db.exec('pragma journal_mode=wal; create table input(value integer); insert into input values(9007199254740993)');
  const filename = join(directory, 'backup.sqlite'), backup = db.backup(filename);
  try {while (!await backup.step(1)) { /* original bounded page-copy contract */ }} finally {await backup.finish();}
  const copied = await NativeConnection.open(filename, {libraryPath});
  try {assert.deepEqual(await copied.get('select value from input'), {value: 9007199254740993n}); assert.deepEqual(await copied.get('pragma integrity_check'), {integrity_check: 'ok'});}
  finally {await copied.close();}
  const interrupted = db.backup(join(directory, 'unfinished.sqlite'));
  assert.equal(await interrupted.step(1), false);
  await db.close(); await interrupted.finish();
  assert.equal(db.backups.size, 0); assert.equal(db.open, false);
});

test('native backup peer shares the extent account and reconciles destination growth', {timeout: 30000}, async t => {
  const parent = resolve('.tmp/stages-3/native-sqlite-adapter'), directory = await mkdtemp(join(parent, 'backup-account-'));
  const filename = join(directory, 'source.sqlite'), destination = join(directory, 'destination.sqlite');
  const account = await Account.inventoryFiles([filename, filename + '-wal', filename + '-shm'], 16n * 1024n * 1024n, 1024n * 1024n);
  const db = await NativeConnection.open(filename, {libraryPath, extentAccount: account});
  t.after(async () => {try {await db.close();} finally {await rm(directory, {recursive: true, force: true});}});
  await db.exec('pragma journal_mode=wal; create table input(value text)'); await db.run('insert into input values(?)', 'backup account');
  const backup = db.backup(destination);
  try {while (!await backup.step(1)) { /* bounded physical copy */ }} finally {await backup.finish();}
  const bytes = BigInt((await stat(destination)).size);
  assert.ok(bytes > 0n);
  assert.ok(account.usage().managedFileExtentBytes >= bytes);
  assert.ok(account.usage().managedFiles >= 2);
});

test('close inside a transaction rejects without deadlocking or consuming the connection', {timeout: 30000}, async t => {
  const {db} = await fixture(t);
  await db.transaction(async tx => {
    await assert.rejects(tx.close(), cause => code('SQLITE_MISUSE')(cause) && cause instanceof NativeSqliteError && cause.operation === 'close_inside_operation');
    assert.deepEqual(await tx.get('select 1 as retained'), {retained: 1});
  });
  assert.equal(db.inTransaction, false); assert.equal(db.open, true);
});

test('concurrent children of one transaction retain their own physical mutation results', {timeout: 30000}, async t => {
  const {db} = await fixture(t); await db.exec('create table input(id integer primary key,value integer)');
  const results = await db.transaction(tx => Promise.all(Array.from({length: 12}, (_, index) => tx.run('insert into input(value) values(?)', index))));
  assert.deepEqual(results.map(result => result.lastID), Array.from({length: 12}, (_, index) => index + 1));
  assert.ok(results.every(result => result.changes === 1));
  assert.deepEqual(await db.get('select count(*) as count,sum(value) as total from input'), {count: 12, total: 66});
});

test('the original Core scalar producers run on this connection with trusted_schema disabled', {timeout: 30000}, async t => {
  const {db} = await fixture(t);
  using runtime = await openNoteProjectionRuntime();
  try {
    registerProjectionFunctions(db, runtime); registerFunctions(db); registerIdentity(db); await registerValues(db);
    await db.exec("pragma trusted_schema=off; create table input(value text check(data_text_char_count_v1(value)>0)); insert into input values('SYNTHETIC'); create view projected as select ra_note_fold_v1(value) as folded, ra_note_sort_key_v1(value) as sort_key, ra_note_utc_millis_v1('2026-11-20T00:00:00Z') as milliseconds from input");
    assert.deepEqual(await db.get('select folded,typeof(sort_key) as kind,milliseconds from projected'), {folded: 'synthetic', kind: 'blob', milliseconds: 1795132800000});
    assert.deepEqual(await db.get('select data_text_prefix_v1(?,?) as prefix, ra_writing_note_title_v1(?) as title', '合成🙂文本', 3n, 'paper/chapter.ranote'), {prefix: '合成🙂', title: 'chapter'});
    const conversation = '11111111-1111-4111-8111-111111111111', batch = '22222222-2222-4222-8222-222222222222';
    assert.deepEqual(await db.get('select data_journal_operation_id(?,?) as identity', conversation, batch), {identity: journalOperationId(conversation, batch)});
    const count = new BigUint64Array(new SharedArrayBuffer(8));
    db.authorizer(context => {if (context.code === 20 && context.argument1 === 'input') Atomics.add(count, 0, 1n); return 'allow';});
    assert.deepEqual(await db.get('select folded from projected'), {folded: 'synthetic'});
    assert.ok(Atomics.load(count, 0) > 0n);
  } finally {await db.close();}
});
