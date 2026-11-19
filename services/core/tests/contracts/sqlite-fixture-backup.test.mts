import assert from 'node:assert/strict';
import {test} from 'node:test';
import type {TestContext} from 'node:test';
import sqlite3 from '@appthreat/sqlite3';
import {startBackup} from '../original/runtime-plugins/writing-projects/sqlite-fixture-backup-node.mts';
async function fixture(t: TestContext) {
  const source = await sqlite3.open(':memory:'), destination = await sqlite3.open(':memory:');
  source.configure('integerMode', 'mixed'); destination.configure('integerMode', 'mixed');
  t.after(async () => {try {if (destination.open) await destination.close();} finally {if (source.open) await source.close();}});
  return {source, destination};
}
async function complete(backup: Awaited<ReturnType<typeof startBackup>>, pages: number) {
  let steps = 0; while (!await backup.step(pages)) {assert.ok(++steps < 5000, 'bounded fixture page count');} return steps + 1;
}

test('real paged backup preserves exact rows, blobs, FTS and metadata in the existing destination connection', async t => {
  const {source, destination} = await fixture(t); await source.exec('pragma user_version=123; create table original(id integer primary key,value integer,text text,bytes blob); create virtual table search using fts5(text);');
  for (let i = 0; i < 40; i++) await source.run('insert into original values(?1,?2,?3,?4)', i + 1, 9007199254740993n, 'Ω 🧪\0exact', Buffer.alloc(1024, i));
  await source.run("insert into search(text) values('synthetic semantic source')"); await destination.exec('create table previous(value text);');
  const backup = await startBackup(source, destination);
  try {
    assert.equal(await backup.step(1), false);
    assert.equal((await destination.get("select count(*) as n from sqlite_master where name='previous'"))?.n, 1);
    assert.ok(await complete(backup, 1) > 2); assert.equal(await backup.step(1), true);
    assert.deepEqual(await destination.all('select * from original order by id'), await source.all('select * from original order by id'));
    assert.equal((await destination.get("select count(*) as n from search where search match 'semantic'"))?.n, 1);
    assert.equal((await destination.get('pragma user_version'))?.user_version, 123);
    assert.equal((await destination.get('pragma integrity_check'))?.integrity_check, 'ok');
  } finally {await backup.finish();}
});

test('the existing destination retains its function registrations after native restore', async t => {
  const {source, destination} = await fixture(t); destination.function('fixture_local_value', {deterministic: true, innocuous: true, directOnly: false}, () => 7n);
  await source.exec('create table source(value integer); insert into source values(1); create view existing_callback as select fixture_local_value() as value;');
  const backup = await startBackup(source, destination); try {await complete(backup, 256);} finally {await backup.finish();}
  assert.equal((await destination.get('select value from existing_callback'))?.value, 7);
});

test('finishing before restore leaves the existing destination unchanged and is idempotent', async t => {
  const {source, destination} = await fixture(t); await source.exec('create table source(value text);'); await destination.exec("create table original(value text); insert into original values('retained')");
  const backup = await startBackup(source, destination); assert.equal(await backup.step(-1), false); await backup.finish(); await backup.finish();
  assert.deepEqual(await destination.all('select value from original'), [{value: 'retained'}]); await assert.rejects(backup.step(1), /SQLITE_FIXTURE_BACKUP_FINISHED/);
});

test('finish drains an in-flight native step before releasing either backup handle', async t => {
  const {source, destination} = await fixture(t); await source.exec('create table source(value text);');
  const backup = await startBackup(source, destination), stepping = backup.step(1), finishing = backup.finish(); await stepping; await finishing;
  assert.equal(source.open, true); assert.equal(destination.open, true); await destination.exec('create table still_open(value integer)');
});

test('concurrent step calls are rejected while the owned step can still complete', async t => {
  const {source, destination} = await fixture(t); await source.exec('create table source(value integer)');
  const backup = await startBackup(source, destination); try {const first = backup.step(1); await assert.rejects(backup.step(1), /SQLITE_FIXTURE_BACKUP_STEP_IN_PROGRESS/); await first; await complete(backup, 256);} finally {await backup.finish();}
});

test('a closed source produces an actual SQLite failure rather than a completed backup', async t => {
  const {source, destination} = await fixture(t); await source.close(); let backup: Awaited<ReturnType<typeof startBackup>> | undefined;
  await assert.rejects(async () => {backup = await startBackup(source, destination); await backup.step(256);}, error => error instanceof Error && 'code' in error && typeof error.code === 'string' && error.code.startsWith('SQLITE_'));
  if (backup) await backup.finish().catch(error => {assert.ok(error instanceof Error && 'code' in error);});
});

test('an in-memory page-size mismatch keeps the original SQLite READONLY refusal', async t => {
  const {source, destination} = await fixture(t); await source.exec('pragma page_size=512; create table source(value integer)');
  await destination.exec('create table previous(value integer)');
  const backup = await startBackup(source, destination);
  try {await assert.rejects(complete(backup, 256), error => error instanceof Error && 'code' in error && error.code === 'SQLITE_READONLY');}
  finally {await backup.finish();}
});
