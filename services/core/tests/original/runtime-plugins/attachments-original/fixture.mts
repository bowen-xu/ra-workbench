import {join as joinFixturePath} from 'node:path';
import {testRepositoryRoot} from '../../../../src/runtime/test-repository.mts';
import {allArrays as readArrayRows} from '../../../../src/storage/positional-sql.mts';
/** Entire original literature_attachments/tests/fixture.rs and resources test package. */
import assert from 'node:assert/strict';import type {TestContext} from 'node:test';
import {mkdir,writeFile,readdir,copyFile,readFile} from 'node:fs/promises';import {join} from 'node:path';import sqlite3 from '@appthreat/sqlite3';
import type {AttachmentPlanV1} from '@research-assistant/workbench-backend-sdk/attachments';
import {AppStore} from '../../../../src/storage/app-store.mts';import type {Connection} from '../../../../src/storage/connection.mts';import {migrate} from '../../../../src/storage/testing-migrations.mts';import {Database} from '../../../../src/data-interface/database.mts';
import {execute,AttachmentResources,AttachmentFailure,type AttachmentRequest} from '../../../../src/runtime-plugins/literature-attachments/index.mts';
import {SPECS} from '../../../../src/runtime-plugins/literature-attachments/resources/specs.mts';
import {RuntimePluginCatalog,TempDir,exists} from '../general-original/fixture.mts';
export {RuntimePluginCatalog,TempDir,exists,AttachmentResources,AttachmentFailure,SPECS};
export {json} from '../../ai/provider-original/fixture.mts';export {scalar,rowValues} from '../../ai/repository-original/fixture.mts';export {rejected} from '../context-original/fixture.mts';
export const PDF=Buffer.from('%PDF-1.7\nSynthetic attachment\0\xff\n','latin1');
export const text=(value:string)=>value;
const originals=joinFixturePath(testRepositoryRoot(), 'tests/fixtures/native-resources-v1/literature/');
export async function package_(directory:string,onlySpecs=false){const selected=join(directory,'packages/literature');await mkdir(join(selected,'data'),{recursive:true});await writeFile(join(selected,'manifest.json'),'{"id":"literature_library","entry":"entry.js","styles":[]}');await writeFile(join(selected,'entry.js'),'export {};\n');
  for(const name of onlySpecs?SPECS.map(spec=>spec.file):await readdir(originals))if(onlySpecs||name.startsWith('attachment-')||name==='catalog-save-duplicate-insert.v1.sql')await copyFile(join(originals,name),join(selected,'data',name));const catalog=new RuntimePluginCatalog(join(directory,'packages')),selectedPackage=(await catalog.discover()).packages[0];assert.ok(selectedPackage);return{catalog,package:selectedPackage};}
export async function resourcePackage(t:TestContext){const directory=await TempDir.new();t.after(()=>directory[Symbol.asyncDispose]());return{directory,...await package_(directory.path,true)};}
async function open(directory:string){const connection=await sqlite3.open(join(directory,'attachments.sqlite3'));await migrate(connection);const db=await Database.open(connection,join(directory,'data-log')),objects=join(directory,'objects');await mkdir(objects,{recursive:true});return AppStore.forTestDatabase(db,objects);}
export class Fixture {
  private constructor(readonly directory:TempDir,public store:AppStore,readonly resources:AttachmentResources){}
  static async new(t:TestContext){const directory=await TempDir.new(),store=await open(directory.path),p=await package_(directory.path),resources=await AttachmentResources.load(p.catalog,p.package),f=new Fixture(directory,store,resources);await f.sql(db=>db.exec("insert into bibliographic_items(id,item_type,title,created_at,updated_at) values('paper','document','Synthetic target','before','before'),('other','document','Synthetic other','before','before'); insert into literature_search(item_id,title,full_text) values('paper','Synthetic target','before'),('other','Synthetic other','before');"));t.after(async()=>{await f.close();await directory[Symbol.asyncDispose]();});return f;}
  async close(){const db=this.store.sharedAgentConnection();await db.shutdown();await db.raw.run(db=>db.close());}
  async sql<T>(fn:(db:Connection)=>Promise<T>):Promise<T>{const guard=await this.store.connection();try{return await fn(guard.raw);}finally{await guard.close();}}
  async source(name:string,bytes:Uint8Array){const path=join(this.directory.path,name);await writeFile(path,bytes);return path;}
  run(request:AttachmentRequest,plan:AttachmentPlanV1|null=null){return execute(this.store,this.resources,request,plan);}
  async attach(itemId:string,name:string,bytes:Uint8Array){const path=await this.source(name,bytes),result=await this.run({kind:'attach',itemId,path});assert.equal(result.kind,'attachment');return result.value;}
  async stored(attachment:string){return this.sql(async db=>{const row=await db.get('select o.relative_path from content_objects o join attachments a on a.content_sha256=o.sha256 where a.id=?1',[attachment]);assert.ok(row);const relative=Object.values(row)[0];assert.equal(typeof relative,'string');return join(this.store.contentDirectory(),relative);});}
  async remove(attachmentId:string){const result=await this.run({kind:'remove',itemId:'paper',attachmentId});assert.equal(result.kind,'removed');return result.value;}
  async read(attachmentId:string){const result=await this.run({kind:'read',attachmentId});assert.equal(result.kind,'bytes');return result.value;}
  rows(sql:string){return this.sql(async db=>{const statement=await db.prepare(sql);try{return (await readArrayRows(statement, []));}finally{await statement.finalize();}});}
  async prefix(){const values=[];for(const sql of ['select * from attachments order by id','select * from content_objects order by sha256','select * from duplicate_candidates order by id','select * from attachment_page_texts order by attachment_id,page_index','select * from full_text_index_jobs order by attachment_id','select * from reading_states order by item_id','select * from literature_search order by item_id'])values.push(await this.rows(sql));return values;}
  async reopen(){await this.close();this.store=await open(this.directory.path);return this;}
  async autocommit(){return this.sql(async db=>(!db.inTransaction));}
}
export async function failure(operation:Promise<unknown>){try{await operation;}catch(error){assert.ok(error instanceof AttachmentFailure);return error;}return assert.fail('original attachment operation must fail');}
export function bits64(value:number){const view=new DataView(new ArrayBuffer(8));view.setFloat64(0,value,true);return view.getBigUint64(0,true);}
export function page(pageIndex:number,text:string){return{pageIndex,text};}
export function index(f:Fixture,attachmentId:string,pages:readonly ReturnType<typeof page>[]){return f.run({kind:'index',itemId:'paper',attachmentId,pages});}
