import {originalSql, type AuthContext, Authorization} from "../../sqlite-hooks.mts";
import {join as joinFixturePath} from 'node:path';
import {testRepositoryRoot} from '../../../../src/runtime/test-repository.mts';
/** Full original literature_catalog/data/fixture.rs. */
import assert from 'node:assert/strict';
import type {TestContext} from 'node:test';
import {mkdir,writeFile,copyFile} from 'node:fs/promises';
import {join} from 'node:path';
import {sources} from '../../../../src/app/core-sources.mts';
import {openNoteProjectionRuntime} from '../../../../src/notes/catalog/node-runtime.mts';
import {registerProjectionFunctions} from '../../../../src/notes/projection-functions.mts';
import {DataRuntimeError} from '@research-assistant/data-runtime';
import {DataError} from '../../../../src/data-interface/error.mts';
import type {Connection} from '../../../../src/storage/connection.mts';

import {migrate} from '../../../../src/storage/testing-migrations.mts';
import {Database} from '../../../../src/data-interface/database.mts';
import type {DataRows,DataValue} from '@research-assistant/workbench-backend-sdk/data';
import {RuntimePluginCatalog} from '../../../../src/runtime-plugins/index.mts';
import {CatalogResources} from '../../../../src/runtime-plugins/literature-catalog/data.mts';
import {TempDir} from '../general-original/fixture.mts';
export {TempDir,RuntimePluginCatalog,CatalogResources};
/** Original typed row.get::<_, i64> reads; the Core SQL owner keeps its own mode. */
export async function rowValues(db:Connection,sql:string,bindings:readonly(string|bigint)[]=[]):Promise<readonly unknown[]> {
  const statement=await db.prepare(sql,{integerMode:'bigint'});
  try {await statement.bind([...bindings]);const row=await statement.get({rowMode:'array'});assert.ok(Array.isArray(row));return row;}
  finally {await statement.finalize();}
}
export async function scalar(db:Connection,sql:string,bindings:readonly(string|bigint)[]=[]):Promise<unknown> {
  return (await rowValues(db,sql,bindings))[0];
}
export {json} from '../../ai/provider-original/fixture.mts';
export {rejected} from '../context-original/fixture.mts';
export const FILES=['list-active-ids','search-fts-ids','search-year-ids','item-main','item-creators','item-tags','item-attachments','item-project-ids','item-metadata-sources','list-trash-ids','search-trash-fts-ids','search-trash-year-ids'] as const;
export async function package_(directory:string) {
  const root=join(directory,'packages/literature');await mkdir(join(root,'data'),{recursive:true});await writeFile(join(root,'index.js'),'export {};');await writeFile(join(root,'manifest.json'),'{"id":"literature_library","entry":"index.js","styles":[]}');
  const source=joinFixturePath(testRepositoryRoot(), 'tests/fixtures/native-resources-v1/literature/');for(const name of FILES){const file=`catalog-${name}.v1.sql`;await copyFile(join(source,file),join(root,'data',file));}
  const catalog=new RuntimePluginCatalog(join(directory,'packages')),selected=(await catalog.discover()).packages[0];assert.ok(selected);return {catalog,package:selected};
}
export type CatalogProjection = Awaited<ReturnType<typeof openNoteProjectionRuntime>>;
/** Rust fixture Drop retires both physical owners even after a recovery fence. */
export async function closeCatalogDatabase(db:Database):Promise<void> {
  try {await db.close();} catch(cause) {
    assert.ok(cause instanceof DataError && cause.kind==='Admission' && cause.cause instanceof DataRuntimeError
      && cause.cause.code==='data_recovery_required');
  }
}
/** Each original fixture owns its real SQL/log pair and warmed projection runtime. */
export async function openCatalogDatabase(filename:string,logfile:string) {
  const projection=await openNoteProjectionRuntime();let connection:Connection|undefined;
  try {
    const factory=sources().sqlConnectionFactory;
    if(factory===undefined)throw new Error('CATALOG_FIXTURE_SQL_FACTORY_MISSING');
    connection=await factory(filename);registerProjectionFunctions(connection,projection);
    await migrate(connection);const db=await Database.open(connection,logfile);
    return {db,projection};
  } catch(cause) {
    try {await connection?.close();} catch(cleanup) {throw new AggregateError([cause,cleanup],'catalog fixture cleanup failed');}
    projection.close();
    throw cause;
  }
}
export class Fixture {
  private constructor(readonly directory:TempDir,readonly db:Database,readonly resources:CatalogResources){}
  static async new(t:TestContext) {const directory=await TempDir.new(),{db,projection}=await openCatalogDatabase(join(directory.path,'catalog.sqlite3'),join(directory.path,'data-log'));t.after(async()=>{await closeCatalogDatabase(db);projection.close();await directory[Symbol.asyncDispose]();});const p=await package_(directory.path),resources=await CatalogResources.load(p.catalog,p.package);assert.equal(resources.packageKey(),p.package.packageKey);return new Fixture(directory,db,resources);}
  async read<T>(fn:(db:Connection)=>Promise<T>):Promise<T>{const guard=await this.db.lock();try{return await fn(guard.raw);}finally{await guard.close();}}
  async trashResources(){const p=await package_(this.directory.path);return CatalogResources.loadTrash(p.catalog,p.package);}
  item(id:string,title:string,year:bigint|null,at:string){return this.read(db=>insertItem(db,id,title,year,at));}
  async related(id:string){await this.read(async db=>{
    await db.exec("insert into creators(id,family_name,given_name,literal_name) values('creator-z','Zed','Z',''),('creator-a','Alpha','A',''); insert into tags(id,name) values('tag-z','zeta'),('tag-a','Alpha'); insert into research_projects(id,title,summary,created_at) values('project-later','Later','','now'),('project-first','First','','now'); insert into content_objects(sha256,relative_path,mime_type,byte_size,created_at) values('aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa','objects/a','application/pdf',17,'now');");
    for(const [creator,position] of [['creator-z',1n],['creator-a',0n]] as const)await db.run("insert into item_creators(item_id,creator_id,role,position) values(?1,?2,'author',?3)",[id,creator,position]);
    for(const tag of ['tag-z','tag-a'])await db.run('insert into item_tags(item_id,tag_id) values(?1,?2)',[id,tag]);
    for(const [project,at] of [['project-later','2025-01-02'],['project-first','2025-01-01']])await db.run('insert into project_items(item_id,project_id,added_at) values(?1,?2,?3)',[id,project,at]);
    for(const [attachment,at] of [['attachment-later','2025-01-02'],['attachment-first','2025-01-01']])await db.run("insert into attachments(id,item_id,content_sha256,display_name,created_at) values(?1,?2,'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',?1,?3)",[attachment,id,at]);
    await db.run("insert into identifiers(id,item_id,kind,normalized_value,display_value) values('doi',?1,'doi','10.1000/test','10.1000/TEST')",[id]);
    for(const field of ['title','abstractText'])await db.run("insert into metadata_provenance(item_id,field_name,source_kind,confirmed_by_user,updated_at) values(?1,?2,'manual',1,'now')",[id,field]);
  });}
}
export async function insertItem(db:Connection,id:string,title:string,year:bigint|null,at:string){await db.run("insert into bibliographic_items(id,item_type,title,issued_year,created_at,updated_at) values(?1,'journalArticle',?2,?3,?4,?4)",[id,title,year,at]);}
export function text(value:string):DataValue{return{kind:'text',value};}
export function nullValue():DataValue{return{kind:'null',value:null};}
export function texts(rows:DataRows):string[]{return rows.rows.map(row=>{const field=row[0];assert.ok(field?.kind==='text','expected original text ID');return field.value;});}
export function observeReads(db:Connection):string[]{const reads:string[]=[];originalSql(db).authorizer((context:AuthContext)=>{const action=context.action;if(action.kind==='Read')reads.push(action.tableName);else if(action.kind==='Transaction')reads.push('TRANSACTION');return Authorization.Allow;});return reads;}
export function stopObserving(db:Connection){originalSql(db).authorizer(null);}
