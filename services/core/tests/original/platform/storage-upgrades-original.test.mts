/** Full original Core concept_lifecycle_migration_tests.rs and managed_bibliography_migration_tests.rs. */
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

test('upgrades_v169_optional_explanation_and_keeps_deleted_identity_and_annotations_content', async t => {
  const filename = path.join(await temporaryDirectory(t), 'concept-lifecycle.sqlite'); let db = await openDatabase(filename); t.after(async () => {if (db.open) await db.close();});
  await oldSchema(db, 170);
  await db.run("insert into concepts(id,label,explanation,created_at,updated_at) values('a','领域','原解释','now','now')", []);
  await db.run("insert into concepts(id,label,explanation,created_at,updated_at) values('b','关系','原解释','now','now')", []);
  await db.run("insert into note_pages(id,title,status,position,created_at,updated_at) values('note','保留笔记','active',0,'now','now')", []);
  await db.run("insert into nal_statements(id,subject,predicate,origin) values('s','{\"kind\":\"product\",\"terms\":[{\"kind\":\"concept\",\"id\":\"a\"},{\"kind\":\"concept\",\"id\":\"b\"}]}','{\"kind\":\"concept\",\"id\":\"b\"}','human')", []);
  await db.run("insert into nal_annotations(id,statement_id,note_page_id) values('ann','s','note')", []); await migrate(db);
  assert.equal(await cell(db, "select explanation from concepts where id='a'"), '原解释'); assert.equal(await integer(db, 'select count(*) from nal_annotations'), 1n);
  await db.run("update concepts set explanation='' where id='a'", []); await db.run("update concepts set deleted_at='now' where id='a'", []);
  assert.equal(await integer(db, 'select count(*) from nal_statements'), 0n); assert.equal(await integer(db, 'select count(*) from nal_annotations'), 0n); assert.equal(await integer(db, "select count(*) from note_pages where id='note'"), 1n);
  await db.run("insert into concepts(id,label,explanation,created_at,updated_at) values('replacement','领域','','now','now')", []);
  await assert.rejects(db.run("update concepts set deleted_at=null where id='a'", [])); assert.equal(await integer(db, 'pragma foreign_keys'), 1n);
  await db.close(); db = await openDatabase(filename); await migrate(db);
  assert.equal(await integer(db, 'select count(*) from concepts where deleted_at is null'), 2n); assert.equal(await integer(db, "select count(*) from concepts where id='a' and deleted_at is not null"), 1n);
  await db.close(); await fs.unlink(filename);
});
test('bibliography_upgrade_preserves_deployed_checksums_and_reopens', async t => {
  const root = await temporaryDirectory(t), filename = path.join(root, 'test.sqlite'); let db = await openDatabase(filename); t.after(async () => {if (db.open) await db.close();});
  await oldSchema(db, 172); const oldChecksums = await checksums(db);
  await db.run("insert into research_projects(id,title,summary,created_at) values ('retained','Retained','','now')", []); await migrate(db); await db.close();
  db = await openDatabase(filename); await migrate(db); await preservedChecksums(db, oldChecksums);
  assert.equal(await cell(db, "select title from research_projects where id='retained'"), 'Retained'); assert.equal(await integer(db, 'select count(*) from manuscript_bibliography_entries'), 0n);
  await db.close(); await fs.rm(root, {recursive: true});
});
test('citation_key_upgrade_preserves_deployed_173_and_reopens', async t => {
  const root = await temporaryDirectory(t), filename = path.join(root, 'test.sqlite'); let db = await openDatabase(filename); t.after(async () => {if (db.open) await db.close();});
  await oldSchema(db, 174); const oldChecksums = await checksums(db);
  await db.run("insert into research_projects(id,title,summary,created_at) values ('p','Project','','now')", []);
  await db.run("insert into manuscripts(id,project_id,title,created_at,updated_at) values ('m','p','Manuscript','now','now')", []);
  await db.run("insert into manuscript_bibliography_entries(id,manuscript_id,citation_key,original_key,original_bibtex,imported_draft_json,bibtex_entry) values ('entry','m','key','key','original','{}','canonical')", []);
  await migrate(db); await db.close(); db = await openDatabase(filename); await migrate(db); await preservedChecksums(db, oldChecksums);
  assert.equal(await cell(db, "select citation_key from manuscript_bibliography_entries where id='entry'"), 'key'); await db.run("insert into manuscript_citation_key_bases values ('m','entry','key')", []);
  await db.close(); await fs.rm(root, {recursive: true});
});
