import {record,must} from '../model-contracts-original/fixture.mts';
// Original child_archive/tests.rs all six tests; real SQL, trigger, reopen and original receipt.
import test from 'node:test';import assert from 'node:assert/strict';import {randomUUID} from 'node:crypto';import {join} from 'node:path';
import {CatalogError,CatalogMutationError} from '@research-assistant/agent-core/conversation';
import {ArchiveFailure,unresolvedToolError,watermark,archive} from '../../../../src/agent/child-archive.mts';
import {Database,ChildCleanupIntent} from '../../../../src/data-interface/index.mts';import {AppStore} from '../../../../src/storage/app-store.mts';
import {ArchiveCommandError} from '../../../../src/agent/catalog-commands.mts';import {SqliteConversationCatalog} from '../../../../src/agent/repository.mts';
import {DEBUG_ASSERTIONS,DEVELOPMENT_DATA} from '#app-build-profile';
import {temporary} from './fixture.mts';import {append,fixture,previewArchiveUnconfirmed} from './archive-fixture.mts';
import {openSql,migrate,withSql,closeDatabase,retainDatabase,scalar,sqlInteger} from './sql-fixture.mts';
const catalogError=(code:CatalogError['code'])=>(error:unknown)=>error instanceof CatalogError&&error.code===code;
test('cleanup_without_constructed_command_does_not_invent_an_archive_intent',()=>{
  const child=randomUUID(),failure=new ArchiveFailure(randomUUID(),null,ArchiveCommandError.from(new CatalogMutationError(new CatalogError('Unavailable')))),error=unresolvedToolError(failure,child);
  assert.equal(error.code,'ToolOutcomeUnknownDiagnostic');const diagnostic=record(must(error.diagnostic).toValue());
  assert.equal(diagnostic.resultId,child);assert.ok(!Object.hasOwn(diagnostic,'childArchiveIntentVersion'));assert.ok(!Object.hasOwn(diagnostic,'childArchiveOperationId'));assert.ok(!Object.hasOwn(diagnostic,'childArchiveExpectedWatermark'));
});
test('original_submission_terminal_is_frozen_even_when_later_turns_advance_current_head',async()=>{
  const [db,child,request,turn]=await fixture();try{
    assert.equal(await watermark(db,child,request),0n);await append(db,child,request,turn,1n,false);
    await assert.rejects(watermark(db,child,request),catalogError('Busy'));await append(db,child,request,turn,2n,true);assert.equal(await watermark(db,child,request),2n);
    const later=randomUUID();await append(db,child,randomUUID(),later,3n,false);await append(db,child,randomUUID(),later,4n,true);
    assert.equal(await watermark(db,child,request),2n);assert.equal(await watermark(db,child,randomUUID()),0n);
  }finally{await db.close();}
});
test('malformed_frozen_submission_is_rejected_instead_of_reinterpreted_as_w0',async()=>{
  const [db,child,request]=await fixture();try{await db.exec("update agent_submissions set input_json='{}'");await assert.rejects(watermark(db,child,request),catalogError('Corrupt'));}finally{await db.close();}
});
test('preview_uses_original_terminal_watermark_before_mocking_archive',{skip:!DEBUG_ASSERTIONS||!DEVELOPMENT_DATA},async t=>{
  const root=temporary(t),[sql,child,request,turn]=await fixture();await append(sql,child,request,turn,1n,false);await append(sql,child,request,turn,2n,true);
  const db=await Database.open(sql,join(root,'data-log'));await using retained=retainDatabase(db);
  const store=await AppStore.forTestDatabase(db,join(root,'objects')),catalog=new SqliteConversationCatalog(db);let failure:ArchiveFailure|undefined;
  await assert.rejects(previewArchiveUnconfirmed(store,catalog,child,request),error=>{assert.ok(error instanceof ArchiveFailure);failure=error;assert.equal(must(error.archive).expectedWatermark,2n);return true;});
  const saved=await db.inspectChildCleanup(child);assert.ok(saved);assert.equal(saved.intent.archive.expected_watermark,2n);
  assert.equal(saved.intent.archive.operation_id,must(must(failure).archive).operationId);assert.ok(!(await catalog.read(child,null)).archived);
});
test('failed_preparation_never_dispatches_archive',async t=>{
  const root=temporary(t),sql=await openSql(join(root,'prepare.sqlite3'));await migrate(sql);const child=randomUUID();await sql.run("insert into agent_conversations(id,title) values(?,'Synthetic child')",[child]);
  await sql.exec("create trigger fixture_reject_cleanup_prepare before insert on agent_child_cleanup_intents begin select raise(abort, 'synthetic preparation failure'); end;");
  const db=await Database.open(sql,join(root,'data-log'));await using retained=retainDatabase(db);
  const store=await AppStore.forTestDatabase(db,join(root,'objects')),catalog=new SqliteConversationCatalog(db),request=randomUUID();
  await assert.rejects(archive(store,catalog,child,request),error=>{assert.ok(error instanceof ArchiveFailure);assert.equal(error.archive,null);
    const detail=unresolvedToolError(error,child);assert.equal(detail.code,'ToolOutcomeUnknownDiagnostic');const diagnostic=record(must(detail.diagnostic).toValue());
    assert.equal(diagnostic.code,'DATA_SQL_UNAVAILABLE');assert.equal(diagnostic.journalRequestId,ChildCleanupIntent.preparationId(child,request));assert.ok(!Object.hasOwn(diagnostic,'childArchiveIntentVersion'));return true;});
  await withSql(db,async current=>{assert.ok(!await scalar(current,'select archived from agent_conversations where id=?',[child]));
    assert.equal(sqlInteger(await scalar(current,'select count(*) from agent_child_cleanup_intents')),0n);
    assert.equal(sqlInteger(await scalar(current,"select count(*) from data_sql_operation_receipts where kind='agent.conversation.archive'")),0n);});
});
test('cleanup_unknown_retains_original_request_and_phase_for_separate_reopen_inspection',async t=>{
  const root=temporary(t),filename=join(root,'child.sqlite3'),sql=await openSql(filename);await migrate(sql);const child=randomUUID(),request=randomUUID();
  await sql.run("insert into agent_conversations(id,title) values(?,'Synthetic child')",[child]);
  await sql.exec("create table child_archive_parent(id integer primary key); create table child_archive_deferred(id integer references child_archive_parent(id) deferrable initially deferred); create trigger reject_child_archive_commit after insert on data_sql_operation_receipts when new.kind='agent.conversation.archive' begin insert into child_archive_deferred(id) values(9); end;");
  const db=await Database.open(sql,join(root,'data-log'));await using retained=retainDatabase(db);
  const store=await AppStore.forTestDatabase(db,join(root,'objects')),catalog=new SqliteConversationCatalog(db);let failure:unknown;
  try{await archive(store,catalog,child,request);}catch(error){failure=error;}assert.ok(failure instanceof ArchiveFailure);
  const result=unresolvedToolError(failure,child);assert.equal(result.code,'ToolOutcomeUnknownDiagnostic');const detail=record(must(result.diagnostic).toValue());
  assert.equal(detail.code,'DATA_SQL_COMMIT_UNKNOWN');assert.equal(detail.requestId,request);assert.equal(detail.resultId,child);assert.equal(detail.childArchiveIntentVersion,1n);
  assert.equal(detail.childArchiveExpectedWatermark,0n);assert.equal(detail.childArchiveOperationId,must(failure.archive).operationId);assert.equal(detail.journalRequestId,must(failure.archive).operationId);
  assert.equal(unresolvedToolError(failure,randomUUID()).code,'ToolOutcomeUnknown');const wire=record(failure.toJSON()),saved=record(wire.archive);
  assert.equal(wire.requestId,request);assert.equal(saved.expectedWatermark,0n);assert.equal(record(record(wire.reason).reason).code,'DATA_SQL_COMMIT_UNKNOWN');
  const operationId=saved.operationId;assert.ok(typeof operationId==='string');const original={operation_id:operationId,id:child,archived:true,expected_watermark:0n};assert.notEqual(original.operation_id,child);
  const status=await catalog.archiveStatus(original);assert.ok(status.kind==='unconfirmed'&&status.blocked);await assert.rejects(db.lock());
  const observer=await openSql(filename);try{assert.ok(!await scalar(observer,'select archived from agent_conversations'));await observer.exec('drop trigger reject_child_archive_commit;');}finally{await observer.close();}
  await closeDatabase(db);const reopened=await Database.open(await openSql(filename),join(root,'data-log'));await using retainedReopen=retainDatabase(reopened);
  const fresh=new SqliteConversationCatalog(reopened);assert.equal((await fresh.archiveStatus(original)).kind,'noSqlReceipt');assert.ok(!(await fresh.read(original.id,null)).archived);
  await fresh.setArchived(original);await closeDatabase(reopened);
});
