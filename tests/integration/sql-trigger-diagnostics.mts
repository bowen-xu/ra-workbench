import assert from 'node:assert/strict';
import {test} from 'node:test';
import {NativeConnection} from '../../services/core/src/storage/native-sqlite/connection.mts';
import {WorkerConnection} from '../../services/core/src/storage/native-sqlite/worker-connection.mts';
import {NativeSqliteError} from '../../services/core/src/storage/native-sqlite/types.mts';
import {decodeFailure} from '../../services/core/src/storage/native-sqlite/worker-protocol.mts';
import {sources} from '../../services/core/src/app/core-sources.mts';
import {staticSqlErrorMessages, sqlErrorMessages} from '../../services/core/src/storage/sql-error-messages.mts';
import {OriginalSqlFailure} from '../../services/core/src/data-interface/original-sql-failure.mts';

const libraryPath = process.platform === 'darwin' ? '/usr/lib/libsqlite3.dylib' : 'libsqlite3.so.0';
const reason = "synthetic owner's fixed failure";
for (const Connection of [NativeConnection, WorkerConnection]) {
  test(`${Connection.name} retains the fixed RESTRICT reason for the original foreign-key decision`, async () => {
    await using db = await Connection.open(':memory:', {libraryPath});
    await db.exec('pragma foreign_keys=on;create table parent(id primary key);create table child(id references parent(id) on delete restrict);insert into parent values(1);insert into child values(1);');
    await assert.rejects(db.run('delete from parent where id=1'), (cause: unknown) => {
      assert.ok(cause instanceof NativeSqliteError);
      assert.equal(cause.errno, 1811); assert.equal(cause.triggerMessage, 'FOREIGN KEY constraint failed');
      const owned = OriginalSqlFailure.capture(cause);
      assert.equal(owned.message(), 'FOREIGN KEY constraint failed'); assert.equal(owned.toJSON(), undefined);
      return true;
    });
    assert.deepEqual(await db.get('select count(*) as count from parent'), {count: 1});
    assert.equal(db.inTransaction, false);
  });
  test(`${Connection.name} preserves declared RAISE reasons through exec, prepared writes and rollback`, async () => {
    await using db = await Connection.open(':memory:', {libraryPath, errorMessages: [reason]});
    await db.exec("create table input(value text); create trigger stop before insert on input begin select raise(abort,'synthetic owner''s fixed failure'); end;");
    const expected = (cause: unknown) => {
      assert.ok(cause instanceof NativeSqliteError);
      assert.equal(cause.code, 'SQLITE_CONSTRAINT'); assert.equal(cause.errno, 1811);
      assert.equal(cause.triggerMessage, reason); assert.ok(cause.message.includes(reason)); return true;
    };
    await assert.rejects(db.exec("insert into input values('not in error')"), expected);
    const statement = await db.prepare('insert into input values(?)');
    try {await assert.rejects(db.transaction(() => statement.run('synthetic bound body')), expected);}
    finally {await statement.finalize();}
    assert.equal(db.inTransaction, false);
    assert.deepEqual(await db.get('select count(*) as n from input'), {n: 0});
    await db.exec("drop trigger stop; create trigger stop before insert on input begin select raise(abort,'registered later'); end;");
    await db.declareErrorMessages(['registered later']);
    await assert.rejects(db.run('insert into input values(?)', 'body'), /registered later/u);
  });

  test(`${Connection.name} withholds undeclared literals, dynamic row values and SQL input`, async () => {
    await using db = await Connection.open(':memory:', {libraryPath, errorMessages: [reason]});
    await db.exec("create table input(value text); create trigger stop before insert on input begin select raise(abort,new.value); end;");
    for (const value of ['synthetic-private-row', reason + ' private suffix', 'private prefix ' + reason]) {
      await assert.rejects(db.run('insert into input values(?)', value), (cause: unknown) => {
        assert.ok(cause instanceof NativeSqliteError); assert.equal(cause.errno, 1811);
        assert.equal(cause.triggerMessage, undefined); assert.ok(!cause.message.includes(value));
        assert.ok(!cause.message.includes('insert into')); return true;
      });
    }
    await db.exec("drop trigger stop; create trigger stop before insert on input begin select raise(abort,'undeclared static reason'); end;");
    await assert.rejects(db.run('insert into input values(?)', 'body'), (cause: unknown) => {
      assert.ok(cause instanceof NativeSqliteError); assert.equal(cause.triggerMessage, undefined);
      assert.ok(!String(cause).includes('undeclared static reason')); return true;
    });
    await assert.rejects(async () => db.declareErrorMessages(['bad\nmessage']), /SQLITE_ERROR_MESSAGES_INVALID/u);
    await assert.rejects(db.run('insert into input values(?)', 'body'), (cause: unknown) => cause instanceof NativeSqliteError && cause.triggerMessage === undefined);
  });
}

test('App factory declares original migration reasons without learning a message from database schema', async () => {
  const factory = sources().sqlConnectionFactory; assert.ok(factory);
  const db = await factory(':memory:');
  try {
    await db.exec("create table input(value text); create trigger stop before insert on input begin select raise(abort,'概念名称已存在，请使用不同名称，或用 ` 添加语境'); end;");
    await assert.rejects(db.run('insert into input values(?)', 'synthetic'), /概念名称已存在/u);
    await db.exec("drop trigger stop; create trigger stop before insert on input begin select raise(abort,'synthetic unknown schema reason'); end;");
    await assert.rejects(db.run('insert into input values(?)', 'synthetic'), (cause: unknown) => cause instanceof NativeSqliteError && cause.triggerMessage === undefined);
  } finally {await db.close();}
});

test('worker rejects forged reasons, mismatched codes and operations before constructing an error', () => {
  const declared = new Set([reason]), original = {kind: 'sqlite', errno: 1811, operation: 'step', triggerMessage: reason};
  const valid = decodeFailure(original, new Map(), 0, declared);
  assert.ok(valid instanceof NativeSqliteError); assert.equal(valid.triggerMessage, reason);
  for (const value of [{...original, triggerMessage: 'private'}, {...original, errno: 1}, {...original, operation: 'prepare'}, {...original, triggerMessage: {text: reason}}]) {
    const error = decodeFailure(value, new Map(), 0, declared);
    assert.ok(error instanceof Error); assert.equal(error.message, 'SQLITE_WORKER_FAILURE_INVALID');
  }
  const missing = decodeFailure(original, new Map()); assert.ok(missing instanceof Error); assert.equal(missing.message, 'SQLITE_WORKER_FAILURE_INVALID');
});

test('trusted migration catalog preserves literal escaping and excludes expression messages', () => {
  assert.deepEqual(staticSqlErrorMessages(["select raise(ABORT,'owner''s reason'); select raise(fail,new.value); select raise(rollback,'prefix' || new.value);"]), ["owner's reason"]);
  for (const value of [null, [''], ['bad\0message'], ['\ud800'], ['x'.repeat(513)], Array.from({length: 1025}, () => 'fixed')]) {
    assert.throws(() => sqlErrorMessages(value), /SQLITE_ERROR_MESSAGES_INVALID/u);
  }
});
