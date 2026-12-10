// Direct port: context_prepare/mutation/tests.rs, original explicit Reader and two rollback contracts.
import assert from 'node:assert/strict';
import {test} from 'node:test';
import path from 'node:path';
import {randomUUID} from 'node:crypto';
import sqlite3 from '@appthreat/sqlite3';
import {encodeJsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import {UserInputSerde} from '@research-assistant/workbench-backend-sdk/agent-shapes';
import type {ContextText} from '@research-assistant/agent-core/submission';
import {AppStore} from '../../services/core/src/storage/app-store.mts';
import {Database} from '../../services/core/src/data-interface/database.mts';
import {ContextPrepareScopeFailure} from '../../services/core/src/data-interface/sql-immediate/context-prepare/mutation.mts';
import type {ContextPrepareIntent} from '../../services/core/src/data-interface/sql-immediate/context-prepare.mts';
import {ContextCatalogReadError} from '../../services/core/src/agent/context-catalog.mts';
import {PrepareStatusError} from '../../services/core/src/agent/context-session/prepare-status.mts';
import {PrepareRequestSerde} from '../../services/core/src/agent/context-session.mts';
import {ResourceSerde} from '../../services/core/src/agent/context-session/sources.mts';
import type {WorkspaceContextReader,WorkspaceContextRequest} from '../../services/core/src/agent/workspace-context.mts';
import type {WorkspaceScopeReader} from '../../services/core/src/agent/workspace-resources.mts';
import type {Connection} from '../../services/core/src/storage/connection.mts';
import {migrate} from '../../services/core/src/storage/testing-migrations.mts';
import {Flow} from '../../services/core/src/ai/structured-resource-validation/flow.mts';
import {upgradeFilename} from './data-migration-original-upgrade-fixture.mts';
import {count} from './data-migration-original-fixture.mts';
class Reader implements WorkspaceScopeReader,WorkspaceContextReader {
 constructor(readonly scopeError:boolean){}
 scopeFailure(){return new ContextCatalogReadError('Native',{code:'workspace_scope_source_unavailable',message:'Fixed scope unavailable',packageKey:'a'.repeat(64),phase:'read',safeCause:'sqlite_read_failed',resourceId:'writing.projects.context-text-paths',resourceVersion:1,sqliteCode:'AuthorizationForStatementDenied',sqliteExtendedCode:23});}
 available(){if(this.scopeError)throw this.scopeFailure();}
 isTextPath(_path:string):boolean{throw this.scopeFailure();}
 async listTextPaths(_db:Connection,_manuscript:string):Promise<readonly string[]>{throw this.scopeFailure();}
 resourceScope(){return this.scopeError?{kind:'native' as const,source:this}:undefined;}
 async selected(_db:Connection,_root:string,_request:WorkspaceContextRequest):Promise<readonly ContextText[]>{throw new Error('only a current-file reference may pause');}
 async currentFile(_db:Connection,_root:string,id:string,_path:string):Promise<readonly ContextText[]>{throw Flow.need({kind:'prepareStatus',manuscriptId:id});}
}
async function fixture(){const file=await upgradeFilename(),root=path.dirname(file),sql=await sqlite3.open(':memory:');await migrate(sql);const conversation=randomUUID(),manuscript=randomUUID();await sql.run("insert into agent_conversations(id,title) values(?1,'Synthetic')",conversation);await sql.run("insert into research_projects(id,title,summary,created_at) values('fixture-project','fixture','','now')");await sql.run("insert into manuscripts(id,project_id,title,root_path,created_at,updated_at) values(?1,'fixture-project','fixture','main.tex','now','now')",manuscript);await sql.run("insert into manuscript_files values(?1,'main.tex','tex',1,?2,'now')",manuscript,'a'.repeat(64));const db=await Database.open(sql,path.join(root,'data-log.sqlite')),store=await AppStore.forTestDatabase(db,path.join(root,'objects'));const command:ContextPrepareIntent={request:PrepareRequestSerde.decode(encodeJsonValue({conversationId:conversation,requestId:randomUUID(),text:'Synthetic question',userInput:[],resources:[{kind:'manuscript',resourceId:manuscript,newMemberAccess:'readOnly',groupAccess:'readOnly',parts:[]}],model:null,retrieval:null,queue:null})),expectedEpoch:null},source=()=>({store:store.clone(),model:[{providerId:'fixture',modelId:'fixture',revision:null},null,null] as const}),denyRollback=()=>db.withGuard(async guard=>{guard.raw.authorizer({default:'allow',deny:[{action:sqlite3.TRANSACTION,arg1:'ROLLBACK'}]});}),close=async()=>{await db.raw.run(async sql=>{sql.authorizer(null);if(sql.inTransaction)await sql.exec('rollback');});await db.owner!.close(false);await sql.close();};return {sql,db,store,command,manuscript,source,denyRollback,close};}
test('consumed_scope_failure_keeps_exact_diagnostics_and_original_rollback_outcome',async()=>{for(const uncertain of [false,true]){const f=await fixture();if(uncertain)await f.denyRollback();const failure=await f.db.prepareContextWithReader(f.command,f.source(),new Reader(true));assert.ok(failure instanceof ContextPrepareScopeFailure);assert.equal(failure.catalog.packageKey,'a'.repeat(64));assert.equal(failure.catalog.sqliteExtendedCode,23);if(uncertain){assert.equal(failure.error.kind,'Unknown');await assert.rejects(f.db.lock());}else{assert.equal(failure.error.kind,'Unavailable');await f.db.withGuard(async guard=>{assert.equal(guard.raw.inTransaction,false);assert.equal(await count(guard.raw,'agent_submissions'),0);});}const serialized=PrepareStatusError.scope(failure,f.command.request.conversationId,f.command.request.requestId).toJSON();assert.equal(serialized.contextSource.requestId,f.command.request.requestId);assert.equal(serialized.contextSource.source.error.dataError.sqliteExtendedCode,23);await f.close();}});
test('reference_need_rolls_back_before_native_and_cannot_escape_uncertain_cleanup',async()=>{for(const uncertain of [false,true]){const f=await fixture();if(uncertain)await f.denyRollback();const file=ResourceSerde.decode(encodeJsonValue({kind:'manuscriptFile',resourceId:f.manuscript,path:'main.tex'})),sourceId='context:'+Buffer.from(ResourceSerde.encode(file)).toString('utf8'),userInput=[{type:'text',text:f.command.request.text,textElements:[]},{type:'mention',name:'main.tex',target:{kind:'file',sourceId,resourceId:f.manuscript}}].map(value=>UserInputSerde.decode(encodeJsonValue(value))),command={...f.command,request:{...f.command.request,userInput}};await assert.rejects(f.db.prepareContextWithReader(command,f.source(),new Reader(false)),error=>error instanceof Flow&&(uncertain?error.kind==='fail'&&error.failure.error.kind==='Unknown':error.kind==='need'));if(uncertain)await assert.rejects(f.db.lock());else await f.db.withGuard(async guard=>{assert.equal(guard.raw.inTransaction,false);assert.equal(await count(guard.raw,'agent_submissions'),0);assert.equal(await count(guard.raw,'data_sql_operation_receipts'),0);});await f.close();}});
