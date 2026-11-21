import {isJsonObject} from '@research-assistant/workbench-backend-sdk/json-wire';
import {type MutableDto, copyDto} from '../../../serde-value.mts';
/** Complete original analysis_workflow_waits/fixtures.rs helpers and Deferred adapter. */
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {decodeJsonValue, encodeJsonValue, type JsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import type {Serde} from '@research-assistant/workbench-backend-sdk/serde';
import {AiTaskSpecDraftSerde, type AiTaskSpecDraft} from '@research-assistant/workbench-backend-sdk/generation';
import {AttachmentEvidenceSerde, AnchorEvidenceSerde, PreparedPageEvidenceSerde, AiEvidencePreviewSerde, type AttachmentEvidence, type AnchorEvidence} from '@research-assistant/workbench-backend-sdk/generation/evidence';
import {OverviewTaskInputV1Serde, type OverviewTaskInputV1} from '@research-assistant/workbench-backend-sdk/analysis-workflow/overview-task';
import {DoclingEvidenceRowSerde, type DoclingEvidenceRow} from '@research-assistant/workbench-backend-sdk/analysis-workflow/docling';
import {type CandidateInputV1, type CandidateDecisionV1} from '@research-assistant/workbench-backend-sdk/analysis-workflow/candidate';
import {CandidatePayloadSerde, candidatePayloadKind, AiOverviewProfileContextSerde, PaperTemplateRefSerde, paperTemplateRefId, paperTemplateRefRevision, type CandidatePayload} from '@research-assistant/workbench-backend-sdk/candidate-contracts';
import {type ReviewInputV1, type ReviewDecisionV1} from '@research-assistant/workbench-backend-sdk/candidate-review/wire';
import {PreparedPaperContextV1Serde, PaperAiReadingContextItemSerde, type PaperAiReadingContextItem} from '@research-assistant/workbench-backend-sdk/paper-context';
import {encodePayload, decodePayload} from '@research-assistant/workbench-backend-sdk/paper-context-wire';
import type {Connection} from '../../../../../src/storage/connection.mts';
import type {JsonCredentialStore} from '../../../../../src/ai/credential.mts';
import {AiError} from '../../../../../src/ai/error.mts';
import type {PreparedCandidate} from '../../../../../src/ai/generation-policy.mts';
import {resolveTaskScope, scopeHash, validateFixedTaskScope, validateTaskBeforePolicy, type AiTaskPreview} from '../../../../../src/ai/generation-support.mts';
import {TaskEvidenceFacts} from '../../../../../src/ai/task-evidence-support.mts';
import {TemplateFacts} from '../../../../../src/ai/template-facts.mts';
import {decideWith, type GenericReviewAdapter, type ReviewPlan, type ReviewPromotion, type AiCandidate, type AiReviewDecisionDraft} from '../../../../../src/ai/review-support.mts';
import {Flow} from '../../../../../src/ai/structured-resource-validation/flow.mts';
export {EVIDENCE_WRITE_SQL, EVIDENCE_READ_SQL, MATRIX_SQL, DERIVED_SQL, MATRIX_CONTEXT_SQL} from './workflow-wait-fixtures-resources.mts';
const object = (value: JsonValue | undefined): Record<string, JsonValue> => {assert.ok(isJsonObject(value)); return value;};
const array = (value: JsonValue | undefined): JsonValue[] => {assert.ok(Array.isArray(value)); return value;};
const string = (value: JsonValue | undefined): string => {assert.ok(typeof value === 'string'); return value;};
const fromValue = <T,>(serde: Serde<T>, value: JsonValue | undefined): T => {assert.ok(value !== undefined); return serde.decode(encodeJsonValue(value));};
const asValue = <T,>(serde: Serde<T>, value: T): JsonValue => decodeJsonValue(serde.encode(value));
async function responses(): Promise<Record<string, JsonValue>> {return object(decodeJsonValue(await readFile(new URL('../../../../../../../tests/fixtures/workflow-wait-responses-v1/responses.json', import.meta.url))));}
export async function task(input: OverviewTaskInputV1): Promise<MutableDto<AiTaskSpecDraft>> {const source = await responses(), observed = object(asValue(OverviewTaskInputV1Serde, input)), reference = input.template; assert.ok(reference !== null); object(observed.template).templateResourceId = '__template_id__'; assert.deepEqual(observed, source.taskInput); const draft = object(structuredClone(source.task)); draft.paperTemplateRef = asValue(PaperTemplateRefSerde, reference); return copyDto<AiTaskSpecDraft>(fromValue(AiTaskSpecDraftSerde, draft));}
export async function context() {return decodePayload(string((await responses()).contextCbor), PreparedPaperContextV1Serde);}
export async function pageRows(attachment: AttachmentEvidence, pages: readonly (readonly [bigint, string])[]) {const fixture = await responses(), input = object(fixture.pageInput); assert.deepEqual(asValue(AttachmentEvidenceSerde, attachment), input.attachment); assert.deepEqual(pages, input.pages); return array(fixture.pageRows).map(value => fromValue(PreparedPageEvidenceSerde, value));}
export async function selectionRows(source: AnchorEvidence | null) {const fixture = await responses(); assert.ok(source !== null); assert.deepEqual(asValue(AnchorEvidenceSerde, source), fixture.selectionInput); return array(fixture.selection).map(value => fromValue(AiEvidencePreviewSerde, value));}
export async function doclingRow(run: string, item: PaperAiReadingContextItem): Promise<DoclingEvidenceRow | null> {const fixtures = await responses(), fixture = array(fixtures.doclingRows).map(object).find(fixture => object(fixture.item).id === item.id); assert.ok(fixture, 'known controlled Docling item'); const expected = decodePayload(string(fixture.itemCbor), PaperAiReadingContextItemSerde); assert.deepEqual(item, expected); const row = fromValue(DoclingEvidenceRowSerde, structuredClone(fixture.row)); assert.equal(row.anchorId, `docling:__run_id__:${item.id}`); return {...row, anchorId: `docling:${run}:${item.id}`};}
export function candidate(input: CandidateInputV1): CandidateDecisionV1 {
  switch (input.kind) {
    case 'decode': {const payload = CandidatePayloadSerde.decode(Buffer.from(input.content)); assert.equal(candidatePayloadKind(payload), 'reference_record_candidate_v1'); assert.ok(input.evidenceKeys.includes('ev-quote')); return {kind: 'decoded', payloadCborBase64: encodePayload(payload, CandidatePayloadSerde)};}
    case 'revisionQuotesAndKind': assert.equal(input.candidateKind, 'reference_record_candidate_v1'); return {kind: 'validated'};
    case 'profile': assert.equal(input.profile, null); return {kind: 'validated'};
    case 'revisionMatrix': assert.equal(input.matrix, null); return {kind: 'validated'};
    case 'revisionConfirmedFields': {assert.equal(input.activeFields.length, 0); const payload = decodePayload(input.payloadCborBase64, CandidatePayloadSerde); return {kind: 'prepared', canonicalJson: Buffer.from(CandidatePayloadSerde.encode(payload)).toString()};}
    default: return assert.fail('unrecorded controlled candidate policy request');
  }
}
export function review(input: ReviewInputV1): ReviewDecisionV1 {
  switch (input.kind) {
    case 'validateDraft': case 'replay': assert.equal(input.draft.action, 'defer'); return {kind: 'validated', rejection: null};
    case 'candidate': assert.equal(input.draft.action, 'defer'); return {kind: 'candidate', result: {Ok: {reviewState: 'deferred', provenance: null, requiresInspection: false, requiresCitations: false}}};
    default: return assert.fail('unrecorded controlled review policy request');
  }
}
export function preparedReference(content: string): PreparedCandidate {const payload = CandidatePayloadSerde.decode(Buffer.from(content)); assert.equal(candidatePayloadKind(payload), 'reference_record_candidate_v1'); return {kind: candidatePayloadKind(payload), canonicalJson: Buffer.from(CandidatePayloadSerde.encode(payload)).toString()};}
export async function preview(db: Connection, credentials: JsonCredentialStore, draft: AiTaskSpecDraft): Promise<AiTaskPreview> {
  validateTaskBeforePolicy(draft); assert.ok(['paper_overview', 'paper_suggestions', 'reference_extraction'].includes(draft.taskKind)); const scope = await resolveTaskScope(db, credentials, draft);
  if (draft.taskKind === 'paper_overview') validateFixedTaskScope(draft.taskKind, scope.items); else {assert.equal(scope.items.length, 1); const [kind, id] = draft.taskKind === 'reference_extraction' ? ['anchor', 'reference-anchor'] : ['attachment', 'selected']; assert.equal(scope.items[0]!.itemKind, kind); assert.equal(scope.items[0]!.objectId, id);}
  const facts = new TaskEvidenceFacts(db); let evidence;
  if (draft.taskKind === 'reference_extraction') evidence = await selectionRows(await facts.anchor('reference-anchor'));
  else {const attachment = await facts.attachment('selected'); assert.ok(attachment); await pageRows(attachment, await facts.pageTexts('selected')); evidence = array((await responses()).pagePreview).map(value => fromValue(AiEvidencePreviewSerde, value));}
  let profile = null;
  if (draft.taskKind === 'paper_overview') {const reference = draft.paperTemplateRef; assert.ok(reference !== null); const [revision, binding] = await new TemplateFacts(db).readingTemplate('paper'); assert.deepEqual(binding, [paperTemplateRefId(reference), paperTemplateRefRevision(reference)]); const fixed = object(structuredClone((await responses()).profile)); fixed.selectionRevision = revision; object(fixed.paperTemplate).templateResourceId = paperTemplateRefId(reference); profile = fromValue(AiOverviewProfileContextSerde, fixed);}
  const hash = scopeHash(draft, scope.items, null, profile, null); return scope.intoPreview(draft, hash, profile, null, evidence);
}
class Deferred implements GenericReviewAdapter<never> {
  review(input: ReviewInputV1): ReviewDecisionV1 {return review(input);}
  decode(_candidate: AiCandidate, value: JsonValue): CandidatePayload {return fromValue(CandidatePayloadSerde, value);}
  projectContainsPaper(_db: Connection, _project: string, _paper: string): never {throw new Error('deferred fixture has no project');}
  promote(_db: Connection, _plan: ReviewPlan): ReviewPromotion<never> {throw new Error('deferred fixture has no promotion');}
}
export async function deferCandidate(db: Connection, draft: AiReviewDecisionDraft): Promise<AiCandidate> {assert.equal(draft.action, 'defer'); assert.equal(draft.projectId, null); try {return await decideWith(db, draft, true, new Deferred());} catch (cause) {if (Flow.isStatic(cause,(error):error is AiError=>error instanceof AiError)) throw cause.intoStatic(); throw cause;}}
