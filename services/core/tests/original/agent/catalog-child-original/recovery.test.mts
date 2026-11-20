// Original child_creation/tests/recovery.rs two real deferred-FK commit/reopen tests.
import test from 'node:test';import assert from 'node:assert/strict';import Sqlite from 'better-sqlite3';import {join} from 'node:path';
import {create,intent,Host,writingToolChildId,CreationIntent} from '../../../../src/agent/child-creation.mts';
import {SqliteConversationCatalog} from '../../../../src/agent/repository.mts';
import {RESOURCE,open,command,restoredIntent,temporary} from './fixture.mts';
const trigger="create table child_creation_parent(id integer primary key); create table child_creation_deferred(id integer references child_creation_parent(id) deferrable initially deferred); create trigger reject_child_creation_commit after insert on data_sql_operation_receipts when new.kind='agent.conversation.create_bound' begin insert into child_creation_deferred(id) values(9); end;";
test('writing_tool_original_creation_identity_survives_unknown_and_reopen',async t=>{
  const root=temporary(t),db=(await open(root));db.lock().executeBatch(trigger);
  const turn='00000000-0000-0000-0000-000000000047',call='provider-call-1',original=intent(writingToolChildId(turn,call),{kind:'note',resourceId:RESOURCE},Host.Writing);
  const catalog=new SqliteConversationCatalog(db);let failure;try{await create(catalog,original);}catch(error){failure=error;}
  assert.ok(failure);assert.deepEqual(failure.creation,CreationIntent.from(original));
  const observer=new Sqlite(join(root,'child-creation.sqlite3'));observer.exec('drop trigger reject_child_creation_commit;');observer.close();
  db.close();const reopened=(await open(root)),other=new SqliteConversationCatalog(reopened),rebuilt=intent(writingToolChildId(turn,call),original.binding,Host.Writing);
  assert.deepEqual(rebuilt,original);const status=await other.createBoundStatus(rebuilt);assert.ok(status.kind==='noSqlReceipt'&&!status.closed);
  const proof=await create(other,rebuilt);assert.equal(proof.operation_id,original.operation_id);assert.equal(proof.conversation_id,original.id);reopened.shutdown();
});
test('real_commit_unknown_keeps_complete_creation_intent_for_reopen_inspection',async t=>{
  const root=temporary(t),db=(await open(root));db.lock().executeBatch(trigger);const catalog=new SqliteConversationCatalog(db),original=command(Host.Note);
  let failure;try{await create(catalog,original);}catch(error){failure=error;}assert.ok(failure);
  const wire=failure.toJSON();assert.deepEqual(wire.creation,{operationId:original.operation_id,id:original.id,binding:{kind:'note',resourceId:RESOURCE}});
  assert.equal(wire.reason.code,'storage');assert.equal(wire.reason.reason.code,'DATA_SQL_COMMIT_UNKNOWN');
  const detail=wire.reason.reason.reason;assert.equal(detail.operationId,original.operation_id);assert.equal(detail.phase,'commit');assert.equal(detail.sqliteExtendedCode,787n);assert.equal(detail.safeCause,'sql_commit_outcome_unknown');
  const restored=restoredIntent(wire);assert.deepEqual(restored,original);assert.equal((await catalog.createBoundStatus(restored)).kind,'unconfirmed');assert.ok((await catalog.createBoundStatus(restored)).blocked);
  assert.throws(()=>db.lock());const observer=new Sqlite(join(root,'child-creation.sqlite3'));
  for(const table of ['agent_conversations','agent_conversation_bindings','data_sql_operation_receipts'])assert.equal(observer.prepare(`select count(*) from ${table}`).pluck().get(),0);
  observer.exec('drop trigger reject_child_creation_commit;');observer.close();db.close();const reopened=(await open(root)),fresh=new SqliteConversationCatalog(reopened);const status=await fresh.createBoundStatus(restored);
  assert.ok(status.kind==='noSqlReceipt'&&status.sql_fence===0n&&!status.closed);assert.equal(reopened.lock().queryRow('select count(*) from agent_conversations',[]),0n);
  const proof=await create(fresh,restored);assert.equal(proof.operation_id,original.operation_id);assert.equal(proof.conversation_id,original.id);reopened.shutdown();
});
