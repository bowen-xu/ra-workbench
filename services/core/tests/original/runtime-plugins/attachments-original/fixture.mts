import {join as joinFixturePath} from 'node:path';
import {testRepositoryRoot} from '../../../../src/runtime/test-repository.mts';
import {allArrays as readArrayRows} from '../../../../src/storage/positional-sql.mts';
/** Entire original literature_attachments/tests/fixture.rs and resources test package. */
import assert from 'node:assert/strict';import type {TestContext} from 'node:test';
import {mkdir,writeFile,readdir,copyFile,readFile} from 'node:fs/promises';import {join} from 'node:path';
import {sources} from '../../../../src/app/core-sources.mts';
import {openNoteProjectionRuntime} from '../../../../src/notes/catalog/node-runtime.mts';
import {registerProjectionFunctions} from '../../../../src/notes/projection-functions.mts';
import {DataError} from '../../../../src/data-interface/error.mts';
import {DataRuntimeError} from '@research-assistant/data-runtime';
import {AcceptedDataResource} from '../../../../src/runtime-plugins/data.mts';
import type {AttachmentPlanV1} from '@research-assistant/workbench-backend-sdk/attachments';
import {AppStore} from '../../../../src/storage/app-store.mts';import type {Connection} from '../../../../src/storage/connection.mts';import {migrate} from '../../../../src/storage/testing-migrations.mts';import {Database} from '../../../../src/data-interface/database.mts';
import {execute,AttachmentResources,AttachmentFailure,type AttachmentRequest} from '../../../../src/runtime-plugins/literature-attachments/index.mts';
import {SPECS} from '../../../../src/runtime-plugins/literature-attachments/resources/specs.mts';
import {RuntimePluginCatalog,TempDir,exists} from '../general-original/fixture.mts';
export {RuntimePluginCatalog,TempDir,exists,AttachmentResources,AttachmentFailure,SPECS};
export {json} from '../../ai/provider-original/fixture.mts';export {rejected} from '../context-original/fixture.mts';
/** Original scalar i64 reads keep exact values without changing Core's SQL mode. */
export async function rowValues(db:Connection,sql:string,bindings:readonly(string|bigint)[]=[]):Promise<readonly unknown[]>{const statement=await db.prepare(sql,{integerMode:'bigint'});try{await statement.bind([...bindings]);const row=await statement.get({rowMode:'array'});assert.ok(Array.isArray(row));return row;}finally{await statement.finalize();}}
export async function scalar(db:Connection,sql:string,bindings:readonly(string|bigint)[]=[]):Promise<unknown>{return(await rowValues(db,sql,bindings))[0];}
export const PDF=Buffer.from('%PDF-1.7\nSynthetic attachment\0\xff\n','latin1');
export const text=(value:string)=>value;
const originals=joinFixturePath(testRepositoryRoot(), 'tests/fixtures/native-resources-v1/literature/');
export async function openSql(filename:string):Promise<Connection>{const factory=sources().sqlConnectionFactory;assert.ok(factory);return factory(filename);}
/** Original same-module cfg(test) access invokes the actual private producer. */
export function resource(resources:AttachmentResources,key:string):AcceptedDataResource{const producer:unknown=Reflect.get(resources,'resource');assert.ok(typeof producer==='function');const value:unknown=Reflect.apply(producer,resources,[key]);assert.ok(value instanceof AcceptedDataResource);return value;}
export function resourceCount(resources:AttachmentResources):number{const statements:unknown=Reflect.get(resources,'statements');assert.ok(statements instanceof Map);return statements.size;}
export async function package_(directory:string,onlySpecs=false){const selected=join(directory,'packages/literature');await mkdir(join(selected,'data'),{recursive:true});await writeFile(join(selected,'manifest.json'),'{"id":"literature_library","entry":"entry.js","styles":[]}');await writeFile(join(selected,'entry.js'),'export {};\n');
  for(const name of onlySpecs?SPECS.map(spec=>spec.file):await readdir(originals))if(onlySpecs||name.startsWith('attachment-')||name==='catalog-save-duplicate-insert.v1.sql')await copyFile(join(originals,name),join(selected,'data',name));const catalog=new RuntimePluginCatalog(join(directory,'packages')),selectedPackage=(await catalog.discover()).packages[0];assert.ok(selectedPackage);return{catalog,package:selectedPackage};}
export async function resourcePackage(t:TestContext){const directory=await TempDir.new();t.after(()=>directory[Symbol.asyncDispose]());return{directory,...await package_(directory.path,true)};}
async function open(directory:string){const projection=await openNoteProjectionRuntime();let connection:Connection|undefined,db:Database|undefined;try{connection=await openSql(join(directory,'attachments.sqlite3'));registerProjectionFunctions(connection,projection);await migrate(connection);db=await Database.open(connection,join(directory,'data-log'));const objects=join(directory,'objects');await mkdir(objects,{recursive:true});return {store:await AppStore.forTestDatabase(db,objects),projection};}catch(cause){try{if(db)await db.close();else await connection?.close();}catch(cleanup){throw new AggregateError([cause,cleanup],'attachment fixture cleanup failed');}projection.close();throw cause;}}
export class Fixture {
  private constructor(readonly directory:TempDir,public store:AppStore,readonly resources:AttachmentResources,private projection:Awaited<ReturnType<typeof openNoteProjectionRuntime>>){}
  static async new(t:TestContext){const directory=await TempDir.new(),{store,projection}=await open(directory.path);let f:Fixture|undefined;t.after(async()=>{if(f)await f.close();else{await store.sharedAgentConnection().close();projection.close();}await directory[Symbol.asyncDispose]();});const p=await package_(directory.path),resources=await AttachmentResources.load(p.catalog,p.package);f=new Fixture(directory,store,resources,projection);await f.sql(db=>db.exec("insert into bibliographic_items(id,item_type,title,created_at,updated_at) values('paper','document','Synthetic target','before','before'),('other','document','Synthetic other','before','before'); insert into literature_search(item_id,title,full_text) values('paper','Synthetic target','before'),('other','Synthetic other','before');"));return f;}
  async close(){const db=this.store.sharedAgentConnection();try{await db.close();}catch(cause){assert.ok(cause instanceof DataError&&cause.kind==='Admission'&&cause.cause instanceof DataRuntimeError&&cause.cause.code==='data_recovery_required');}this.projection.close();}
  async sql<T>(fn:(db:Connection)=>Promise<T>):Promise<T>{const guard=await this.store.connection();try{return await fn(guard.raw);}finally{await guard.close();}}
  async source(name:string,bytes:Uint8Array){const path=join(this.directory.path,name);await writeFile(path,bytes);return path;}
  run(request:AttachmentRequest,plan:AttachmentPlanV1|null=null){return execute(this.store,this.resources,request,plan);}
  async attach(itemId:string,name:string,bytes:Uint8Array){const path=await this.source(name,bytes),result=await this.run({kind:'attach',itemId,path});assert.equal(result.kind,'attachment');return result.value;}
  async stored(attachment:string){return this.sql(async db=>{const row=await db.get('select o.relative_path from content_objects o join attachments a on a.content_sha256=o.sha256 where a.id=?1',[attachment]);assert.ok(row);const relative=Object.values(row)[0];assert.equal(typeof relative,'string');assert.ok(typeof relative==='string');return join(this.store.contentDirectory(),relative);});}
  async remove(attachmentId:string){const result=await this.run({kind:'remove',itemId:'paper',attachmentId});assert.equal(result.kind,'removed');return result.value;}
  async read(attachmentId:string){const result=await this.run({kind:'read',attachmentId});assert.equal(result.kind,'bytes');return result.value;}
  rows(sql:string){return this.sql(async db=>{const statement=await db.prepare(sql,{integerMode:'bigint'});try{return (await readArrayRows(statement, []));}finally{await statement.finalize();}});}
  async prefix(){const values=[];for(const sql of ['select * from attachments order by id','select * from content_objects order by sha256','select * from duplicate_candidates order by id','select * from attachment_page_texts order by attachment_id,page_index','select * from full_text_index_jobs order by attachment_id','select * from reading_states order by item_id','select * from literature_search order by item_id'])values.push(await this.rows(sql));return values;}
  async reopen(){await this.close();const next=await open(this.directory.path);this.store=next.store;this.projection=next.projection;return this;}
  async autocommit(){return this.sql(async db=>(!db.inTransaction));}
}
export async function failure(operation:Promise<unknown>){try{await operation;}catch(error){assert.ok(error instanceof AttachmentFailure);return error;}return assert.fail('original attachment operation must fail');}
export async function real(db:Connection,sql:string):Promise<number>{const value=await scalar(db,sql);assert.ok(typeof value==='number'||typeof value==='bigint');return Number(value);}
export function bits64(value:unknown){assert.ok(typeof value==='number');const view=new DataView(new ArrayBuffer(8));view.setFloat64(0,value,true);return view.getBigUint64(0,true);}
export function page(pageIndex:number,text:string){return{pageIndex,text};}
export function index(f:Fixture,attachmentId:string,pages:readonly ReturnType<typeof page>[]){return f.run({kind:'index',itemId:'paper',attachmentId,pages});}
