import {withDbGuard} from './data.mts';
/** Complete pages.rs fixture and two cases, plus selection.rs's complete case. */
import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import type {TestContext} from 'node:test';
import {AiError} from '../../../../../src/ai/error.mts';
import * as runs from '../../../../../src/ai/generation-support.mts';
import {TaskEvidenceFacts} from '../../../../../src/ai/task-evidence-support.mts';
import {scalar} from '../../../ai/repository-original/fixture.mts';
import {seededTask} from './actual-analysis-overview-fixture.mts';
import * as fixtures from './workflow-wait-fixtures.mts';
import {Fixture, tasks, withDb, timeout, WAIT, configure, output, failure, nativeFailure, timedJoin, stopping, hostAbsent, type WorkflowInputV1, type WorkflowDecisionV1} from './workflow-wait-original-fixture.mts';
import {SQL} from './non-actual-workflow-history-resources.mts';
export async function fixture(t: TestContext, kind: string) {
  const f = await Fixture.create(t), [credentials, input] = await seededTask(f), draft = await fixtures.task(input);
  draft.taskKind = kind; draft.paperTemplateRef = null; draft.overviewProfileSelectionRevision = null; draft.suggestionCandidateKind = 'concept_suggestion_v1';
  if (kind === 'reference_extraction') {
    draft.suggestionCandidateKind = null; await withDb(f.store, db => db.run(SQL['analysis_workflow_waits/pages.rs'][0]!, ['a'.repeat(64)]));
    draft.scopeItems = [{itemKind: 'anchor', objectId: 'reference-anchor', parentObjectId: null, contentSha256: null, objectRevision: null}];
  }
  const run = await withDbGuard(f.store, async guard => {const db=guard.raw;
    const preview = await fixtures.preview(db, credentials, draft); draft.confirmedScopeHash = preview.scopeHash; draft.cloudConsentVersion = 'ai-cloud-consent-v1'; const identities = new runs.RunCreateIdentities(draft, randomUUID(), null);
    return runs.insertPreparedRunGuarded(guard, draft, null, identities, db => fixtures.preview(db, credentials, draft), () => {throw new AiError('TemporaryUnavailable');});
  });
  const inputs = await withDb(f.store, async db => {
    const facts = new TaskEvidenceFacts(db);
    if (kind === 'reference_extraction') {const source = await facts.anchor('reference-anchor'); return [[{kind: 'selectionEvidence', source}, {kind: 'selectionEvidence', result: {Ok: await fixtures.selectionRows(source)}}]] as const;}
    const attachment = await facts.attachment('selected'); assert.ok(attachment); const pages = await facts.pageTexts('selected'), policy = await fixtures.pageRows(attachment, pages);
    return [[{kind: 'pageAttachment', attachment: structuredClone(attachment)}, {kind: 'validated', rejection: null}], [{kind: 'pageSources', attachmentId: 'selected', attachment, pages}, {kind: 'pageSources', result: {Ok: policy}}]] as const;
  });
  const outputs = inputs.map(([input, decision]) => output(input as WorkflowInputV1, decision as WorkflowDecisionV1)); await configure(f, structuredClone(outputs[0]!)); return [f, run.id, outputs] as const;
}
test('page_evidence_wait_releases_guard_and_rejects_changed_page_before_publication', async t => {
  const [f, run, outputs] = await fixture(t, 'paper_suggestions'); await f.configure(outputs, 1, false); const owner = f.service, store = f.store.clone(), key = f.key, call = tasks.spawn(() => owner.persistPageTaskEvidence(store, key, run)); assert.equal(await f.entered(1), true);
  const writerStore = f.store.clone(), writer = tasks.spawnBlocking(() => withDb(writerStore, async db => {assert.equal(db.inTransaction, false); await db.run(SQL['analysis_workflow_waits/pages.rs'][1]!);})), available = await timedJoin(writer.promise); await f.release(); const error = await failure(timeout(call.promise, WAIT));
  assert.equal(available.kind, 'finished', 'Core DB guard must be released during Native wait'); const diagnostic = nativeFailure(error); assert.equal(diagnostic.code, 'plugin_host_source_changed'); assert.ok(diagnostic.instanceId !== null); assert.ok(diagnostic.requestId !== null); assert.equal(await withDb(f.store, db => scalar(db, SQL['analysis_workflow_waits/pages.rs'][2]!)), 0n); await f.service.shutdown();
});
test('accepted_page_evidence_keeps_lease_after_caller_loss_and_drains_on_shutdown', async t => {
  for (const close of [false, true]) {
    const [f, run, outputs] = await fixture(t, 'paper_suggestions'); await f.configure(outputs, 1, false); const owner = f.service, store = f.store.clone(), key = f.key, call = tasks.spawn(() => owner.persistPageTaskEvidence(store, key, run)); assert.equal(await f.entered(1), true); call.abort(); const aborted = await failure(call.promise); assert.equal(tasks.isCancelled(aborted), true);
    const denied = f.service.doiOperations.tryWrite(); assert.equal(denied, null);
    if (close) {const stopped = stopping(f), shutdown = tasks.spawn(() => owner.shutdown()); await timeout(stopped, WAIT); await f.release(); await timeout(shutdown.promise, WAIT); await hostAbsent(f);}
    else {await f.release(); const drained = await timeout(f.service.doiOperations.write(), WAIT); drained.release(); await f.service.shutdown();}
    await withDb(f.store, async db => {assert.equal(db.inTransaction, false); assert.equal(await scalar(db, SQL['analysis_workflow_waits/pages.rs'][3]!), close ? 0n : 1n);});
  }
});
test('selection_evidence_wait_releases_guard_and_rejects_changed_context_before_publication', async t => {
  const [f, run, outputs] = await fixture(t, 'reference_extraction'); await f.configure(outputs, 0, false); const owner = f.service, store = f.store.clone(), key = f.key, call = tasks.spawn(() => owner.persistSelectionTaskEvidence(store, key, run)); assert.equal(await f.entered(0), true);
  const writerStore = f.store.clone(), writer = tasks.spawnBlocking(() => withDb(writerStore, async db => {assert.equal(db.inTransaction, false); await db.run(SQL['analysis_workflow_waits/selection.rs'][0]!);})), available = await timedJoin(writer.promise); await f.release(); const error = await failure(timeout(call.promise, WAIT));
  assert.equal(available.kind, 'finished', 'Native wait holds no Core DB guard'); const diagnostic = nativeFailure(error); assert.equal(diagnostic.code, 'plugin_host_source_changed'); assert.ok(diagnostic.instanceId !== null); assert.ok(diagnostic.requestId !== null); assert.equal(await withDb(f.store, db => scalar(db, SQL['analysis_workflow_waits/selection.rs'][1]!)), 0n); await f.service.shutdown();
});
