import assert from 'node:assert/strict';
import {test} from 'node:test';
import sqlite3 from '@appthreat/sqlite3';
import type {GenericReviewAdapter, ReviewPlan} from '../../src/ai/generic-review.mts';
import type {ItemReviewAdapter} from '../../src/ai/item-review.mts';
import type {PaperReviewAdapter} from '../../src/ai/paper-item-review.mts';
import {ReviewFacts} from '../../src/ai/review-support.mts';
import {Flow} from '../../src/ai/structured-resource-validation/flow.mts';
import {ReviewPolicy, type Need} from '../../src/runtime-plugins/literature-trace/service/analysis-workflow/review/acceptance.mts';
import {PromotionError, type KnowledgePolicy} from '../../src/runtime-plugins/literature-knowledge-promotion/index.mts';
import {DerivedPromotionInputV1Serde} from '@research-assistant/workbench-backend-sdk/candidate-review/derived';
import type {KnowledgePromotionV1, KnowledgeValidationInputV1} from '@research-assistant/workbench-backend-sdk/knowledge-promotion';
import type {CandidateValidationError} from '@research-assistant/workbench-backend-sdk/candidate-contracts';

const origin = {packageKey: 'synthetic-package', instanceId: 'instance', nativeRequestId: 'request'};
const paper: KnowledgePromotionV1 = {kind: 'paperConcept', paperId: 'paper', sourceCandidateId: 'candidate', sourceCandidateRevision: 1n,
  sourceLocalConceptId: 'local', preferredTerm: 'Synthetic', preferredLanguage: null, surfaceForms: [], paperFunction: 'other',
  noveltyStatus: 'unknown', explanationStatus: 'explicit', explanation: '', disambiguation: '', roleRationale: '', noveltyRationale: '',
  definitionClaims: [], anchorIds: [], resolution: 'createNew'};

test('one review owner implements generic, item, paper and knowledge contracts with exact pause kinds', async t => {
  const policy = new ReviewPolicy();
  const adapters: readonly [GenericReviewAdapter<Need>, ItemReviewAdapter<Need>, PaperReviewAdapter<Need>, KnowledgePolicy<Need>] = [policy, policy, policy, policy];
  assert.ok(adapters.every(adapter => adapter === policy));
  const db = await sqlite3.open(':memory:'); t.after(() => db.close());
  await assert.rejects(policy.promote(db, paper, 'ai_suggestion'), cause => {
    assert.ok(cause instanceof Flow); assert.deepEqual(cause.need, {kind: 'PaperKnowledge'}); return true;
  });
  await assert.rejects(policy.promote(db, {kind: 'definition', conceptId: 'concept', statement: 'statement', scopeNote: null, anchorIds: []}, 'ai_suggestion'), cause => {
    assert.ok(cause instanceof Flow); assert.deepEqual(cause.need, {kind: 'Knowledge'}); return true;
  });
  assert.equal(db.inTransaction, false);
});

test('knowledge observation preserves large ordinals, original rejection details and native identities', () => {
  const policy = new ReviewPolicy(), ordinal = 9007199254740993n;
  const input: KnowledgeValidationInputV1 = {kind: 'foundationScope', invalidId: false, uniquePapers: 1n};
  assert.throws(() => policy.decide(ordinal, input), cause => {
    assert.ok(cause instanceof PromotionError); assert.deepEqual(cause.need, {kind: 'Decision', input: {kind: 'suggestionReview', input: {kind: 'knowledge', ordinal, input}}}); return true;
  });
  policy.observations.push({input: {kind: 'suggestionReview', input: {kind: 'knowledge', ordinal, input}}, decision: {kind: 'suggestionReview', decision: {kind: 'knowledge', decision: {kind: 'checked', rejection: 'synthetic refusal'}}}, origin});
  assert.throws(() => policy.decide(ordinal, input), cause => {
    assert.ok(cause instanceof PromotionError); const native = cause.error.nativeWorkflowFailure();
    assert.equal(native.code, 'invalid_input'); assert.match(native.message, /synthetic refusal/u);
    assert.deepEqual([native.packageKey, native.instanceId, native.requestId], [origin.packageKey, origin.instanceId, origin.nativeRequestId]); return true;
  });
  assert.throws(() => policy.decide(ordinal, {...input, uniquePapers: 2n}), cause => {
    assert.ok(cause instanceof PromotionError); assert.equal(cause.error.nativeWorkflowFailure().code, 'plugin_host_source_changed'); return true;
  });
  const foreign = Symbol('foreign'); policy.observed = () => {throw foreign;};
  assert.throws(() => policy.decide(ordinal, input), cause => cause === foreign);
});

test('candidate, suggestion and paper rejection variants pass through the canonical validation conversion', () => {
  for (const rejection of [{kind: 'invalidInput', detail: 'synthetic refusal'}, {kind: 'validation', detail: {path: 'synthetic.path', message: 'synthetic mismatch'}}] satisfies CandidateValidationError[]) {
    for (const route of ['candidate', 'suggestion', 'paper'] as const) {
      const policy = new ReviewPolicy();
      if (route === 'candidate') policy.observations.push({input: {kind: 'candidateReview', input: {kind: 'inspection', inspected: false}}, decision: {kind: 'candidateReview', decision: {kind: 'validated', rejection}}, origin});
      else if (route === 'suggestion') policy.observations.push({input: {kind: 'suggestionReview', input: {kind: 'inspection', inspected: false}}, decision: {kind: 'suggestionReview', decision: {kind: 'checked', rejection}}, origin});
      else policy.observations.push({input: {kind: 'paperConceptReview', input: {kind: 'inspection', inspected: false}}, decision: {kind: 'paperConceptReview', decision: {kind: 'checked', rejection}}, origin});
      assert.throws(() => route === 'candidate' ? policy.review({kind: 'inspection', inspected: false}) : route === 'suggestion' ? policy.item({kind: 'inspection', inspected: false}) : policy.paper({kind: 'inspection', inspected: false}), cause => {
        assert.ok(cause instanceof Flow); const native = cause.failure.error.nativeWorkflowFailure();
        assert.equal(native.code, 'invalid_input'); assert.match(native.message, /synthetic/u); assert.equal(native.requestId, 'request'); return true;
      });
    }
  }
});

test('derived review reads the original matrix context and exports canonical anchor pairs before pausing', async t => {
  const db = await sqlite3.open(':memory:'); t.after(() => db.close()); db.configure('integerMode', 'bigint');
  await db.exec(`create table ai_matrix_synthesis_run_contexts(run_id text, project_id text, matrix_id text, matrix_revision integer, view_kind text, title text, scope_note text, created_at text);
    create table ai_matrix_synthesis_input_cells(run_id text, ordinal integer, cell_id text, cell_revision integer, selection_reason text, created_at text);
    create table ai_scope_items(run_id text, item_kind text, object_id text, ordinal integer);`);
  const facts = new ReviewFacts(db); assert.equal(await facts.matrixContext('absent'), null);
  const repository = await import('../../src/ai/matrix-synthesis-context-repository.mts');
  const context = {projectId: 'project', matrixId: 'matrix', matrixRevision: 9007199254740993n, viewKind: 'synthesis', title: 'Synthetic', scopeNote: '', inputs: [{objectKind: 'matrix_cell', objectId: 'cell', objectRevision: 9007199254740995n, selectionReason: 'Synthetic'}], evidenceAnchorIds: []};
  await repository.insertMatrixSynthesisContext(db, 'run', context);
  assert.deepEqual(await facts.matrixContext('run'), context);
  const policy = new ReviewPolicy(), view = {kind: 'derived_research_view', schemaVersion: 1n, viewKind: 'synthesis', title: 'Synthetic', scopeNote: '', items: []};
  const item = {id: 'evidence', citationKey: 'duplicate', ordinal: 0n, anchorId: 'first', paperId: 'paper', paperTitle: 'Synthetic', attachmentId: 'attachment', contentSha256: 'a'.repeat(64), pageIndex: 0n, pageLabel: null, quoteExact: '', quotePrefix: '', quoteSuffix: '', contextText: '', relationKind: 'supports', validationStatus: 'valid', currentAnchorStatus: 'active', createdAt: 'synthetic'};
  const plan: ReviewPlan = {draft: {candidateId: 'candidate', candidateRevision: 1n, action: 'accept_unchanged', rationale: '', idempotencyKey: 'key', projectId: 'project', readingUnitTitle: null},
    candidate: {id: 'candidate', runId: 'run', providerId: 'synthetic', modelId: 'model', createdAt: 'synthetic', candidateKind: 'derived_research_view', schemaVersion: 1n, currentRevision: 1n, reviewState: 'pending', validationStatus: 'valid', originalPayloadHash: 'synthetic', updatedAt: 'synthetic', evidenceBundle: {id: 'bundle', runId: 'run', scopeHash: 'synthetic', retrievalConfigVersion: 'synthetic', validationStatus: 'valid', createdAt: 'synthetic', items: [item, {...item, id: 'second', ordinal: 1n, anchorId: 'second'}]}, revisions: [], decisions: [], attentionFeedback: [], suggestionItemDecisions: [], citationAssessments: [], inspectedEvidenceItemIds: [], overviewFieldConfirmations: [], summaryVersions: []},
    payload: {DerivedResearchView: view}, provenance: 'ai_suggestion', paperId: 'paper', anchorIds: []};
  policy.observations.push({input: {kind: 'candidate', input: {kind: 'decode', content: '{}', evidenceKeys: ['duplicate', 'duplicate']}}, decision: {kind: 'candidate', decision: {kind: 'rejected', error: {kind: 'invalidInput', detail: 'synthetic decode refusal'}}}, origin});
  assert.throws(() => policy.decode(plan.candidate, {}), cause => {assert.ok(cause instanceof Flow); const native = cause.failure.error.nativeWorkflowFailure(); assert.equal(native.code, 'invalid_input'); assert.match(native.message, /synthetic decode refusal/u); return true;});
  await assert.rejects(policy.promote(db, plan), cause => {
    assert.ok(cause instanceof Flow); assert.equal(cause.need.kind, 'Decision'); const request = cause.need.input;
    assert.equal(request.kind, 'candidateReview'); assert.equal(request.input.kind, 'derivedPromotion');
    const input = request.input.input; assert.deepEqual(input.context, context);
    assert.deepEqual(input.anchorsByKey, [['duplicate', 'first'], ['duplicate', 'second']]); assert.deepEqual(DerivedPromotionInputV1Serde.decode(DerivedPromotionInputV1Serde.encode(input)), input); return true;
  });
});
