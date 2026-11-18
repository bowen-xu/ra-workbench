import assert from 'node:assert/strict';
import {mkdtemp, mkdir, rm} from 'node:fs/promises';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {test, type TestContext} from 'node:test';
import sqlite3 from '@appthreat/sqlite3';
import {Database, DatabaseGuard} from '../../src/data-interface/database.mts';
import {DataError} from '../../src/data-interface/error.mts';

async function fixture(t: TestContext, options: {readonly paired?: boolean} = {}) {
  const sql = await sqlite3.open(':memory:');
  if (!options.paired) {
    t.after(() => sql.close());
    return Database.forCompatibilityFixture(sql);
  }
  const temporary = fileURLToPath(new URL('../../../../.tmp/', import.meta.url));
  await mkdir(temporary, {recursive: true});
  const root = await mkdtemp(join(temporary, 'guard-disposal-'));
  // Synthetic empty projection for exercising the real SQL/log owner, not an upgrade fixture.
  await sql.exec(`
    create table data_runtime_state(singleton primary key, schema_version, epoch, materialized_position, bootstrap_state);
    create table data_projection_control(singleton primary key, coalesce_text);
    insert into data_projection_control values(1,0);
  `);
  const database = await Database.open(sql, join(root, 'log.sqlite'));
  t.after(async () => {
    try {await database.owner?.close(false);}
    finally {try {await sql.close();} finally {await rm(root, {recursive: true, force: true});}}
  });
  return database;
}

test('await using releases the actual database mutex on normal scope exit', async t => {
  const database = await fixture(t);
  const first = await database.lock();
  try {
    await (async () => {
      await using guard = first;
      assert.equal(guard.raw, first.raw);
      await guard.raw.exec('create table observed(value); insert into observed values(7)');
    })();
    await using next = await database.lock();
    assert.deepEqual(await next.raw.get('select value from observed', []), {value: 7});
  } finally {await first.close();}
});

test('exceptional disposal releases the queued reader and preserves the exact original failure', async t => {
  const database = await fixture(t), first = await database.lock();
  const original = new Error('synthetic original callback failure');
  let pending: Promise<DatabaseGuard> | undefined;
  let admitted = false;
  try {
    await assert.rejects(async () => {
      await using guard = first;
      pending = database.lock().then(value => {admitted = true; return value;});
      await Promise.resolve();
      assert.equal(admitted, false);
      assert.equal(guard.fence(), undefined);
      throw original;
    }, error => error === original);
    assert.ok(pending !== undefined);
    await using next = await pending;
    assert.equal(admitted, true);
    assert.equal(next.raw, first.raw);
  } finally {await first.close();}
});

test('disposal delegates to close once and waits for the original completion promise', async t => {
  const database = await fixture(t), sql = await database.lock();
  try {
    const order: string[] = [];
    let finish: (() => void) | undefined;
    const finished = new Promise<void>(resolve => {finish = resolve;});
    const guard = new DatabaseGuard(sql.raw, undefined, () => {order.push('release');}, finished);
    const disposing = guard[Symbol.asyncDispose]().then(() => {order.push('finished');});
    await Promise.resolve();
    assert.deepEqual(order, ['release']);
    assert.ok(finish !== undefined);
    finish();
    await disposing;
    await guard.close();
    await guard[Symbol.asyncDispose]();
    assert.deepEqual(order, ['release', 'finished']);
  } finally {await sql.close();}
});

test('paired disposal releases SQL before admitting the next coordinator operation', async t => {
  const database = await fixture(t, {paired: true}), owner = database.owner;
  assert.ok(owner !== undefined);
  const first = await database.lock(), fence = first.fence();
  assert.ok(fence !== undefined);
  const order: string[] = [];
  const nextSql = database.raw.acquire().then(lease => {order.push('sql'); lease.release();});
  const nextAdmission = owner.acceptedFence().then(value => {order.push('admission'); return value;});
  await Promise.resolve();
  assert.deepEqual(order, []);
  try {await first[Symbol.asyncDispose]();} finally {await first.close();}
  await nextSql;
  assert.deepEqual(await nextAdmission, fence);
  assert.deepEqual(order, ['sql', 'admission']);
  assert.throws(() => first.fence(), {code: 'data_guard_released'});
});

test('disposing a recovery-blocked guard releases ownership without clearing the original fence', async t => {
  const database = await fixture(t, {paired: true}), first = await database.lock();
  first.requireRecovery();
  try {await first[Symbol.asyncDispose]();} finally {await first.close();}
  await assert.rejects(database.lock(), error => error instanceof DataError && error.kind === 'Admission');
});
