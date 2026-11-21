import {test} from 'node:test';
import assert from 'node:assert/strict';
import {setImmediate} from 'node:timers/promises';
import {sources} from '../../src/app/core-sources.mts';
import {NativeSqliteError} from '../../src/storage/native-sqlite/types.mts';
import {originalSql, Authorization, type AuthContext} from '../original/sqlite-hooks.mts';

const factory = sources().sqlConnectionFactory;
if (factory === undefined) throw new Error('ORIGINAL_SQL_FACTORY_MISSING');

test('original authorization callbacks observe real trigger access and can deny the actual rollback', {timeout: 30000}, async () => {
  const db = await factory(':memory:');
  try {
    await db.exec('create table input(id integer primary key,value text);create view input_view as select value from input;create trigger track after insert on input begin update input set value=upper(new.value) where id=new.id;end;');
    const seen: AuthContext[] = [];
    const hooks = originalSql(db);
    hooks.authorizer(context => {seen.push(context); return Authorization.Allow;});
    await db.exec("begin;insert into input values(1,'synthetic');commit");
    assert.ok(seen.some(context => context.action.kind === 'Transaction' && context.action.operation === 'Begin'));
    assert.ok(seen.some(context => context.action.kind === 'Transaction' && context.action.operation === 'Unknown'));
    assert.ok(seen.some(context => context.action.kind === 'Update' && context.action.tableName === 'input' && context.action.columnName === 'value' && context.accessor === 'track' && context.databaseName === 'main'));
    hooks.authorizer(context => context.action.kind === 'Read' && context.action.tableName === 'input' && context.action.columnName === 'value' ? Authorization.Ignore : Authorization.Allow);
    assert.deepEqual(await db.get('select value from input_view'), {value: null});
    hooks.authorizer(context => context.action.kind === 'Transaction' && context.action.operation === 'Rollback' ? Authorization.Deny : Authorization.Allow);
    await db.exec('begin;insert into input values(2,\'discard\')');
    await assert.rejects(db.exec('rollback'), cause => cause instanceof NativeSqliteError && cause.errno === 23);
    assert.equal(db.inTransaction, true); hooks.authorizer(null); await db.exec('rollback');
    assert.deepEqual(await db.all('select id,value from input'), [{id: 1, value: 'SYNTHETIC'}]);
  } finally {await db.close();}
});

test('original scalar arity and UTF8-only trigger flags use the real worker function registration', {timeout: 30000}, async () => {
  const db = await factory(':memory:');
  try {
    const hooks = originalSql(db), observed: unknown[][] = [];
    hooks.createScalarFunction('original_observe', 1, {utf8: true}, (value: unknown) => {observed.push([value]); return 0n;});
    hooks.createScalarFunction('original_variadic', -1, {}, (...values: unknown[]) => BigInt(values.length));
    hooks.createScalarFunction('original_large', 0, {}, () => 9007199254740993n);
    await db.exec('create table input(value text);create trigger track after insert on input begin select original_observe(new.value);end;');
    await db.run('insert into input values(?)', 'synthetic🙂');
    assert.deepEqual(observed, [['synthetic🙂']]);
    assert.deepEqual(await db.get('select original_variadic() as zero,original_variadic(1,2,3) as three,original_large() as exact'), {zero: 0, three: 3, exact: 9007199254740993n});
    await assert.rejects(db.get('select original_observe()'), cause => cause instanceof NativeSqliteError && cause.errno === 1);
    assert.throws(() => hooks.createScalarFunction('bad', -2, {}, () => 0), /ORIGINAL_SQL_FUNCTION_ARITY_INVALID/);
  } finally {await db.close();}
});

test('original hook barriers await Node releases while the real SQL statement and queued reads remain owned', {timeout: 30000}, async t => {
  for (const kind of ['authorizer', 'update', 'scalar'] as const) await t.test(kind, async () => {
    const db = await factory(':memory:');
    const entered = Promise.withResolvers<void>(), release = new Int32Array(new SharedArrayBuffer(4));
    let paused = false;
    async function barrier(): Promise<void> {
      if (paused) return;
      paused = true; entered.resolve();
      while (Atomics.load(release, 0) === 0) await Atomics.waitAsync(release, 0, 0).value;
    }
    try {
      await db.exec('create table input(value text);');
      const hooks = originalSql(db);
      if (kind === 'authorizer') hooks.authorizer(async context => {
        if (context.action.kind === 'Insert' && context.action.tableName === 'input') await barrier();
        return Authorization.Allow;
      });
      if (kind === 'update') hooks.updateHook(async (action, database, table) => {
        if (action === 'insert' && database === 'main' && table === 'input') await barrier();
      });
      if (kind === 'scalar') {
        hooks.createScalarFunction('original_barrier', 0, {utf8: true}, async () => {await barrier(); return 0n;});
        await db.exec('create trigger paused_insert after insert on input begin select original_barrier();end;');
      }
      let settled = false, readSettled = false;
      const write = db.run("insert into input values('synthetic')");
      write.then(() => {settled = true;}, () => {settled = true;});
      await entered.promise;
      const queued = db.get('select count(*) as count from input');
      queued.then(() => {readSettled = true;}, () => {readSettled = true;});
      await setImmediate();
      assert.equal(settled, false, 'a pending hook released its physical statement');
      assert.equal(readSettled, false, 'a queued read passed the pending hook');
      Atomics.store(release, 0, 1); Atomics.notify(release, 0);
      assert.equal((await write).changes, 1);
      assert.deepEqual(await queued, {count: 1});
      assert.equal(paused, true);
    } finally {
      Atomics.store(release, 0, 1); Atomics.notify(release, 0);
      await db.close();
    }
  });
});
