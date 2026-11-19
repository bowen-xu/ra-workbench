/** Fixed public SQL from the original writing protocol; no private policy. */
export const statements:Readonly<Record<string,string>>={
  "project-get.v1.sql": "select id, project_id, title, root_path, status, created_at, updated_at\n             from manuscripts where id = ?1\n",
  "project-files.v1.sql": "select manuscript_id, relative_path, file_kind, byte_size, sha256, modified_at\n         from manuscript_files where manuscript_id = ?1 order by relative_path collate nocase\n",
  "project-pending-citation-writes.v1.sql": "select payload_json from manuscript_citation_key_writes where manuscript_id=?1\n",
  "project-clear-citation-writes.v1.sql": "delete from manuscript_citation_key_writes where manuscript_id=?1\n",
  "project-file-upsert.v1.sql": "insert into manuscript_files\n             (manuscript_id, relative_path, file_kind, byte_size, sha256, modified_at)\n         values (?1, ?2, ?3, ?4, ?5, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))\n         on conflict(manuscript_id, relative_path) do update set\n             file_kind = excluded.file_kind,\n             byte_size = excluded.byte_size,\n             sha256 = excluded.sha256,\n             modified_at = excluded.modified_at\n",
  "project-touch.v1.sql": "update manuscripts set updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') where id = ?1\n"
};
import assert from 'node:assert/strict';
import {mkdir,mkdtemp,rm} from 'node:fs/promises';
import path from 'node:path';
import type {TestContext} from 'node:test';
import {validateDataResourceGrant,type DataAccess,type DataResourceGrant} from '@research-assistant/workbench-backend-sdk/data';
import type {Input,Decision,CitationKeyRecovery} from '@research-assistant/workbench-backend-sdk/writing-project';
import {field,type ColumnCodec} from '../../src/data-interface/plugin-resources.mts';
import {AcceptedDataResource} from '../../src/runtime-plugins/data.mts';
import {FileResources} from '../../src/runtime-plugins/writing-projects/files/resources.mts';
import {ProjectReadResources} from '../../src/runtime-plugins/writing-projects/resources.mts';
import {FileOperation} from '../../src/runtime-plugins/writing-projects/files.mts';
import {AsyncMutex} from '../../src/storage/synchronization.mts';
import type {Connection} from '../../src/storage/connection.mts';
import {fixture as baseFixture,sha,key} from './writing-import-transfer-fixture.mts';
export {key,sha};
type Action=ConstructorParameters<typeof FileOperation>[5];
const text=['String'] as const;
const specs:readonly (readonly[string,string,DataAccess,readonly ColumnCodec[],readonly ColumnCodec[]])[]=[
 ['get','1a45b8c3b3897d30007ac62a0c174abdcebb60e609d7dc6d58ac4a689c7c1973','read',text,Array<ColumnCodec>(7).fill('String')],
 ['files','deebbd3b40405b9de6a1a5b44ec49903b0edffdbd9a173625497bd12fc539095','read',text,['String','String','String','I64','String','String']],
 ['pending-citation-writes','769b2dcdac8499f2828f31764d64863e0c8154f71db72cedd3c89d899d34bdba','read',text,text],
 ['clear-citation-writes','6524e8dd4c35b36242d03109c4d48b006a37ce776e35aa127846705c1c4d526d','write',text,[]],
 ['file-upsert','e0af4ccfc7fc60921abaa5f3fe7380d25eff58e882e48953788f6475120058da','write',['String','String','String','I64','String'],[]],
 ['touch','96589127b930fbaef08504cf202a7f5106694453e23c28e5df2c19239ad37989','write',text,[]]
];
/** Real Core resources, guarded connection, SQLite, scoped bytes and file operation.
 * Package acceptance and Native domain decisions are finite test ports.
 */
export async function fixture(t:TestContext){
 const f=await baseFixture(t),db=f.db;
 await db.exec("alter table manuscripts add column status text not null default 'active';create table manuscript_files(manuscript_id text,relative_path text,file_kind text,byte_size integer,sha256 text,modified_at text,primary key(manuscript_id,relative_path))");
 function accepted(name:string){const spec=specs.find(value=>value[0]===name);assert.ok(spec);const[,digest,access,parameters,columns]=spec,sql=statements['project-'+name+'.v1.sql'];assert.ok(sql);assert.equal(sha(sql),digest);const grant:DataResourceGrant={id:'writing.projects.'+name,version:1,sha256:digest,access,parameters:parameters.map(field),columns:columns.map(field)};validateDataResourceGrant(grant);const value:unknown=Reflect.construct(AcceptedDataResource,[grant,sql,key,'writing_projects']);assert.ok(value instanceof AcceptedDataResource);return value;}
 const projects:unknown=Reflect.construct(ProjectReadResources,[accepted('get'),accepted('get')]);assert.ok(projects instanceof ProjectReadResources);
 const resources:unknown=Reflect.construct(FileResources,[projects,accepted('files'),accepted('pending-citation-writes'),accepted('clear-citation-writes'),accepted('file-upsert'),accepted('touch')]);assert.ok(resources instanceof FileResources);Object.defineProperty(f.operation,'resources',{value:resources});
 const exports=await mkdtemp(path.join(path.dirname(f.directory),'export-'));t.after(()=>rm(exports,{recursive:true,force:true}));
 const mutex=new AsyncMutex<void>(undefined);let ioError:unknown=undefined;
 Object.assign(f.operation.store,{contentDirectory(){return path.join(f.directory,'content');},writingCacheDirectory(){return path.join(f.directory,'cache');},async bibliographyIo(){if(ioError!==undefined)throw ioError;const owner=await mutex.acquire();f.events.push('io:acquire');return {[Symbol.asyncDispose]:async()=>{owner.release();f.events.push('io:release');}};}});
 const physical:string[]=[],access=f.access;let ioFault:{method:string;cause:unknown}|null=null;
 const io=new Proxy(access,{get(target,property){const value:unknown=Reflect.get(target,property);if(typeof value!=='function')return value;return(...args:unknown[])=>{assert.equal(f.held,0);physical.push(String(property)+':'+String(args[0]??''));if(ioFault?.method===property)throw ioFault.cause;return Reflect.apply(value,target,args);};}});
 Object.assign(f.operation.store,{manuscriptFiles(id:string){assert.equal(id,f.id);return io;}});
 const index=resources.index.bind(resources),clear=resources.clear.bind(resources);let indexError:unknown=undefined,clearError:unknown=undefined,indexHook:((connection:Connection)=>Promise<void>)|null=null;
 Object.defineProperty(resources,'index',{value:async(...args:Parameters<FileResources['index']>)=>{f.events.push('index:'+args[1]+':'+args[2]);if(indexHook)await indexHook(args[0]);if(indexError!==undefined)throw indexError;return index(...args);}});
 Object.defineProperty(resources,'clear',{configurable:true,value:async(...args:Parameters<FileResources['clear']>)=>{f.events.push('clear');if(clearError!==undefined)throw clearError;return clear(...args);}});
 let recovery:CitationKeyRecovery|null=null;
 const originalDecide=f.decide;
 const decide=async(input:Input):Promise<Decision>=>{if(input.kind==='prepareFileRecovery')return {kind:'fileRecovery',manuscriptId:f.id,recovery:input.pending.rows.length===0?null:recovery};if(input.kind==='noteAsset')return {kind:'noteAsset',decision:{kind:'validated'}};if(input.kind==='getProject'){const row=input.rows.rows[0];if(!row)return {kind:'rejected',reason:'manuscriptNotFound'};const cell=(index:number)=>{const value=row[index];if(value?.kind!=='text')throw new Error('invalid finite project column '+index);return value.value;};return {kind:'project',manuscript:{id:cell(0),projectId:cell(1),title:cell(2),rootPath:cell(3),status:cell(4),createdAt:cell(5),updatedAt:cell(6)}};}return originalDecide(input);};f.setDecide(decide);
 function makeOperation(action:Action){const value:unknown=Reflect.construct(FileOperation,[f.operation.store,{async projectDecision(selected:string,input:Input){assert.equal(selected,key);return f.operation.decide(input);}},resources,key,f.id,action]);assert.ok(value instanceof FileOperation);return value;}
 async function pending(payload='original-redo'){await db.run('insert into manuscript_citation_key_writes values(?1,?2) on conflict(manuscript_id) do update set payload_json=excluded.payload_json',[f.id,payload]);}
 async function remaining(){return db.all('select * from manuscript_citation_key_writes');}
 async function indexed(){const mode=db.integerMode;db.configure('integerMode','bigint');try{return await db.all('select * from manuscript_files order by relative_path');}finally{db.configure('integerMode',mode);}}
 await mkdir(path.join(f.directory,'content'));await mkdir(path.join(f.directory,'cache'));
 return Object.assign(f,{resources,projects,exports,physical,makeOperation,decide,pending,remaining,indexed,setRecovery(value:typeof recovery){recovery=value;},setIoError(value:unknown){ioError=value;},setPhysicalError(method:string,cause:unknown){ioFault={method,cause};},setIndexError(value:unknown){indexError=value;},setClearError(value:unknown){clearError=value;},setIndexHook(value:typeof indexHook){indexHook=value;}});
}
