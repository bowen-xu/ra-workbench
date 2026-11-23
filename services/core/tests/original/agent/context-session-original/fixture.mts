import fs from 'node:fs/promises';
import path from 'node:path';
import {RuntimePluginCatalog} from '../../../../src/runtime-plugins/index.mts';
import {NativePreviewService} from '../../../../src/runtime-plugins/native/index.mts';
import {Binding} from '../../../../src/runtime-plugins/writing-projects/context.mts';
import {testRepositoryRoot} from '../../../../src/runtime/test-repository.mts';
import {decodeJsonValue,type JsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import {ContextCatalogReadError} from '../../../../src/agent/context-catalog.mts';
import {Error as ContextError} from '../../../../src/agent/context-session/error.mts';
import {encodeJsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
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

export function decodeFixtureJson(value:string|Uint8Array):JsonValue {return decodeJsonValue(typeof value==='string'?Buffer.from(value,'utf8'):value);}
export function catalogReadError(value:unknown):ContextCatalogReadError {assert.ok(value instanceof ContextCatalogReadError);return value;}
export async function failure(pending:Promise<unknown>):Promise<ContextError> {try{await pending;}catch(cause){assert.ok(cause instanceof ContextError);return cause;}return assert.fail('expected original catalog error');}
export function wire(error:ContextError):JsonValue {return decodeJsonValue(encodeJsonValue(error.toWire() as JsonValue));}

export async function binding(): Promise<Binding> {const selected = process.env.RESEARCH_ASSISTANT_TEST_WRITING_V2_PACKAGES; assert.ok(selected, 'actual independent writing package collection'); const root = await fs.realpath(selected), temporary = path.join(testRepositoryRoot(), '.tmp'); assert.ok(root === temporary || root.startsWith(temporary + path.sep)); const catalog = new RuntimePluginCatalog(root), packages = await catalog.discover(); assert.equal(packages.packages.length, 1); return new Binding(new NativePreviewService(catalog), catalog, packages.packages[0]!.packageKey);}
