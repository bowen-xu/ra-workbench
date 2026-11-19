// Direct port of the four inline tests in sql_immediate/child_cleanup.rs.
import assert from 'node:assert/strict';
import {test} from 'node:test';
import {mkdir,mkdtemp} from 'node:fs/promises';
import {randomUUID} from 'node:crypto';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {openFixtureConnection} from '../../services/core/tests/original/agent/sqlite-fixture-owner.mts';
import {Database} from '../../services/core/src/data-interface/database.mts';
import {SqlImmediateFailure} from '../../services/core/src/data-interface/sql-immediate/types.mts';
import {ChildCleanupIntent} from '../../services/core/src/data-interface/sql-immediate/child-cleanup.mts';
import {withSqlFault} from '../../services/core/src/data-interface/sql-immediate/testing-faults.mts';
import {uuidV5,rawUuidBytes} from '../../services/core/src/data-interface/operation-identity.mts';
import {migrate} from '../../services/core/src/storage/testing-migrations.mts';
const root=fileURLToPath(new URL('../../.tmp/stages-3/original-child-cleanup/',import.meta.url));await mkdir(root,{recursive:true});
function intent(child: string,request: string,watermark: bigint){return new ChildCleanupIntent(request,{operation_id:uuidV5(child,Buffer.concat([Buffer.from('agent.child.cleanup.archive:v1:'),rawUuidBytes(request)])),id:child,archived:true,expected_watermark:watermark});}
async function fixture(){const dir=await mkdtemp(path.join(root,'case-'));const filename=path.join(dir,'cleanup.sqlite3');const log=path.join(dir,'data-log.sqlite');const sql=await openFixtureConnection(filename);await migrate(sql);return {dir,filename,log,sql,db:await Database.open(sql,log)};}
async function close(value: Awaited<ReturnType<typeof fixture>>){await value.db.owner?.close(false);await value.sql.close();}
test('prepared_intent_is_atomic_idempotent_and_bound_to_epoch',async()=>{
 const value=await fixture();const child=randomUUID();const request=randomUUID();const original=intent(child,request,0n);const receipt=await value.db.prepareChildCleanup(original);assert.equal(receipt.replayed,false);
 const saved=await value.db.inspectChildCleanup(child);assert.ok(saved);assert.equal(saved.intent.requestId,request);assert.deepEqual(saved.intent.archive,original.archive);assert.equal(saved.epoch,receipt.epoch);assert.equal((await value.db.prepareChildCleanup(original)).replayed,true);
 const later=intent(randomUUID(),randomUUID(),7n);await value.db.prepareChildCleanup(later);assert.equal((await value.db.inspectChildCleanup(later.archive.id))?.intent.archive.expected_watermark,7n);
 await assert.rejects(value.db.prepareChildCleanup(intent(child,request,1n)),error=>error instanceof SqlImmediateFailure&&error.kind==='Conflict');await assert.rejects(value.db.prepareChildCleanup(intent(child,randomUUID(),0n)),error=>error instanceof SqlImmediateFailure&&error.kind==='Conflict');assert.deepEqual((await value.db.inspectChildCleanup(child))?.intent.archive,original.archive);
 await value.db.withGuard(guard=>guard.raw.run('update agent_child_cleanup_intents set expected_watermark=1 where child_id=?1',child));await assert.rejects(value.db.inspectChildCleanup(child));await close(value);
});
test('receipt_insert_failure_rolls_back_the_intent',async()=>{
 const value=await fixture();await value.db.withGuard(guard=>guard.raw.exec("create trigger reject_cleanup_prepare_receipt before insert on data_sql_operation_receipts when new.kind='agent.child.cleanup.prepare' begin select raise(abort,'synthetic failure');end;"));const child=randomUUID();await assert.rejects(value.db.prepareChildCleanup(intent(child,randomUUID(),0n)));assert.equal(await value.db.inspectChildCleanup(child),null);await close(value);
});
test('submission_snapshot_is_scoped_to_original_child_and_refuses_blocked_owner',async()=>{
 const value=await fixture();const parent=randomUUID();const child=randomUUID();const request=randomUUID();const turn=randomUUID();const context=randomUUID();
 await value.db.withGuard(async guard=>{for(const id of [parent,child]){await guard.raw.run("insert into agent_conversations(id,title) values(?1,'fixture')",id);await guard.raw.run("insert into agent_conversation_bindings(conversation_id,resource_kind,resource_id) values(?1,'paper','fixture')",id);}await guard.raw.run("insert into agent_submissions(conversation_id,request_id,turn_id,context_snapshot_id,schema_version,input_json) values(?1,?2,?3,?4,1,'{}')",child,request,turn,context);});
 const binding={kind:'paper' as const,resourceId:'fixture'};assert.deepEqual((await value.db.inspectChildSubmission(parent,child,request,binding)).record,[turn,context]);assert.equal((await value.db.inspectChildSubmission(parent,child,randomUUID(),binding)).record,null);await assert.rejects(value.db.inspectChildSubmission(parent,randomUUID(),request,binding),error=>error instanceof SqlImmediateFailure&&error.kind==='Conflict');
 await value.db.withGuard(guard=>guard.raw.run('delete from agent_conversation_bindings where conversation_id=?1',child));await assert.rejects(value.db.inspectChildSubmission(parent,child,request,binding),error=>error instanceof SqlImmediateFailure&&error.kind==='Conflict');
 await assert.rejects(withSqlFault({kind:'afterCommit'},()=>value.db.prepareChildCleanup(intent(child,randomUUID(),0n))),error=>error instanceof SqlImmediateFailure&&error.kind==='Unknown');await assert.rejects(value.db.inspectChildSubmission(parent,child,request,binding),error=>error instanceof SqlImmediateFailure&&error.kind==='RecoveryRequired');await close(value);
});
test('unknown_preparation_never_claims_absence_until_same_data_reopens',async()=>{
 for(const kind of ['beforeCommit','rollback','afterCommit'] as const){const value=await fixture();const child=randomUUID();const original=intent(child,randomUUID(),7n);await assert.rejects(withSqlFault({kind},()=>value.db.prepareChildCleanup(original)),error=>error instanceof SqlImmediateFailure&&error.kind==='Unknown');
 await assert.rejects(value.db.inspectChildCleanup(child),error=>error instanceof SqlImmediateFailure&&error.kind==='RecoveryRequired');await assert.rejects(value.db.prepareChildCleanup(original),error=>error instanceof SqlImmediateFailure&&error.kind==='RecoveryRequired');await close(value);
 const sql=await openFixtureConnection(value.filename);const db=await Database.open(sql,value.log);const saved=await db.inspectChildCleanup(child);assert.equal(saved!==null,kind==='afterCommit');if(saved){assert.equal(saved.intent.requestId,original.requestId);assert.deepEqual(saved.intent.archive,original.archive);}
 await db.withGuard(async guard=>assert.equal((await guard.raw.get("select count(*) as count from data_sql_operation_receipts where kind='agent.conversation.archive'"))?.count,0));await db.owner?.close(false);await sql.close();}
});
