/** Core migration checksum and legacy-schema upgrade tests. */
import test from 'node:test';
import assert from 'node:assert/strict';
import {allArrays} from '../../../src/storage/positional-sql.mts';
import fs from 'node:fs/promises';
import path from 'node:path';
import type {Connection} from '../../../src/storage/connection.mts';
import {MIGRATIONS} from '../../../src/storage/migrations.mts';
import {applyMigration} from '../../../src/storage/migration-execution.mts';
import {migrate} from '../../../src/storage/testing-migrations.mts';
import {openDatabase} from '../notes/document-save-fixture.mts';
import {temporaryDirectory} from './service-original-fixture.mts';
const SCHEMA = 'pragma foreign_keys=on;create table schema_migrations(version integer primary key,applied_at text not null);';
async function rows(db: Connection, sql: string, parameters: readonly unknown[] = []): Promise<readonly (readonly unknown[])[]> {
  const statement = await db.prepare(sql); try {return await allArrays(statement, parameters);} finally {await statement.finalize();}
}
async function cell(db: Connection, sql: string, parameters: readonly unknown[] = []): Promise<unknown> {
  const result = await rows(db, sql, parameters); assert.equal(result.length, 1); return result[0]![0];
}
async function integer(db: Connection, sql: string): Promise<bigint> {const value = await cell(db, sql); assert.ok(typeof value === 'bigint' || typeof value === 'number'); return BigInt(value);}
async function oldSchema(db: Connection, before: number): Promise<void> {await db.exec(SCHEMA); for (const migration of MIGRATIONS.filter(migration => migration.version < before)) await applyMigration(db, migration.version, migration.sql);}
async function checksums(db: Connection): Promise<readonly (readonly [bigint, string])[]> {
  return (await rows(db, 'select version,sha256 from migration_checksums order by version')).map(row => {const version = row[0], hash = row[1]; assert.ok(typeof version === 'bigint' || typeof version === 'number'); assert.equal(typeof hash, 'string'); return [BigInt(version), hash as string] as const;});
}
async function preservedChecksums(db: Connection, expected: readonly (readonly [bigint, string])[]): Promise<void> {for (const [version, hash] of expected) assert.equal(await cell(db, 'select sha256 from migration_checksums where version=?1', [version]), hash);}

test('upgrade_v170_preserves_note_pages_and_deployed_checksums', async t => {
  const filename = path.join(await temporaryDirectory(t), 'upgrade-v170.sqlite'); let db = await openDatabase(filename); t.after(async () => {if (db.open) await db.close();});
  await oldSchema(db, 170); const oldChecksums = await checksums(db);
  await db.run("insert into note_pages(id,title,status,position,created_at,updated_at) values('note','保留笔记','active',0,'now','now')", []);
  await migrate(db);
  assert.equal(await integer(db, "select count(*) from note_pages where id='note'"), 1n);
  assert.equal(await integer(db, 'pragma foreign_keys'), 1n);
  await db.close(); db = await openDatabase(filename); await migrate(db);
  await preservedChecksums(db, oldChecksums);
  assert.equal(await cell(db, "select title from note_pages where id='note'"), '保留笔记');
  await db.close(); await fs.unlink(filename);
});
test('upgrade_v172_preserves_deployed_checksums_and_reopens', async t => {
  const root = await temporaryDirectory(t), filename = path.join(root, 'test.sqlite'); let db = await openDatabase(filename); t.after(async () => {if (db.open) await db.close();});
  await oldSchema(db, 172); const oldChecksums = await checksums(db);
  await db.run("insert into research_projects(id,title,summary,created_at) values ('retained','Retained','','now')", []); await migrate(db); await db.close();
  db = await openDatabase(filename); await migrate(db); await preservedChecksums(db, oldChecksums);
  assert.equal(await cell(db, "select title from research_projects where id='retained'"), 'Retained');
  await db.close(); await fs.rm(root, {recursive: true});
});
test('upgrade_v174_preserves_deployed_checksums_and_reopens', async t => {
  const root = await temporaryDirectory(t), filename = path.join(root, 'test.sqlite'); let db = await openDatabase(filename); t.after(async () => {if (db.open) await db.close();});
  await oldSchema(db, 174); const oldChecksums = await checksums(db);
  await db.run("insert into research_projects(id,title,summary,created_at) values ('p','Project','','now')", []);
  await db.run("insert into note_pages(id,title,status,position,created_at,updated_at) values ('n','Retained Note','active',0,'now','now')", []);
  await migrate(db); await db.close(); db = await openDatabase(filename); await migrate(db); await preservedChecksums(db, oldChecksums);
  assert.equal(await cell(db, "select title from note_pages where id='n'"), 'Retained Note');
  await db.close(); await fs.rm(root, {recursive: true});
});
