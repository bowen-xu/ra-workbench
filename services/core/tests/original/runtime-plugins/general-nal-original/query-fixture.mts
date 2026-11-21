import {closeFixtureDatabase as dropPair,openFixtureDatabase} from '../../database-fixture-owner.mts';
import {requiredValue as requireFixtureValue} from "../../serde-value.mts";
import {join as joinFixturePath} from 'node:path';
import {testRepositoryRoot} from '../../../../src/runtime/test-repository.mts';
/** Complete original literature_nal_query/tests/fixture.rs. */
import assert from 'node:assert/strict';import type {TestContext} from 'node:test';import {mkdir,copyFile,writeFile} from 'node:fs/promises';import {join} from 'node:path';import type {Database} from '../../../../src/data-interface/database.mts';import type {Connection} from '../../../../src/storage/connection.mts';import {NalQueryResources,QueryFailure,save} from '../../../../src/runtime-plugins/literature-nal-query/index.mts';import {RuntimePluginCatalog,TempDir} from '../general-original/fixture.mts';
export {NalQueryResources,QueryFailure,save};export {rejected} from '../context-original/fixture.mts';export {json} from '../../ai/provider-original/fixture.mts';
function open(directory:string){return openFixtureDatabase(join(directory,'query.sqlite3'),join(directory,'data-log'));}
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
