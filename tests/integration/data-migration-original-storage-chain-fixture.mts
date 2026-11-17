// Original top-level storage_migration_tests.rs helpers; actual native SQL only.
import assert from 'node:assert/strict';
import type {TestContext} from 'node:test';
import sqlite3 from '@appthreat/sqlite3';
import type {Connection} from '../../services/core/src/storage/connection.mts';
import {LEGACY_MIGRATIONS} from '../../services/core/src/storage/migrations.mts';
import {toI64} from '@research-assistant/workbench-backend-sdk/integers';
import {migrateThrough} from './data-migration-original-fixture.mts';
import {sql, SQL} from './data-migration-original-storage-chain-sql.mts';
export {sql, SQL};
export type {Connection};
export async function database(context: TestContext, version: number): Promise<Connection> {const db = await sqlite3.open(':memory:'); db.configure('integerMode', 'mixed'); context.after(() => db.close()); await migrateThrough(db, version); return db;}
export function migration(version: number): string {const value = LEGACY_MIGRATIONS.find(value => value.version === version); assert.ok(value, `migration ${version}`); return value.sql;}
export async function transaction(db: Connection, operation: (tx: Connection) => Promise<void>): Promise<void> {await db.exec('BEGIN DEFERRED'); try {await operation(db); await db.exec('COMMIT');} catch (cause) {if (db.inTransaction) await db.exec('ROLLBACK'); throw cause;}}
export async function values(db: Connection, statement: string, parameters: readonly unknown[] = []): Promise<unknown[]> {const row = await db.get(statement, parameters); assert.ok(row); return Object.values(row);}
export async function scalar(db: Connection, statement: string, parameters: readonly unknown[] = []): Promise<unknown> {return (await values(db, statement, parameters))[0];}
export async function tuple(db: Connection, statement: string, expected: readonly unknown[], parameters: readonly unknown[] = []): Promise<void> {
  const actual = await values(db, statement, parameters); assert.equal(actual.length, expected.length);
  assert.deepEqual(actual.map((value, index) => {if (typeof expected[index] !== 'bigint') return value; assert.ok(typeof value === 'number' || typeof value === 'bigint'); return toI64(value);}), expected);
}
export function formatted(statement: string, variables: Readonly<Record<string, string>>): string {return statement.replace(/\{\{|\}\}|\{(\w+)\}/gu, (token, key: string | undefined) => {if (token === '{{') return '{'; if (token === '}}') return '}'; const value = key === undefined ? undefined : variables[key]; assert.ok(value !== undefined, `missing original SQL format variable ${key}`); return value;});}
export async function insertRun(db: Connection, runId: string, hash: string): Promise<void> {await db.run(sql('insert_run', 0), [runId, hash]);}
export async function seedV26AiGraph(db: Connection): Promise<void> {await db.exec(sql('seed_v26_ai_graph', 0)); await insertRun(db, 'run-original', 'c'.repeat(64)); await insertRun(db, 'run-retry', 'c'.repeat(64)); await db.exec(sql('seed_v26_ai_graph', 1));}
export async function readerGraphSnapshot(db: Connection): Promise<string[]> {const result: string[] = [], statements = SQL.reader_graph_snapshot; assert.ok(statements); for (const statement of statements) {const value = await scalar(db, statement); assert.equal(typeof value, 'string'); result.push(value as string);} return result;}
