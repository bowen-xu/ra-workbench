import {DataRuntimeError} from '@research-assistant/data-runtime';
import {DataError} from '../../../../src/data-interface/error.mts';
import {openFixtureConnection} from '../../agent/sqlite-fixture-owner.mts';
import {requiredValue as requireFixtureValue} from "../../serde-value.mts";
import {join as joinFixturePath} from 'node:path';
import {testRepositoryRoot} from '../../../../src/runtime/test-repository.mts';
/** Complete original literature_nal_query/tests/fixture.rs. */
import assert from 'node:assert/strict';import type {TestContext} from 'node:test';import {mkdir,copyFile,writeFile} from 'node:fs/promises';import {join} from 'node:path';import sqlite3 from '@appthreat/sqlite3';import {Database} from '../../../../src/data-interface/database.mts';import {migrate} from '../../../../src/storage/testing-migrations.mts';import type {Connection} from '../../../../src/storage/connection.mts';import {NalQueryResources,QueryFailure,save} from '../../../../src/runtime-plugins/literature-nal-query/index.mts';import {RuntimePluginCatalog,TempDir} from '../general-original/fixture.mts';
export {NalQueryResources,QueryFailure,save};export {rejected} from '../context-original/fixture.mts';export {json} from '../../ai/provider-original/fixture.mts';
async function open(directory:string){
  let paired:Database|undefined;
  const db=await openFixtureConnection(join(directory,'query.sqlite3'),async connection=>{if(paired===undefined)await connection.close();else await dropPair(paired);});
  await migrate(db);paired=await Database.open(db,join(directory,'data-log'));return paired;
}
export class Fixture {
  private constructor(readonly directory:TempDir,public db:Database,readonly resources:NalQueryResources){}
  static async new(t:TestContext){const directory=await TempDir.new(),db=await open(directory.path),root=join(directory.path,'packages/literature');await mkdir(join(root,'data'),{recursive:true});await writeFile(join(root,'manifest.json'),'{"id":"literature_library","entry":"index.js","styles":[]}');await writeFile(join(root,'index.js'),'export {};');const source=joinFixturePath(testRepositoryRoot(), 'tests/fixtures/native-resources-v1/literature/');for(const name of ['nal-query-read.v1.sql','nal-query-save.v1.sql'])await copyFile(join(source,name),join(root,'data',name));const catalog=new RuntimePluginCatalog(join(directory.path,'packages')),selected=(await catalog.discover()).packages[0],resources=await NalQueryResources.load(catalog,requireFixtureValue(selected)),f=new Fixture(directory,db,resources);t.after(async()=>{await dropPair(f.db);await directory[Symbol.asyncDispose]();});return f;}
  read<T>(fn:(db:Connection)=>Promise<T>){return this.db.withGuard(db=>fn(db.raw));}
  async reopen(){await dropPair(this.db);this.db=await open(this.directory.path);return this;}
  raw(){return this.read(db=>this.resources.readRaw(db));}
  save(revision:bigint){return this.db.withGuard(db=>save(db,this.resources,plan(),revision));}
}
export function plan(){return{definitionsJson:'[]',cacheJson:'{"synthetic":1}',legacyImported:true};}
export async function failure(operation:Promise<unknown>){try{await operation;}catch(error){assert.ok(error instanceof QueryFailure);return error;}return assert.fail('original query save must fail');}

/** Original Rust drop releases a fenced pair too. Node close still reports its
 * expected recovery diagnostic; SQL/log teardown errors remain fatal. */
async function dropPair(database:Database):Promise<void>{
  try{await database.close();}
  catch(cause){
    assert.ok(cause instanceof DataError&&cause.kind==='Admission'&&cause.cause instanceof DataRuntimeError&&cause.cause.code==='data_recovery_required');
    await database.raw.runForDrop(async sql=>assert.equal(sql.open,false,'fenced final close must finish physical SQL'));
  }
}
