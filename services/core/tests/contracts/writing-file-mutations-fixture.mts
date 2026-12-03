import assert from 'node:assert/strict';
import {mkdir,writeFile} from 'node:fs/promises';
import path from 'node:path';
import type {TestContext} from 'node:test';
import {encodeJsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import type {Input,Decision,SaveFileRequest,Manuscript} from '@research-assistant/workbench-backend-sdk/writing-project';
import type {FileChangeAction,FileSavePlan} from '@research-assistant/workbench-backend-sdk/writing-file';
import {CatalogResources} from '../../src/runtime-plugins/project-files/files/catalog.mts';
import {ChangeResources} from '../../src/runtime-plugins/project-files/files/changes.mts';
import {DeletionResources} from '../../src/runtime-plugins/project-files/files/deletion.mts';
import {CompileManager} from '../../src/compile-activity.mts';
import {TextFileError} from '../../src/scoped-text-files.mts';
import {RuntimePluginError} from '../../src/runtime-plugins/index.mts';
import type {Connection} from '../../src/storage/connection.mts';
import type {ReferenceKeeper} from '../../src/agent/repository/record-references.mts';
import {fixture as baseFixture,key,sha} from './writing-file-recovery-fixture.mts';
import {statements} from './writing-file-mutations-sql.mts';
export {key,sha,statements};
export async function fixture(t:TestContext){
 let connection:Awaited<ReturnType<typeof baseFixture>>['db']|undefined;t.after(async()=>{if(connection?.open){connection.authorizer(null);if(connection.inTransaction)await connection.exec('ROLLBACK');}});
 const f=await baseFixture(t),db=f.db;connection=db;
 await db.exec(`pragma foreign_keys=on;drop table manuscript_files;
 create table manuscript_files(manuscript_id text references manuscripts(id) on delete cascade,relative_path text,file_kind text,byte_size integer,sha256 text,modified_at text,primary key(manuscript_id,relative_path));
 create table manuscript_compile_runs(id text primary key,manuscript_id text,status text);
 create table writing_note_catalog(manuscript_id text,relative_path text,source_hash text,note_id text unique,state text,error_cause text,primary key(manuscript_id,relative_path));
 create table writing_note_catalog_body(manuscript_id text,relative_path text,search_text text,folded_text text,primary key(manuscript_id,relative_path));`);
 const manifest={id:'project_fixture'},catalog={async resource(selected:string,requested:string){assert.equal(selected,key);assert.equal(f.held,0);if(requested==='manifest.json')return {bytes:encodeJsonValue(manifest),mimeType:'application/json'};const sql=statements[requested.replace(/^data\//u,'')];if(sql===undefined)throw new RuntimePluginError('fixture_missing_resource',requested);return {bytes:Buffer.from(sql),mimeType:'text/plain'};}};
 const selected={packageKey:key,manifest};
 const record:unknown=await Reflect.apply(CatalogResources.load,CatalogResources,[catalog,selected]);assert.ok(record instanceof CatalogResources);
 const changes:unknown=await Reflect.apply(ChangeResources.load,ChangeResources,[catalog,selected]);assert.ok(changes instanceof ChangeResources);
 // This schema has no Core owner of referring rows; a test names the keepers it needs.
 const keepers:ReferenceKeeper[]=[],deletion:unknown=await Reflect.apply(DeletionResources.load,DeletionResources,[catalog,selected,keepers]);assert.ok(deletion instanceof DeletionResources);
 const manager=new CompileManager(),cacheRoot=path.join(f.directory,'cache',f.id);await mkdir(cacheRoot);await writeFile(path.join(cacheRoot,'retained.pdf'),'synthetic cache');
 const physical:string[]=[],access=f.access;let fault:{method:string;cause:unknown}|null=null;
 const files=new Proxy(access,{get(target,property){const value:unknown=Reflect.get(target,property);if(typeof value!=='function')return value;return(...args:unknown[])=>{if(['save','create','rename','delete'].includes(String(property)))assert.equal(f.held,1,'original connection stays held across physical mutation');physical.push(String(property)+':'+String(args[0]??''));if(fault?.method===property)throw fault.cause;return Reflect.apply(value,target,args);};}});
 Object.assign(f.operation.store,{manuscriptFiles(id:string){assert.equal(id,f.id);return files;}});
 let action:FileChangeAction|null=null,projection:FileSavePlan['catalog']={kind:'ignored'};
 const prior=f.decide;
 async function project(input:Extract<Input,{kind:'planFileChange'}>):Promise<Manuscript>{const decision=await prior({kind:'getProject',manuscriptId:input.request.manuscriptId.trim(),rows:input.manuscript});if(decision.kind!=='project')throw new Error('fixture requires an observed manuscript');return decision.manuscript;}
 const decide=async(input:Input):Promise<Decision>=>{switch(input.kind){case'prepareFileSave':return {kind:'fileSavePrepared',preparation:{request:input.request,fileKind:'tex',note:{kind:'ignored'}}};case'finishFileSave':return {kind:'fileSave',plan:{preparation:input.preparation,catalog:projection,duplicateIdentityCause:'synthetic duplicate identity'}};case'prepareFileChange':return {kind:'fileChangePrepared',request:input.request};case'planFileChange':return {kind:'fileChange',plan:{request:input.request,manuscript:await project(input),action:action??(input.request.kind==='delete'?{kind:'delete'}:{kind:'rename',touchDestination:false,onUnindexed:'fileNotFound',rootMetadata:null})}};case'prepareDeletion':return {kind:'deletionNeedsCompileCheck',manuscriptId:f.id};case'verifyDeletion':return {kind:'deletion',manuscriptId:f.id};default:return prior(input);}};f.setDecide(decide);
 const oldSetExec=f.setExec;let execHook:((text:string,next:()=>Promise<void>)=>Promise<void>)|null=null;oldSetExec(async(text,next)=>{f.events.push('sql:'+text);return execHook?execHook(text,next):next();});
 async function seedIndex(relativePath='main.tex',fileKind='tex'){const [text,hash]=await access.read(relativePath);await f.resources.index(db,f.id,relativePath,fileKind,BigInt(Buffer.byteLength(text)),hash);}
 async function archived(){await db.run("update manuscripts set status='archived' where id=?1",[f.id]);}
 function request(content='next 文本 🧪',relativePath='main.tex',expectedSha256:string|null=null):SaveFileRequest{return {manuscriptId:f.id,relativePath,content,expectedSha256};}
 return Object.assign(f,{record,changes,deletion,keepers,manager,cacheRoot,physical,decide,seedIndex,archived,request,setProjection(value:typeof projection){projection=value;},setChangeAction(value:typeof action){action=value;},setPhysicalFault(method:string,cause:unknown){fault={method,cause};},setExec(value:typeof execHook){execHook=value;}});
}
