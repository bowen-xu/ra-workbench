import assert from 'node:assert/strict';
import type {TestContext} from 'node:test';
import sqlite3 from '@appthreat/sqlite3';
import {createHash} from 'node:crypto';
import type {Connection} from '../../src/storage/connection.mts';
import {DatabaseGuard} from '../../src/data-interface/database.mts';
import {DataError} from '../../src/data-interface/error.mts';
import {RuntimePluginError,type RuntimePluginPackage} from '../../src/runtime-plugins/index.mts';
import {NativeProfile} from '../../src/runtime-plugins/native/profile.mts';
import {QuerySql,queryCatalog} from '../../src/runtime-plugins/writing-projects/files/catalog-query.mts';
import {captureOwned} from '../../src/runtime-plugins/writing-projects/files/catalog-query/transaction.mts';
import {ASSETS} from '../../src/runtime-plugins/writing-projects/files/catalog-query/grants.mts';
import {encodeJsonValue,decodeJsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import {writeShape,type Serde} from '@research-assistant/workbench-backend-sdk/serde';
import {InputSerde,DecisionSerde,type Input} from '@research-assistant/workbench-backend-sdk/writing-project';
import {QuerySnapshotSerde,CatalogPageSerde,type QueryInput,type QueryDecision,type QueryPlan,type QuerySnapshot,type CatalogPage} from '@research-assistant/workbench-backend-sdk/writing-catalog-query';
import type {PageCatalogQuery} from '@research-assistant/workbench-backend-sdk/note-catalog-query';
import {statements} from './writing-catalog-query-sql.mts';
export {statements};
export const key='synthetic-catalog-package',versions=['p1','c1','t1'] as const;
export const query:PageCatalogQuery={category:'all',view:'all',limit:2n,cursor:null,search:null,sort:null};
export function plan(changes:Partial<QueryPlan>={}):QueryPlan{return {query,terms:[],order:'title-up',scope:'synthetic-scope',cursor:{kind:'absent'},includes:true,status:'active',limit:2n,versions,...changes};}
export function wire<Value>(codec:Serde<Value>,value:unknown):Value{return codec.decode(encodeJsonValue(writeShape(codec.shape,value)));}
/** Original SQL execution, public contract codecs, QuerySql, DatabaseGuard and SQLite.
 * Catalog byte supply, Native decision/process lease and admission callback are finite ports.
 */
export async function fixture(t:TestContext){
 const db=await sqlite3.open(':memory:');db.configure('integerMode','bigint');const rawExec=db.exec.bind(db);
 t.after(async()=>{db.authorizer(null);if(db.inTransaction)await rawExec('ROLLBACK');await db.close();});
 await db.exec(`create table writing_note_catalog_state(id integer primary key,generation,projection_version text);
 create table note_catalog_order_state(id integer primary key,collation_version text,time_version text);
 create table writing_note_catalog(id text primary key,title,source_label,updated_at,status,manuscript_id,relative_path,title_key,source_key,updated_ms,state,error_cause,metadata_text,title_down,source_down);
 create table writing_note_catalog_counts(status,state,count);
 create table writing_note_catalog_body(manuscript_id,relative_path,folded_text,search_text);
 create virtual table writing_note_catalog_body_search using fts5(body);
 create virtual table writing_note_catalog_metadata_search using fts5(metadata);
 create index writing_note_catalog_title_up on writing_note_catalog(state,status,title_key asc,id);
 create index writing_note_catalog_title_down on writing_note_catalog(state,status,title_down asc,id);
 create index writing_note_catalog_source_up on writing_note_catalog(state,status,source_key asc,id);
 create index writing_note_catalog_source_down on writing_note_catalog(state,status,source_down asc,id);
 create index writing_note_catalog_time_up on writing_note_catalog(state,status,updated_ms asc,id);
 create index writing_note_catalog_time_down on writing_note_catalog(state,status,updated_ms desc,id);
 create index writing_note_catalog_category on writing_note_catalog(state,status,id);`);
 await db.run('insert into writing_note_catalog_state values(1,?1,?2)',[7n,versions[0]]);await db.run('insert into note_catalog_order_state values(1,?1,?2)',versions.slice(1));
 for(const[name,digest]of ASSETS){assert.equal(createHash('sha256').update(statements[name]??'').digest('hex'),digest,name);}
 const profile=NativeProfile.WritingProjects,manifest=decodeJsonValue(encodeJsonValue({formatVersion:2n,id:NativeProfile.pluginId(profile),version:'0.0.1',apiVersion:1n,dependencies:{required:[],optional:[]},consumes:{required:[],optional:[]},provides:[{id:NativeProfile.capability(profile),version:1n},{id:'writing.import-preview',version:1n}],native:{protocolVersion:BigInt(NativeProfile.protocolVersion(profile)),os:process.platform==='darwin'?'macos':process.platform,arch:process.arch==='arm64'?'aarch64':process.arch==='x64'?'x86_64':process.arch,entry:'unused-fixture-host'}}));
 const package_:RuntimePluginPackage={packageKey:key,manifest};
 const events:string[]=[],requests:QueryInput[]=[];let held=0,blocked=false,acquisition:unknown=undefined,resourceError:unknown=undefined;
 const catalog={package(selected:string){assert.equal(selected,key);return package_;},async resource(selected:string,name:string){assert.equal(selected,key);assert.equal(held,0);if(resourceError!==undefined)throw resourceError;if(name==='manifest.json')return {bytes:encodeJsonValue(manifest),mimeType:'application/json'};const sql=statements[name.replace(/^data\//u,'')];if(sql===undefined)throw new RuntimePluginError('fixture_resource_missing',name);return {bytes:Buffer.from(sql),mimeType:'text/plain'};}};
 const loaded:unknown=await Reflect.apply(QuerySql.load,QuerySql,[catalog,package_]);assert.ok(loaded instanceof QuerySql);const sql=loaded;
 const store={async connection(){if(acquisition!==undefined)throw acquisition;if(blocked)throw new DataError('Unavailable');assert.equal(held,0);held++;events.push('acquire');const guard:unknown=Reflect.construct(DatabaseGuard,[db,{block(){blocked=true;events.push('block');}},()=>{held--;events.push('release');},Promise.resolve()]);assert.ok(guard instanceof DatabaseGuard);return guard;}};
 const execute=db.exec.bind(db);let execHook:((sql:string,next:()=>Promise<void>)=>Promise<void>)|null=null;Object.defineProperty(db,'exec',{value:async(text:string)=>{events.push('sql:'+text);return execHook?execHook(text,()=>execute(text)):execute(text);}});
 let selectedPlan=plan(),onDecide:((input:QueryInput)=>QueryDecision|Promise<QueryDecision>)|null=null,operationError:unknown=undefined;
 const service={async projectOperation(selected:string){assert.equal(selected,key);events.push('operation:acquire');if(operationError!==undefined)throw operationError;return {[Symbol.dispose](){events.push('operation:release');}};},async projectDecision(selected:string,raw:Input){assert.equal(selected,key);assert.equal(held,0);assert.equal(db.inTransaction,false,'Native projection waits until the original read settles');const input=wire(InputSerde,raw);assert.equal(input.kind,'catalogQuery');if(input.kind!=='catalogQuery')throw new Error('unexpected fixture request');requests.push(input.input);events.push('native:'+input.input.phase);const value:QueryDecision=onDecide?await onDecide(input.input):input.input.phase==='prepare'?{phase:'prepared',plan:selectedPlan}:{phase:'page',page:{items:[],revision:input.input.snapshot.revision,nextCursor:null,pendingCount:0n,errorCount:0n,issues:[]}};const decision=wire(DecisionSerde,{kind:'catalogQuery',decision:value});return {output:{input,decision},instanceId:'catalog-instance',requestId:'catalog-request-'+requests.length};}};
 function overrideSql(overrides:Readonly<Record<string,string>>){const value:unknown=Reflect.construct(QuerySql,[new Map(Object.entries({...statements,...overrides}))]);assert.ok(value instanceof QuerySql);return value;}
 let nextId=0;
 async function seed({id='item-'+(++nextId),title='Title',source='Source',status='active',state='ready',ms=1n,body='seed',metadata=title}:{id?:string;title?:string;source?:string;status?:string;state?:string;ms?:bigint;body?:string;metadata?:string}={}){
  const manuscript='manuscript-'+id,relativePath=id+'.ranote';
  await db.run('insert into writing_note_catalog(id,title,source_label,updated_at,status,manuscript_id,relative_path,title_key,source_key,updated_ms,state,error_cause,metadata_text) values(?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,null,?12)',[id,title,source,'2026-11-19T00:00:00Z',status,manuscript,relativePath,Buffer.from(title),Buffer.from(source),ms,state,metadata]);
  const down=(text:string)=>Buffer.from([...Buffer.from(text)].map(value=>255-value));await db.run('update writing_note_catalog set title_down=?1,source_down=?2 where id=?3',[down(title),down(source),id]);
  const row=await db.get('select rowid from writing_note_catalog where id=?1',[id]);if(typeof row?.rowid!=='bigint')throw new Error('expected catalog rowid');await db.run('insert into writing_note_catalog_metadata_search(rowid,metadata)values(?1,?2)',[row.rowid,metadata]);
  await db.run('insert into writing_note_catalog_body values(?1,?2,?3,?3)',[manuscript,relativePath,body]);const bodyRow=await db.get('select rowid from writing_note_catalog_body where manuscript_id=?1',[manuscript]);if(typeof bodyRow?.rowid!=='bigint')throw new Error('expected body rowid');await db.run('insert into writing_note_catalog_body_search(rowid,body)values(?1,?2)',[bodyRow.rowid,body]);return {id,manuscript,relativePath};
 }
 async function owned(value:QueryPlan=selectedPlan,resources:QuerySql=sql):Promise<QuerySnapshot>{const result:unknown=await Reflect.apply(captureOwned,undefined,[store,resources,value,key]);return wire(QuerySnapshotSerde,result);}
 async function catalogQuery(value:PageCatalogQuery=selectedPlan.query):Promise<CatalogPage>{const result:unknown=await Reflect.apply(queryCatalog,undefined,[store,service,catalog,key,value]);return wire(CatalogPageSerde,result);}
 return {db,sql,store,catalog,service,events,requests,seed,setExec(value:typeof execHook){execHook=value;},owned,catalogQuery,overrideSql,get held(){return held;},get blocked(){return blocked;},setPlan(value:QueryPlan){selectedPlan=value;},setDecide(value:typeof onDecide){onDecide=value;},setAcquisition(value:unknown){acquisition=value;},setResourceError(value:unknown){resourceError=value;},setOperationError(value:unknown){operationError=value;}};
}
