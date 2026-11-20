import {record} from '../model-contracts-original/fixture.mts';
import {must} from '../model-contracts-original/fixture.mts';
// Original child_archive/tests.rs all six tests; real SQL, trigger, reopen and original receipt.
import test from 'node:test';import assert from 'node:assert/strict';import {randomUUID} from 'node:crypto';import {join} from 'node:path';
import Sqlite from 'better-sqlite3';import {CatalogError,CatalogMutationError} from '@research-assistant/agent-core/conversation';
import {ArchiveFailure,unresolvedToolError,watermark,archive} from '../../../../src/agent/child-archive.mts';
import {Database,ChildCleanupIntent} from '../../../../src/data-interface/index.mts';import {AppStore} from '../../../../src/storage/app-store.mts';
import {migrate} from '../../../../src/storage/testing-migrations.mts';import {SqliteConversationCatalog} from '../../../../src/agent/repository.mts';
import {developmentBuild} from '#app-build-profile';
import {temporary} from './fixture.mts';import {append,fixture,previewArchiveUnconfirmed} from './archive-fixture.mts';
test('cleanup_without_constructed_command_does_not_invent_an_archive_intent',()=>{
  const child=randomUUID(),failure=new ArchiveFailure(randomUUID(),null,new CatalogMutationError(new CatalogError('Unavailable')));const error=unresolvedToolError(failure,child);
  assert.equal(error.code,'ToolOutcomeUnknownDiagnostic');const diagnostic=must(error.diagnostic).toValue();
  assert.equal(record(must(diagnostic)).resultId,child);assert.ok(!Object.hasOwn(diagnostic,'childArchiveIntentVersion'));assert.ok(!Object.hasOwn(diagnostic,'childArchiveOperationId'));assert.ok(!Object.hasOwn(diagnostic,'childArchiveExpectedWatermark'));
});
test('original_submission_terminal_is_frozen_even_when_later_turns_advance_current_head',()=>{
  const [db,child,request,turn]=fixture();assert.equal(watermark(db,child,request),0n);append(db,child,request,turn,1n,false);
  assert.throws(()=>watermark(db,child,request),error=>error.code==='Busy');append(db,child,request,turn,2n,true);assert.equal(watermark(db,child,request),2n);
  const later=randomUUID();append(db,child,randomUUID(),later,3n,false);append(db,child,randomUUID(),later,4n,true);assert.equal(watermark(db,child,request),2n);assert.equal(watermark(db,child,randomUUID()),0n);
});
test('malformed_frozen_submission_is_rejected_instead_of_reinterpreted_as_w0',()=>{const [db,child,request]=fixture();db.exec("update agent_submissions set input_json='{}'");assert.throws(()=>watermark(db,child,request),error=>error.code==='Corrupt');});
test('preview_uses_original_terminal_watermark_before_mocking_archive',{skip:!developmentBuild.debug||!developmentBuild.developmentData},async t=>{
  const root=temporary(t),[sql,child,request,turn]=fixture();append(sql,child,request,turn,1n,false);append(sql,child,request,turn,2n,true);
  const db=(await Database.open(sql,join(root,'data-log'))),store=(await AppStore.forTestDatabase(db,join(root,'objects'))),catalog=new SqliteConversationCatalog(db);
  let failure;await assert.rejects(previewArchiveUnconfirmed(store,catalog,child,request),error=>{failure=error;assert.equal(error.archive.expected_watermark,2n);return true;});
  const saved=db.inspectChildCleanup(child);assert.ok(saved);assert.equal(saved.intent.archive.expected_watermark,2n);
  assert.equal(saved.intent.archive.operation_id,must(must(must(must(failure)))).archive.operation_id);
  assert.ok(!(await catalog.read(child,null)).archived);
});
test('failed_preparation_never_dispatches_archive',async t=>{
  const root=temporary(t),sql=new Sqlite(join(root,'prepare.sqlite3'));migrate(sql);const child=randomUUID();sql.prepare("insert into agent_conversations(id,title) values(?,'Synthetic child')").run(child);
  sql.exec("create trigger fixture_reject_cleanup_prepare before insert on agent_child_cleanup_intents begin select raise(abort, 'synthetic preparation failure'); end;");
  const db=(await Database.open(sql,join(root,'data-log'))),store=(await AppStore.forTestDatabase(db,join(root,'objects'))),catalog=new SqliteConversationCatalog(db),request=randomUUID();
  await assert.rejects(archive(store,catalog,child,request),error=>{assert.equal(error.archive,null);const detail=unresolvedToolError(error,child);assert.equal(detail.code,'ToolOutcomeUnknownDiagnostic');
    assert.equal(record(must(must(detail.diagnostic).toValue())).code,'DATA_SQL_UNAVAILABLE');assert.equal(record(must(must(detail.diagnostic).toValue())).journalRequestId,ChildCleanupIntent.preparationId(child,request));assert.ok(!Object.hasOwn(must(detail.diagnostic).toValue(),'childArchiveIntentVersion'));return true;});
  const current=db.lock();assert.ok(!current.prepare('select archived from agent_conversations where id=?').get(child).archived);
  assert.equal(current.prepare('select count(*) from agent_child_cleanup_intents').pluck().get(),0);assert.equal(current.prepare("select count(*) from data_sql_operation_receipts where kind='agent.conversation.archive'").pluck().get(),0);
});
test('cleanup_unknown_retains_original_request_and_phase_for_separate_reopen_inspection',async t=>{
  const root=temporary(t),path=join(root,'child.sqlite3'),sql=new Sqlite(path);migrate(sql);const child=randomUUID(),request=randomUUID();
  sql.prepare("insert into agent_conversations(id,title) values(?,'Synthetic child')").run(child);
  sql.exec("create table child_archive_parent(id integer primary key); create table child_archive_deferred(id integer references child_archive_parent(id) deferrable initially deferred); create trigger reject_child_archive_commit after insert on data_sql_operation_receipts when new.kind='agent.conversation.archive' begin insert into child_archive_deferred(id) values(9); end;");
  const db=(await Database.open(sql,join(root,'data-log'))),store=(await AppStore.forTestDatabase(db,join(root,'objects'))),catalog=new SqliteConversationCatalog(db);let failure;
  try{await archive(store,catalog,child,request);}catch(error){failure=error;}assert.ok(failure);const result=unresolvedToolError(failure,child);assert.equal(result.code,'ToolOutcomeUnknownDiagnostic');
  const detail=must(result.diagnostic).toValue();assert.equal(record(must(detail)).code,'DATA_SQL_COMMIT_UNKNOWN');assert.equal(record(must(detail)).requestId,request);assert.equal(record(must(detail)).resultId,child);assert.equal(record(must(detail)).childArchiveIntentVersion,1n);
  assert.equal(record(must(detail)).childArchiveExpectedWatermark,0n);assert.equal(record(must(detail)).childArchiveOperationId,failure.archive.operation_id);assert.equal(record(must(detail)).journalRequestId,failure.archive.operation_id);
  assert.equal(unresolvedToolError(failure,randomUUID()).code,'ToolOutcomeUnknown');const wire=failure.toJSON();assert.equal(wire.requestId,request);assert.equal(wire.archive.expectedWatermark,0n);
  assert.equal(wire.reason.reason.code,'DATA_SQL_COMMIT_UNKNOWN');const original={operation_id:wire.archive.operationId,id:child,archived:true,expected_watermark:0n};assert.notEqual(original.operation_id,child);
  const status=await catalog.archiveStatus(original);assert.ok(status.kind==='unconfirmed'&&status.blocked);assert.throws(()=>db.lock());
  const observer=new Sqlite(path);assert.ok(!observer.prepare('select archived from agent_conversations').pluck().get());observer.exec('drop trigger reject_child_archive_commit;');observer.close();
  db.close();const reopened=(await Database.open(new Sqlite(path),join(root,'data-log')));const fresh=new SqliteConversationCatalog(reopened);
  assert.equal((await fresh.archiveStatus(original)).kind,'noSqlReceipt');assert.ok(!(await fresh.read(original.id,null)).archived);await fresh.setArchived(original);reopened.shutdown();
});
