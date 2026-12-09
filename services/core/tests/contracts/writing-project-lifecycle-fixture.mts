import assert from 'node:assert/strict';
import {mkdir,mkdtemp,rm,readFile} from 'node:fs/promises';
import path from 'node:path';
import {randomUUID,createHash} from 'node:crypto';
import type {TestContext} from 'node:test';
import sqlite3 from '@appthreat/sqlite3';
import {Database} from '../../src/data-interface/database.mts';
import {RuntimePluginCatalog,type RuntimePluginPackage} from '../../src/runtime-plugins/index.mts';
import {NativePreviewService,NativeProfile} from '../../src/runtime-plugins/native/index.mts';
import {InputSerde,DecisionSerde,STANDALONE_PROJECT_ID,type Input,type Decision,type Manuscript} from '@research-assistant/workbench-backend-sdk/writing-project';
import {encodeJsonValue,decodeJsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import {writeShape,type Serde} from '@research-assistant/workbench-backend-sdk/serde';
import {statements as lifecycleStatements,migration} from './writing-project-lifecycle-sql.mts';
export const fileStatements:Readonly<Record<string,string>>={
  'project-get.v1.sql': 'select id, project_id, title, root_path, status, created_at, updated_at\n             from manuscripts where id = ?1\n',
  'project-files.v1.sql': 'select manuscript_id, relative_path, file_kind, byte_size, sha256, modified_at\n         from manuscript_files where manuscript_id = ?1 order by relative_path collate nocase\n',
  'project-pending-citation-writes.v1.sql': 'select payload_json from manuscript_citation_key_writes where manuscript_id=?1\n',
  'project-clear-citation-writes.v1.sql': 'delete from manuscript_citation_key_writes where manuscript_id=?1\n',
  'project-file-upsert.v1.sql': "insert into manuscript_files\n             (manuscript_id, relative_path, file_kind, byte_size, sha256, modified_at)\n         values (?1, ?2, ?3, ?4, ?5, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))\n         on conflict(manuscript_id, relative_path) do update set\n             file_kind = excluded.file_kind,\n             byte_size = excluded.byte_size,\n             sha256 = excluded.sha256,\n             modified_at = excluded.modified_at\n",
  'project-touch.v1.sql': "update manuscripts set updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') where id = ?1\n",
};
const statements=lifecycleStatements;
export const template='original finite template 中文 🧪\n';
export const hash=(bytes:string|Uint8Array)=>createHash('sha256').update(bytes).digest('hex');
function wire<Value>(codec:Serde<Value>,value:unknown):Value{return codec.decode(encodeJsonValue(writeShape(codec.shape,value)));}
/** Real SQLite/resource execution, mutex guards, Native operation leases and files.
 * Catalog bytes and Native decisions are finite public-contract ports, not plugin policy. */
export async function fixture(t:TestContext){
 const parent=path.resolve('.tmp/tests/writing-project-lifecycle');await mkdir(parent,{recursive:true});const directory=await mkdtemp(path.join(parent,'case-'));t.after(()=>rm(directory,{recursive:true,force:true}));
 const db=await sqlite3.open(':memory:');db.configure('integerMode','bigint');t.after(async()=>{db.authorizer(null);if(db.inTransaction)await db.exec('ROLLBACK');await db.close();});
 await db.exec('pragma foreign_keys=on;create table research_projects(id text primary key,title text,summary text,created_at text);');await db.exec(migration);
 await db.run("insert into research_projects values('synthetic','Original','','original')");const id=randomUUID();await db.run("insert into manuscripts(id,project_id,title,root_path,created_at,updated_at) values(?1,'synthetic','Original','main.tex','original-created','original-updated')",[id]);
 const manuscripts=path.join(directory,'manuscripts'),source=path.join(manuscripts,id,'source');await mkdir(source,{recursive:true});await import('node:fs/promises').then(fs=>fs.writeFile(path.join(source,'main.tex'),'original source'));
 const database=Database.forCompatibilityFixture(db),originalLock=database.lock.bind(database);let held=0,blocked=false;
 Object.assign(database,{async lock(){const guard=await originalLock();held++;const close=guard.close.bind(guard),recover=guard.requireRecovery.bind(guard);let released=false;Object.assign(guard,{async close(){if(!released){released=true;held--;}await close();},requireRecovery(){blocked=true;recover();}});return guard;}});
 const key='b'.repeat(64),profile=NativeProfile.ProjectFiles,manifest=decodeJsonValue(encodeJsonValue({formatVersion:2n,id:NativeProfile.pluginId(profile),version:'0.0.1',apiVersion:1n,dependencies:{required:[],optional:[]},consumes:{required:[],optional:[]},provides:[{id:NativeProfile.capability(profile),version:1n},{id:'writing.import-preview',version:1n}],native:{protocolVersion:BigInt(NativeProfile.protocolVersion(profile)),os:process.platform==='darwin'?'macos':process.platform,arch:process.arch==='arm64'?'aarch64':process.arch==='x64'?'x86_64':process.arch,entry:'unused-fixture-host'}}));
 const package_:RuntimePluginPackage={packageKey:key,manifest},catalog=new RuntimePluginCatalog(path.join(directory,'unused-catalog')),resources:string[]=[];
 let resourceHook:(name:string)=>Promise<void>=async()=>{};
 Object.assign(catalog,{package(selected:string){assert.equal(selected,key);return package_;},async resource(selected:string,name:string){assert.equal(selected,key);resources.push(name);await resourceHook(name);if(name==='manifest.json')return {bytes:encodeJsonValue(manifest)};const sql=statements[name.replace(/^data\//u,'')];assert.ok(sql,'fixed resource '+name);return {bytes:Buffer.from(sql)};}});
 const service=new NativePreviewService(catalog),inputs:Input[]=[];
 async function defaultDecision(input:Input):Promise<Decision>{
  if(input.kind==='prepareCreation')return {kind:'creation',plan:{manuscriptId:input.manuscriptId,scope:input.draft.projectId?.trim()?{kind:'existing',projectId:input.draft.projectId.trim()}:{kind:'standalone',projectId:STANDALONE_PROJECT_ID},metadata:{kind:'ready',metadata:{title:input.draft.title.trim(),rootPath:input.draft.rootPath??'main.tex'}},initialTemplate:{content:template,kind:'tex'}}};
  if(input.kind==='verifyCreation')return {kind:'creation',plan:input.plan};
  if(input.kind==='checkRootKind')return {kind:'rootKindAccepted',relativePath:input.relativePath};
  if(input.kind==='prepareUpdate')return {kind:'metadata',manuscriptId:input.request.manuscriptId.trim(),decision:{kind:'ready',metadata:{title:input.request.title?.trim()??'Original',rootPath:input.request.rootPath??'main.tex'}}};
  if(input.kind==='getProject'){const row=input.rows.rows[0];if(row===undefined)return {kind:'rejected',reason:'manuscriptNotFound'};const text=(index:number)=>{const cell=row[index];assert.ok(cell?.kind==='text');return cell.value;};const manuscript:Manuscript={id:text(0),projectId:text(1),title:text(2),rootPath:text(3),status:text(4),createdAt:text(5),updatedAt:text(6)};return {kind:'project',manuscript};}
  throw new Error('unexpected finite input '+input.kind);
 }
 let decide=defaultDecision;
 Object.assign(service,{async projectDecision(selected:string,value:Input){assert.equal(selected,key);assert.equal(held,0,'SQL mutex must be released before Native wait');assert.equal(db.inTransaction,false);const input=wire(InputSerde,value);inputs.push(input);const requestId='lifecycle-request-'+inputs.length,decision=wire(DecisionSerde,await decide(input));return {instanceId:'lifecycle-instance',requestId,output:{input,decision}};}});
 async function row(target:string=id){return db.get('select * from manuscripts where id=?1',[target]);}
 async function file(target:string=id,relative='main.tex'){return readFile(path.join(manuscripts,target,'source',relative),'utf8');}
 return {directory,manuscripts,source,db,database,id,catalog,service,key,inputs,resources,defaultDecision,row,file,get held(){return held;},get blocked(){return blocked;},setDecide(value:typeof decide){decide=value;},setResourceHook(value:typeof resourceHook){resourceHook=value;}};
}
