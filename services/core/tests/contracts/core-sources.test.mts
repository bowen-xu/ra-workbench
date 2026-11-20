import assert from 'node:assert/strict';
import {test} from 'node:test';
import {sources} from '../../src/app/core-sources.mts';
import {sqliteLibraryResource} from '../../src/app/sqlite-library-resource.mts';
import {WorkerConnection} from '../../src/storage/native-sqlite/worker-connection.mts';
import {observeSql} from '../../src/storage/sql-authorizer.mts';

test('App selects the macOS system SQLite ABI without a renderer choice or driver fallback', () => {
  assert.equal(sqliteLibraryResource('darwin', undefined), '/usr/lib/libsqlite3.dylib');
  assert.equal(sqliteLibraryResource('darwin', '/trusted/sqlite.dylib'), '/trusted/sqlite.dylib');
  assert.equal(sqliteLibraryResource('win32', 'C:\\trusted\\sqlite3.dll'), 'C:\\trusted\\sqlite3.dll');
  assert.equal(sqliteLibraryResource('linux', '/trusted/libsqlite3.so'), '/trusted/libsqlite3.so');
  for (const platform of ['linux', 'win32', 'freebsd'] as const) {
    assert.throws(() => sqliteLibraryResource(platform, undefined), {code: 'SQLITE_LIBRARY_RESOURCE_REQUIRED'});
  }
  for (const invalid of ['', 'relative/library', '/trusted/invalid\0library']) {
    assert.throws(() => sqliteLibraryResource('darwin', invalid), {code: 'SQLITE_LIBRARY_RESOURCE_INVALID'});
  }
});

test('normal App sources retain worker callbacks, precise integers and schema-safe scalar functions without an override', async t => {
  const previous = process.env.RESEARCH_ASSISTANT_SQLITE_LIBRARY;
  delete process.env.RESEARCH_ASSISTANT_SQLITE_LIBRARY;
  let database: WorkerConnection | undefined;
  try {
    if (process.platform !== 'darwin') {assert.throws(() => sources(), {code: 'SQLITE_LIBRARY_RESOURCE_REQUIRED'}); return;}
    const factory = sources().sqlConnectionFactory; assert.ok(factory);
    const connection = await factory(':memory:'); assert.ok(connection instanceof WorkerConnection); database = connection;
    const identity = await connection.get('select sqlite_version() as version, sqlite_source_id() as sourceId');
    assert.equal(typeof identity?.version, 'string'); assert.equal(typeof identity?.sourceId, 'string');
    t.diagnostic(JSON.stringify({library: sqliteLibraryResource(process.platform, undefined), ...identity}));
    await connection.exec('pragma trusted_schema=off; create virtual table documents using fts5(body);');
    await connection.run('insert into documents(body) values(?1)', '中文 synthetic');
    assert.equal((await connection.get("select count(*) as count from documents where documents match 'synthetic'"))?.count, 1);
    connection.function('migration_identity', {deterministic: true, innocuous: true, directOnly: false}, (value: unknown) => value);
    await connection.exec('create view safe_value as select migration_identity(9223372036854775807) as value');
    assert.equal((await connection.get('select value from safe_value'))?.value, 9223372036854775807n);
    const counter = new BigInt64Array(new SharedArrayBuffer(8));
    await observeSql(connection, [{action: 22, argument1: 'BEGIN', decision: 'deny', count: {buffer: counter.buffer, index: 0}}]);
    await assert.rejects(connection.exec('begin')); assert.equal(Atomics.load(counter, 0), 1n);
    await observeSql(connection, null); await connection.exec('begin; rollback;');
  } finally {
    try {await database?.close();} finally {
      if (previous === undefined) delete process.env.RESEARCH_ASSISTANT_SQLITE_LIBRARY; else process.env.RESEARCH_ASSISTANT_SQLITE_LIBRARY = previous;
    }
  }
});
