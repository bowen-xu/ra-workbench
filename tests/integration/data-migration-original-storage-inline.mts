// Original inline tests: storage_schema_compat.rs, context_queue_admission.rs, storage_writing_workspace.rs.
import assert from 'node:assert/strict';
import {test} from 'node:test';
import {randomUUID,createHash} from 'node:crypto';
import path from 'node:path';
import sqlite3 from '@appthreat/sqlite3';
import {workspaceNoteTitle,registerFunctions} from '../../services/core/src/storage/schema-compat.mts';
import {contextQueueIdentity} from '../../services/core/src/data-interface/sql-immediate/context-queue-admission.mts';
import {AppStore} from '../../services/core/src/storage/app-store.mts';
import {WorkspaceContextError} from '../../services/core/src/agent/workspace-context.mts';
import {upgradeFilename} from './data-migration-original-upgrade-fixture.mts';
test('deployed_title_rules_match_sql_for_unicode_case_and_path_edges',async()=>{
 const db=await sqlite3.open(':memory:');registerFunctions(db);for(const [filename,expected] of [['',''],['folder/',''],['.ranote',''],['folder/Note.RANOTE','Note'],['文献/研究🙂.rAnOtE','研究🙂'],['folder/name.ranote.ranote','name.ranote'],['folder\\Note.ranote','folder\\Note'],['研究🙂','研究🙂'],['文.ranoté','文.ranoté']]){assert.equal(workspaceNoteTitle(filename!),expected,filename);assert.equal(Object.values((await db.get('select ra_writing_note_title_v1(?1)',filename))!)[0],expected,filename);}const row=await db.get("select narg,flags from pragma_function_list where name='ra_writing_note_title_v1'");assert.equal(row!.narg,1);const required=0x800|0x200000;assert.equal(Number(row!.flags)&required,required);await db.close();
});
test('active_function_replacement_preserves_sqlite_failure_and_can_retry',async()=>{
 const db=await sqlite3.open(':memory:');registerFunctions(db);const statement=await db.prepare("select ra_writing_note_title_v1('folder/Note.ranote')");await new Promise<void>((resolve,reject)=>statement.fetch(1,(error,rows)=>{if(error)reject(error);else{assert.ok(rows.length>0);resolve();}}));assert.throws(()=>registerFunctions(db),error=>error.errno===5);await statement.finalize();registerFunctions(db);await db.close();
});
test('v1_receipt_retains_its_original_serialized_request_and_policy',()=>{
 const request={conversationId:'00000000-0000-0000-0000-000000000001',requestId:'00000000-0000-0000-0000-000000000002',contextSnapshotId:'00000000-0000-0000-0000-000000000003',queue:{inputId:'00000000-0000-0000-0000-000000000004',expectedRevision:9n},resumeQueue:true};const expected=Buffer.from('{"conversationId":"00000000-0000-0000-0000-000000000001","requestId":"00000000-0000-0000-0000-000000000002","contextSnapshotId":"00000000-0000-0000-0000-000000000003","queue":{"inputId":"00000000-0000-0000-0000-000000000004","expectedRevision":9},"resumeQueue":true}');const identity=contextQueueIdentity(request);assert.deepEqual(identity.fingerprint,createHash('sha256').update('agent.context.queue.admission:1:').update(expected).digest());assert.notDeepEqual(identity.fingerprint,contextQueueIdentity({...request,resumeQueue:false}).fingerprint);
});
test('missing_workspace_source_retains_authorization_order_and_has_no_fallback',async()=>{
 const filename=await upgradeFilename(),root=path.dirname(filename),sql=await sqlite3.open(':memory:'),store=await AppStore.forTest(sql,path.join(root,'objects')),scope=()=>({conversation_id:randomUUID(),turn_id:randomUUID(),lease_id:randomUUID(),environment_id:'manuscript:missing'}),request=()=>({manuscriptId:randomUUID(),buffers:[]});(store as unknown as {ports:{executionWorkspaceSource:unknown}}).ports.executionWorkspaceSource=undefined;await store.sharedAgentConnection().withGuard(async guard=>{
 assert.throws(()=>store.snapshotExecutionWorkspaceIn(guard.raw,root,scope(),request(),()=>{throw new WorkspaceContextError('InvalidInput');}),error=>error.kind==='InvalidInput');assert.throws(()=>store.snapshotExecutionWorkspaceIn(guard.raw,root,scope(),request(),()=>{}),error=>error.kind==='Unavailable');const version={sha256:'0'.repeat(64),byte_size:0n,executable:false},id=randomUUID();for(const action of [()=>store.checkUnregisteredWorkspaceFileIn(guard.raw,id,'main.tex'),()=>store.checkRegisteredWorkspaceFileIn(guard.raw,id,'main.tex',version),()=>store.registerCreatedWorkspaceFileIn(guard.raw,id,'main.tex',version),()=>store.updateRegisteredWorkspaceFileIn(guard.raw,id,'main.tex',version,undefined)])assert.throws(action,error=>error.kind==='Unavailable');});await sql.close();
});
