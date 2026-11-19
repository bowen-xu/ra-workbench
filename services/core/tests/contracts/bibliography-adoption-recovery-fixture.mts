/** Original public SQL, checked against Core ASSETS. */
export const statements:Readonly<Record<string,string>>={
  "project-bibliography-adoption-registered.v1.sql": "select exists(select 1 from manuscript_bibliography_files where manuscript_id=?1 and relative_path=?2)\n",
  "project-bibliography-adoption-insert-file.v1.sql": "insert into manuscript_bibliography_files (manuscript_id, relative_path, original_content, support_content, content_hash)\n                values (?1,?2,?3,?4,?5)\n",
  "project-bibliography-adoption-insert-entry.v1.sql": "insert into manuscript_bibliography_entries (id,manuscript_id,citation_key,original_key,original_bibtex,\n                    imported_draft_json,bibtex_entry,literature_item_id,library_snapshot_json) values (?1,?2,?3,?4,?5,?6,?7,?8,?9)\n",
  "project-bibliography-adoption-insert-member.v1.sql": "insert into manuscript_bibliography_members values (?1,?2,?3)\n",
  "project-bibliography-adoption-bound-keys.v1.sql": "select citation_key from citation_bindings where manuscript_id = ?1\n",
  "project-bibliography-register-first.v1.sql": "insert into manuscript_bibliography_files(manuscript_id,relative_path,original_content,support_content,content_hash) values (?1,?2,?3,'',?4) on conflict(manuscript_id,relative_path) do nothing\n",
  "project-file-delete.v1.sql": "delete from manuscript_files where manuscript_id = ?1 and relative_path = ?2\n",
  "project-bibliography-update-binding.v1.sql": "update citation_bindings set bibtex_entry = ?3, state = 'active',\n             updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')\n         where manuscript_id = ?1 and source_item_id = ?2\n"
};
import assert from 'node:assert/strict';
import type {TestContext} from 'node:test';
import type {JsonOption} from '@research-assistant/workbench-backend-sdk/serde';
import type {JsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import type {AdoptionInput,AdoptionDecision,ImportedFile} from '@research-assistant/workbench-backend-sdk/writing-bibliography/adoption';
import type {ProjectBibliographyEntry} from '@research-assistant/workbench-backend-sdk/writing-bibliography';
import type {Input,Decision,ManuscriptFile} from '@research-assistant/workbench-backend-sdk/writing-project';
import type {Connection} from '../../src/storage/connection.mts';
import {Sql} from '../../src/runtime-plugins/writing-projects/files/bibliography.mts';
import {ASSETS} from '../../src/runtime-plugins/writing-projects/files/bibliography/grants.mts';
import type {AdoptionSql,AdoptionBatch} from '../../src/runtime-plugins/writing-projects/files/bibliography-adoption.mts';
import {fixture as baseFixture,sha,defaultPublication,id,key,oldHash} from './bibliography-publication-proof-fixture.mts';
import {statements as publicationStatements} from './bibliography-publication-proof-fixture.mts';
import {statements as baseStatements} from './bibliography-row-rekey-fixture.mts';
import {extraStatements} from './bibliography-read-runtime-fixture.mts';
import {preparationStatements} from './bibliography-mutation-routing-fixture.mts';
export {id,key,sha,oldHash};
export const importedPath='import.bib',importedText='@article{a,title={导入}}';
export const parsed:ImportedFile={path:importedPath,original:importedText,support:'% retained comment',entries:[{key:'a',originalKey:'Original',original:importedText,normalized:importedText,metadata:{count:9007199254740993n}}]};
export const adoptionSql:AdoptionSql={registered:statements['project-bibliography-adoption-registered.v1.sql']??'',insertFile:statements['project-bibliography-adoption-insert-file.v1.sql']??'',insertEntry:statements['project-bibliography-adoption-insert-entry.v1.sql']??'',insertMember:statements['project-bibliography-adoption-insert-member.v1.sql']??''};
export function defaultAdoption(input:AdoptionInput):AdoptionDecision{switch(input.kind){case'selectFile':return {kind:'selected',result:input.file.relativePath===importedPath?'read':'skip'};case'parse':return {kind:'parsed',files:[parsed]};case'validateEntry':return {kind:'entryAccepted'};case'canonicalEntry':return {kind:'canonicalEntry',text:'canonical entry'};case'fromLibrary':return {kind:'canonicalEntry',text:'library entry'};default:throw new Error('unexpected finite adoption '+input.kind);}}
export function entry(libraryItem:JsonOption,entryId='binding:source'):ProjectBibliographyEntry{return {id:entryId,manuscriptId:id,citationKey:'key',baseKey:null,originalKey:'original',originalBibtex:'old',bibtexEntry:'old',imported:{},current:{},libraryItemId:'source',libraryItem,paths:[]};}
/** Real adoption/restore algorithms, SQLite transactions and scoped disk reads.
 * Native policy, library snapshots, resource data and admission are finite test ports.
 */
export async function fixture(t:TestContext){
 const f=await baseFixture(t),db=f.db;await f.access.save(importedPath,importedText,null);
 for(const[name,text]of Object.entries(statements)){const asset=ASSETS.find(([name_])=>name_===name);assert.ok(asset,name);assert.equal(sha(text),asset[1]);}
 await db.exec('drop table manuscript_bibliography_members;create table manuscript_bibliography_members(manuscript_id text,relative_path text,entry_id text);create unique index synthetic_bibliography_path on manuscript_bibliography_files(manuscript_id,relative_path);create table manuscript_files(manuscript_id text,relative_path text)');
 const sql:unknown=Reflect.construct(Sql,[new Map(Object.entries({...baseStatements,...extraStatements,...preparationStatements,...publicationStatements,...statements})),null]);assert.ok(sql instanceof Sql);Object.defineProperty(f.runtime,'sql',{value:sql});
 let onAdoption:(input:AdoptionInput)=>AdoptionDecision|Promise<AdoptionDecision>=defaultAdoption;
 let ioFault:{method:string;cause:unknown}|null=null,onRead:((file:string)=>Promise<void>)|null=null,library:JsonOption=null,libraryAvailable=false;
 const reads:{path:string;held:number;transaction:boolean}[]=[],lifecycle:string[]=[];
 const io=new Proxy(f.access,{get(target,property){const value:unknown=Reflect.get(target,property);if(typeof value!=='function')return value;return async(...args:unknown[])=>{if(ioFault?.method===property)throw ioFault.cause;if(property==='read'){assert.equal(typeof args[0],'string');if(typeof args[0]!=='string')throw new Error('invalid file argument');reads.push({path:args[0],held:f.held,transaction:db.inTransaction});await onRead?.(args[0]);}return Reflect.apply(value,target,args);};}});
 Object.assign(f.operation.store,{manuscriptFiles(manuscriptId:string){assert.equal(manuscriptId,id);return io;},nativeNoteTrace(){return libraryAvailable?{packageKey:'finite-library',service:{}}:null;}});
 Object.assign(f.runtime,{async matchLibrary(_db:Connection,_reader:unknown,_draft:JsonValue):Promise<JsonOption>{return library;}});
 const files:readonly ManuscriptFile[]=[{manuscriptId:id,relativePath:importedPath,kind:'bib',sizeBytes:BigInt(Buffer.byteLength(importedText)),sha256:sha(importedText),modifiedAt:'time'}];
 const decide=async(input:Input):Promise<Decision>=>{if(input.kind==='bibliographyAdoption')return {kind:'bibliographyAdoption',decision:await onAdoption(input.input)};if(input.kind==='listFiles')return {kind:'files',files};if(input.kind==='prepareFileRecovery'){lifecycle.push('recover');return {kind:'fileRecovery',manuscriptId:id,recovery:null};}return f.decide(input);};f.setDecide(decide);
 Object.assign(f.operation.resources,{async pending(){return {rows:[]};},async recheckPending(_db:Connection,_id:string,rows:unknown){assert.deepEqual(rows,{rows:[]});}});
 const batch:AdoptionBatch={manuscriptId:id,parsed:[parsed],originals:null,files};
 async function rows(){return {files:await db.all('select * from manuscript_bibliography_files where relative_path=?1',[importedPath]),entries:await db.all('select * from manuscript_bibliography_entries'),members:await db.all('select * from manuscript_bibliography_members')};}
 const exec=db.exec.bind(db);let execHook:((sql:string,next:()=>Promise<void>)=>Promise<void>)|null=null;Object.defineProperty(db,'exec',{value:(sql:string)=>execHook?execHook(sql,()=>exec(sql)):exec(sql)});
 function recoveryPorts(entries:readonly ProjectBibliographyEntry[]=[],target='refs.bib'){
  Object.assign(f.runtime,{async adopt(){lifecycle.push('adopt');},async publish(){lifecycle.push('publish');},async entries(){lifecycle.push('entries');return entries;},async publishContext(){lifecycle.push('context');return {target,entries:[],support:''};},async linkImported(entryId:string,source:string){lifecycle.push('link:'+entryId+':'+source);}});
 }
 return Object.assign(f,{batch,files,reads,lifecycle,rows,decideAdoption:defaultAdoption,recoveryPorts,setAdoption(value:typeof onAdoption){onAdoption=value;},setRead(value:typeof onRead){onRead=value;},setIoFault(method:string,cause:unknown){ioFault={method,cause};},setLibrary(value:JsonOption,available=true){library=value;libraryAvailable=available;},setExec(value:typeof execHook){execHook=value;}});
}
