import {test} from 'node:test';
import assert from 'node:assert/strict';
import {NativeConnection} from '../../src/storage/native-sqlite/connection.mts';
import {WorkerConnection} from '../../src/storage/native-sqlite/worker-connection.mts';
import {command} from '../../src/storage/native-sqlite/worker-protocol.mts';

const libraryPath = process.platform === 'darwin' ? '/usr/lib/libsqlite3.dylib' : 'libsqlite3.so.0';
for (const [name, open] of [
  ['native', () => NativeConnection.open(':memory:', {libraryPath})],
  ['worker', () => WorkerConnection.open(':memory:', {libraryPath})],
] as const) test(`${name} statement counters observe physical scans, sort and reset on the same statement`, async () => {
  await using db = await open();
  await db.exec('create table input(value integer); with recursive n(x) as (values(1) union all select x+1 from n where x<100) insert into input select x from n');
  const statement = await db.prepare('select value from input order by value desc'), other = await db.prepare('select 1');
  try {
    assert.equal(await statement.status(4), 0); await statement.all();
    const scan = await statement.status(1), steps = await statement.status(4), sorts = await statement.status(2);
    assert.equal(scan, 99); assert.ok(steps > 100); assert.equal(sorts, 1);
    assert.equal(await other.status(4), 0);
    await statement.reset(); assert.equal(await statement.status(4), steps);
    assert.equal(await statement.status(4, true), steps); assert.equal(await statement.status(4), 0);
    assert.equal(await statement.status(1), scan); assert.equal(await statement.status(2), sorts);
    await statement.all(); assert.equal(await statement.status(4), steps);
    assert.ok(await statement.status(99) > 0);
    await assert.rejects(statement.status(0), /SQLITE_STATEMENT_COUNTER_INVALID/);
    await assert.rejects(statement.status(9), /SQLITE_STATEMENT_COUNTER_INVALID/);
    await assert.rejects(statement.status(Number.NaN), /SQLITE_STATEMENT_COUNTER_INVALID/);
  } finally {await statement.finalize(); await other.finalize();}
  await assert.rejects(statement.status(4));
});

test('worker rejects unknown counters and non-boolean reset flags before native dispatch', () => {
  for (const counter of [-1, 0, 9, 100, 1.5, '4']) assert.throws(() => command({op: 'statementStatus', token: 1, counter, reset: false}), /SQLITE_STATEMENT_COUNTER_INVALID/);
  assert.throws(() => command({op: 'statementStatus', token: 1, counter: 4, reset: 1}), /SQLITE_STATEMENT_RESET_INVALID/);
  assert.deepEqual(command({op: 'statementStatus', token: 1, counter: 4, reset: true}), {op: 'statementStatus', token: 1, counter: 4, reset: true});
});
