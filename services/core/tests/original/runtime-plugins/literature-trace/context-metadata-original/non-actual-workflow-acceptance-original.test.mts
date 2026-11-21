import {candidateReviewObservation} from '@research-assistant/workbench-backend-sdk/candidate-review/contracts';
/** Complete original acceptance.rs output/fixture/count helpers and four cases. */
import test from 'node:test';
import assert from 'node:assert/strict';
import type {TestContext} from 'node:test';
import type {AiReviewDecisionDraft} from '@research-assistant/workbench-backend-sdk/candidate-review/contracts';
import {encodeJsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import {ReviewFacts, currentPayloadSource} from '../../../../../src/ai/review-support.mts';
import {scalar} from '../../../ai/repository-original/fixture.mts';
import {fixture as citationFixture} from './non-actual-workflow-citation-original.test.mts';
import * as fixtures from './workflow-wait-fixtures.mts';
import {Fixture, tasks, withDb, timeout, WAIT, output as workflowOutput, failure, nativeFailure, timedJoin, stopping, type WorkflowInputV1, type WorkflowDecisionV1} from './workflow-wait-original-fixture.mts';
import {SQL} from './non-actual-workflow-history-resources.mts';
function output(input: WorkflowInputV1, wrong: boolean) {
  let decision: WorkflowDecisionV1; switch (input.kind) {case 'candidateReview': decision = {kind: 'candidateReview', decision: fixtures.review(structuredClone(input.input))}; break; case 'candidate': decision = {kind: 'candidate', decision: fixtures.candidate(structuredClone(input.input))}; break; default: return assert.fail('unreachable original review fixture input');}
  return workflowOutput(input, wrong ? {kind: 'validated', rejection: null} : decision);
}
async function fixture(t: TestContext, replay: boolean, wrong: boolean, wait: number): Promise<readonly [Fixture, AiReviewDecisionDraft]> {
  const [f, citation] = await citationFixture(t, false), candidate = await withDb(f.store, db => new ReviewFacts(db).candidate(citation.candidateId)), request: AiReviewDecisionDraft = {candidateId: candidate.id, candidateRevision: 1n, action: 'defer', rationale: 'Synthetic review', idempotencyKey: 'controlled-review', readingUnitTitle: null, projectId: null};
  const inputs: WorkflowInputV1[] = [{kind: 'candidateReview', input: {kind: 'validateDraft', draft: structuredClone(request)}}, {kind: 'candidateReview', input: {kind: 'candidate', draft: structuredClone(request), observation: candidateReviewObservation(candidate,1n)}}];
  if (replay) inputs.push({kind: 'candidateReview', input: {kind: 'replay', draft: structuredClone(request), existing: [candidate.id, 1n, 'defer', 'Synthetic review']}});
  else {const [value, keys] = currentPayloadSource(candidate); inputs.push({kind: 'candidate', input: {kind: 'decode', content: Buffer.from(encodeJsonValue(value)).toString(), evidenceKeys: keys}});}
  const outputs = inputs.map((input, index) => output(input, wrong && index === 2)); await f.configure(outputs, wait, false); return [f, request];
}
function count(f: Fixture) {return withDb(f.store, db => scalar(db, SQL['analysis_workflow_waits/acceptance.rs'][0]!));}
test('review_wait_releases_guard_and_rechecks_changed_observation', async t => {
  const [f, request] = await fixture(t, false, false, 1), owner = f.service, store = f.store.clone(), key = f.key, candidate = request.candidateId, call = tasks.spawn(() => owner.decideAnalysisCandidate(store, key, request)); assert.equal(await f.entered(1), true);
  const writerStore = f.store.clone(), writer = tasks.spawnBlocking(() => withDb(writerStore, async db => {assert.equal(db.inTransaction, false); await db.run(SQL['analysis_workflow_waits/acceptance.rs'][1]!, [candidate]);})), released = await timedJoin(writer.promise); await f.release(); const error = await failure(timeout(call.promise, WAIT));
  assert.equal(released.kind, 'finished'); assert.ok(String(error).includes('plugin_host_source_changed')); assert.equal(await count(f), 0n); await f.service.shutdown();
});
test('review_concurrent_same_key_follows_original_replay_instead_of_old_rule_slot', async t => {
  const [f, request] = await fixture(t, true, false, 1), owner = f.service, store = f.store.clone(), key = f.key, concurrent = structuredClone(request), call = tasks.spawn(() => owner.decideAnalysisCandidate(store, key, request)); assert.equal(await f.entered(1), true);
  const writerStore = f.store.clone(), writer = tasks.spawnBlocking(() => withDb(writerStore, db => fixtures.deferCandidate(db, concurrent))), released = await timedJoin(writer.promise); await f.release(); const candidate = await timeout(call.promise, WAIT); assert.equal(released.kind, 'finished'); assert.equal(candidate.reviewState, 'deferred'); assert.equal(await count(f), 1n); await f.service.shutdown();
});
test('review_wrong_late_result_has_identity_and_writes_nothing', async t => {
  const [f, request] = await fixture(t, false, true, 2); await f.release(); const error = await failure(f.service.decideAnalysisCandidate(f.store.clone(), f.key, request)), diagnostic = nativeFailure(error); assert.equal(diagnostic.code, 'plugin_host_response_mismatch'); assert.ok(diagnostic.instanceId !== null); assert.ok(diagnostic.requestId !== null); assert.equal(await count(f), 0n); await f.service.shutdown();
});
test('accepted_review_survives_caller_loss_and_drains_during_shutdown', async t => {
  for (const close of [false, true]) {
    const [f, request] = await fixture(t, false, false, 0), owner = f.service, store = f.store.clone(), key = f.key, call = tasks.spawn(() => owner.decideAnalysisCandidate(store, key, request)); assert.equal(await f.entered(0), true); call.abort(); assert.equal(tasks.isCancelled(await failure(call.promise)), true); assert.equal(f.service.doiOperations.tryWrite(), null);
    if (close) {const stopped = stopping(f), shutdown = tasks.spawn(() => owner.shutdown()); await timeout(stopped, WAIT); await f.release(); await timeout(shutdown.promise, WAIT);}
    else {await f.release(); const drained = await timeout(f.service.doiOperations.write(), WAIT); drained.release(); await f.service.shutdown();}
  }
});
