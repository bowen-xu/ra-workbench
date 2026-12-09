import {requiredValue as requireFixtureValue} from "../../../serde-value.mts";
/** Original matrix_synthesis/execution.rs; real Agent ownership, review, SQL, wait/cancel assertions. */
import {test} from 'node:test';import assert from 'node:assert/strict';
import {AiError} from '../../../../../src/ai/error.mts';import {CancellationSignal} from '../../../../../src/ai/provider/cancellation.mts';
import {executeResearchTask} from '../../../../../src/ai/research-execution.mts';
import {ReviewFacts,currentPayloadSource} from '../../../../../src/ai/review-support.mts';
import {generated,qualify,review,setup,admit,payload,close} from './actual-matrix-synthesis-fixture.mts';
import {Host,Notify} from './actual-task-generation-host.mts';
import {timeout} from '../../../agent/process-original/fixture.mts';
import {withDb,rowValues,scalar,requiresPackage,reopenActualFixture,object,array} from './actual-matrix-fixture.mts';
test('actual_package_matrix_synthesis_executes_reviews_promotes_replays_and_reopens',requiresPackage,async t=>{
  for(const edited of[false,true]){let[f,candidate]=await generated(t);assert.equal(candidate.candidateKind,'derived_research_view_v1');assert.equal(candidate.evidenceBundle.items.length,2);await withDb(f.store,db=>new ReviewFacts(db).requireCompletedTurn(candidate.id));if(edited){const[value]=currentPayloadSource(candidate);object(array(object(value).items)[0]).text='Human comparison Ω';candidate=await f.service.reviseAnalysisCandidate(f.store,f.key,{candidateId:candidate.id,expectedRevision:1n,payload:value,changeReason:'Human source correction'});}
    candidate=await qualify(f,candidate);const request=review(candidate,edited?'accept_after_edit':'accept_unchanged'),accepted=await f.service.decideAnalysisCandidate(f.store,f.key,structuredClone(request));assert.equal(requireFixtureValue(accepted.decisions[0]).targetObjectKind,'derived_research_view');assert.equal(accepted.currentRevision,edited?2n:1n);const row=await withDb(f.store,db=>rowValues(db,'select review_state,provenance_kind,inputs_json,current_revision,items_json from derived_research_views'));assert.equal(row[0],'accepted');assert.equal(row[1],edited?'ai_accepted_after_edit':'ai_suggestion');assert.equal(row[3],1);assert.ok(typeof row[4]==='string'&&row[4].includes(edited?'Human comparison Ω':'provisional comparison'));
    const original=structuredClone(accepted);assert.deepEqual(await f.service.decideAnalysisCandidate(f.store,f.key,structuredClone(request)),original);assert.deepEqual(await withDb(f.store,db=>rowValues(db,'select (select count(*) from derived_research_views),(select count(*) from derived_research_view_revisions),(select count(*) from ai_review_decisions)')),[1,1,1]);f=await reopenActualFixture(f,false);assert.deepEqual(await f.service.decideAnalysisCandidate(f.store,f.key,request),original);assert.deepEqual(await f.service.persistMatrixTaskEvidence(f.store,f.key,accepted.runId),candidate.evidenceBundle);await close(f);
  }
});
test('actual_package_matrix_synthesis_reject_and_defer_preserve_frozen_candidate_without_promotion',requiresPackage,async t=>{
  for(const action of['reject','defer']){const[f,candidate]=await generated(t),result=await f.service.decideAnalysisCandidate(f.store,f.key,review(candidate,action));assert.equal(result.reviewState,action==='reject'?'rejected':'deferred');assert.equal(await withDb(f.store,db=>scalar(db,'select count(*) from derived_research_views')),0);assert.deepEqual(result.evidenceBundle,candidate.evidenceBundle);await close(f);}
});
test('actual_package_matrix_synthesis_provider_failure_and_cancel_keep_original_terminal_state',requiresPackage,async t=>{
  for(const canceled of[false,true]){const[f,credentials,draft]=await setup(t),run=await admit(f,credentials,draft),signal=new CancellationSignal(),[host,wire]=await Host.create(f,credentials,run,signal,payload());let error:AiError|undefined;
    if(canceled){const started=new Notify(),release=new Notify();wire.pause=[started,release];const work=executeResearchTask(host,run,signal).catch(cause=>{assert.ok(cause instanceof AiError);return cause;}),cancel=(async()=>{await started.notified();assert.ok(await timeout(2000,(async()=>{const db=await f.store.connection();await db.close();return true;})()));await signal.cancel();release.notifyOne();})();const[result]=await timeout(30000,Promise.all([work,cancel]));assert.ok(result instanceof AiError);error=result;}
    else{wire.status=429;await assert.rejects(executeResearchTask(host,run,signal),cause=>{assert.ok(cause instanceof AiError);error=cause;return true;});}
    assert.ok(error);assert.equal(error.code(),canceled?'canceled':'rate_limited');assert.ok(!error.message.includes('synthetic private provider'));await host.terminalFailure(error);assert.deepEqual(await withDb(f.store,db=>rowValues(db,'select status,(select count(*) from ai_candidates where run_id=r.id) from ai_runs r where id=?1',[run.id])),[canceled?'canceled':'failed',0]);await host[Symbol.asyncDispose]();await close(f);
  }
});
