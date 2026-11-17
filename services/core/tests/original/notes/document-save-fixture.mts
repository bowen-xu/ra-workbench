// Original notes/tests.rs migrated_connection/insert_paper_fixture, actual SQL only.
import assert from 'node:assert/strict';
import type {TestContext} from 'node:test';
import sqlite3 from '@appthreat/sqlite3';
import type {Connection} from '../../../src/storage/connection.mts';
import {migrate} from '../../../src/storage/testing-migrations.mts';
import type {NoteDocument} from '../../../src/notes/model.mts';
import {NoteDocumentSerde} from '../../../src/notes/model.mts';
import {jsonParse, type SqlRow} from '../../../src/notes/sql-values.mts';
import type {JsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
export async function openDatabase(filename = ':memory:'): Promise<Connection> {
  const db = await sqlite3.open(filename); db.configure('integerMode', 'mixed'); return db;
}
export async function migratedConnection(context: TestContext): Promise<Connection> {
  const db = await openDatabase(); context.after(async () => {if (db.open) await db.close();}); await migrate(db); return db;
}
export async function insertPaperFixture(db: Connection): Promise<void> {
  await db.run(`insert into bibliographic_items
         (id, item_type, title, created_at, updated_at)
         values ('paper-1', 'journalArticle', 'Traceable Notes', 'now', 'now')`, []);
  await db.run(`insert into content_objects (sha256, relative_path, mime_type, byte_size, created_at)
         values (?1, 'aa/original.pdf', 'application/pdf', 10, 'now')`, ['a'.repeat(64)]);
  await db.run(`insert into attachments
         (id, item_id, content_sha256, display_name, attachment_kind, created_at)
         values ('attachment-1', 'paper-1', ?1, 'paper.pdf', 'pdf', 'now')`, ['a'.repeat(64)]);
}
export function documentValue(document: NoteDocument): JsonValue {return jsonParse(new TextDecoder().decode(NoteDocumentSerde.encode(document)));}
export async function row(db: Connection, sql: string, parameters: readonly unknown[] = []): Promise<SqlRow> {
  const result = await db.get(sql, parameters) as SqlRow | undefined; assert.ok(result, 'query returned no rows'); return result;
}
export async function count(db: Connection, sql: string, parameters: readonly unknown[] = []): Promise<bigint> {
  const value = Object.values(await row(db, sql, parameters))[0]; assert.ok(typeof value === 'number' || typeof value === 'bigint'); return BigInt(value);
}
