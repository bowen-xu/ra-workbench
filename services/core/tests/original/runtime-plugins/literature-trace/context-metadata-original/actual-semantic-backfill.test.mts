/** Original semantic_index/backfill.rs including original save-before-backfill failure ordering. */
import {test} from 'node:test';import assert from 'node:assert/strict';import {join} from 'node:path';
import {saveSelected} from '../../../../../src/app/model-settings.mts';
import type {AiProviderSettingsDraft} from '../../../../../src/ai/embedding-settings.mts';
import * as retrieval from '../../../../../src/runtime-plugins/literature-retrieval/commands.mts';import {ConceptRetrievalManager} from '../../../../../src/runtime-plugins/literature-retrieval/manager.mts';
import {fixture,IndexEmbedding,jobInfo,waitJob,start,SemanticIndexManager,JsonCredentialStore,requiresEngine,requiresPackage} from './actual-semantic-index-fixture.mts';
import {Fixture,withDb,scalar,object,requiresPackage as originalPackage,reopenActualFixture} from './actual-matrix-fixture.mts';import {json} from './actual-analysis-template-fixture.mts';
function draft():AiProviderSettingsDraft{return{providerId:'qwen-embedding',enabled:true,baseUrl:'https://dashscope.aliyuncs.com/compatible-mode/v1',region:'cn-beijing',modelId:'text-embedding-v4',thinkingMode:'disabled',timeoutMs:30000n};}
const save=(f:Fixture)=>saveSelected(f.store,JsonCredentialStore.fromPath(join(f._data.path,'synthetic-index.json')),draft());
const count=(f:Fixture)=>withDb(f.store,db=>scalar(db,'select count(*) from embedding_outbox_jobs'));
test('actual_package_provider_save_backfills_once_then_original_job_becomes_ready',requiresEngine,async t=>{
  const[f,,embedding]=await fixture(t,false,new IndexEmbedding());assert.equal(await count(f),0);assert.equal((await save(f)).enabled,true);assert.equal(await count(f),1);const[,job]=await jobInfo(f);assert.equal((await save(f)).enabled,true);assert.equal(await count(f),1);assert.equal((await jobInfo(f))[1],job);const summary=await start(f,embedding,new SemanticIndexManager());assert.equal(summary.jobId,job);assert.equal((await waitJob(f,job)).status,'succeeded');await f.service.shutdown();
});
test('actual_package_backfill_failure_keeps_original_saved_settings_and_retries',requiresPackage,async t=>{
  const[f]=await fixture(t,false,new IndexEmbedding());await withDb(f.store,db=>db.exec("create temp trigger deny_backfill before insert on embedding_spaces begin select raise(abort,'synthetic backfill failure'); end;"));await assert.rejects(save(f),error=>{const value=object(error);assert.equal(value.code,'storage_error');assert.equal(value.indexOperation,'provider-backfill');assert.ok(!json(value).includes('synthetic backfill failure'));return true;});assert.equal(await count(f),0);assert.equal(await withDb(f.store,db=>scalar(db,"select enabled from ai_provider_settings where provider_id='qwen-embedding'")),1,'original settings save precedes non-transactional backfill');await withDb(f.store,db=>db.exec('drop trigger deny_backfill'));assert.equal((await save(f)).enabled,true);assert.equal(await count(f),1);await f.service.shutdown();
});
test('actual_package_ready_index_and_original_job_survive_core_reopen_and_retrieval',requiresEngine,async t=>{
  let[f,concept,embedding]=await fixture(t,true,new IndexEmbedding());const summary=await start(f,embedding,new SemanticIndexManager()),ready=await waitJob(f,summary.jobId);assert.equal(ready.status,'succeeded');f=await reopenActualFixture(f,false);assert.equal(f.store.semanticIndexSource(),null);assert.deepEqual(await waitJob(f,summary.jobId),ready);const preview=await retrieval.previewSelected(f.store.clone(),embedding,new ConceptRetrievalManager(),{clientRequestId:'index-after-reopen',paperId:'paper',query:'Index concept'});assert.equal(preview.semanticStatus,'used');assert.ok(preview.seeds.some(seed=>seed.conceptId===concept&&seed.matchedBy.includes('vector')));await f.service.shutdown();
});
