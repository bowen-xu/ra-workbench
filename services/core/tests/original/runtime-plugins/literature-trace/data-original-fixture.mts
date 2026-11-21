import {allArrays as readArrayRows} from '../../../../src/storage/positional-sql.mts';
/** Original literature_trace/data/fixture.rs: real paired file database, package resources and caller transactions. */
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {createHash} from 'node:crypto';
import type {TestContext} from 'node:test';
import type {TraceDecision} from '@research-assistant/workbench-backend-sdk/literature-trace-protocol';
import {ORIGINAL_MARK_SENT} from '@research-assistant/workbench-backend-sdk/retrieval-trace';
import {Database, type DatabaseGuard} from '../../../../src/data-interface/database.mts';
import type {Connection} from '../../../../src/storage/connection.mts';
import {migrate} from '../../../../src/storage/testing-migrations.mts';
import {RuntimePluginCatalog, type RuntimePluginPackage} from '../../../../src/runtime-plugins/index.mts';
import {TraceResources, captureNoteTraceIn} from '../../../../src/runtime-plugins/literature-trace/data.mts';
import {RetrievalSelection} from '../../../../src/agent/retrieval-context.mts';
import {createPageWithPaperIn} from '../../../../src/notes/page-creation.mts';
import {openDatabase} from '../../notes/document-save-fixture.mts';
import {TempDir} from '../native/package-original-fixture.mts';
import {dataFixtureSql} from './foundations-original-resources.mts';

export const TRACE_ID = 'synthetic-trace', QUERY = 'Synthetic retrieval query';
export const FUTURE = '2999-01-01T00:00:00.000Z', PAST = '2000-01-01T00:00:00.000Z';
export const READ_HASH = '3dc4391e2def0bbaf1318012d8e66ba6a1007e680f12d961d82f9cb8402da016';
export const EXPIRE_HASH = 'f9558d513ed49347de972312fd1562453b39d46397ec20c96578c67dd0173424';
export const MARK_HASH = 'bf5ab9a69362afebd1eb5c27669d2fdbcca17acf7b2f21c6abfc06dc5fb672b4';
import {resourceDirectory} from './resource-directory-original.mts';
export {resourceDirectory} from './resource-directory-original.mts';
export function hash(text: string): string {return createHash('sha256').update(text).digest('hex');}
export function ready(): TraceDecision {return {status: 'ready', markSent: ORIGINAL_MARK_SENT};}

export async function open(directory: string): Promise<Database> {
  const sql = await openDatabase(path.join(directory, 'fixture.sqlite3'));
  await migrate(sql);
  return Database.open(sql, path.join(directory, 'data-log'));
}
/** Each original caller transaction uses the actual production lock and same raw connection. */
export class CallerTransaction implements AsyncDisposable {
  private finished = false;
  private constructor(readonly guard: DatabaseGuard) {}
  get raw(): Connection {return this.guard.raw;}
  static async begin(db: Database, immediate: boolean): Promise<CallerTransaction> {
    const guard = await db.lock();
    try {await guard.raw.exec(immediate ? 'begin immediate' : 'begin'); return new CallerTransaction(guard);}
    catch (cause) {await guard.close(); throw cause;}
  }
  async commit(): Promise<void> {await this.raw.exec('commit'); this.finished = true; await this.guard.close();}
  async rollback(): Promise<void> {await this.raw.exec('rollback'); this.finished = true; await this.guard.close();}
  async [Symbol.asyncDispose](): Promise<void> {if (!this.finished) {try {await this.raw.exec('rollback');} finally {this.finished = true; await this.guard.close();}}}
}
export const immediate = (db: Database) => CallerTransaction.begin(db, true);
export async function onConnection<T>(db: Database, action: (raw: Connection) => Promise<T>): Promise<T> {const guard = await db.lock(); try {return await action(guard.raw);} finally {await guard.close();}}
/** Original bounded query_row ordinal semantics, never object-property enumeration. */
export async function row(db: Connection, sql: string, parameters: readonly unknown[] = []): Promise<unknown[]> {
  const statement = await db.prepare(sql);
  try {const rows = (await readArrayRows(statement, parameters)); assert.ok(rows.length > 0); const first = rows[0]; assert.ok(first); return first;}
  finally {await statement.finalize();}
}
export async function integer(db: Connection, sql: string, parameters: readonly unknown[] = []): Promise<bigint> {const value = (await row(db, sql, parameters))[0]; assert.ok(typeof value === 'number' || typeof value === 'bigint'); return BigInt(value);}
export async function status(db: Connection): Promise<string> {const value = (await row(db, dataFixtureSql[1], [TRACE_ID]))[0]; assert.ok(typeof value === 'string'); return value;}
export function coreNote(tx: Connection, title: string): Promise<string> {return createPageWithPaperIn(tx, {title, parentPageId: null, parentBlockPosition: null}, null, null);}

export class DatabaseFixture {
  private constructor(readonly directory: TempDir, public db: Database) {}
  static async create(t: TestContext): Promise<DatabaseFixture> {
    const directory = await TempDir.create(t), fixture = new DatabaseFixture(directory, await open(directory.path));
    t.after(() => fixture.close());
    return fixture;
  }
  async close(): Promise<void> {await this.db.shutdown(); await this.db.raw.run(async raw => {if (raw.open) await raw.close();});}
  async insertTrace(body: string, expiresAt: string): Promise<void> {await onConnection(this.db, db => db.run(dataFixtureSql[0], [TRACE_ID, hash(QUERY), body, hash(body), expiresAt]));}
  async capture(package_: PackageFixture, pageId: string) {
    const selection = new RetrievalSelection(TRACE_ID, QUERY); selection.validate();
    const tx = await CallerTransaction.begin(this.db, false);
    try {const prepared = await captureNoteTraceIn(tx.raw, await package_.resources(), selection, pageId); await tx.commit(); return prepared;}
    finally {await tx[Symbol.asyncDispose]();}
  }
  async reopen(): Promise<this> {await this.close(); this.db = await open(this.directory.path); return this;}
  status(): Promise<string> {return onConnection(this.db, status);}
}

export class PackageFixture {
  private constructor(readonly directory: TempDir, readonly catalog: RuntimePluginCatalog, readonly package_: RuntimePluginPackage) {}
  static async create(t: TestContext): Promise<PackageFixture> {
    const directory = await TempDir.create(t), root = path.join(directory.path, 'literature');
    await fs.mkdir(path.join(root, 'data'), {recursive: true});
    await fs.writeFile(path.join(root, 'index.js'), 'export {};');
    await fs.writeFile(path.join(root, 'manifest.json'), '{"id":"literature_library","entry":"index.js","styles":[]}');
    for (const name of ['read', 'expire', 'mark-sent']) {const filename = `trace-${name}.v1.sql`; await fs.copyFile(path.join(resourceDirectory(), filename), path.join(root, 'data', filename));}
    const catalog = new RuntimePluginCatalog(directory.path), package_ = (await catalog.discover()).packages[0];
    assert.ok(package_); return new PackageFixture(directory, catalog, package_);
  }
  resources(): Promise<TraceResources> {return TraceResources.load(this.catalog, this.package_);}
}
