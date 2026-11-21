import {knowledgeSqlForTest} from './knowledge-sql-test-source.mts';
import type {Connection} from '../../../../../src/storage/connection.mts';
import type {JsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import {requiredValue as requireFixtureValue} from "../../../serde-value.mts";
import {originalSql} from "../../../sqlite-hooks.mts";
/** Original concept_evolution.rs, including real failure hooks and persisted readback. */
import {test,type TestContext} from 'node:test';
import assert from 'node:assert/strict';
import {NativeHostError} from '../../../../../src/runtime-plugins/native/diagnostics.mts';
import {KnowledgeSql} from '../../../../../src/runtime-plugins/literature-knowledge-promotion/resources.mts';
import * as algorithmRuns from '../../../../../src/runtime-plugins/literature-knowledge-promotion/algorithm-runs.mts';
import {actualPackage} from './actual-package-fixture.mts';
import {seed,insertAssertion} from './evolution-fixture.mts';
import {KNOWLEDGE_SQL} from './wait-policy-fixtures.mts';
import {Fixture,withDb,close,requiresPackage,reopenActualFixture,rowValues,must} from './actual-matrix-fixture.mts';

async function fixture(t:TestContext){const f=await Fixture.create(t);await seed(f);const[catalog,key]=await actualPackage();await f.bindActualPackage(catalog,key);return f;}
function analyze(f:Fixture,id:string){const binding=must(f.store.nativeNoteTrace());return f.service.conceptEvolution(f.store,binding.packageKey,id);}
function get(f:Fixture,id:string){const binding=must(f.store.nativeNoteTrace());return f.service.conceptAlgorithmRun(f.store,binding.packageKey,id);}
function rows(f:Fixture){return withDb(f.store,db=>rowValues(db,'select (select count(*) from concept_algorithm_runs),(select count(*) from concept_evolution_results)'));}
async function rejected<T>(operation:Promise<T>){try{await operation;}catch(error){assert.ok(error instanceof NativeHostError);return error;}assert.fail('expected original Native failure');}

test('actual_package_evolution_original_order_snapshots_get_and_reopen',requiresPackage,async t=>{
  let f=await fixture(t);const run=await analyze(f,' concept-shared ');
  assert.equal(run.status,'succeeded');assert.equal(run.algorithmId,'accepted-paper-concept-timeline');assert.equal(run.algorithmVersion,1n);assert.equal(run.resultCount,2n);
  assert.equal(requireFixtureValue(run.evolutionEvents[0]).paperId,'paper-1');assert.equal(requireFixtureValue(run.evolutionEvents[0]).eventKind,'introduced');assert.equal(requireFixtureValue(run.evolutionEvents[1]).paperId,'paper-2');assert.equal(requireFixtureValue(run.evolutionEvents[1]).eventKind,'adapted');
  assert.equal(run.conceptRevisionWatermark,1n);assert.equal(run.relationRevisionWatermark,0n);assert.deepEqual(await rows(f),[1,2]);assert.deepEqual(await get(f,' '+run.id+' '),run);
  f=await reopenActualFixture(f,false);assert.deepEqual(await get(f,run.id),run);assert.deepEqual(await rows(f),[1,2]);await close(f);
});
test('actual_package_evolution_errors_empty_runs_and_existing_foundation_results',requiresPackage,async t=>{
  let f=await fixture(t);for(const[id,code]of[[' ','invalid_input'],['missing','not_found']] as const){const error=await rejected(analyze(f,id));assert.equal(error.code,code);if(code==='invalid_input')assert.ok(error.requestId);}
  assert.equal((await rejected(analyze(f,'Ω'.repeat(81)))).code,'invalid_input');assert.equal((await rejected(get(f,' '.repeat(161)))).code,'invalid_input');assert.deepEqual(await rows(f),[0,0]);
  await withDb(f.store,db=>db.exec("insert into concepts(id,label,explanation,created_at,updated_at) values('empty','Empty','','now','now');"));
  const empty=await analyze(f,'empty');assert.equal(empty.resultCount,0n);assert.deepEqual(empty.evolutionEvents,[]);assert.equal(empty.status,'succeeded');
  const id=await withDb(f.store,async db=>{const sql=knowledgeSqlForTest(KNOWLEDGE_SQL),run=await startAlgorithmRun(db,sql,'shared_foundations','foundational-concept-weighted-jaccard',1n,{paperCount:2},['paper-1','paper-2']);
    await db.run("insert into paper_foundation_similarity_results(run_id,ordinal,left_paper_id,left_paper_title,right_paper_id,right_paper_title,shared_concepts_json,weighted_jaccard,shared_concept_count,left_foundation_count,right_foundation_count) values(?1,0,'paper-1','Left','paper-2','Right','[]',0,0,0,0)",[run.id]);await algorithmRuns.finish(db,sql,run.id,1n);return run.id;});
  const run=await get(f,id);assert.equal(run.algorithmKind,'shared_foundations');assert.equal(run.foundationSimilarities.length,1);assert.deepEqual(run.evolutionEvents,[]);f=await reopenActualFixture(f,false);assert.deepEqual(await get(f,id),run);await close(f);
});
test('actual_package_evolution_late_result_failure_rolls_back_and_marks_existing_run_failed',requiresPackage,async t=>{
  let f=await fixture(t);await withDb(f.store,db=>db.exec("create temp trigger fail_second_evolution before insert on concept_evolution_results when new.ordinal=1 begin select raise(abort,'late result failure'); end;"));
  const error=await rejected(analyze(f,'concept-shared'));assert.equal(error.code,'storage_error');const detail=must(error.conceptAlgorithm);assert.equal(detail.outcome,'RolledBack');assert.ok(detail.databaseError);const id=must(detail.objectId);
  assert.deepEqual(await rows(f),[1,0]);const failed=await get(f,id);assert.equal(failed.status,'failed');assert.deepEqual(failed.evolutionEvents,[]);f=await reopenActualFixture(f,false);assert.deepEqual(await get(f,id),failed);
  const retried=await analyze(f,'concept-shared');assert.notEqual(retried.id,id);assert.equal(retried.resultCount,2n);await close(f);
});
test('actual_package_evolution_finish_failure_preserves_original_committed_results_and_running_row',requiresPackage,async t=>{
  let f=await fixture(t);await withDb(f.store,db=>db.exec("create temp trigger fail_evolution_finish before update on concept_algorithm_runs when new.status='succeeded' begin select raise(abort,'finish failure'); end;"));
  const error=await rejected(analyze(f,'concept-shared')),detail=must(error.conceptAlgorithm);assert.equal(detail.phase,'finish');const id=must(detail.objectId);assert.deepEqual(await rows(f),[1,2]);const run=await get(f,id);
  assert.equal(run.status,'running');assert.equal(run.resultCount,0n);assert.equal(run.evolutionEvents.length,2);f=await reopenActualFixture(f,false);assert.deepEqual(await get(f,id),run);await close(f);
});
test('actual_package_evolution_unknown_result_commit_fences_and_reopens_original_run',requiresPackage,async t=>{
  let f=await fixture(t),commits=0;await withDb(f.store,db=>originalSql(db).commitHook(()=>commits++===1));const error=await rejected(analyze(f,'concept-shared'));assert.equal(error.code,'data_operation_outcome_unknown');
  const detail=must(error.conceptAlgorithm);assert.equal(detail.outcome,'Unknown');const id=must(detail.objectId);await assert.rejects(f.store.connection());f=await reopenActualFixture(f,true);assert.deepEqual(await rows(f),[1,0]);assert.equal((await get(f,id)).status,'running');await close(f);
});
test('actual_package_evolution_chunks_preserve_current_versions_order_and_source_fallback',requiresPackage,async t=>{
  const f=await fixture(t);await withDb(f.store,async db=>{
    await db.exec("pragma foreign_keys=off;\n            insert into source_anchors(id,item_id,attachment_id,content_sha256,page_index,quote_exact,created_at) values\n            ('evolution-anchor-1','paper-1','fixture-attachment','fixture-content',0,'Original source one','now'),\n            ('evolution-anchor-3','paper-3','fixture-attachment','fixture-content',0,'Original source three','now');\n            insert into terms(id,text,normalized_text,language,created_at,updated_at) values('evolution-term','Theory','theory','en','now','now');\n            insert into term_usages(id,term_id,concept_id,anchor_id,usage_text,created_at,updated_at) values\n            ('evolution-usage-1','evolution-term','concept-shared','evolution-anchor-1','source one','now','now'),\n            ('evolution-usage-3','evolution-term','concept-shared','evolution-anchor-3','source three','now','now');\n            insert into paper_concept_assertion_revisions\n            (id,assertion_id,revision,paper_function,novelty_status,explanation_status,explanation,role_rationale,novelty_rationale,source_candidate_id,source_candidate_revision,source_local_concept_id,created_at)\n            select 'assertion-1-revision-2',assertion_id,2,paper_function,'pre_existing',explanation_status,'Current explanation Ω',role_rationale,novelty_rationale,source_candidate_id,2,source_local_concept_id,created_at\n            from paper_concept_assertion_revisions where id='assertion-1-revision';\n            update paper_concept_assertions set current_revision=2 where id='assertion-1';\n            update concepts set revision=3 where id='concept-shared';\n            update concepts set revision=5 where id='concept-other';");
    for(let index=0;index<65;index++)await insertAssertion(db,'batch-'+String(index).padStart(3,'0'),'paper-1','concept-shared','focal','unclear','Chunk explanation Ω');
    await insertAssertion(db,'usage-assertion','paper-3','concept-shared','prerequisite','pre_existing','Usage concept resolution');await db.exec("update paper_concept_assertions set concept_id=null,term_usage_id='evolution-usage-3' where id='usage-assertion'; pragma foreign_keys=on;");
  });
  const run=await analyze(f,'concept-shared');assert.equal(run.resultCount,68n);assert.equal(run.conceptRevisionWatermark,5n);const first=run.evolutionEvents[0];assert.equal(requireFixtureValue(first).assertionId,'assertion-1');assert.equal(requireFixtureValue(first).assertionRevision,2n);assert.equal(requireFixtureValue(first).conceptRevision,3n);assert.equal(requireFixtureValue(first).explanation,'Current explanation Ω');assert.equal(requireFixtureValue(first).eventKind,'reused');assert.equal(requireFixtureValue(first).evidenceAnchorId,'evolution-anchor-1');
  assert.equal(requireFixtureValue(run.evolutionEvents[65]).assertionId,'batch-064');assert.equal(requireFixtureValue(run.evolutionEvents[66]).paperId,'paper-3');assert.equal(requireFixtureValue(run.evolutionEvents[66]).evidenceAnchorId,'evolution-anchor-3');assert.equal(requireFixtureValue(run.evolutionEvents[67]).paperId,'paper-2');for(const[ordinal,event]of run.evolutionEvents.entries())assert.equal(event.ordinal,BigInt(ordinal));
  const repeated=await analyze(f,'concept-shared');assert.notEqual(repeated.id,run.id);assert.equal(repeated.parametersHash,run.parametersHash);assert.equal(repeated.paperScopeHash,run.paperScopeHash);assert.deepEqual(repeated.evolutionEvents,run.evolutionEvents);await close(f);
});
test('actual_package_evolution_source_read_and_postcommit_read_failures_keep_original_stages',requiresPackage,async t=>{
  for(const postcommit of[false,true]){let f=await fixture(t),commits=0;await withDb(f.store,db=>{originalSql(db).commitHook(()=>{commits++;return false;});originalSql(db).authorizer(context=>{const deny=postcommit?commits>=3&&context.action.kind==='Read'&&context.action.tableName==='concept_algorithm_runs':context.action.kind==='Read'&&context.action.tableName==='paper_concept_assertion_revisions';return deny?"deny":"allow";});});
    const error=await rejected(analyze(f,'concept-shared')),detail=must(error.conceptAlgorithm),id=must(detail.objectId);if(postcommit){assert.equal(detail.phase,'postcommit-read');assert.equal(detail.outcome,'Committed');}
    await withDb(f.store,db=>originalSql(db).authorizer(null));const run=await get(f,id);assert.equal(run.status,postcommit?'succeeded':'failed');assert.deepEqual(await rows(f),postcommit?[1,2]:[1,0]);f=await reopenActualFixture(f,false);assert.deepEqual(await get(f,id),run);await close(f);
  }
});
test('actual_package_evolution_autocommit_failures_retain_known_run_and_actual_partial_writes',requiresPackage,async t=>{
  for(const start of[true,false]){let f=await fixture(t);const trigger=start?"create temp trigger evolution_insert_failed_after_row after insert on concept_algorithm_runs begin select raise(fail,'start row retained'); end;":"create temp trigger evolution_finish_failed_after_update after update on concept_algorithm_runs when new.status='succeeded' begin select raise(fail,'finish update retained'); end;";await withDb(f.store,db=>db.exec(trigger));
    const error=await rejected(analyze(f,'concept-shared'));assert.equal(error.code,'storage_error');const detail=must(error.conceptAlgorithm);assert.equal(detail.phase,start?'start':'finish');assert.equal(detail.outcome,'StatementFailed');assert.ok(detail.databaseError);const id=must(detail.objectId);assert.equal(await withDb(f.store,db=>(!db.inTransaction)),true);assert.deepEqual(await rows(f),start?[1,0]:[1,2]);const run=await get(f,id);assert.equal(run.status,start?'running':'succeeded');f=await reopenActualFixture(f,false);assert.deepEqual(await get(f,id),run);await close(f);
  }
});

/** Archived algorithm_runs.rs cfg(test)::start, through the same prepare/insert owners. */
async function startAlgorithmRun(db:Connection,sql:KnowledgeSql,kind:string,id:string,version:bigint,parameters:JsonValue,papers:readonly string[]){const prepared=await algorithmRuns.prepare(db,sql,parameters,papers);await algorithmRuns.insert(db,sql,kind,id,version,prepared);return prepared.snapshot;}
