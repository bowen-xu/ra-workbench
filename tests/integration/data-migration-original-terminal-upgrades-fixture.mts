import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import type {TestContext} from 'node:test';
import sqlite3 from '@appthreat/sqlite3';
import {AgentEvent} from '@research-assistant/agent-core/protocol';
import type {TurnOutcome} from '@research-assistant/agent-core/protocol';
import type {JsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import type {Connection} from '../../services/core/src/storage/connection.mts';
import {jsonParse, jsonString, jsonField, readText, readInteger, type SqlRow} from '../../services/core/src/notes/sql-values.mts';
import {appendBatch} from '../../services/core/src/agent/repository/journal.mts';
import {migrate as migrateCore} from '../../services/core/src/storage/testing-migrations.mts';
import {MIGRATIONS} from '../../services/core/src/storage/migrations.mts';
import {migrateThrough} from './data-migration-original-fixture.mts';
import {upgradeFilename} from './data-migration-original-upgrade-fixture.mts';
import {SQL, sql} from './data-migration-original-terminal-upgrades-sql.mts';
import {openNoteProjectionRuntime} from '../../services/core/src/notes/catalog/node-runtime.mts';
import type {ProjectionRuntime} from '../../services/core/src/notes/projection-functions.mts';
export {sql, SQL, migrateThrough, jsonParse, jsonString, jsonField, randomUUID};
export type {Connection, JsonValue, SqlRow, TurnOutcome};
export type JsonObject = {[key: string]: JsonValue};
const runtimes = new WeakMap<object, ProjectionRuntime>();
export async function migrate(db: Connection): Promise<void> {await migrateCore(db, runtimes.get(db));}
export async function open(filename = ':memory:'): Promise<Connection> {const db = await sqlite3.open(filename); db.configure('integerMode', 'mixed'); return db;}
export async function database(context: TestContext, version?: number): Promise<Connection> {const db = await open(), runtime = await openNoteProjectionRuntime(); runtimes.set(db, runtime); context.after(async () => {runtime.close(); if (db.open) await db.close();}); if (version === undefined) await migrateCore(db, runtime); else await migrateThrough(db, version, runtime); return db;}
export async function fileDatabase(context: TestContext, name: string, version: number) {
  const filename = await upgradeFilename(name), runtime = await openNoteProjectionRuntime(); let db = await open(filename); runtimes.set(db, runtime); context.after(async () => {runtime.close(); if (db.open) await db.close();}); await migrateThrough(db, version, runtime);
  return {filename, get db() {return db;}, async reopen() {if (db.open) await db.close(); db = await open(filename); runtimes.set(db, runtime); return db;}};
}
export async function scalar(db: Connection, statement: string, parameters: readonly unknown[] = []): Promise<unknown> {const row = await db.get(statement, parameters); assert.ok(row); return Object.values(row)[0];}
export async function integer(db: Connection, statement: string, parameters: readonly unknown[] = []): Promise<bigint> {const value = await scalar(db, statement, parameters); assert.ok(typeof value === 'number' || typeof value === 'bigint'); return BigInt(value);}
export async function latest(db: Connection): Promise<bigint> {return integer(db, sql('versions:latest', 0));}
export function latestRegistered(): bigint {const last = MIGRATIONS.at(-1); assert.ok(last); return BigInt(last.version);}
export async function conversation(db: Connection): Promise<string> {const id = randomUUID(); await db.run(sql('versions:conversation', 0), [id]); return id;}
export function snapshot(conversation: string, version: number, revision: bigint, paused: boolean): JsonObject {
  const head = randomUUID(), tail = randomUUID(), value: JsonObject = {version: BigInt(version), conversation, revision, paused, inputs: [[head, '/compact'], [tail, '保留后续输入🙂']], preparing: head};
  if (version >= 2) value.origins = [[head, {kind: 'manuscript', resourceId: randomUUID()}], [tail, {kind: 'note', resourceId: randomUUID()}]];
  if (version >= 3) value.user_inputs = [[head, [{type: 'text', text: '/compact', textElements: []}, {type: 'annotation', source: 'source://synthetic/evidence', title: 'Frozen evidence', text: 'preserved evidence', comment: 'retained comment'}]]];
  if (version >= 4) value.paused_inputs = [tail]; return value;
}
export async function insertQueue(db: Connection, conversation: string, revision: bigint, value: JsonValue): Promise<void> {await db.run(sql('versions:insert_queue', 0), [conversation, revision, jsonString(value)]);}
export async function row(db: Connection, conversation: string): Promise<readonly [bigint, string]> {const value = await db.get(sql('versions:row', 0), [conversation]) as SqlRow; assert.ok(value); return [readInteger(value, 'revision'), readText(value, 'snapshot_json')];}
export function terminal(conversation: string, outcome: TurnOutcome): AgentEvent {return AgentEvent.new(conversation, 1n, 0n, randomUUID(), {type: 'turnFinished', turnId: randomUUID(), outcome});}
export function append(db: Connection, conversation: string, batch: string, event: AgentEvent): Promise<bigint> {return appendBatch(db, conversation, batch, 0n, [event]);}
export async function checksums(db: Connection, through = 213): Promise<readonly unknown[]> {return db.all(through === 213 ? sql('versions:checksums', 0) : sql('startup:checksums', 0), through === 213 ? [] : [through]);}
export async function trigger(db: Connection): Promise<string> {const value = await scalar(db, sql('versions:trigger', 0)); assert.equal(typeof value, 'string'); return value as string;}
export async function unchangedHistory(db: Connection, conversation: string): Promise<void> {const queries = SQL['versions:unchanged_history']; assert.ok(queries); for (const statement of queries) assert.equal(await integer(db, statement, [conversation]), 0n); assert.equal(db.inTransaction, false);}
