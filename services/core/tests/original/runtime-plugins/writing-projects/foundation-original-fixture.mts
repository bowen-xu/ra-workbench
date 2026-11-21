import {testRepositoryRoot} from '../../../../src/runtime/test-repository.mts';
import {WorkerStatement} from '../../../../src/storage/native-sqlite/worker-cursors.mts';
import {NativeStatement} from '../../../../src/storage/native-sqlite/connection.mts';
import type {SqlBindValue} from '../../../../src/storage/connection.mts';
/** Original writing_projects/tests.rs Fixture::new. Accepts the actual independent package; never synthesizes Native rules. */
import assert from 'node:assert/strict'; import type {TestContext} from 'node:test';
import * as fs from 'node:fs/promises'; import {resolve, join, sep} from 'node:path';
import {openDatabase} from '../../notes/document-save-fixture.mts';
import {migrate} from '../../../../src/storage/testing-migrations.mts';
import {Database} from '../../../../src/data-interface/database.mts';
import type {Connection} from '../../../../src/storage/connection.mts';
import {RuntimePluginCatalog} from '../../../../src/runtime-plugins/index.mts';
import {NativeHostError} from '../../../../src/runtime-plugins/native/index.mts';
import {OriginalNativePreviewService as NativePreviewService} from '../native/service-original-node.mts';
import {v4} from '../../../../src/runtime/uuid.mts';
import {sql} from './foundation-original-sql.mts';
export {fs, join, Database, RuntimePluginCatalog, NativePreviewService, NativeHostError, v4, sql};
export const ORIGINAL_PACKAGE_REQUIREMENT = 'requires an independently built writing v2 package; run the explicit C05 package acceptance';
export async function directory(t: TestContext, label = 'writing-projects'): Promise<string> {const root = join(testRepositoryRoot(), '.tmp/stages-3/original-writing-projects'); await fs.mkdir(root, {recursive: true}); const path = await fs.mkdtemp(join(root, `${label}-`)); t.after(() => fs.rm(path, {force: true, recursive: true})); return path;}
export async function packages(): Promise<{catalog: RuntimePluginCatalog; key: string}> {
  const repository = testRepositoryRoot(); const selection = process.env.RESEARCH_ASSISTANT_TEST_WRITING_V2_PACKAGES; assert.ok(selection, 'Set the actual independent package directory'); const path = await fs.realpath(selection); assert.ok(path.startsWith(join(repository, '.tmp') + sep));
  const catalog = new RuntimePluginCatalog(path), listing = await catalog.discover(); assert.equal(listing.packages.length, 1); return {catalog, key: listing.packages[0]!.packageKey};
}
export class Fixture {
  private constructor(readonly directory: string, public database: Database, public service: NativePreviewService, public catalog: RuntimePluginCatalog, public key: string, readonly active: string, readonly archived: string, public connection: Connection) {}
  static async create(t: TestContext): Promise<Fixture> {
    const {catalog, key} = await packages(), root = await directory(t), connection = await openDatabase(join(root, 'synthetic.sqlite3')); await migrate(connection); await connection.run(sql('base', 0), []);
    const active = v4(), archived = v4(); for (const [id, status, title] of [[archived, 'archived', 'Archived'], [active, 'active', '  Legacy title  ']]) await connection.run(sql('base', 1), [id, title, status]);
    const database = await Database.open(connection, join(root, 'data-log')), service = new NativePreviewService(catalog); return new Fixture(root, database, service, catalog, key, active, archived, connection);
  }
  async closeDatabase(): Promise<void> {await this.database.shutdown(); await this.database.owner!.close(false); if (this.connection.open) await this.connection.close();}
}
export async function withDb<T>(fixture: Fixture, action: (db: Connection) => Promise<T>): Promise<T> {const guard = await fixture.database.lock(); try {return await action(guard.raw);} finally {await guard[Symbol.asyncDispose]();}}
export async function rows(db: Connection, query: string, params: readonly SqlBindValue[] = []): Promise<unknown[][]> {const statement = await db.prepare(query); try {if(statement instanceof WorkerStatement||statement instanceof NativeStatement)return await statement.all<unknown[]>(params,{rowMode:'array'});if(statement.allSync===undefined)throw new Error('original fixture positional reader unavailable');return statement.allSync([...params], {rowMode: 'array'});} finally {await statement.finalize();}}
export async function scalar(db: Connection, query: string, params: readonly SqlBindValue[] = []): Promise<unknown> {const result = await rows(db, query, params); assert.ok(result.length > 0); return result[0]![0];}
export async function count(db: Connection, query: string, params: readonly SqlBindValue[] = []): Promise<bigint> {const value = await scalar(db, query, params); assert.ok(typeof value === 'number' || typeof value === 'bigint'); return BigInt(value);}
export async function failure(action: () => Promise<unknown>): Promise<NativeHostError> {try {await action();} catch (error) {assert.ok(error instanceof NativeHostError); return error;} assert.fail('original Native operation must fail');}
export async function exists(path: string): Promise<boolean> {try {await fs.stat(path); return true;} catch (error) {if (error instanceof Error && 'code' in error && error.code === 'ENOENT') return false; throw error;}}
