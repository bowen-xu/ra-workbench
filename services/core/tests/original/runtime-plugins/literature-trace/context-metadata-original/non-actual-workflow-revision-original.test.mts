/** Complete original revision.rs fixture/revisions and all three cases. */
import test from 'node:test';
import assert from 'node:assert/strict';
import type {TestContext} from 'node:test';
import type {AiCandidateRevisionDraft} from '@research-assistant/workbench-backend-sdk/candidate-review/contracts';
import type {CandidateInputV1} from '@research-assistant/workbench-backend-sdk/analysis-workflow/candidate';
import {encodeJsonValue, type JsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import {CandidateValidationFacts} from '../../../../../src/ai/generation-policy.mts';
import {ReviewFacts, currentPayloadSource} from '../../../../../src/ai/review-support.mts';
import {scalar} from '../../../ai/repository-original/fixture.mts';
import {fixture as citationFixture} from './non-actual-workflow-citation-original.test.mts';
import * as fixtures from './workflow-wait-fixtures.mts';
import {object, array} from './actual-matrix-fixture.mts';
import {Fixture, tasks, withDb, timeout, WAIT, output, failure, nativeFailure, timedJoin, stopping} from './workflow-wait-original-fixture.mts';
import {SQL} from './non-actual-workflow-history-resources.mts';
async function fixture(t: TestContext, wrong: boolean): Promise<readonly [Fixture, AiCandidateRevisionDraft]> {
  const [f, citation] = await citationFixture(t, false), [request, inputs] = await withDb(f.store, async db => {
    const candidate = await new ReviewFacts(db).candidate(citation.candidateId), [value, keys] = currentPayloadSource(candidate); object(array(object(value).fields)[0]).value = 'Controlled human revision Ω';
    const decode: CandidateInputV1 = {kind: 'decode', content: Buffer.from(encodeJsonValue(value)).toString(), evidenceKeys: keys}, decoded = fixtures.candidate(structuredClone(decode)); assert.equal(decoded.kind, 'decoded', 'expected original decode'); const payloadCborBase64 = decoded.payloadCborBase64, facts = new CandidateValidationFacts(db);
    const inputs: CandidateInputV1[] = [decode, {kind: 'revisionQuotesAndKind', payloadCborBase64, candidateKind: candidate.candidateKind, evidence: candidate.evidenceBundle.items.map(item => ({citationKey: item.citationKey, quoteExact: item.quoteExact}))}, {kind: 'profile', payloadCborBase64, profile: await facts.overviewProfile(candidate.runId)}, {kind: 'revisionMatrix', payloadCborBase64, matrix: await facts.matrixContext(candidate.runId)}, {kind: 'revisionConfirmedFields', payloadCborBase64, activeFields: []}];
    const request: AiCandidateRevisionDraft = {candidateId: candidate.id, expectedRevision: 1n, payload: value, changeReason: 'Controlled wait'}; return [request, inputs] as const;
  });
  const outputs = inputs.map((input, index) => {const decision = fixtures.candidate(structuredClone(input)); return output({kind: 'candidate', input}, wrong && index === 2 ? {kind: 'validated', rejection: null} : {kind: 'candidate', decision});}); await f.configure(outputs, 0, false); return [f, request];
}
function revisions(f: Fixture, id: string) {return withDb(f.store, db => scalar(db, SQL['analysis_workflow_waits/revision.rs'][0]!, [id]));}
test('revision_wait_releases_guard_and_rechecks_original_terminal_review', async t => {
  const [f, request] = await fixture(t, false), owner = f.service, store = f.store.clone(), key = f.key, id = request.candidateId, call = tasks.spawn(() => owner.reviseAnalysisCandidate(store, key, request)); assert.equal(await f.entered(0), true);
  const writerStore = f.store.clone(), candidate = id, writer = tasks.spawnBlocking(() => withDb(writerStore, async db => {assert.equal(db.inTransaction, false); await db.run(SQL['analysis_workflow_waits/revision.rs'][1]!, [candidate]);})), released = await timedJoin(writer.promise); await f.release(); const error = await failure(timeout(call.promise, WAIT));
  assert.equal(released.kind, 'finished', 'Core guard must be released during revision Native wait'); assert.ok(String(error).includes('已结束审查的候选不能再修改')); assert.equal(await revisions(f, id), 1n); await f.service.shutdown();
});
test('revision_late_wrong_native_response_writes_nothing_and_keeps_request_identity', async t => {
  const [f, request] = await fixture(t, true), id = request.candidateId; await f.release(); const error = await failure(f.service.reviseAnalysisCandidate(f.store.clone(), f.key, request)), diagnostic = nativeFailure(error); assert.equal(diagnostic.code, 'plugin_host_response_mismatch'); assert.ok(diagnostic.instanceId !== null); assert.ok(diagnostic.requestId !== null); assert.equal(await revisions(f, id), 1n); await withDb(f.store, db => assert.equal(db.inTransaction, false)); await f.service.shutdown();
});
test('accepted_revision_survives_caller_loss_and_drains_on_shutdown', async t => {
  for (const close of [false, true]) {
    const [f, request] = await fixture(t, false), id = request.candidateId, owner = f.service, store = f.store.clone(), key = f.key, call = tasks.spawn(() => owner.reviseAnalysisCandidate(store, key, request)); assert.equal(await f.entered(0), true); call.abort(); assert.equal(tasks.isCancelled(await failure(call.promise)), true); assert.equal(f.service.doiOperations.tryAcquireWrite(), null);
    if (close) {const stopped = stopping(f), shutdown = tasks.spawn(() => owner.shutdown()); await timeout(stopped, WAIT); await f.release(); await timeout(shutdown.promise, WAIT);}
    else {await f.release(); const drained = await timeout(f.service.doiOperations.acquireWrite(), WAIT); drained.release(); await f.service.shutdown();}
    assert.equal(await revisions(f, id), close ? 1n : 2n); await withDb(f.store, db => assert.equal(db.inTransaction, false));
  }
});
