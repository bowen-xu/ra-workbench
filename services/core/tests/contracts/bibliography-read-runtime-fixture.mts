/** Original finite public SQL resources; hashes are checked against Core ASSETS. */
export const extraStatements:Readonly<Record<string,string>>={
  "project-bibliography-status.v1.sql": "select relative_path, content_hash, generated_at, status\n             from managed_bibliographies where manuscript_id = ?1\n",
  "project-bibliography-retained-imports.v1.sql": "select citation_key,bibtex_entry from manuscript_bibliography_entries where manuscript_id=?1\n",
  "project-bibliography-record-status.v1.sql": "insert into managed_bibliographies (\n             manuscript_id, relative_path, content_hash, status, generated_at, projection_version\n         ) values (\n             ?1, ?4, ?2, ?3,\n             case when ?2 is null then null else strftime('%Y-%m-%dT%H:%M:%fZ', 'now') end, 1\n         ) on conflict(manuscript_id) do update set\n             relative_path = excluded.relative_path,\n             content_hash = excluded.content_hash,\n             status = excluded.status,\n             generated_at = case when excluded.content_hash is null\n                 then managed_bibliographies.generated_at else excluded.generated_at end\n"
};
import assert from 'node:assert/strict';
import {createHash}from'node:crypto';
import type {TestContext}from'node:test';
import {InputSerde,DecisionSerde,type Input,type Decision,type Manuscript,type BibliographyStatus}from'@research-assistant/workbench-backend-sdk/writing-project';
import type {DataRows}from'@research-assistant/workbench-backend-sdk/data';
import {fixture as sqlFixture,statements,checkpoint,files}from'./bibliography-row-rekey-fixture.mts';
import {Runtime,Sql}from'../../src/runtime-plugins/writing-projects/files/bibliography.mts';
import {ASSETS}from'../../src/runtime-plugins/writing-projects/files/bibliography/grants.mts';
import {DatabaseGuard}from'../../src/data-interface/database.mts';
import {DataError}from'../../src/data-interface/error.mts';
import {failure}from'../../src/runtime-plugins/writing-projects/index.mts';
import type {Connection}from'../../src/storage/connection.mts';
import type {TextFileError}from'../../src/scoped-text-files.mts';
export const id=checkpoint.manuscriptId,key='synthetic-writing-package';
export const manuscript:Manuscript={id,projectId:'project',title:'Original',rootPath:'/synthetic/manuscript',status:'active',createdAt:'time',updatedAt:'time'};
export const status:BibliographyStatus={relativePath:'refs.bib',contentHash:null,generatedAt:null,status:'ready',warnings:[]};
/** Real SQLite, Sql, Runtime, Reader and DatabaseGuard. Admission, resource reads, Native and file I/O are finite ports. */
export async function fixture(t:TestContext){
  const sql=await sqlFixture(t),db=sql.db;for(const [name,text]of Object.entries(extraStatements)){const reviewed=ASSETS.find(([asset])=>asset===name);assert.ok(reviewed,name);assert.equal(createHash('sha256').update(text).digest('hex'),reviewed[1]);}
  await db.exec('create table projects(id text,title text);create table managed_bibliographies(manuscript_id text primary key,relative_path text,content_hash text,status text,generated_at text,projection_version integer)');await db.run('insert into projects values(?1,?2)',[id,manuscript.title]);await db.run('insert into managed_bibliographies values(?1,?2,null,?3,null,1)',[id,'refs.bib','ready']);
  const events:string[]=[],requests:Input[]=[];let held=0,blocked=false,acquisition:unknown=undefined,resourceError:unknown=undefined,fileError:unknown=undefined;
  let onDecide:(input:Input)=>Decision|Promise<Decision>=input=>{switch(input.kind){case'getProject':return {kind:'project',manuscript};case'listFiles':return {kind:'files',files};case'citationMetadata':return {kind:'bibliographyStatus',status};case'bibliographyPublication':if(input.input.kind==='retention')return {kind:'bibliographyPublication',decision:{kind:'retained',keys:['a']}};throw new Error('unexpected publication input');default:throw new Error('unexpected fixture decision '+input.kind);}};
  async function projectRows(connection:Connection,manuscriptId:string):Promise<DataRows>{if(resourceError!==undefined)throw resourceError;const row=await connection.get('select id,title from projects where id=?1',[manuscriptId]);if(!row)return {rows:[]};assert.equal(typeof row.id,'string');assert.equal(typeof row.title,'string');if(typeof row.id!=='string'||typeof row.title!=='string')throw new Error('invalid fixture project');return {rows:[[{kind:'text',value:row.id},{kind:'text',value:row.title}]]};}
  const store={async connection(){if(acquisition!==undefined)throw acquisition;if(blocked)throw new DataError('Unavailable');assert.equal(held,0);held++;events.push('acquire');const guard:unknown=Reflect.construct(DatabaseGuard,[db,{block(){blocked=true;events.push('block');}},()=>{held--;events.push('release');},Promise.resolve()]);assert.ok(guard instanceof DatabaseGuard);return guard;},nativeNoteTrace(){return null;},manuscriptFiles(manuscriptId:string){assert.equal(manuscriptId,id);return {async read(path:string){assert.equal(held,0);events.push('file:'+path);if(fileError!==undefined)throw fileError;return ['text '+path,'hash'] as const;}};}};
  const operation={key,manuscriptId:id,store,resources:{projects:{get:projectRows},async files(connection:Connection,manuscriptId:string){if(resourceError!==undefined)throw resourceError;assert.equal(connection,db);assert.equal(manuscriptId,id);return {rows:[]};}},async decide(raw:Input){assert.equal(held,0,'Native must run after database guard disposal');events.push('native:'+raw.kind);const input=InputSerde.decode(InputSerde.encode(raw));requests.push(input);return {output:{input,decision:DecisionSerde.decode(DecisionSerde.encode(await onDecide(input)))},instanceId:'instance',requestId:'request-'+requests.length};},fileError(cause:TextFileError){return failure(cause.kind==='FileNotFound'?'not_found':'file_error',cause.message,key);}};
  const statementOwner:unknown=Reflect.construct(Sql,[new Map(Object.entries({...statements,...extraStatements})),null]);assert.ok(statementOwner instanceof Sql);const runtime:unknown=Reflect.construct(Runtime,[operation,statementOwner]);assert.ok(runtime instanceof Runtime);
  return {...sql,runtime,operation,events,requests,get held(){return held;},get blocked(){return blocked;},setDecide(value:typeof onDecide){onDecide=value;},setAcquisition(value:unknown){acquisition=value;},setResourceError(value:unknown){resourceError=value;},setFileError(value:unknown){fileError=value;}};
}
