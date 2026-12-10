import {testRepositoryRoot} from '../../../../src/runtime/test-repository.mts';
import {WorkerStatement} from '../../../../src/storage/native-sqlite/worker-cursors.mts';
import {NativeStatement} from '../../../../src/storage/native-sqlite/connection.mts';
import type {SqlBindValue, Connection} from '../../../../src/storage/connection.mts';
import assert from 'node:assert/strict';
import type {TestContext} from 'node:test';
import * as fs from 'node:fs/promises';
import {join} from 'node:path';
import {Database} from '../../../../src/data-interface/database.mts';
import {RuntimePluginCatalog} from '../../../../src/runtime-plugins/index.mts';
import {NativeHostError} from '../../../../src/runtime-plugins/native/diagnostics.mts';
import {v4} from '../../../../src/runtime/uuid.mts';
import {sql} from './foundation-original-sql.mts';
export {fs, join, Database, RuntimePluginCatalog, NativeHostError, v4, sql};
export async function directory(t: TestContext, label = 'project-fixture'): Promise<string> {const root = join(testRepositoryRoot(), '.tmp/stages-3/original-project-fixture'); await fs.mkdir(root, {recursive: true}); const path = await fs.mkdtemp(join(root, `${label}-`)); t.after(() => fs.rm(path, {force: true, recursive: true})); return path;}
export async function rows(db: Connection, query: string, params: readonly SqlBindValue[] = []): Promise<unknown[][]> {const statement = await db.prepare(query); try {if(statement instanceof WorkerStatement||statement instanceof NativeStatement)return await statement.all<unknown[]>(params,{rowMode:'array'});if(statement.allSync===undefined)throw new Error('original fixture positional reader unavailable');return statement.allSync([...params], {rowMode: 'array'});} finally {await statement.finalize();}}
export async function scalar(db: Connection, query: string, params: readonly SqlBindValue[] = []): Promise<unknown> {const result = await rows(db, query, params); assert.ok(result.length > 0); return result[0]![0];}
export async function count(db: Connection, query: string, params: readonly SqlBindValue[] = []): Promise<bigint> {const value = await scalar(db, query, params); assert.ok(typeof value === 'number' || typeof value === 'bigint'); return BigInt(value);}
export async function failure(action: () => Promise<unknown>): Promise<NativeHostError> {try {await action();} catch (error) {assert.ok(error instanceof NativeHostError); return error;} assert.fail('original Native operation must fail');}
export async function exists(path: string): Promise<boolean> {try {await fs.stat(path); return true;} catch (error) {if (error instanceof Error && 'code' in error && error.code === 'ENOENT') return false; throw error;}}
