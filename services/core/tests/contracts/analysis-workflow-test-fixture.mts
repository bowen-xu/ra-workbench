import assert from 'node:assert/strict';
import type {TestContext} from 'node:test';
import {CAPABILITY_ID, WorkflowDecisionV1Serde, WorkflowInputV1Serde, type WorkflowDecisionV1} from '@research-assistant/workbench-backend-sdk/analysis-workflow/wire';
import type {CatalogInput, CatalogOutput} from '@research-assistant/workbench-backend-sdk/catalog';
import type {AiCandidate} from '@research-assistant/workbench-backend-sdk/candidate-review/contracts';
import type {AiOverviewProfileContext, PaperTemplateRef} from '@research-assistant/workbench-backend-sdk/candidate-contracts';
import {encodePayload, decodePayload} from '@research-assistant/workbench-backend-sdk/paper-context-wire';
import {TemplateFacts} from '../../src/ai/template-facts.mts';
import {fixture} from './import-service-execution-fixture.mts';
export {rejected} from './import-service-execution-fixture.mts';
export const workflowFixture = (t: TestContext) => fixture(t, [CAPABILITY_ID]);
export function workflowRequest(input: CatalogInput) {assert.equal(input.kind, 'decideAnalysisWorkflow'); if (input.kind !== 'decideAnalysisWorkflow') return assert.fail(); return decodePayload(input.input.cborBase64, WorkflowInputV1Serde);}
export function workflowReply(input: CatalogInput, decision: WorkflowDecisionV1): CatalogOutput {assert.equal(input.kind, 'decideAnalysisWorkflow'); if (input.kind !== 'decideAnalysisWorkflow') return assert.fail(); return {kind: 'analysisWorkflow', outcome: {input: input.input, decisionCborBase64: encodePayload(decision, WorkflowDecisionV1Serde)}};}
export function profile(reference: PaperTemplateRef): AiOverviewProfileContext {return {paperId: 'paper', selectionRevision: 9007199254740993n, paperTemplate: {reference, fields: []}, profileRefs: [], fieldKinds: []};}

/** Resource facts are an injected source port over one synthetic SQLite row. */
export async function resourceFixture(t: TestContext) {
  const f = await workflowFixture(t), reference = {templateResourceId: 'template', templateResourceRevision: 9007199254740995n};
  await f.db.exec('CREATE TABLE template_capture(revision INTEGER,resource_id TEXT,resource_revision INTEGER,raw TEXT)');
  await f.db.run('INSERT INTO template_capture VALUES(?,?,?,?)', [9007199254740993n, reference.templateResourceId, reference.templateResourceRevision, '{"kind":"synthetic template"}']);
  t.mock.method(TemplateFacts.prototype, 'readingTemplate', async () => {
    assert.equal(f.held(), 1); const row = await f.db.get('SELECT revision,resource_id,resource_revision FROM template_capture');
    assert.ok(row && typeof row.revision === 'bigint' && typeof row.resource_id === 'string' && typeof row.resource_revision === 'bigint');
    return [row.revision, [row.resource_id, row.resource_revision]] as const;
  });
  t.mock.method(TemplateFacts.prototype, 'resourceRevision', async () => {assert.equal(f.held(), 1); const row = await f.db.get('SELECT raw FROM template_capture'); assert.equal(typeof row?.raw, 'string'); if (typeof row?.raw !== 'string') return assert.fail(); return row.raw;});
  return {...f, reference};
}

/** Real availability/portrait-selection SQL; candidate loading is an explicit, complete DTO port. */
export async function legacyFixture(t: TestContext) {
  const f = await workflowFixture(t), reference = {portraitCandidateId: 'portrait', portraitRevision: 9007199254740993n};
  await f.db.exec(`CREATE TABLE ai_candidates(id TEXT, current_revision INTEGER,candidate_kind TEXT,validation_status TEXT,review_state TEXT,created_at TEXT,evidence_bundle_id TEXT);
CREATE TABLE ai_evidence_bundles(id TEXT); CREATE TABLE ai_evidence_items(bundle_id TEXT,paper_id TEXT);
CREATE TABLE ai_review_decisions(id TEXT,candidate_id TEXT,candidate_revision INTEGER,action TEXT,created_at TEXT);`);
  await f.db.run('INSERT INTO ai_candidates VALUES(?,?,?,?,?,?,?)', ['portrait', reference.portraitRevision, 'paper_portrait_v1', 'valid', 'unreviewed', 'created', 'bundle']);
  await f.db.run('INSERT INTO ai_evidence_bundles VALUES(?)', ['bundle']); await f.db.run('INSERT INTO ai_evidence_items VALUES(?,?)', ['bundle', 'paper']);
  const candidate: AiCandidate = {id: 'portrait', runId: 'run', providerId: 'fixture', modelId: 'fixture', candidateKind: 'paper_portrait_v1', schemaVersion: 1n, currentRevision: reference.portraitRevision, reviewState: 'unreviewed', validationStatus: 'valid', originalPayloadHash: '', createdAt: '', updatedAt: '', evidenceBundle: {id: 'bundle', runId: 'run', scopeHash: '', retrievalConfigVersion: '', validationStatus: 'valid', createdAt: '', items: []}, revisions: [], decisions: [], attentionFeedback: [], suggestionItemDecisions: [], citationAssessments: [], inspectedEvidenceItemIds: [], overviewFieldConfirmations: [], summaryVersions: []};
  t.mock.method(TemplateFacts.prototype, 'candidate', async (id: string) => {assert.equal(id, 'portrait'); assert.equal(f.held(), 1); return candidate;});
  return {...f, reference, candidate};
}
