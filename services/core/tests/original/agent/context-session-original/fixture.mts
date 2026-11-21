import {WorkerStatement} from '../../../../src/storage/native-sqlite/worker-cursors.mts';
import type {SqlBindValue} from '../../../../src/storage/connection.mts';
/** Original in-memory SQLite db helpers; original domain operations stay with their producers. */
import assert from 'node:assert/strict';
import type {TestContext} from 'node:test';
import type {Connection} from '../../../../src/storage/connection.mts';
import {openDatabase} from '../../notes/document-save-fixture.mts';
import {migrate} from '../../../../src/storage/testing-migrations.mts';
export {randomUUID as id} from 'node:crypto';
export {AppStore} from '../../../../src/storage/app-store.mts';
export {TempDir} from '../../runtime-plugins/native/package-original-fixture.mts';
export {source as writingSource} from '../../writing-resources/test-sources.mts';
export {ResourceSerde, type Resource, type Part, type Selection} from '../../../../src/agent/context-session/sources.mts';
export type {Connection};
export async function raw(t: TestContext): Promise<Connection> {const db = await openDatabase(':memory:'); t.after(() => db.close()); return db;}
export async function database(t: TestContext): Promise<Connection> {const db = await raw(t); await migrate(db); return db;}
export async function rows(db: Connection, sql: string, parameters: readonly SqlBindValue[] = []): Promise<readonly (readonly unknown[])[]> {const statement = await db.prepare(sql); try {if(statement instanceof WorkerStatement){return await statement.all<unknown[]>([...parameters],{rowMode:'array'});}if(statement.allSync===undefined)throw new Error('original fixture positional SQL reader unavailable');return statement.allSync([...parameters],{rowMode:'array'});} finally {await statement.finalize();}}
export async function values(db: Connection, sql: string, parameters: readonly SqlBindValue[] = []): Promise<readonly unknown[]> {const result = await rows(db, sql, parameters); assert.ok(result.length > 0); return result[0]!;}
export async function scalar(db: Connection, sql: string, parameters: readonly SqlBindValue[] = []): Promise<bigint> {const [value] = await values(db, sql, parameters); assert.ok(typeof value==='number'||typeof value==='bigint');return BigInt(value);}
export async function withDb<T>(store: import('../../../../src/storage/app-store.mts').AppStore, action: (db: Connection) => Promise<T> | T): Promise<T> {const guard = await store.connection(); try {return await action(guard.raw);} finally {await guard.close();}}
export const kind = (expected: string) => (error: unknown): boolean => error !== null && typeof error === 'object' && 'kind' in error && error.kind === expected;
