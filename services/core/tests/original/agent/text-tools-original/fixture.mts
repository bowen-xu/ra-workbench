import {closeDatabase} from '../catalog-child-original/sql-fixture.mts';
import {openFixtureConnection} from './sql-fixture.mts';
/** Original core/agent/text_tools/tests.rs complete shared fixture and helpers. */
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {join} from 'node:path';
import sqlite3 from '@appthreat/sqlite3';
import {isJsonObject} from '@research-assistant/agent-core/primitives';
import type {JsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import type {TestContext} from 'node:test';
import {AppStore} from '../../../../src/storage/index.mts';
import {migrate} from '../../../../src/storage/testing-migrations.mts';
import type {Connection} from '../../../../src/storage/connection.mts';
import {TextTools} from '../../../../src/agent/text-tools/index.mts';
import {RejectingToolExecutor} from '../../../../src/agent/composed-tools.mts';
import * as resourceGrants from '../../../../src/agent/context-session/resource-grants.mts';
import type {Resource} from '../../../../src/agent/context-session/sources.mts';
import * as submissions from '../../../../src/agent/repository/submissions.mts';
import * as notes from '../../../../src/notes/index.mts';
import * as decisions from '../../../../src/agent/text-tools/decisions.mts';
import {source} from '../../writing-resources/test-sources.mts';
import {TempDir} from '../../runtime-plugins/general-original/fixture.mts';
import type {GenerationPolicySource} from '../../../../src/ai/generation-policy.mts';
import type {PaperReadingSource} from '../../../../src/ai/paper-reading-source.mts';
export {notes, decisions, TempDir};
export {json} from '../../ai/provider-original/fixture.mts';
import {scalar as sqlScalar,rowValues as sqlRowValues,sqlInteger} from '../../sqlite-values.mts';
function originalSqlValue(value:unknown):unknown{return typeof value==='number'&&Number.isInteger(value)?sqlInteger(value):value;}
export async function scalar(...args:Parameters<typeof sqlScalar>):Promise<unknown>{return originalSqlValue(await sqlScalar(...args));}
export async function rowValues(...args:Parameters<typeof sqlRowValues>):Promise<readonly unknown[]>{return(await sqlRowValues(...args)).map(originalSqlValue);}
export interface Fixture {root:TempDir;tools:TextTools;page:string;parent:string}
const unavailable=(..._args:any[]):never=>{throw new Error('synthetic text-tools source callback must not be invoked');};
const textToolsGenerationSource:GenerationPolicySource={
  executeSuggestions:unavailable,executeResearchTask:unavailable,taskShape:unavailable,taskScope:unavailable,
  matrixContext:unavailable,evidencePreview:unavailable,evidencePersist:unavailable,executeOverview:unavailable,
  runDocling:unavailable,prepareSubmission:unavailable,generated:unavailable,revised:unavailable,decodeValue:unavailable,
  templateResolve:unavailable,structured:(_kind,value)=>value,unreviewedFields:requested=>requested,
  editableTemplate:value=>value,
};
const textToolsReadingSource:PaperReadingSource={
  attachmentPath:unavailable,prepare:unavailable,snapshotReady:unavailable,build:unavailable,persist:unavailable,
  load:unavailable,recanonicalize:unavailable,preview:unavailable,latest:unavailable,snapshotHash:async()=>null,
  validationLatestSnapshot:async()=>null,snapshotEvidenceRows:async()=>[],itemGeometry:unavailable,
  frozenEvidenceBelongs:unavailable,saveImages:unavailable,validateImages:unavailable,
};
export function object(value:JsonValue|undefined):Record<string,JsonValue>{assert.ok(isJsonObject(value));return value;}
export function array(value:JsonValue|undefined):JsonValue[]{assert.ok(Array.isArray(value));return value;}
export function string(value:JsonValue|undefined):string{assert.equal(typeof value,'string');assert.ok(typeof value==='string');return value;}
export async function page(db:Connection,title:string,parent:string|null,body:string):Promise<string>{
 const id=randomUUID();
 await db.run("insert into note_pages(id,title,parent_page_id,position,status,is_favorite,revision,schema_version,created_at,updated_at) values(?1,?2,?3,0,'active',0,0,1,'now','now')",[id,title,parent]);
 const document:notes.NoteDocument={title:null,schemaVersion:1n,pageId:id,blocks:[{id:randomUUID(),type:'paragraph',props:{privateSidecar:'kept'},content:{kind:'inline',items:[{type:'text',text:body,styles:[]}]},children:[]}]};
 await db.exec('BEGIN');try{await notes.saveDocumentIn(db,{document,expectedRevision:0n,saveReason:'manual'});await db.exec('COMMIT');}catch(error){await db.exec('ROLLBACK');throw error;}return id;
}
export async function fixture(t:TestContext,write:boolean):Promise<Fixture>{return fixtureWithStore(t,write,async root=>{const db=await openFixtureConnection(join(root,'fixture.sqlite3'));await migrate(db);return AppStore.forTest(db,join(root,'objects'));});}
export async function fixtureWithStore(t:TestContext,write:boolean,open:(root:string)=>Promise<AppStore>):Promise<Fixture>{
 const root=await TempDir.new();const store=await open(root.path);t.after(async()=>{await closeDatabase(store.sharedAgentConnection());await root[Symbol.asyncDispose]();});const db=await store.connection();
 try{const parent=await page(db.raw,'Parent',null,'parent'),pageId=await page(db.raw,'Note',null,'old'),conversation=randomUUID();
 await db.raw.run("insert into agent_conversations(id,title) values(?1,'Text patch fixture')",[conversation]);
 const resources:Resource[]=[parent,pageId].map(resourceId=>({kind:'noteGroup',resourceId,newMemberAccess:null,groupAccess:null,parts:[{resource:{kind:'note',resourceId},label:'Note',selected:true,access:write?'readWrite':'readOnly'}]}));
 const context=await resourceGrants.grants(db.raw,resources,source());await db.raw.exec('BEGIN');
 let record;try{record=await submissions.insertIn(db.raw,conversation,randomUUID(),{remoteCompactionV2:null,text:'Edit note',userInput:[],skillInstructions:[],model:{providerId:'fixture',modelId:'fixture',revision:null},reasoningEffort:null,serviceTier:null,context,instructions:[],instructionConfigs:[],skills:[]});await db.raw.exec('COMMIT');}catch(error){await db.raw.exec('ROLLBACK');throw error;}
 await db.raw.run('insert into agent_text_tool_contracts(conversation_id,request_id,version) values(?1,?2,2)',[record.conversation_id,record.request_id]);
 const testStore=store.withTestGenerationPolicySource(textToolsGenerationSource).withTestPaperReadingSource(textToolsReadingSource);
 return{root,tools:new TextTools(testStore,record,new RejectingToolExecutor(),new Set(),new Map(),null),page:pageId,parent};
 }finally{await db.close();}
}
export function path(id:string):string{return `source://notes/${id}`;}
export function read(f:Fixture,path:string){return f.tools.read({path,startChar:0n,maxChars:8000n,view:null});}
export function patch(path:string,old:string,replacement:string):string{return `*** Begin Patch\n*** Update File: ${path}\n@@\n-${old.replaceAll('\n','\n-')}\n+${replacement.replaceAll('\n','\n+')}\n*** End Patch`;}
export function decision(f:Fixture,review:decisions.Review,action:string):decisions.Decision{return{conversationId:f.tools.record.conversation_id,proposalId:review.proposalId,generation:review.generation,requestId:randomUUID(),action};}
export async function review(f:Fixture):Promise<decisions.Review>{const db=await f.tools.store.connection();try{const value=await decisions.review(db.raw,f.tools.record.conversation_id);assert.ok(value);return value;}finally{await db.close();}}
export async function withDb<T>(f:Fixture,body:(db:Connection)=>Promise<T>):Promise<T>{const db=await f.tools.store.connection();try{return await body(db.raw);}finally{await db.close();}}
