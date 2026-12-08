import assert from 'node:assert/strict';
import {test} from 'node:test';
import {setTimeout as delay} from 'node:timers/promises';
import {fixture, libraryPath, records} from './sqlite-text-column-stream-fixture.mts';
import {WorkerConnection} from '../../src/storage/native-sqlite/worker-connection.mts';
import {command} from '../../src/storage/native-sqlite/worker-protocol.mts';

for (const worker of [false, true]) for (const encoding of ['UTF-8', 'UTF-16le', 'UTF-16be']) {
  test(`${worker ? 'worker' : 'native'} streams a >16MiB TEXT cell from ${encoding} without changing NUL or Unicode`, async t => {
    const {db, lease} = await fixture(t, worker, encoding);
    await db.exec('CREATE TABLE data(id INTEGER PRIMARY KEY, value TEXT)');
    const value = '\ufeff中\0😀' + 'x'.repeat(65524) + '😀' + 'x'.repeat(16 * 1024 * 1024 + 3) + '尾\ufeff';
    await db.run('INSERT INTO data(value) VALUES(?1)', value);
    await db.run('INSERT INTO data(value) VALUES(?1)', '');
    const statement = await db.prepare('SELECT value FROM data ORDER BY id'), output = await lease();
    try {
      assert.ok(statement.streamTextColumn); await statement.bind([]);
      const result = await statement.streamTextColumn(output.fd), rows = await records(output, result);
      const original = await db.get<{value: string}>('SELECT value FROM data'); assert.ok(original);
      assert.equal(rows[0]?.type, 3); assert.deepEqual(rows[0]?.bytes, Buffer.from(original.value));
      assert.equal(rows[1]?.type, 3); assert.equal(rows[1]?.bytes.length, 0);
      assert.ok(statement.status); assert.ok(await statement.status(4) > 0);
      assert.equal(await statement.get(), undefined);
      await statement.reset(); await statement.bind([]);
      assert.equal((await statement.get())?.value, original.value);
    } finally {await statement.finalize();}
  });
}

test('worker preserves ordered physical types and does not parse earlier JSON before a later invalid UTF8 cell', async t => {
  const {db, lease} = await fixture(t);
  await db.exec("CREATE TABLE data(id INTEGER PRIMARY KEY,value); INSERT INTO data VALUES(1,'not-json'),(2,x'00FF'),(3,NULL),(4,9007199254740993),(5,-0.0)");
  const statement = await db.prepare('SELECT value FROM data ORDER BY id');
  try {
    assert.ok(statement.streamTextColumn); await statement.bind([]);
    const output = await lease(), result = await statement.streamTextColumn(output.fd), rows = await records(output, result);
    assert.deepEqual(rows.map(r => r.type), [3,4,5,1,2]); assert.equal(rows[0]?.bytes.toString(), 'not-json');
    assert.ok(rows.slice(1).every(r => r.bytes.length === 0));
    await statement.reset(); await statement.bind([]);
    await db.exec("INSERT INTO data VALUES(6,CAST(x'F09F' AS TEXT))");
    const partial = await lease();
    await assert.rejects(statement.streamTextColumn(partial.fd), {code: 'SQLITE_MISMATCH', operation: 'invalid_column_type'});
    assert.ok((await partial.stat()).size > 0);
    await statement.reset();
    await assert.rejects(statement.all(), {code: 'SQLITE_MISMATCH', operation: 'invalid_column_type'});
  } finally {await statement.finalize();}
});

test('same prepared token retains policy, statement counters, ordering and a WAL snapshot', async t => {
  const {db, filename, lease} = await fixture(t);
  await db.exec('PRAGMA journal_mode=WAL; CREATE TABLE items(id INTEGER PRIMARY KEY,value TEXT); INSERT INTO items VALUES(2,\'two\'),(1,\'one\')');
  const other = await WorkerConnection.open(filename, {libraryPath}); t.after(() => other.close());
  await db.exec('BEGIN'); assert.equal((await db.get<{n: number}>('SELECT count(*) AS n FROM items'))?.n, 2);
  assert.ok(db.pluginPolicy); await db.pluginPolicy({prefix: 'sample__', mode: 'operation', access: 'read', objects: ['items'], hostTriggers: [], reads: [], references: []});
  await assert.rejects(db.prepare('SELECT value FROM sqlite_schema'));
  const statement = await db.prepare('SELECT value FROM items ORDER BY id'), output = await lease();
  try {
    await statement.bind([]); await other.exec("INSERT INTO items VALUES(3,'three')");
    assert.ok(statement.streamTextColumn); const result = await statement.streamTextColumn(output.fd);
    assert.deepEqual((await records(output, result)).map(r => r.bytes.toString()), ['one','two']);
    assert.ok(statement.status); const count = await statement.status(4); assert.ok(count > 0);
    const again = await lease(); await assert.rejects(statement.streamTextColumn(again.fd), {operation: 'column_stream_statement'});
    assert.equal(await statement.status(4), count);
  } finally {await statement.finalize(); await db.pluginPolicy(null); await db.exec('COMMIT');}
  assert.equal((await db.get<{n: number}>('SELECT count(*) AS n FROM items'))?.n, 3);
});

test('stream refuses unbound, consumed, writable and multi-column statements before writing', async t => {
  const {db, lease} = await fixture(t); await db.exec('CREATE TABLE data(value)');
  for (const sql of ['SELECT ?1', 'SELECT 1,2', 'INSERT INTO data VALUES(1) RETURNING value']) {
    const statement = await db.prepare(sql), output = await lease();
    try {
      assert.ok(statement.streamTextColumn);
      if (sql !== 'SELECT ?1') await statement.bind([]);
      await assert.rejects(statement.streamTextColumn(output.fd), {operation: 'column_stream_statement'});
      assert.equal((await output.stat()).size, 0);
    } finally {await statement.finalize();}
  }
  assert.equal((await db.get<{n: number}>('SELECT count(*) AS n FROM data'))?.n, 0);
  for (const bad of [{op:'streamTextColumn',token:0,descriptor:0,signal:new SharedArrayBuffer(8)}, {op:'streamTextColumn',token:0,descriptor:-1,signal:new SharedArrayBuffer(4)}]) assert.throws(() => command(bad));
});

for (const closing of [false, true]) test(`worker ${closing ? 'normal close drains the real stream' : 'cancellation settles the actual write'} before caller releases its fd`, async t => {
  const {db, lease} = await fixture(t), output = await lease();
  await db.exec('CREATE TABLE data(value); INSERT INTO data VALUES(zeroblob(1))');
  await db.run('UPDATE data SET value=?1', 'x'.repeat(32 * 1024 * 1024));
  const statement = await db.prepare('SELECT value FROM data'); assert.ok(statement.streamTextColumn); await statement.bind([]);
  const controller = new AbortController(); let settled = false;
  const operation = statement.streamTextColumn(output.fd, controller.signal);
  operation.then(() => {settled = true;}, () => {settled = true;});
  if (closing) {
    const closed = db.close().then(() => {assert.equal(settled, true);});
    const result = await operation; await closed;
    assert.equal(result.rows, 1); assert.equal((await output.stat()).size, result.byteSize);
    await records(output, result);
  } else {
    const deadline = Date.now() + 5000;
    while ((await output.stat()).size === 0) {assert.ok(Date.now() < deadline); await delay(1);}
    controller.abort(); await assert.rejects(operation, /SQLITE_COLUMN_STREAM_CANCELLED/u);
    const size = (await output.stat()).size; await delay(20); assert.equal((await output.stat()).size, size);
    await statement.finalize(); assert.equal((await db.get<{n: number}>('SELECT count(*) AS n FROM data'))?.n, 1);
  }
});

for (const worker of [false, true]) test(`${worker ? 'worker' : 'native'} optional spool maxBytes counts headers and changes only explicit-limit precedence`, async t => {
  const {db, lease} = await fixture(t, worker);
  const statement = await db.prepare("select 'abc' union all select cast(x'FF' as text)");
  try {
    assert.ok(statement.streamTextColumn); await statement.bind([]);
    const limited = await lease();
    // The first text row is 9 header + 3 text bytes. Limit 11 refuses it
    // before reaching later malformed UTF-8; this is an explicit new bound.
    await assert.rejects(statement.streamTextColumn(limited.fd, undefined, 11), /SQLITE_COLUMN_STREAM_LIMIT/u);
    assert.equal((await limited.stat()).size, 9);
    await statement.reset(); await statement.bind([]);
    const original = await lease();
    await assert.rejects(statement.streamTextColumn(original.fd), {code: 'SQLITE_MISMATCH', operation: 'invalid_column_type'});
  } finally {await statement.finalize();}
  const exact = await db.prepare("select 'abc'");
  try {
    assert.ok(exact.streamTextColumn); await exact.bind([]);
    const output = await lease(); assert.equal((await exact.streamTextColumn(output.fd, undefined, 12)).byteSize, 12);
    await exact.reset(); await exact.bind([]);
    const zero = await lease(); await assert.rejects(exact.streamTextColumn(zero.fd, undefined, 0), /SQLITE_COLUMN_STREAM_LIMIT/u);
    assert.equal((await zero.stat()).size, 0);
  } finally {await exact.finalize();}
});
