import {CatalogOutputSerde} from '@research-assistant/workbench-backend-sdk/catalog';
import type {MutableDto} from "../../../serde-value.mts";
import {copyDto} from "../../../serde-value.mts";
import {record as requireFixtureRecord} from "../../../serde-value.mts";
/** All six original analysis_workflow_waits.rs cases and their complete branches. */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import {TaskPromptInputV1Serde} from '@research-assistant/workbench-backend-sdk/analysis-workflow/prompt';
import type {SubmissionScopeV1} from '@research-assistant/workbench-backend-sdk/analysis-workflow/submission';
import {TemplateFacts} from '../../../../../src/ai/template-facts.mts';
import {resourceDirectory} from '../data-original-fixture.mts';
import {rowValues} from './actual-matrix-fixture.mts';
import {adopted} from './actual-analysis-template-fixture.mts';
import {Fixture, tasks, withDb, timeout, WAIT, request, response, output, configure, addCapability, failure, nativeFailure, hostAbsent, timedJoin, encodePayload, WorkflowInputV1Serde, WorkflowDecisionV1Serde, type WorkflowInputV1, type CatalogOutput} from './workflow-wait-original-fixture.mts';
import {SQL} from './non-actual-workflow-history-resources.mts';
test('template_wait_releases_the_original_guard_and_rejects_changed_selection', async t => {
  const f = await Fixture.create(t), reference = await adopted(f.store), [selectionRevision, binding] = await withDb(f.store, db => new TemplateFacts(db).readingTemplate('paper'));
  const input: WorkflowInputV1 = {kind: 'template', input: {kind: 'resourceBinding', reference: structuredClone(reference), selectionRevision, binding}}, reply = output(input, {kind: 'template', decision: {kind: 'verified'}});
  await configure(f, structuredClone(reply)); await f.configure([reply], 0, false);
  const owner = f.service, store = f.store.clone(), key = f.key, call = tasks.spawn(() => owner.resolveAnalysisTemplate(store, key, 'paper', reference)), entered = await f.entered(0);
  const writerStore = f.store.clone(), writer = tasks.spawnBlocking(() => withDb(writerStore, async db => {assert.equal(db.inTransaction, false); await db.run(SQL['analysis_workflow_waits.rs'][0]!);})), available = await timedJoin(writer.promise);
  await f.release(); const error = await failure(timeout(call.promise, WAIT)); let released;
  if (available.kind === 'finished') released = available.result.ok; else {await writer.promise; released = false;}
  await f.service.shutdown(); assert.equal(entered, true); assert.equal(released, true, 'the database owner must be available throughout the Native wait');
  const diagnostic = nativeFailure(error); assert.equal(diagnostic.code, 'plugin_host_source_changed'); assert.ok(diagnostic.instanceId !== null); assert.ok(diagnostic.requestId !== null); await withDb(f.store, db => assert.equal(db.inTransaction, false));
});
test('workflow_capability_rejection_happens_before_host_admission', async t => {
  const f = await Fixture.create(t); await f.bind(); const diagnostic = await failure(f.service.analysisWorkflowDecision(f.key, request()));
  assert.equal(requireFixtureRecord(diagnostic).code, 'plugin_host_capability_unavailable'); assert.equal(requireFixtureRecord(diagnostic).packageKey, f.key); await hostAbsent(f); await f.service.shutdown();
});
test('workflow_rejects_wrong_echo_output_kind_and_leaf_with_real_request_identity', async t => {
  for (let mode = 0; mode < 4; mode += 1) {
    const f = await Fixture.create(t); let reply = copyDto(response(), CatalogOutputSerde); assert.equal(reply.kind, 'analysisWorkflow'); assert.ok(reply.kind === 'analysisWorkflow');
    switch (mode) {case 0: reply.outcome.input.cborBase64 = encodePayload({kind: 'validateStart', revision: 2n, hasTemplate: false}, WorkflowInputV1Serde); break; case 1: reply.outcome.decisionCborBase64 = encodePayload({kind: 'status', status: 'overview_running'}, WorkflowDecisionV1Serde); break; case 2: reply.outcome.decisionCborBase64 = 'invalid base64'; break; default: reply = await f.response();}
    await configure(f, reply); const diagnostic = await failure(f.service.analysisWorkflowDecision(f.key, request()));
    assert.equal(requireFixtureRecord(diagnostic).code, 'plugin_host_response_mismatch'); assert.ok(requireFixtureRecord(diagnostic).instanceId !== null); assert.ok(requireFixtureRecord(diagnostic).requestId !== null); await hostAbsent(f); await f.service.shutdown();
  }
});
test('workflow_rejects_malformed_prompt_leaf_before_reusing_the_host', async t => {
  const input = {taskTemplate: '{{ task }}\n{{ contract }}\n{{ preferences }}', readingContract: '{{ schema }}', sources: [], kind: 'structuredReading', profile: null, preferences: ''}, request_: WorkflowInputV1 = {kind: 'renderPrompt', inputCborBase64: encodePayload(input, TaskPromptInputV1Serde)}, reply = output(request_, {kind: 'prompt', resultCborBase64: 'invalid payload'}), f = await Fixture.create(t);
  await configure(f, reply); const diagnostic = await failure(f.service.renderAnalysisTaskPrompt(f.key, input)); assert.equal(requireFixtureRecord(diagnostic).code, 'plugin_host_response_mismatch'); assert.ok(requireFixtureRecord(diagnostic).instanceId !== null); assert.ok(requireFixtureRecord(diagnostic).requestId !== null); await hostAbsent(f); await f.service.shutdown();
});
test('workflow_rejects_rebound_submission_scope_before_reusing_the_host', async t => {
  for (let mode = 0; mode < 3; mode += 1) {
    const request_: WorkflowInputV1 = {kind: 'submissionScope', taskKind: 'paper_overview', paperIds: ['paper'], attachmentIds: ['selected']}, scope: MutableDto<SubmissionScopeV1> = copyDto<SubmissionScopeV1>({paperId: 'paper', kind: 'structuredReading', attachmentIds: ['selected'], systemText: 'synthetic contract'});
    switch (mode) {case 0: scope.paperId = 'different'; break; case 1: scope.attachmentIds = ['different']; break; default: scope.kind = 'arbitrary';}
    const reply = output(request_, {kind: 'submissionScope', result: {Ok: scope}}), f = await Fixture.create(t); await configure(f, reply); const diagnostic = await failure(f.service.analysisWorkflowDecision(f.key, request_));
    assert.equal(requireFixtureRecord(diagnostic).code, 'plugin_host_response_mismatch'); assert.ok(requireFixtureRecord(diagnostic).instanceId !== null); assert.ok(requireFixtureRecord(diagnostic).requestId !== null); await hostAbsent(f); await f.service.shutdown();
  }
});
test('creation_releases_the_original_transaction_and_rejects_changed_admission_facts', async t => {
  const f = await Fixture.create(t), provider = (await withDb(f.store, db => rowValues(db, SQL['analysis_workflow_waits.rs'][1]!)))[0]; assert.ok(typeof provider === 'string');
  await withDb(f.store, db => db.run(SQL['analysis_workflow_waits.rs'][2]!, ['d'.repeat(64)]));
  const draft = {paperId: 'paper', contextSnapshotId: 'admission-snapshot', providerId: provider, modelId: 'model', reasoningEffort: null, promptSetVersion: 'v3'};
  const directory = path.join(f.package_.path, 'writing/data'); await addCapability(f);
  for (const file of ['analysis-history-latest.v1.sql', 'analysis-workflow-generation-active.v1.sql', 'analysis-workflow-generation-pointer.v1.sql', 'analysis-workflow-generation-title.v1.sql', 'analysis-workflow-generation-set-pointer.v1.sql', 'analysis-workflow-supersede.v1.sql', 'analysis-workflow-create.v1.sql', 'analysis-workflow-create-turn.v1.sql']) await fs.copyFile(path.join(resourceDirectory(), file), path.join(directory, file));
  const replies = [output({kind: 'validateDraft', draft: structuredClone(draft)}, {kind: 'validated', rejection: null}), output({kind: 'validateGeneration', portraitActive: false, analysisActive: false}, {kind: 'validated', rejection: null})];
  await f.configure(replies, 1, false); const owner = f.service, store = f.store.clone(), key = f.key, call = tasks.spawn(() => owner.createAnalysisWorkflow(store, key, draft)), entered = await f.entered(1), writerStore = f.store.clone(), writer = tasks.spawnBlocking(() => withDb(writerStore, async db => {assert.equal(db.inTransaction, false); await db.run(SQL['analysis_workflow_waits.rs'][3]!, [provider]);})), available = await timedJoin(writer.promise);
  await f.release(); const diagnostic = await failure(timeout(call.promise, WAIT)); let released; if (available.kind === 'finished') released = available.result.ok; else {await writer.promise; released = false;}
  await f.service.shutdown(); assert.equal(entered, true); assert.equal(released, true, 'the original guard must be released before the Native wait'); assert.equal(requireFixtureRecord(diagnostic).code, 'plugin_host_source_changed'); assert.equal(requireFixtureRecord(requireFixtureRecord(diagnostic).nativeFailure).outcome, 'rolledBack');
  await withDb(f.store, async db => {assert.deepEqual(await rowValues(db, SQL['analysis_workflow_waits.rs'][4]!), [1n, 0n, 0n]); assert.equal(db.inTransaction, false);});
});
