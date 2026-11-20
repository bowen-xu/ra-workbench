import type {Connection} from '../../../../src/storage/connection.mts';
import {DataError} from '../../../../src/data-interface/error.mts';
import {openFixtureConnection as openDatabase} from '../sqlite-fixture-owner.mts';
// Original workspace/object_staging/tests.rs real SQL/log/AppStore fixture, c54f796.
import assert from 'node:assert/strict'; import sqlite3 from '@appthreat/sqlite3';
import {AppStore} from '../../../../src/storage/app-store.mts';
import {Database} from '../../../../src/data-interface/database.mts';
import {migrateWithRecoverySources} from '../../../../src/storage/migration-execution.mts';
import {ProposalObjects} from '../../../../src/agent/workspace/objects.mts';
import {Fixture as TemporaryRoot, fs, path} from './lease-fixture.mts';
import {version} from './disk-fixture.mts';
export {sqlite3, Database, AppStore, version};
type SqlConnection = Connection;
export class Fixture implements AsyncDisposable {
  private constructor(readonly temporary: TemporaryRoot, readonly objectsPath: string, public sql: SqlConnection, public database: Database, public store: AppStore, readonly objects: ProposalObjects) {}
  get filename(): string {return this.temporary.join('fixture.sqlite3');}
  get logPath(): string {return this.temporary.join('data-log');}
  static async new(statements: string): Promise<Fixture> {
    const temporary = await TemporaryRoot.new(), objectsPath = temporary.join('objects'); await fs.mkdir(objectsPath, {recursive: true}); const canonical = await fs.realpath(objectsPath);
    const sql = await openDatabase(temporary.join('fixture.sqlite3')); sql.configure('integerMode', 'mixed'); await migrateWithRecoverySources(sql, {}); await sql.exec(statements);
    const database = await Database.open(sql, temporary.join('data-log')), store = await AppStore.forTestDatabase(database, canonical), objects = await ProposalObjects.open(canonical);
    return new Fixture(temporary, canonical, sql, database, store, objects);
  }
  async pending(hash: string): Promise<bigint> {
    const observer = await openDatabase(this.filename); try {const row = await observer.get('select count(*) as pending from agent_object_staging where sha256=?1', [hash]); assert.ok(row !== undefined); const pending = row.pending; assert.ok(typeof pending === 'number' || typeof pending === 'bigint'); return BigInt(pending);} finally {await observer.close();}
  }
  private async closeDatabase():Promise<void>{
    try{await this.database.close();}catch(cause){
      if(!(cause instanceof DataError&&cause.kind==='Admission'&&cause.cause instanceof Error&&'code'in cause.cause&&cause.cause.code==='data_recovery_required'))throw cause;
    }
    assert.equal(this.sql.open,false,'physical SQL must close before releasing or reopening the pair');
  }
  async reopen(): Promise<void> {
    await this.objects.close(); await this.closeDatabase();
    this.sql = await openDatabase(this.filename); this.sql.configure('integerMode', 'mixed'); this.database = await Database.open(this.sql, this.logPath);
    this.store = await AppStore.forTestDatabase(this.database, this.objectsPath);
  }
  async [Symbol.asyncDispose](): Promise<void> {await this.objects.close(); await this.closeDatabase(); await this.temporary[Symbol.asyncDispose]();}
}
