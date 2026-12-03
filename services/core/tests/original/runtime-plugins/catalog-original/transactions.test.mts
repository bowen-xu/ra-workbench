import {RuntimePluginError} from '../../../../src/runtime-plugins/index.mts';
import {requiredValue as requireFixtureValue} from "../../serde-value.mts";
import {originalSql, type AuthContext, Authorization} from "../../sqlite-hooks.mts";
/** Complete original save/tests/transactions.rs, including owner fencing. */
import {test} from 'node:test';import assert from 'node:assert/strict';import {inspect} from 'node:util';import {readFile,writeFile} from 'node:fs/promises';import {join} from 'node:path';
import {decodeJsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import {Fixture,plan,persist,SaveResources,package_,saveFailure,rejected,RuntimePluginCatalog,scalar,json} from './save-fixture.mts';
import {SaveOutcome,probeBegin} from '../../../../src/runtime-plugins/literature-catalog/save.mts';
import {SaveOutcomeSerde} from '../../../../src/runtime-plugins/literature-catalog/save/error.wire.mts';
import type {Connection} from '../../../../src/storage/connection.mts';

function noAuthorizer(db:Connection){originalSql(db).authorizer(null);}
test('probe_uses_begin_rollback_and_failed_nested_begin_preserves_caller_transaction',async t=>{
  const f=await Fixture.new(t),events:string[]=[],guard=await f.db.lock(),db=guard.raw;
  originalSql(db).authorizer((c:AuthContext)=>{if(c.action.kind==='Transaction')events.push(c.action.operation);return Authorization.Allow;});await probeBegin(guard);assert.equal((!db.inTransaction),true);assert.deepEqual(events,['Begin','Rollback']);noAuthorizer(db);
  await db.exec("BEGIN DEFERRED; insert into bibliographic_items(id,item_type,title,created_at,updated_at) values('caller','document','uncommitted','before','before');");const error=await saveFailure(probeBegin(guard));assert.deepEqual(error.outcome,SaveOutcome.NotStarted);assert.equal((!db.inTransaction),false);assert.equal(await scalar(db,"select title from bibliographic_items where id='caller'"),'uncommitted');await db.exec('ROLLBACK');await guard.close();assert.equal(await f.count('bibliographic_items'),0n);
});
test('repeated_tags_roll_back_all_mutations_and_sql_log_reopens',async t=>{
  const f=await Fixture.new(t);await f.persist(plan('before'));const value=plan('after');value.tags=['duplicate','duplicate'];const failure=await saveFailure(f.persist(value));assert.deepEqual(failure.outcome,SaveOutcome.RolledBack);assert.equal(failure.rollbackError,null);assert.equal(failure.cause.kind,'data');assert.equal(failure.cause.diagnostic.resourceId,'native.source.catalog-save.item-tag-insert');assert.equal(failure.cause.diagnostic.sqliteCode,'ConstraintViolation');await f.read(async db=>{assert.equal((!db.inTransaction),true);});await f.reopen();assert.equal(await f.count('bibliographic_items'),1n);assert.equal(await f.count('creators'),1n);assert.equal(await f.count('item_tags'),2n);assert.equal(await f.count('metadata_provenance'),17n);assert.equal(await f.count('literature_search'),1n);
});
test('rollback_failure_keeps_original_error_blocks_admission_and_reopen_rolls_back',async t=>{
  const f=await Fixture.new(t),guard=await f.db.lock(),db=guard.raw;originalSql(db).authorizer((c:AuthContext)=>c.action.kind==='Transaction'&&c.action.operation==='Rollback'?Authorization.Deny:Authorization.Allow);
  const value=plan('unknown');value.tags=['duplicate','duplicate'];const failure=await saveFailure(persist(guard,f.resources,f.catalog,value));assert.deepEqual(failure.outcome,SaveOutcome.Unknown);assert.equal(failure.cause.kind,'data','rollback cannot replace the original SQL error');assert.equal(failure.cause.diagnostic.resourceId,'native.source.catalog-save.item-tag-insert');assert.equal(requireFixtureValue(failure.rollbackError).phase,'rollback');assert.equal((!db.inTransaction),false);noAuthorizer(db);await guard.close();await assert.rejects(f.db.lock());await f.reopen();assert.equal(await f.count('bibliographic_items'),0n);
});
test('ignored_probe_rollback_is_unknown_and_fences_the_original_owner',async t=>{
  const f=await Fixture.new(t),guard=await f.db.lock(),db=guard.raw;originalSql(db).authorizer((c:AuthContext)=>c.action.kind==='Transaction'&&c.action.operation==='Rollback'?Authorization.Ignore:Authorization.Allow);const failure=await saveFailure(probeBegin(guard));assert.deepEqual(failure.outcome,SaveOutcome.Unknown);assert.equal((!db.inTransaction),false);noAuthorizer(db);await guard.close();await assert.rejects(f.db.lock());await f.reopen();assert.equal(await f.count('bibliographic_items'),0n);
});
test('ignored_successful_commit_never_becomes_a_committed_reply',async t=>{
  const f=await Fixture.new(t),guard=await f.db.lock(),db=guard.raw;
  // Original locked rusqlite maps COMMIT to Unknown. No resource contains
  // transaction controls, so this intercepts the caller's explicit COMMIT.
  originalSql(db).authorizer((c:AuthContext)=>c.action.kind==='Transaction'&&c.action.operation==='Unknown'?Authorization.Ignore:Authorization.Allow);const failure=await saveFailure(persist(guard,f.resources,f.catalog,plan('not-committed')));assert.deepEqual(failure.outcome,SaveOutcome.Unknown);assert.equal((!db.inTransaction),false);assert.equal(failure.cause.kind,'database');assert.equal(failure.cause.diagnostic.code,'catalog_save_transaction_unsettled');noAuthorizer(db);await guard.close();await assert.rejects(f.db.lock());await f.reopen();assert.equal(await f.count('bibliographic_items'),0n);
});
test('failed_commit_without_rollback_receipt_stays_unknown_even_if_autocommit_is_true',async t=>{
  const f=await Fixture.new(t),guard=await f.db.lock(),db=guard.raw;originalSql(db).commitHook(()=>true);const failure=await saveFailure(persist(guard,f.resources,f.catalog,plan('commit-hook')));assert.deepEqual(failure.outcome,SaveOutcome.Unknown);assert.equal((!db.inTransaction),true);assert.equal(failure.cause.kind,'database');assert.equal(failure.cause.diagnostic.phase,'commit');assert.equal(failure.cause.diagnostic.sqliteCode,'ConstraintViolation');originalSql(db).commitHook(null);await guard.close();await assert.rejects(f.db.lock());await f.reopen();assert.equal(await f.count('bibliographic_items'),0n);
});
test('known_commit_rejection_can_explicitly_roll_back_and_keep_owner_usable',async t=>{
  const f=await Fixture.new(t),guard=await f.db.lock(),db=guard.raw;originalSql(db).authorizer((c:AuthContext)=>c.action.kind==='Transaction'&&c.action.operation==='Unknown'?Authorization.Deny:Authorization.Allow);const failure=await saveFailure(persist(guard,f.resources,f.catalog,plan('rejected')));assert.deepEqual(failure.outcome,SaveOutcome.RolledBack);assert.equal((!db.inTransaction),true);noAuthorizer(db);await guard.close();assert.equal(await f.count('bibliographic_items'),0n);
});
test('safe_errors_keep_sqlite_codes_without_sql_trigger_text_or_bound_values',async t=>{
  const f=await Fixture.new(t);await f.read(db=>db.exec("create trigger synthetic_private_failure before insert on bibliographic_items begin select raise(abort,'private-trigger-token'); end;"));const value=plan('safe-id');value.item.title='private-bound-title-token';const failure=await saveFailure(f.persist(value));assert.deepEqual(failure.outcome,SaveOutcome.RolledBack);for(const text of [failure.toString(),json(failure.toJSON()),inspect(failure)] as const){assert.ok(!text.includes('private-trigger-token'));assert.ok(!text.includes('private-bound-title-token'));assert.ok(!text.includes('insert into bibliographic_items'));}assert.equal(failure.cause.kind,'data');assert.equal(failure.cause.diagnostic.sqliteCode,'ConstraintViolation');assert.ok(failure.cause.diagnostic.sqliteExtendedCode!==null);
});
test('save_and_return_resources_must_belong_to_the_same_package_and_exact_hashes',async t=>{
  const f=await Fixture.new(t),other=await package_(f.directory.path,'other'),guard=await f.db.lock(),db=guard.raw;const failure=await saveFailure(persist(guard,f.resources,other.reads,plan(null)));assert.deepEqual(failure.outcome,SaveOutcome.NotStarted);assert.equal((!db.inTransaction),true);await guard.close();assert.equal(await f.count('bibliographic_items'),0n);
  const root=join(f.directory.path,'primary/literature'),file=join(root,'data/catalog-save-item-upsert.v1.sql'),sql=await readFile(file);await writeFile(file,Buffer.concat([sql,Buffer.from('\n')]));const catalog=new RuntimePluginCatalog(join(f.directory.path,'primary')),selected=(await catalog.discover()).packages[0],error=await rejected(SaveResources.load(catalog,requireFixtureValue(selected)));assert.ok(error instanceof RuntimePluginError);assert.equal(error.code,'runtime_plugin_data_digest_mismatch');
});
test('diagnostic_outcome_json_has_exact_status_and_original_committed_item_id',()=>{
  const value=(outcome:Parameters<typeof SaveOutcomeSerde.encode>[0])=>decodeJsonValue(SaveOutcomeSerde.encode(outcome));assert.deepEqual(value(SaveOutcome.NotStarted),{status:'notStarted'});assert.deepEqual(value(SaveOutcome.RolledBack),{status:'rolledBack'});assert.deepEqual(value(SaveOutcome.Unknown),{status:'unknown'});assert.deepEqual(value(SaveOutcome.Committed(' exact id ')),{status:'committed',itemId:' exact id '});
});
