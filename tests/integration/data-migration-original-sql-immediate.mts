// Direct port: data_interface/sql_immediate/tests.rs.
import assert from 'node:assert/strict';
import {test} from 'node:test';
import {randomUUID} from 'node:crypto';
import path from 'node:path';
import {openFixtureConnection} from '../../services/core/tests/original/agent/sqlite-fixture-owner.mts';
import {CatalogError} from '@research-assistant/agent-core/conversation';
import {Database} from '../../services/core/src/data-interface/database.mts';
import {AuthorizeRollback,SqlImmediateDiagnostic,SqlImmediateFailure} from '../../services/core/src/data-interface/sql-immediate/types.mts';
import {executeSql} from '../../services/core/src/data-interface/sql-immediate/kernel.mts';
import {withSqlFault} from '../../services/core/src/data-interface/sql-immediate/testing-faults.mts';
import {journalOperationId} from '../../services/core/src/data-interface/operation-identity.mts';
import {migrate} from '../../services/core/src/storage/testing-migrations.mts';
import {SqlFixture,pending,count} from './data-migration-original-sql-fixture.mts';
test('transaction_body_panic_blocks_further_admission',async()=>{
 const value=await SqlFixture.create();try {await assert.rejects(executeSql(value.db,value.command.operationId,async()=>{throw new Error('synthetic transaction panic');}));await assert.rejects(value.db.write(pending(value.command),{}));await assert.rejects(value.db.lock());}finally{await value.close();}
});
test('zero_fence_unit_receipts_replay_and_share_a_fence_without_log_positions',async()=>{
 const value=await SqlFixture.create();const {db,command}=value;const first=await db.authorizeRollback(command);assert.equal(first.operationId,command.operationId);assert.equal(first.sqlFence.position,0n);assert.equal(first.replayed,false);assert.deepEqual(await db.authorizeRollback(command),{...first,replayed:true});const second=new AuthorizeRollback(randomUUID(),command.conversationId,command.binding);assert.deepEqual((await db.authorizeRollback(second)).sqlFence,first.sqlFence);
 await db.raw.run(async sql=>{assert.equal(await count(sql,'grant'),2);assert.equal(await count(sql,'receipt'),2);assert.equal((await sql.get('select count(*) as count from data_operation_receipts'))?.count,0);assert.deepEqual((await sql.all('select result_json from data_sql_operation_receipts')).map(row=>row.result_json),['null','null']);});await value.close();
});
test('inspection_preserves_pending_suffix_and_write_materializes_it_before_sql',async()=>{
 const value=await SqlFixture.create();const {db,command}=value;await db.write(pending(command),{});const observer=await openFixtureConnection(path.join(value.directory,'fixture.sqlite3'));const durable=async()=>Number((await observer.get('select durable_count as count from agent_conversations'))?.count);assert.equal(await durable(),0);const before=await db.rollbackAuthorizationStatus(command);assert.equal(before.kind,'noSqlReceipt');assert.equal(before.sqlFence.position,0n);assert.equal(await durable(),0);assert.equal(await count(observer,'receipt'),0);const receipt=await db.authorizeRollback(command);assert.equal(receipt.sqlFence.position,1n);assert.equal(await durable(),1);const status=await db.rollbackAuthorizationStatus(command);assert.equal(status.kind,'committed');assert.equal(status.receipt.operationId,command.operationId);await observer.close();await value.close();
});
test('derived_journal_identity_conflicts_but_raw_batch_and_event_request_do_not',async()=>{
 const value=await SqlFixture.create();const {db,command}=value;const derived=journalOperationId(command.conversationId,command.operationId);await db.write(pending(command,command.operationId),{});await db.authorizeRollback(command);const collided=new AuthorizeRollback(derived,command.conversationId,command.binding);await assert.rejects(db.authorizeRollback(collided),error=>error instanceof SqlImmediateFailure&&error.kind==='Conflict');await db.raw.run(async sql=>{assert.equal(await count(sql,'receipt'),1);assert.equal(await count(sql,'grant'),1);assert.equal(sql.inTransaction,false);});await value.close();
});
test('replay_keeps_live_authority_checks_and_status_is_only_registration_evidence',async()=>{
 const value=await SqlFixture.create();const {db,command}=value;await db.authorizeRollback(command);await db.withGuard(guard=>guard.raw.run('delete from agent_conversation_bindings where conversation_id=?1',command.conversationId));await assert.rejects(db.authorizeRollback(command),error=>error instanceof SqlImmediateFailure&&error.kind==='Domain'&&error.reason instanceof CatalogError&&error.reason.code==='NotFound');assert.equal((await db.rollbackAuthorizationStatus(command)).kind,'committed');await db.raw.run(async sql=>{assert.equal(await count(sql,'receipt'),1);assert.equal(sql.inTransaction,false);});await value.close();
});
test('changed_payload_conflicts_without_changing_the_frozen_receipt',async()=>{
 const value=await SqlFixture.create();const {db,command}=value;const receipt=await db.authorizeRollback(command);const changed=new AuthorizeRollback(command.operationId,command.conversationId,{...command.binding,resourceId:'other-note'});await assert.rejects(db.authorizeRollback(changed),error=>error instanceof SqlImmediateFailure&&error.kind==='Domain'&&error.reason instanceof CatalogError&&error.reason.code==='Conflict');await assert.rejects(db.rollbackAuthorizationStatus(changed),error=>error instanceof SqlImmediateFailure&&error.kind==='Conflict');const status=await db.rollbackAuthorizationStatus(command);assert.equal(status.kind,'committed');assert.deepEqual(status.receipt.fingerprint,receipt.fingerprint);await value.close();
});
test('facade_holds_existing_admission_until_sql_commit_before_a_journal_writer',async()=>{
 const value=await SqlFixture.create();const {db,command}=value;const {promise:ready,resolve:entered}=Promise.withResolvers<void>();const {promise:proceed,resolve:release}=Promise.withResolvers<void>();const author=withSqlFault({kind:'pause',entered:()=>entered(),proceed},()=>db.authorizeRollback(command));await ready;let done=false;const journal=db.write(pending(command),{}).then(receipt=>{done=true;return receipt;});await new Promise<void>(resolve=>setImmediate(resolve));assert.equal(done,false);release();assert.equal((await author).sqlFence.position,0n);assert.equal((await journal).position,1n);const saved=await db.rollbackAuthorizationStatus(command);assert.equal(saved.kind,'committed');assert.equal(saved.receipt.sqlFence.position,0n);await db.raw.run(async sql=>assert.equal((await sql.get('select durable_count as count from agent_conversations'))?.count,0));await value.close();
});
test('owner_none_and_migrated_schema_never_fabricate_an_epoch',async()=>{
 const sql=await openFixtureConnection(':memory:');await migrate(sql);const db=Database.forCompatibilityFixture(sql);const command=new AuthorizeRollback(randomUUID(),randomUUID(),{kind:'note',resourceId:'legacy-note'});for(const action of [()=>db.authorizeRollback(command),()=>db.rollbackAuthorizationStatus(command)])await assert.rejects(action(),error=>error instanceof SqlImmediateFailure&&error.kind==='Unmanaged'&&error.diagnostic()?.epoch===null&&error.diagnostic()?.sqlFence===null);assert.equal((await sql.get('select count(*) as count from data_runtime_state'))?.count,0);await sql.close();
});
test('diagnostic_serialization_preserves_codes_without_sql_messages_or_bodies',async()=>{
 const value=await SqlFixture.create();const original=Object.assign(new Error('secret body; insert into private_data'),{code:'SQLITE_CONSTRAINT',errno:787});const detail=SqlImmediateDiagnostic.forOperation(value.command.operationId,undefined,'commit','sql_commit_outcome_unknown').sqlite(original);const error=new SqlImmediateFailure('Unknown',detail);const wire=error.toJSON();assert.ok(typeof wire.reason==='object');assert.equal(wire.code,'DATA_SQL_COMMIT_UNKNOWN');assert.equal(wire.reason.operationId,value.command.operationId);assert.equal(wire.reason.sqliteExtendedCode,787);assert.equal(JSON.stringify(wire).includes('secret body'),false);assert.equal(JSON.stringify(wire).includes('private_data'),false);await value.close();
});
