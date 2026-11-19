import assert from 'node:assert/strict';
import {test} from 'node:test';
import sqlite3 from '@appthreat/sqlite3';
import {capture} from '../../src/runtime-plugins/writing-projects/files/catalog-query/read.mts';
import {NativeHostError} from '../../src/runtime-plugins/native/diagnostics.mts';
import {RuntimePluginError} from '../../src/runtime-plugins/index.mts';
import {failure} from '../../src/runtime-plugins/writing-projects/index.mts';
import {DataError} from '../../src/data-interface/error.mts';
import {QuerySnapshotSerde,type QuerySnapshot,type QueryOrder,type QueryPlan} from '@research-assistant/workbench-backend-sdk/writing-catalog-query';
import {fixture,plan,query,key,versions,wire} from './writing-catalog-query-fixture.mts';
function ready(value:QuerySnapshot){assert.equal(value.read.stage,'ready');if(value.read.stage!=='ready')throw new Error('expected ready read');return value.read;}
function native(error:unknown,code:string):error is NativeHostError{assert.ok(error instanceof NativeHostError);assert.equal(error.code,code);return true;}
function column(error:unknown,index:number){assert.ok(error instanceof Error);assert.equal(error.message,'InvalidColumnType');assert.ok('columnIndex' in error);assert.equal(error.columnIndex,index);return true;}
function tx(events:readonly string[]){return events.filter(value=>/^sql:(BEGIN DEFERRED|COMMIT|ROLLBACK)$/u.test(value));}
const cursor=(id:string,revision=7n)=>({kind:'ready',cursor:{schema:1,revision,scope:'synthetic-scope',id}} as const);

test('catalog read keeps original stage-tagged snapshot and exact ordinal rows',async t=>{
 const f=await fixture(t),item=await f.seed({title:'中文 🧪'});await f.db.run('insert into writing_note_catalog_counts values(?1,?2,?3)',['active','pending',9007199254740993n]);const snapshot=await f.owned(),read=ready(snapshot);assert.equal(snapshot.revision,7n);assert.deepEqual(read.counts.rows,[[{kind:'text',value:'pending'},{kind:'integer',value:9007199254740993n}]]);assert.deepEqual(read.items.rows[0]?.map(value=>value.value),[item.id,'中文 🧪','Source','2026-11-19T00:00:00Z','active',item.manuscript,item.relativePath,'']);assert.deepEqual(wire(QuerySnapshotSerde,snapshot),snapshot);assert.deepEqual(tx(f.events),['sql:BEGIN DEFERRED','sql:COMMIT']);assert.equal(f.held,0);
});

for(const current of [false,true])test('cursor boundary '+(current?'checks generation before inclusion':'skips version SQL after a rejected cursor'),async t=>{
 const f=await fixture(t);f.db.authorizer({default:'allow',deny:[{action:sqlite3.READ,arg1:'note_catalog_order_state'}]});const value=plan({includes:false,cursor:current?cursor('item',6n):{kind:'rejected',problem:{kind:'invalidInput',cause:'cursor_invalid'}}});assert.deepEqual((await f.owned(value)).read,{stage:'cursorBoundary'});assert.deepEqual(tx(f.events),['sql:BEGIN DEFERRED','sql:ROLLBACK']);assert.equal(f.blocked,false);
});

test('excluded plans skip version reads and settle the original read with COMMIT',async t=>{
 const f=await fixture(t);f.db.authorizer({default:'allow',deny:[{action:sqlite3.READ,arg1:'note_catalog_order_state'}]});assert.deepEqual((await f.owned(plan({includes:false}))).read,{stage:'excluded'});assert.deepEqual(tx(f.events),['sql:BEGIN DEFERRED','sql:COMMIT']);
});

test('version mismatch rolls back before timestamp or item reads',async t=>{
 const f=await fixture(t);f.db.authorizer({default:'allow',deny:[{action:sqlite3.READ,arg1:'writing_note_catalog'}]});assert.deepEqual((await f.owned(plan({versions:['other','c1','t1']}))).read,{stage:'versionMismatch',versions});assert.deepEqual(tx(f.events),['sql:BEGIN DEFERRED','sql:ROLLBACK']);
});

test('invalid timestamp keeps manuscript/path and prevents counts from being consumed',async t=>{
 const f=await fixture(t),item=await f.seed();await f.db.run('update writing_note_catalog set updated_ms=null where id=?1',[item.id]);f.db.authorizer({default:'allow',deny:[{action:sqlite3.READ,arg1:'writing_note_catalog_counts'}]});assert.deepEqual((await f.owned()).read,{stage:'timestampInvalid',manuscriptId:item.manuscript,path:item.relativePath});assert.deepEqual(tx(f.events),['sql:BEGIN DEFERRED','sql:ROLLBACK']);
});

test('missing cursor is observed after counts/issues and before the item query',async t=>{
 const f=await fixture(t),resources=f.overrideSql({'catalog-query-browse-title-up-1.v1.sql':'select * from must_not_read'});assert.deepEqual((await f.owned(plan({cursor:cursor('missing')}),resources)).read,{stage:'cursorMissing'});assert.deepEqual(tx(f.events),['sql:BEGIN DEFERRED','sql:ROLLBACK']);
});

test('generation and count integers remain exact and restore the caller integer mode',async t=>{
 const f=await fixture(t);await f.db.run('update writing_note_catalog_state set generation=?1',[9007199254740993n]);f.db.configure('integerMode','number');const snapshot=await capture(f.db,f.sql,plan());assert.equal(snapshot.revision,9007199254740993n);assert.equal(f.db.integerMode,'number');
});

test('REAL generation is rejected instead of becoming an integer revision',async t=>{
 const f=await fixture(t);await f.db.exec('update writing_note_catalog_state set generation=7.0');await assert.rejects(capture(f.db,f.sql,plan()),error=>column(error,0));assert.equal(f.db.integerMode,'bigint');
});

test('REAL aggregate counts are rejected without truncating them',async t=>{
 const f=await fixture(t);await f.db.exec("insert into writing_note_catalog_counts values('active','pending',1.5)");await assert.rejects(capture(f.db,f.sql,plan()),error=>column(error,1));
});

test('generation absence preserves the original required-row failure',async t=>{
 const f=await fixture(t);await f.db.exec('delete from writing_note_catalog_state');await assert.rejects(capture(f.db,f.sql,plan()),error=>{assert.ok(error instanceof Error);assert.equal(error.message,'QueryReturnedNoRows');return true;});
});

test('statement read-only check rejects a mutation before it can change generation',async t=>{
 const f=await fixture(t),resources=f.overrideSql({'catalog-query-generation.v1.sql':'delete from writing_note_catalog_state returning generation'});await assert.rejects(capture(f.db,resources,plan()),error=>{assert.ok(error instanceof Error);assert.equal(error.message,'InvalidQuery');return true;});assert.equal((await f.db.get('select generation from writing_note_catalog_state'))?.generation,7n);
});

test('query-row generation does not evaluate a later row',async t=>{
 const f=await fixture(t);let called=0;f.db.function('late_failure',()=>{called++;throw new Error('late SQL row');});const resources=f.overrideSql({'catalog-query-generation.v1.sql':'select 7 union all select late_failure()'});await capture(f.db,resources,plan({includes:false}));assert.equal(called,0);
});

test('counts decode each row before a later SQL row can replace its column error',async t=>{
 const f=await fixture(t);let called=0;f.db.function('late_failure',()=>{called++;throw new Error('late SQL row');});const resources=f.overrideSql({'catalog-query-counts-status.v1.sql':"select 'pending','bad' where ?1='active' union all select 'error',late_failure()"});await assert.rejects(capture(f.db,resources,plan()),error=>column(error,1));assert.equal(called,0);
});

for(const searching of [false,true])test('item decoding '+(searching?'observes snippet before manuscript and metadata':'observes manuscript before metadata and ignores the browse key'),async t=>{
 const f=await fixture(t),terms=searching?[{raw:'a',parameter:'a',scan:true}]:[],name='catalog-query-'+(searching?'search':'browse')+'-title-up-0.v1.sql';const params=searching?'?1,?2,?3,?4,?5,?6':'?1,?2,?3,?4',resources=f.overrideSql({[name]:`with args as(select ${params}) select 1,2,'source','time','active',3,'file',null from args`});await assert.rejects(capture(f.db,resources,plan({terms})),error=>column(error,searching?7:5));
});

const orders:readonly QueryOrder[]=['title-up','title-down','source-up','source-down','category','time-up','time-down'];
for(const order of orders)test('original indexed '+order+' browse keeps limit plus one and cursor basis types',async t=>{
 const f=await fixture(t);await f.seed({id:'a',title:'Alpha',source:'Z',ms:2n});await f.seed({id:'b',title:'Beta',source:'A',ms:1n});const expected=['title-down','source-up','time-up'].includes(order)?['b','a']:['a','b'];const first=ready(await f.owned(plan({order,limit:1n})));assert.deepEqual(first.items.rows.map(row=>row[0]?.value),expected);const after=ready(await f.owned(plan({order,limit:1n,cursor:cursor(expected[0]??'missing')})));assert.deepEqual(after.items.rows.map(row=>row[0]?.value),expected.slice(1));assert.ok(after.items.rows.every(row=>row[7]?.value===''));
});

test('literal search binds all thirty-two terms and does not interpolate quote/control text',async t=>{
 const f=await fixture(t),terms=[...Array.from({length:30},(_,i)=>'term'+i),'quoted"term',"x' OR 1=1 --"];await f.seed({id:'match',body:terms.join(' ')});await f.seed({id:'other',body:'other content'});const value=plan({terms:terms.map(raw=>({raw,parameter:raw,scan:true}))});assert.deepEqual(ready(await f.owned(value)).items.rows.map(row=>row[0]?.value),['match']);const missing=plan({...value,terms:value.terms.map((term,index)=>index===0?{...term,raw:'absent'}:term)});assert.deepEqual(ready(await f.owned(missing)).items.rows,[]);
});

test('FTS and scan fragments share literal matching and preserve original body snippets',async t=>{
 const f=await fixture(t);await f.seed({id:'match',body:'alpha beta 中文'});const read=ready(await f.owned(plan({terms:[{raw:'alpha',parameter:'"alpha"',scan:false},{raw:'中文',parameter:'中文',scan:true}]})));assert.equal(read.items.rows[0]?.[0]?.value,'match');assert.equal(read.items.rows[0]?.[7]?.value,'alpha beta 中文');
});

test('pending/error observations retain exact integer totals and original issue cells',async t=>{
 const f=await fixture(t),item=await f.seed({state:'error'});await f.db.run('update writing_note_catalog set error_cause=?1 where id=?2',['synthetic issue',item.id]);await f.db.exec("insert into writing_note_catalog_counts values('active','pending',2),('active','pending',3),('active','error',1)");const read=ready(await f.owned());assert.deepEqual(read.counts.rows.map(row=>row.map(value=>value.value)),[['error',1n],['pending',5n]]);assert.deepEqual(read.issues.rows.map(row=>row.map(value=>value.value)),[[item.manuscript,item.relativePath,'synthetic issue']]);
});

test('COMMIT denial rolls back before releasing the read guard and permits a later retry',async t=>{
 const f=await fixture(t);f.db.authorizer({default:'allow',deny:[{action:sqlite3.TRANSACTION,arg1:'COMMIT'}]});await assert.rejects(f.owned(),error=>{assert.ok(native(error,'storage_error'));assert.equal(error.queryDatabaseError?.phase,'catalog_query_commit');assert.equal(error.queryRollbackError,null);return true;});assert.equal(f.db.inTransaction,false);assert.equal(f.blocked,false);assert.deepEqual(tx(f.events),['sql:BEGIN DEFERRED','sql:COMMIT','sql:ROLLBACK']);f.db.authorizer(null);ready(await f.owned());
});

test('read and rollback failure keep both safe diagnostics and block the actual guard',async t=>{
 const f=await fixture(t),resources=f.overrideSql({'catalog-query-generation.v1.sql':'select * from PRIVATE_QUERY_BODY'});f.db.authorizer({default:'allow',deny:[{action:sqlite3.TRANSACTION,arg1:'ROLLBACK'}]});await assert.rejects(f.owned(plan(),resources),error=>{assert.ok(native(error,'storage_error'));assert.equal(error.queryDatabaseError?.phase,'catalog_query_read');assert.equal(error.queryRollbackError?.phase,'catalog_query_rollback');assert.equal(error.message.includes('PRIVATE_QUERY_BODY'),false);return true;});assert.equal(f.db.inTransaction,true);assert.equal(f.blocked,true);await assert.rejects(f.store.connection(),error=>error instanceof DataError);
});

test('early boundary rollback denial returns the original unsettled diagnostic',async t=>{
 const f=await fixture(t);f.db.authorizer({default:'allow',deny:[{action:sqlite3.TRANSACTION,arg1:'ROLLBACK'}]});await assert.rejects(f.owned(plan({cursor:cursor('missing',6n)})),error=>{assert.ok(native(error,'storage_error'));assert.equal(error.message,'writing_note_catalog_read_rollback_unsettled');assert.equal(error.queryRollbackError?.phase,'catalog_query_rollback');return true;});assert.equal(f.blocked,true);
});

test('unconfirmed rollback success still fences an active transaction',async t=>{
 const f=await fixture(t);f.setExec(async(sql,next)=>{if(sql!=='ROLLBACK')await next();});await assert.rejects(f.owned(plan({includes:false,cursor:cursor('old',6n)})),error=>{assert.ok(native(error,'storage_error'));assert.equal(error.queryRollbackError?.safeCause,'writing_note_catalog_read_unsettled');return true;});assert.equal(f.db.inTransaction,true);assert.equal(f.blocked,true);
});

test('post-COMMIT failure keeps unknown settlement and blocks admission',async t=>{
 const f=await fixture(t);f.setExec(async(sql,next)=>{await next();if(sql==='COMMIT')await f.db.get('select * from missing_after_commit');});await assert.rejects(f.owned(),error=>{assert.ok(native(error,'storage_error'));assert.equal(error.queryDatabaseError?.phase,'catalog_query_commit');return true;});assert.equal(f.db.inTransaction,false);assert.equal(f.blocked,true);
});

test('BEGIN denial preserves its phase without attempting a rollback',async t=>{
 const f=await fixture(t);f.db.authorizer({default:'allow',deny:[{action:sqlite3.TRANSACTION,arg1:'BEGIN'}]});await assert.rejects(f.owned(),error=>{assert.ok(native(error,'storage_error'));assert.equal(error.queryDatabaseError?.phase,'catalog_query_begin');return true;});assert.equal(f.db.inTransaction,false);assert.equal(f.blocked,false);assert.deepEqual(tx(f.events),['sql:BEGIN DEFERRED']);
});

test('unexpected read unwind reaches the original guard without becoming a SQL result',async t=>{
 const f=await fixture(t),resources=f.overrideSql({}),unexpected=Symbol('read');Object.defineProperty(resources,'get',{value(){throw unexpected;}});await assert.rejects(f.owned(plan(),resources),error=>error===unexpected);assert.equal(f.blocked,true);assert.equal(f.db.inTransaction,true);
});

test('public query projects only after original SQL settlement and releases the operation lease',async t=>{
 const f=await fixture(t),item=await f.seed({title:'Actual title'});f.setDecide(input=>{if(input.phase==='prepare')return {phase:'prepared',plan:plan()};const read=ready(input.snapshot);assert.equal(read.items.rows[0]?.[0]?.value,item.id);assert.equal(read.items.rows[0]?.[1]?.value,'Actual title');return {phase:'page',page:{items:[],revision:7n,nextCursor:null,pendingCount:3n,errorCount:0n,issues:[]}};});assert.equal((await f.catalogQuery()).pendingCount,3n);assert.deepEqual(f.requests.map(input=>input.phase),['prepare','project']);assert.equal(f.events.at(-1),'operation:release');assert.equal(f.held,0);
});

for(const problem of [{kind:'invalidInput',cause:'bad query'},{kind:'indexFailed',cause:'index unavailable'},{kind:'catalogChanged',currentRevision:9007199254740993n}] as const)test('prepare rejection keeps '+problem.kind+' and original identities',async t=>{
 const f=await fixture(t);f.setDecide(()=>({phase:'rejected',problem}));await assert.rejects(f.catalogQuery(),error=>{assert.ok(native(error,problem.kind==='invalidInput'?'invalid_input':problem.kind==='indexFailed'?'index_failed':'revision_conflict'));assert.equal(error.requestId,'catalog-request-1');assert.match(error.operationId??'',/^[0-9a-f-]{36}$/u);if(problem.kind==='catalogChanged')assert.equal(error.currentRevision,problem.currentRevision);return true;});assert.equal(f.events.includes('acquire'),false);assert.equal(f.events.at(-1),'operation:release');
});

test('invalid prepared limits stop before SQL and retain prepare identity',async t=>{
 const f=await fixture(t);f.setPlan(plan({limit:0n}));await assert.rejects(f.catalogQuery(),error=>{assert.ok(native(error,'plugin_host_response_mismatch'));assert.equal(error.requestId,'catalog-request-1');return true;});assert.equal(f.events.includes('acquire'),false);
});

test('resource load failure preserves its stable code and observed preparation identity',async t=>{
 const f=await fixture(t);f.setResourceError(new RuntimePluginError('fixture_sql_missing','synthetic resource failure'));await assert.rejects(f.catalogQuery(),error=>{assert.ok(native(error,'fixture_sql_missing'));assert.equal(error.requestId,'catalog-request-1');assert.ok(error.operationId);return true;});assert.equal(f.events.includes('acquire'),false);assert.equal(f.events.at(-1),'operation:release');
});

test('known read acquisition failure becomes storage_error with preparation identity',async t=>{
 const f=await fixture(t);f.setAcquisition(new DataError('Unavailable'));await assert.rejects(f.catalogQuery(),error=>{assert.ok(native(error,'storage_error'));assert.match(error.message,/DATA_RUNTIME_UNAVAILABLE/);assert.equal(error.requestId,'catalog-request-1');assert.ok(error.operationId);return true;});
});

test('unexpected read task failure uses the original bounded index failure and prepare identity',async t=>{
 const f=await fixture(t);f.setAcquisition(Symbol('task'));await assert.rejects(f.catalogQuery(),error=>{assert.ok(native(error,'index_failed'));assert.equal(error.message,'writing_note_catalog_task_failed：目录查询任务未能结算。');assert.equal(error.requestId,'catalog-request-1');assert.ok(error.operationId);return true;});assert.equal(f.events.at(-1),'operation:release');
});

test('unexpected outer task failure preserves original absence of read/request identity',async t=>{
 const f=await fixture(t);f.setDecide(()=>{throw Symbol('outer');});await assert.rejects(f.catalogQuery(),error=>{assert.ok(native(error,'index_failed'));assert.equal(error.requestId,null);assert.equal(error.operationId,null);return true;});assert.equal(f.events.at(-1),'operation:release');
});

test('projection rejection uses the projection request and keeps the exact current revision',async t=>{
 const f=await fixture(t);f.setDecide(input=>input.phase==='prepare'?{phase:'prepared',plan:plan()}:{phase:'rejected',problem:{kind:'catalogChanged',currentRevision:9007199254740993n}});await assert.rejects(f.catalogQuery(),error=>{assert.ok(native(error,'revision_conflict'));assert.equal(error.requestId,'catalog-request-2');assert.equal(error.currentRevision,9007199254740993n);return true;});assert.equal(f.db.inTransaction,false);
});

test('unexpected projection phase keeps original protocol mismatch rather than accepting a plan as page',async t=>{
 const f=await fixture(t);f.setDecide(()=>({phase:'prepared',plan:plan()}));await assert.rejects(f.catalogQuery(),error=>{assert.ok(native(error,'plugin_host_response_mismatch'));assert.equal(error.requestId,'catalog-request-2');return true;});
});

test('operation acquisition failure remains intact and receives only the known operation identity',async t=>{
 const f=await fixture(t),expected=failure('lease_unavailable','original',key);f.setOperationError(expected);await assert.rejects(f.catalogQuery(),error=>error===expected);assert.equal(expected.requestId,null);assert.ok(expected.operationId);assert.equal(f.requests.length,0);
});

for(const known of [true,false])test('statement finalization '+(known?'keeps the original ignored SQL-drop error':'lets unexpected unwind reach the read guard'),async t=>{
 const f=await fixture(t);let cause:unknown=Symbol('finalize');if(known)try{await f.db.get('select * from missing_finalize_source');}catch(error){cause=error;}
 const prepare=f.db.prepare.bind(f.db);Object.defineProperty(f.db,'prepare',{value:async(sql:string)=>{const statement=await prepare(sql);if(sql!==f.sql.get('catalog-query-generation.v1.sql'))return statement;return new Proxy(statement,{get(target,property){const value:unknown=Reflect.get(target,property,target);if(property==='finalize')return async()=>{await target.finalize();throw cause;};return typeof value==='function'?value.bind(target):value;}});}});
 if(known){ready(await f.owned());assert.equal(f.blocked,false);assert.equal(f.db.inTransaction,false);}else{await assert.rejects(f.owned(),error=>error===cause);assert.equal(f.blocked,true);assert.equal(f.db.inTransaction,true);}assert.equal(f.db.integerMode,'bigint');
});
