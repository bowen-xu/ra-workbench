// Original catalog test fixtures, using real Core owners and SQLite statements.
import assert from 'node:assert/strict';
import {test, type TestContext} from 'node:test';
import {mkdtemp, rm} from 'node:fs/promises';
import path from 'node:path';
import {tmpdir} from 'node:os';
import sqlite3 from '@appthreat/sqlite3';
import type {Connection} from '../../../../src/storage/connection.mts';
import type {JsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import {migrate} from '../../../../src/storage/testing-migrations.mts';
import {createReadingNoteFrom} from '../../../../src/notes/reading-note-repository.mts';
import {jsonParse, jsonString, readText, type SqlRow} from '../../../../src/notes/sql-values.mts';
import {migratedConnection, openDatabase, insertPaperFixture} from '../document-save-fixture.mts';
import {migrateThrough} from '../../storage-migration-fixture.mts';
import type {PageCatalogQuery} from '../../../../src/notes/catalog/model.mts';
export {assert, test, sqlite3, migrate, migrateThrough, migratedConnection, openDatabase, insertPaperFixture, jsonParse, jsonString, readText};
export type {Connection, JsonValue, SqlRow, TestContext, PageCatalogQuery};
export function query(): PageCatalogQuery {return {category: 'all', view: 'recent', limit: 20n, cursor: null, search: null, sort: null};}
export async function seed(db: Connection, count: number): Promise<void> {
  for (let index = 0; index < count; index++) await db.run("insert into note_pages(id,title,position,created_at,updated_at) values(?1,?2,?3,'2026-10-23T00:00:00Z',?4)",
    [`page-${String(index).padStart(5, '0')}`, `笔记 ${index}`, BigInt(index), `2026-10-23T00:${String(Math.floor(index / 60)).padStart(2, '0')}:${String(index % 60).padStart(2, '0')}Z`]);
}
export async function reading(db: Connection, kind: string, quote: string): Promise<string> {
  const value = await createReadingNoteFrom(db, {id: null, sourceAnchorId: null, noteType: kind, body: '\n 第一行标题\n正文保持原文', color: null,
    itemId: 'paper-1', attachmentId: 'attachment-1', pageIndex: 0n, pageLabel: null, rects: [], quoteExact: quote, quotePrefix: null, quoteSuffix: null, selector: null});
  return value.pageId;
}
export async function scalar(db: Connection, sql: string, parameters: readonly unknown[] = []): Promise<unknown> {
  const row = await db.get(sql, parameters) as SqlRow | undefined; assert.ok(row !== undefined); return Object.values(row)[0];
}
export async function integer(db: Connection, sql: string, parameters: readonly unknown[] = []): Promise<bigint> {
  const value = await scalar(db, sql, parameters); assert.ok(typeof value === 'number' || typeof value === 'bigint'); return BigInt(value);
}
export async function text(db: Connection, sql: string, parameters: readonly unknown[] = []): Promise<string> {
  const value = await scalar(db, sql, parameters); assert.equal(typeof value, 'string'); return value as string;
}
export async function rollback(db: Connection, operation: (db: Connection) => Promise<void>): Promise<void> {
  await db.exec('BEGIN DEFERRED'); try {await operation(db);} finally {await db.exec('ROLLBACK');}
}
export async function commit(db: Connection, operation: (db: Connection) => Promise<void>): Promise<void> {
  await db.exec('BEGIN DEFERRED'); try {await operation(db); await db.exec('COMMIT');} catch (cause) {if (db.inTransaction) await db.exec('ROLLBACK'); throw cause;}
}
export async function measure(db: Connection, sql: string, parameters: readonly unknown[]) {
  const statement = await db.prepare(sql);
  try {assert.ok(statement.status); await statement.bind(parameters); const rows = await statement.all(); return {rows, fullscan: await statement.status(sqlite3.STMTSTATUS_FULLSCAN_STEP), steps: await statement.status(sqlite3.STMTSTATUS_VM_STEP), sorts: await statement.status(sqlite3.STMTSTATUS_SORT)};}
  finally {await statement.finalize();}
}
export async function measureWrite(db: Connection, sql: string, parameters: readonly unknown[]): Promise<number> {
  const statement = await db.prepare(sql); try {assert.ok(statement.status); await statement.run(parameters); return await statement.status(sqlite3.STMTSTATUS_VM_STEP);} finally {await statement.finalize();}
}
export async function plan(db: Connection, sql: string, parameters: readonly unknown[]): Promise<string> {return (await db.all(`explain query plan ${sql}`, parameters) as SqlRow[]).map(row => readText(row, 'detail')).join(';');}
export async function fileDatabase(context: TestContext, prefix: string) {
  const directory = await mkdtemp(path.join(tmpdir(), prefix)), filename = path.join(directory, 'fixture.sqlite'); let current = await openDatabase(filename);
  context.after(async () => {if (current.open) await current.close(); await rm(directory, {recursive: true, force: true});});
  return {filename, get db() {return current;}, async reopen() {if (current.open) await current.close(); current = await openDatabase(filename); return current;}};
}
