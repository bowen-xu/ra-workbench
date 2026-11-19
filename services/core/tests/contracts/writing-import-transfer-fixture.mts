/** Original public SQL; byte hashes checked against Core ASSETS. */
export const statements:Readonly<Record<string,string>>={
  "project-standalone-upsert.v1.sql": "insert into research_projects (id, title, summary, created_at)\n         values (?1, '论文写作', '', strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))\n         on conflict(id) do nothing\n",
  "project-insert.v1.sql": "insert into manuscripts (id, project_id, title, root_path, created_at, updated_at)\n         values (?1, ?2, ?3, ?4, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'),\n                 strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))\n",
  "project-update.v1.sql": "update manuscripts set title = ?2, root_path = ?3,\n             updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')\n         where id = ?1\n",
  "project-delete.v1.sql": "delete from manuscripts where id = ?1\n"
};
import assert from 'node:assert/strict';
import {mkdir,writeFile,readdir,rm} from 'node:fs/promises';
import path from 'node:path';
import type {TestContext} from 'node:test';
import type {Input,Decision,Manuscript} from '@research-assistant/workbench-backend-sdk/writing-project';
import {STANDALONE_PROJECT_ID} from '@research-assistant/workbench-backend-sdk/writing-project';
import type {Input as TransferInput,Decision as TransferDecision} from '@research-assistant/workbench-backend-sdk/writing-transfer';
import type {AdoptionInput,AdoptionDecision} from '@research-assistant/workbench-backend-sdk/writing-bibliography/adoption';
import type {DataRows} from '@research-assistant/workbench-backend-sdk/data';
import type {Connection} from '../../src/storage/connection.mts';
import {PluginDataError} from '../../src/data-interface/plugin-resources.mts';
import {Sql} from '../../src/runtime-plugins/writing-projects/files/bibliography.mts';
import {ASSETS} from '../../src/runtime-plugins/writing-projects/files/bibliography/grants.mts';
import {fixture as baseFixture,sha,key} from './bibliography-publication-proof-fixture.mts';
import {statements as publicStatements} from './bibliography-publication-proof-fixture.mts';
import {statements as baseStatements} from './bibliography-row-rekey-fixture.mts';
import {extraStatements} from './bibliography-read-runtime-fixture.mts';
import {preparationStatements} from './bibliography-mutation-routing-fixture.mts';
import {statements as adoptionStatements} from './bibliography-adoption-recovery-fixture.mts';
export {key,sha};
export const projectFiles=['main.tex','refs.bib'] as const,sourceText='\\cite{old}',bibText='@article{old,title={原始}}';
/** Actual files, SQLite, Runtime/Reader and guard. Native choices, indexing,
 * lifecycle follow-ups and resource row projections are explicit finite ports.
 */
export function defaultTransfer(input:TransferInput):TransferDecision{switch(input.kind){case'inspectImport':return {kind:'directory',inspection:{byteSize:0n,files:projectFiles,rootCandidates:[]}};case'discoverRoots':return {kind:'roots',candidates:['main.tex']};case'selectRoot':return {kind:'root',relativePath:'main.tex'};case'duplicateTitle':return {kind:'title',title:'Copied'};default:throw new Error('unexpected transfer '+input.kind);}}
export async function fixture(t:TestContext,{fresh=false}:{fresh?:boolean}={}){
 const f=await baseFixture(t),db=f.db,id=f.diskId;Object.defineProperty(f.operation,'manuscriptId',{value:id});
 await db.exec('create table research_projects(id text primary key,title text,summary text,created_at text);create table manuscripts(id text primary key,project_id text,title text,root_path text,created_at text,updated_at text)');
 if(!fresh)await db.run('insert into manuscripts values(?1,?2,?3,?4,?5,?5)',[id,STANDALONE_PROJECT_ID,'Original','main.tex','time']);
 if(fresh)await rm(f.root,{recursive:true,force:true});
 const sources=path.join(f.directory,'external');await mkdir(sources);await writeFile(path.join(sources,'main.tex'),sourceText);await writeFile(path.join(sources,'refs.bib'),bibText);
 const fileKinds:Record<string,readonly[string,boolean]>={'main.tex':['tex',false],'refs.bib':['bib',true],'assets/a.bin':['other',false],'assets/b.bin':['other',false],'assets/refs.bib':['bib',true],'assets/main.tex':['tex',false]};
 Object.assign(f.operation.store,{manuscriptDirectory(){return f.directory;},manuscriptFiles(manuscriptId:string){assert.equal(manuscriptId,id);return f.access;}});
 for(const[name,text]of Object.entries(statements)){const asset=ASSETS.find(([name_])=>name_===name);assert.ok(asset,name);assert.equal(sha(text),asset[1]);}
 const sql:unknown=Reflect.construct(Sql,[new Map(Object.entries({...baseStatements,...extraStatements,...preparationStatements,...adoptionStatements,...publicStatements,...statements})),null]);assert.ok(sql instanceof Sql);Object.defineProperty(f.runtime,'sql',{value:sql});
 const lifecycle:string[]=[],originals:(readonly (readonly[string,string])[]|null)[]=[];
 Object.assign(f.runtime,{async adopt(){lifecycle.push('adopt');},async publish(){lifecycle.push('publish');},async regenerate(force:boolean){assert.equal(force,false);lifecycle.push('regenerate');},async adoptWithOriginals(_outcome:unknown,values:readonly (readonly[string,string])[]|null){originals.push(values);lifecycle.push('adoptOriginals');}});
 async function projectRows(connection:Connection,manuscriptId:string):Promise<DataRows>{const row=await connection.get('select id,title,root_path from manuscripts where id=?1',[manuscriptId]);if(!row)return {rows:[]};const cells=[row.id,row.title,row.root_path];if(cells.some(value=>typeof value!=='string'))throw new Error('invalid finite project row');return {rows:[cells.map(value=>{if(typeof value!=='string')throw new Error('invalid finite project cell');return {kind:'text',value};})]};}
 Object.assign(f.operation.resources,{projects:{get:projectRows,async recheck(connection:Connection,manuscriptId:string,captured:DataRows){assert.deepEqual(await projectRows(connection,manuscriptId),captured);}},async files(){return {rows:[]};},async pending(){return {rows:[]};},async recheckPending(_db:Connection,_id:string,rows:unknown){assert.deepEqual(rows,{rows:[]});}});
 let onTransfer:(input:TransferInput)=>TransferDecision|Promise<TransferDecision>=defaultTransfer;
 const defaultAdoption=(input:AdoptionInput):AdoptionDecision=>{if(input.kind==='resourcePath'){const kind=fileKinds[input.relativePath];if(!kind)throw new Error('unconfigured finite file path '+input.relativePath);return {kind:'resourcePath',fileKind:kind[0],managedBibliography:kind[1]};}if(input.kind==='normalizeResources')return {kind:'resourcesNormalized',plan:{files:[],mapping:{},documentMapping:{}}};if(input.kind==='resourceSource')return {kind:'resourceSource',text:input.source};throw new Error('unexpected adoption '+input.kind);};let onAdoption:(input:AdoptionInput)=>AdoptionDecision|Promise<AdoptionDecision>=defaultAdoption;
 const decide=async(input:Input):Promise<Decision>=>{switch(input.kind){case'getProject':{const row=input.rows.rows[0];if(!row)return {kind:'rejected',reason:'manuscriptNotFound'};const title=row[1],root=row[2];if(title?.kind!=='text'||root?.kind!=='text')throw new Error('invalid finite project facts');const manuscript:Manuscript={id:input.manuscriptId,projectId:STANDALONE_PROJECT_ID,title:title.value,rootPath:root.value,status:'active',createdAt:'time',updatedAt:'time'};return {kind:'project',manuscript};}case'prepareCreation':return {kind:'creation',plan:{manuscriptId:id,scope:{kind:'standalone',projectId:STANDALONE_PROJECT_ID},metadata:{kind:'ready',metadata:{title:input.draft.title.trim(),rootPath:'main.tex'}},initialTemplate:null}};case'prepareAgentFileChanges':return {kind:'agentFileChangesPrepared',policies:input.relativePaths.map(relativePath=>{const kind=fileKinds[relativePath];if(!kind)throw new Error('unconfigured finite policy');return {relativePath,fileKind:kind[0],editable:true};})};case'transfer':return {kind:'transfer',decision:await onTransfer(input.input)};case'bibliographyAdoption':return {kind:'bibliographyAdoption',decision:await onAdoption(input.input)};case'prepareFileRecovery':lifecycle.push('recover');return {kind:'fileRecovery',manuscriptId:id,recovery:null};case'listFiles':return {kind:'files',files:[{manuscriptId:id,relativePath:'main.tex',kind:'tex',sizeBytes:1n,sha256:'a'.repeat(64),modifiedAt:'time'}]};default:throw new Error('unexpected finite Native '+input.kind);}};f.setDecide(decide);
 const exec=db.exec.bind(db);let execHook:((sql:string,next:()=>Promise<void>)=>Promise<void>)|null=null;Object.defineProperty(db,'exec',{value:(sql:string)=>execHook?execHook(sql,()=>exec(sql)):exec(sql)});
 async function source(name:string,bytes:string|Uint8Array){const file=path.join(sources,name);await mkdir(path.dirname(file),{recursive:true});await writeFile(file,bytes);return file;}
 async function staging(){try{return (await readdir(path.dirname(f.root))).filter(name=>name.startsWith('.writing-resources-'));}catch(cause){if(typeof cause==='object'&&cause!==null&&'code' in cause&&cause.code==='ENOENT')return [];throw cause;}}
 return Object.assign(f,{id,sources,source,staging,lifecycle,originals,fileKinds,decide,decideAdoption:defaultAdoption,setTransfer(value:typeof onTransfer){onTransfer=value;},setAdoption(value:typeof onAdoption){onAdoption=value;},setExec(value:typeof execHook){execHook=value;}});
}
