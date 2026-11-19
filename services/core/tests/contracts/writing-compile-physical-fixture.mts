import assert from 'node:assert/strict';
import {mkdir,mkdtemp,writeFile,rm,readFile} from 'node:fs/promises';
import path from 'node:path';
import {randomUUID,createHash} from 'node:crypto';
import type {TestContext} from 'node:test';
import sqlite3 from '@appthreat/sqlite3';
import {AppStore} from '../../src/storage/app-store.mts';
import {Database} from '../../src/data-interface/database.mts';
import {AsyncRwLock,AsyncMutex} from '../../src/storage/synchronization.mts';
import {PublicationProofCache} from '../../src/storage/publication-proofs.mts';
import {Approvals} from '../../src/system-documents/approvals.mts';
import {Sql} from '../../src/runtime-plugins/writing-projects/compile/resources.mts';
import * as repository from '../../src/runtime-plugins/writing-projects/compile/repository.mts';
import * as execution from '../../src/runtime-plugins/writing-projects/compile/execution.mts';
import {ExitStatus} from '../../src/runtime-plugins/writing-projects/compile/process.mts';
import {statements,migration} from './writing-compile-repository-sql.mts';
import {encodeJsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import type {LatexToolchainInfo,Completion} from '@research-assistant/workbench-backend-sdk/writing-compile';
export const pdfBytes=Buffer.from('%PDF-1.7\nsynthetic header/tail fixture\n%%EOF\n');
export const hash=(bytes:string|Uint8Array)=>createHash('sha256').update(bytes).digest('hex');
export async function fixture(t:TestContext){
 const parent=path.resolve('.tmp/tests/writing-compile-physical');await mkdir(parent,{recursive:true});const directory=await mkdtemp(path.join(parent,'case-'));t.after(()=>rm(directory,{recursive:true,force:true}));const db=await sqlite3.open(':memory:');t.after(async()=>{db.authorizer(null);if(db.inTransaction)await db.exec('ROLLBACK');await db.close();});
 await db.exec('pragma foreign_keys=on;create table manuscripts(id text primary key,root_path text,status text,updated_at text);create table content_objects(sha256 text primary key,relative_path text,mime_type text,byte_size integer,created_at text);');await db.exec(migration);const id=randomUUID();await db.run("insert into manuscripts(id,root_path,status) values(?1,'main.tex','active')",[id]);
 const database=Database.forCompatibilityFixture(db),shared={connection:database,contentIo:new AsyncRwLock(),retained:new Set<string>(),bibliographyIo:new AsyncMutex<void>(undefined),proofs:new PublicationProofCache(),textPatchBoot:randomUUID(),systemDocumentApprovals:new Approvals()};
 const candidate:unknown=Reflect.construct(AppStore,[{dataDirectory:directory,agentConfigurationDirectory:path.join(directory,'config')},{},shared]);assert.ok(candidate instanceof AppStore);const store=candidate;
 const source=path.join(store.manuscriptDirectory(),id,'source');await mkdir(source,{recursive:true});await writeFile(path.join(source,'main.tex'),'original source 中文 🧪');await mkdir(store.contentDirectory(),{recursive:true});await mkdir(store.writingCacheDirectory(),{recursive:true});
 const manifest={id:'writing_projects'},selected={packageKey:'synthetic-compile-package',manifest};const value:unknown=await Reflect.apply(Sql.load,Sql,[{async resource(key:string,name:string){assert.equal(key,selected.packageKey);if(name==='manifest.json')return {bytes:encodeJsonValue(manifest)};const text=statements[name.replace(/^data\//u,'')];assert.ok(text);return {bytes:Buffer.from(text)};}},selected]);assert.ok(value instanceof Sql);const sql=value;
 async function script(body:string,name='tool.mts'){const filename=path.join(directory,name);await writeFile(filename,'#!'+process.execPath+'\n'+body+'\n',{mode:0o700});return filename;}
 const executable=await script('process.stdout.write("original stdout");process.stderr.write("original stderr");');
 const toolchain:LatexToolchainInfo={available:true,tools:[{name:'latexmk',available:true,path:executable,version:'synthetic'},{name:'synctex',available:true,path:executable,version:'synthetic'}],supportedEngines:['xelatex'],checkedAt:'original-time'};
 async function queued(){await using guard=await store.connection();return repository.createRun(sql,guard.raw,id,'xelatex');}
 async function prepared(){const run=await queued();return execution.prepare(store,sql,run.id,id,'main.tex',toolchain);}
 const launched=(status:'completed'|'cancelled'|'timedOut'='completed',code:number|null=0)=>new execution.Launched({state:status,status:new ExitStatus(code,null),stdout:'out',stderr:'err'},'original raw log');
 const completion=(status:Completion['status']='succeeded'):Completion=>({status,diagnostics:[{severity:'warning',message:'original diagnostic',file:'main.tex',line:3n,column:null}]});
 async function readRun(id:string){await using guard=await store.connection();return repository.getRun(sql,guard.raw,id);}
 async function writePdf(prepared:execution.Prepared,bytes:Uint8Array=pdfBytes){await writeFile(path.join(prepared.output,'main.pdf'),bytes);}
 async function files(){return readFile(path.join(source,'main.tex'),'utf8');}
 return {directory,db,database,store,id,source,sql,toolchain,executable,script,queued,prepared,launched,completion,readRun,writePdf,files};
}
