/** Complete original citation.rs fixture/count and three case bodies. */
import test from 'node:test';
import assert from 'node:assert/strict';
import type {TestContext} from 'node:test';
import type {AiCitationAssessmentDraft} from '@research-assistant/workbench-backend-sdk/candidate-review/contracts';
import {encodeJsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import {hashText} from '../../../../../src/ai/generation-support.mts';
import {savePreparedCandidate} from '../../../../../src/ai/candidate-repository/generated.mts';
import {ReviewFacts, currentPayloadSource} from '../../../../../src/ai/review-support.mts';
import {TaskEvidenceFacts, persistSelectionEvidence} from '../../../../../src/ai/task-evidence-support.mts';
import {scalar} from '../../../ai/repository-original/fixture.mts';
import {rowValues} from './actual-matrix-fixture.mts';
import {fixture as pagesFixture} from './non-actual-workflow-pages-original.test.mts';
import * as fixtures from './workflow-wait-fixtures.mts';
import {Fixture, tasks, withDb, timeout, WAIT, output, failure, nativeFailure, timedJoin, stopping, type WorkflowInputV1} from './workflow-wait-original-fixture.mts';
import {SQL} from './non-actual-workflow-history-resources.mts';
export async function fixture(t: TestContext, wrong: boolean): Promise<readonly [Fixture, AiCitationAssessmentDraft]> {
  const [f, run] = await pagesFixture(t, 'reference_extraction'), candidate = await withDb(f.store, async db => {
    const facts = new TaskEvidenceFacts(db), [scope] = await facts.selectionScope(run), source = await facts.anchor('reference-anchor'); assert.ok(source);
    const bundle = await persistSelectionEvidence(db, run, scope, source, source.quoteExact, false), content = Buffer.from(encodeJsonValue({kind: 'reference_record_candidate_v1', schemaVersion: 1, rawText: 'Synthetic reference.', evidenceItemIds: ['ev-quote'], fields: [{name: 'title', value: 'Synthetic reference', evidenceItemIds: ['ev-quote']}], uncertainties: []})).toString(), prepared = fixtures.preparedReference(content), saved = await savePreparedCandidate(db, run, bundle, prepared);
    return new ReviewFacts(db).candidate(saved.id);
  });
  const [value, keys] = currentPayloadSource(candidate), input = {kind: 'decode' as const, content: Buffer.from(encodeJsonValue(value)).toString(), evidenceKeys: keys}, decision = fixtures.candidate(structuredClone(input)), request: WorkflowInputV1 = {kind: 'candidate', input};
  await f.configure([output(request, wrong ? {kind: 'validated', rejection: null} : {kind: 'candidate', decision})], 0, false);
  const draft: AiCitationAssessmentDraft = {candidateId: candidate.id, candidateRevision: 1n, statementId: 'reference-field:title', evidenceItemId: candidate.evidenceBundle.items[0]!.id, expectedAssessmentRevision: 0n, semanticRelation: 'supports', rationale: '', idempotencyKey: 'citation-controlled-wait'};
  return [f, draft];
}
function count(f: Fixture) {return withDb(f.store, db => scalar(db, SQL['analysis_workflow_waits/citation.rs'][0]!));}
test('citation_wait_releases_guard_and_rechecks_original_candidate_revision', async t => {
  const [f, draft] = await fixture(t, false), owner = f.service, store = f.store.clone(), key = f.key, candidate = draft.candidateId, call = tasks.spawn(() => owner.recordCandidateCitationAssessment(store, key, draft)); assert.equal(await f.entered(0), true);
  const writerStore = f.store.clone(), writer = tasks.spawnBlocking(() => withDb(writerStore, async db => {assert.equal(db.inTransaction, false); const content = (await rowValues(db, SQL['analysis_workflow_waits/citation.rs'][1]!, [candidate]))[0]; assert.ok(typeof content === 'string'); await db.run(SQL['analysis_workflow_waits/citation.rs'][2]!, [candidate, content, hashText(content)]); await db.run(SQL['analysis_workflow_waits/citation.rs'][3]!, [candidate]);})), released = await timedJoin(writer.promise);
  await f.release(); const error = await failure(timeout(call.promise, WAIT)); assert.equal(released.kind, 'finished', 'Native wait must release the Core guard'); assert.ok(String(error).includes('候选版本已变化')); assert.equal(await count(f), 0n); await f.service.shutdown();
});
test('citation_wrong_native_decode_writes_nothing_and_preserves_request_identity', async t => {
  const [f, draft] = await fixture(t, true); await f.release(); const error = await failure(f.service.recordCandidateCitationAssessment(f.store.clone(), f.key, draft)), diagnostic = nativeFailure(error);
  assert.equal(diagnostic.code, 'plugin_host_response_mismatch'); assert.ok(diagnostic.instanceId !== null); assert.ok(diagnostic.requestId !== null); assert.equal(await count(f), 0n); await f.service.shutdown();
});
test('accepted_citation_survives_caller_loss_and_drains_on_shutdown', async t => {
  for (const close of [false, true]) {
    const [f, draft] = await fixture(t, false), owner = f.service, store = f.store.clone(), key = f.key, call = tasks.spawn(() => owner.recordCandidateCitationAssessment(store, key, draft)); assert.equal(await f.entered(0), true); call.abort(); assert.equal(tasks.isCancelled(await failure(call.promise)), true); assert.equal(f.service.doiOperations.tryWrite(), null);
    if (close) {const stopped = stopping(f), shutdown = tasks.spawn(() => owner.shutdown()); await timeout(stopped, WAIT); await f.release(); await timeout(shutdown.promise, WAIT);}
    else {await f.release(); const drained = await timeout(f.service.doiOperations.write(), WAIT); drained.release(); await f.service.shutdown();}
    await withDb(f.store, db => assert.equal(db.inTransaction, false)); assert.equal(await count(f), close ? 0n : 1n);
  }
});
