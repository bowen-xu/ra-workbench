import {record as requireFixtureRecord} from "../../../serde-value.mts";
/** Complete original matrix.rs cases, original selected-scope/response branches and SQL. */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import type {AiMatrixSynthesisContextDraft} from '@research-assistant/workbench-backend-sdk/generation';
import {AiTaskSpecDraftSerde} from '@research-assistant/workbench-backend-sdk/generation';
import {scalar} from '../../../ai/repository-original/fixture.mts';
import {seededTask} from './actual-analysis-overview-fixture.mts';
import * as matrixFixture from './matrix-fixture.mts';
import * as fixtures from './workflow-wait-fixtures.mts';
import {Fixture, tasks, withDb, timeout, WAIT, output, configure, failure, timedJoin, encodePayload, type WorkflowInputV1, type WorkflowDecisionV1} from './workflow-wait-original-fixture.mts';
import {SQL} from './non-actual-workflow-history-resources.mts';
test('matrix_outcomes_reject_unselected_sources_and_wrong_decision_family', async t => {
  const draft: AiMatrixSynthesisContextDraft = {projectId: 'project', matrixId: 'matrix', matrixRevision: 1n, viewKind: 'taxonomy', title: 'Scope', scopeNote: 'Selected sources', inputs: []};
  const cases: readonly (readonly [WorkflowInputV1, WorkflowDecisionV1])[] = [
    [{kind: 'matrixContext', input: {kind: 'finish', draft: structuredClone(draft), cells: [], scope: [['anchor', 'selected']]}}, {kind: 'matrixContext', decision: {kind: 'resolved', result: {Ok: {projectId: draft.projectId, matrixId: draft.matrixId, matrixRevision: 1n, viewKind: draft.viewKind, title: draft.title, scopeNote: draft.scopeNote, inputs: [], evidenceAnchorIds: ['unselected']}}}}],
    [{kind: 'matrixEvidence', input: {kind: 'sources', sources: []}}, {kind: 'matrixEvidence', decision: {kind: 'validated', rejection: null}}],
    [{kind: 'candidateReview', input: {kind: 'derivedValidation', input: {kind: 'provenance', provenanceKind: 'ai_suggestion'}}}, {kind: 'candidateReview', decision: {kind: 'validated', rejection: null}}],
  ];
  for (const [input, decision] of cases) {const f = await Fixture.create(t); await configure(f, output(input, decision)); const diagnostic = await failure(f.service.analysisWorkflowDecision(f.key, input)); assert.equal(requireFixtureRecord(diagnostic).code, 'plugin_host_response_mismatch'); assert.ok(requireFixtureRecord(diagnostic).instanceId !== null); assert.ok(requireFixtureRecord(diagnostic).requestId !== null); assert.equal(await withDb(f.store, db => scalar(db, SQL['analysis_workflow_waits/matrix.rs'][0]!)), 0n); await f.service.shutdown();}
});
test('matrix_preview_wait_releases_guard_and_rechecks_original_matrix_revision', async t => {
  const f = await Fixture.create(t), [credentials, input] = await seededTask(f), draft = await fixtures.task(input); draft.paperTemplateRef = null; draft.overviewProfileSelectionRevision = null; await matrixFixture.seed(f); await withDb(f.store, db => db.exec(SQL['analysis_workflow_waits/matrix.rs'][1]!));
  draft.taskKind = 'matrix_synthesis'; draft.suggestionCandidateKind = null; draft.matrixSynthesisContext = {projectId: 'matrix-project', matrixId: 'waiting-matrix', matrixRevision: 1n, viewKind: 'taxonomy', title: 'Synthetic', scopeNote: 'Selected sources', inputs: []}; draft.scopeItems = ['matrix-first-anchor', 'matrix-second-anchor'].map(id => ({itemKind: 'anchor', objectId: id, parentObjectId: null, contentSha256: null, objectRevision: null}));
  const header = {kind: 'header' as const, draft: structuredClone(draft.matrixSynthesisContext)}, revision = {kind: 'revision' as const, matches: true};
  const inputs: readonly (readonly [WorkflowInputV1, WorkflowDecisionV1])[] = [[{kind: 'taskShape', draftCborBase64: encodePayload(draft, AiTaskSpecDraftSerde)}, {kind: 'validated', rejection: null}], [{kind: 'taskScope', taskKind: 'matrix_synthesis', itemKinds: ['anchor', 'anchor']}, {kind: 'validated', rejection: null}], [{kind: 'matrixContext', input: structuredClone(header)}, {kind: 'matrixContext', decision: {kind: 'validated', rejection: null}}], [{kind: 'matrixContext', input: structuredClone(revision)}, {kind: 'matrixContext', decision: {kind: 'validated', rejection: null}}]];
  const outputs = inputs.map(([input, decision]) => output(input, decision)), directory = path.join(f.package_.path, 'writing/data'), names = ['matrix-synthesis-matches.v1.sql', 'matrix-synthesis-cell.v1.sql']; for (let i = 0; i < Math.min(names.length, fixtures.MATRIX_CONTEXT_SQL.length); i += 1) await fs.writeFile(path.join(directory, names[i]!), fixtures.MATRIX_CONTEXT_SQL[i]!);
  await configure(f, structuredClone(outputs[0]!)); await f.configure(outputs, 3, false); const owner = f.service, store = f.store.clone(), key = f.key, call = tasks.spawn(() => owner.previewAnalysisOverview(store, credentials, key, draft)); assert.equal(await f.entered(3), true);
  const writerStore = f.store.clone(), writer = tasks.spawnBlocking(() => withDb(writerStore, async db => {assert.equal(db.inTransaction, false); await db.run(SQL['analysis_workflow_waits/matrix.rs'][2]!);})), available = await timedJoin(writer.promise); await f.release(); const error = await failure(timeout(call.promise, WAIT)); assert.equal(available.kind, 'finished'); assert.ok(String(error).includes('plugin_host_source_changed')); assert.equal(await withDb(f.store, db => scalar(db, SQL['analysis_workflow_waits/matrix.rs'][3]!)), 0n); await f.service.shutdown();
});
