// Original child_creation/tests/recovery.rs two real deferred-FK commit/reopen tests.
import test from 'node:test';import assert from 'node:assert/strict';import {join} from 'node:path';
import {create,intent,Host,workspaceToolChildId,CreationIntent,CreationFailure} from '../../../../src/agent/child-creation.mts';
import {SqliteConversationCatalog} from '../../../../src/agent/repository.mts';
import {RESOURCE,open,command,restoredIntent,temporary} from './fixture.mts';
import {openSql,withSql,closeDatabase,retainDatabase,scalar,sqlInteger} from './sql-fixture.mts';
import {record,must} from '../model-contracts-original/fixture.mts';
const trigger="create table child_creation_parent(id integer primary key); create table child_creation_deferred(id integer references child_creation_parent(id) deferrable initially deferred); create trigger reject_child_creation_commit after insert on data_sql_operation_receipts when new.kind='agent.conversation.create_bound' begin insert into child_creation_deferred(id) values(9); end;";
test('workspace_tool_original_creation_identity_survives_unknown_and_reopen',async t=>{
  const root=temporary(t),db=await open(root);await using retained=retainDatabase(db);await withSql(db,sql=>sql.exec(trigger));
  const turn='00000000-0000-0000-0000-000000000047',call='provider-call-1',original=intent(workspaceToolChildId(turn,call),{kind:'note',resourceId:RESOURCE},Host.Workspace);
  const catalog=new SqliteConversationCatalog(db);let failure:unknown;try{await create(catalog,original);}catch(error){failure=error;}
  assert.ok(failure instanceof CreationFailure);assert.deepEqual(failure.creation,CreationIntent.from(original));
  const observer=await openSql(join(root,'child-creation.sqlite3'));try{await observer.exec('drop trigger reject_child_creation_commit;');}finally{await observer.close();}
  await closeDatabase(db);const reopened=await open(root);await using retainedReopen=retainDatabase(reopened);
  const other=new SqliteConversationCatalog(reopened),rebuilt=intent(workspaceToolChildId(turn,call),original.binding,Host.Workspace);
  assert.deepEqual(rebuilt,original);const status=await other.createBoundStatus(rebuilt);assert.ok(status.kind==='noSqlReceipt'&&!status.closed);
  const proof=await create(other,rebuilt);assert.equal(proof.operation_id,original.operation_id);assert.equal(proof.conversation_id,original.id);await closeDatabase(reopened);
});
test('real_commit_unknown_keeps_complete_creation_intent_for_reopen_inspection',async t=>{
  const root=temporary(t),db=await open(root);await using retained=retainDatabase(db);await withSql(db,sql=>sql.exec(trigger));
  const catalog=new SqliteConversationCatalog(db),original=command(Host.Note);let failure:unknown;
  try{await create(catalog,original);}catch(error){failure=error;}assert.ok(failure instanceof CreationFailure);
  const wire=record(failure.toJSON());assert.deepEqual(wire.creation,{operationId:original.operation_id,id:original.id,binding:{kind:'note',resourceId:RESOURCE}});
  const reason=record(wire.reason),storage=record(reason.reason);assert.equal(reason.code,'storage');assert.equal(storage.code,'DATA_SQL_COMMIT_UNKNOWN');
  const detail=record(storage.reason);assert.equal(detail.operationId,original.operation_id);assert.equal(detail.phase,'commit');assert.equal(detail.sqliteExtendedCode,787n);assert.equal(detail.safeCause,'sql_commit_outcome_unknown');
  const restored=restoredIntent(wire);assert.deepEqual(restored,original);assert.equal((await catalog.createBoundStatus(restored)).kind,'unconfirmed');
  const blocked=await catalog.createBoundStatus(restored);assert.ok(blocked.kind==='unconfirmed'&&blocked.blocked);
  await assert.rejects(db.lock());const observer=await openSql(join(root,'child-creation.sqlite3'));
  try{for(const table of ['agent_conversations','agent_conversation_bindings','data_sql_operation_receipts'])assert.equal(sqlInteger(await scalar(observer,`select count(*) from ${table}`)),0n);
    await observer.exec('drop trigger reject_child_creation_commit;');}finally{await observer.close();}
  await closeDatabase(db);const reopened=await open(root);await using retainedReopen=retainDatabase(reopened);
  const fresh=new SqliteConversationCatalog(reopened),status=await fresh.createBoundStatus(restored);
  assert.ok(status.kind==='noSqlReceipt'&&status.sql_fence===0n&&!status.closed);assert.equal(sqlInteger(await withSql(reopened,sql=>scalar(sql,'select count(*) from agent_conversations'))),0n);
  const proof=await create(fresh,restored);assert.equal(proof.operation_id,original.operation_id);assert.equal(proof.conversation_id,original.id);await closeDatabase(reopened);
});
