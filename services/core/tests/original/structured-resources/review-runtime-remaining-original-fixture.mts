/** Entire original review/runtime_tests/fixture.rs: policy, sources, saves, selection, SQL snapshot. */
import assert from 'node:assert/strict'; import type {TestContext} from 'node:test';
import type {UnreviewedSelectionInputV1} from '@research-assistant/workbench-backend-sdk/review-selection';
import type {AiEvidenceBundle} from '../../../src/ai/candidate-contracts.mts';
import {AiError} from '../../../src/ai/error.mts';
import {Flow, Failure, FailureCause} from '../../../src/ai/structured-resource-validation/flow.mts';
import type {StructuredPolicy, ValidationSources} from '../../../src/ai/structured-resource-validation.mts';
import type {HbsNeed, HbsSources} from '../../../src/hbs-storage/boundary.mts';
import {getDraft} from '../../../src/structured-resources/repository.mts';
import {ResourceSerde, DraftSerde} from '../../../src/structured-resources/model.mts';
import {database as originalDatabase, structured as s, hbsSources as h, sql, json, parse, reading as originalReading, count, scalar, v4, type Connection, type JsonValue} from './remaining-original-fixture.mts';
export class Policy implements StructuredPolicy<HbsNeed>, s.ReviewPolicy<HbsNeed> {
  selectionPause = false; validationPause = false; reject = false; selected: UnreviewedSelectionInputV1[] = []; validated = 0;
  async validateEditableTemplate(value: JsonValue): Promise<JsonValue> {return value;}
  async validate(kind: string, value: JsonValue, evidence: AiEvidenceBundle): Promise<JsonValue> {
    this.validated++;
    if (this.validationPause) throw Flow.need({kind: 'structured', slot: 0n, input: {target: kind === 'portrait' ? 'portrait' : 'overview', candidateJson: json(value), evidence: evidence.items.map(item => ({citationKey: item.citationKey, quoteExact: item.quoteExact}))}} satisfies HbsNeed);
    if (this.reject) throw Flow.fail(new Failure(new AiError('InvalidInput', '合成领域拒绝'), FailureCause.NativeRejection({packageKey: 'synthetic-package', instanceId: 'synthetic-instance', nativeRequestId: 'synthetic-native-request'})));
    return h.acceptedResponse(value);
  }
  async selectUnreviewed(input: UnreviewedSelectionInputV1): Promise<string[]> {this.selected.push(structuredClone(input)); if (this.selectionPause) throw {kind: 'unreviewed', slot: 0n, input} satisfies HbsNeed; return h.unreviewedSelection(input);}
}
export class Sources implements HbsSources<HbsNeed, Policy> {
  policy = new Policy(); ready = true; requires = 0; readonly reading = new h.ReadingEvidence();
  policyOnly(): Policy {return this.policy;}
  require(): ValidationSources<Policy> {this.requires++; if (!this.ready) throw Flow.need({kind: 'sources'} satisfies HbsNeed); return {policy: this.policy, reading: this.reading};}
  eagerValidationSources(): boolean {return false;} explicitSettlement(): boolean {return true;}
}
export async function database(t: TestContext): Promise<Connection> {const db = await originalDatabase(t); await db.run(sql('review-fixture', 0), []); return db;}
export function body(text: string): JsonValue {return parse(originalReading(text));}
export function save(db: Connection, resource: s.Resource, content: string, editor: string, request: string): Promise<s.WriteResult> {return h.write(db, {resourceId: resource.id, expectedRevision: resource.revision, content, requestId: request, conversationId: null, expectedDraftRevision: null, sourceSnapshotId: null, submissionId: null, editorKind: editor});}
export function decision(db: Connection, resource: s.Resource, action: string, ids: string[] | null): Promise<s.Resource> {return h.review(db, {...request(resource, v4()), action, fieldIds: ids, scope: null});}
export function request(resource: s.Resource, id: string): s.ReviewDraft {return {resourceId: resource.id, expectedRevision: resource.revision, requestId: id, action: 'keep', fieldIds: null, scope: 'unreviewed'};}
export function reading(db: Connection): Promise<s.Resource> {return s.findByPaper(db, 'review-paper', 'structuredReading');}
export async function snapshot(db: Connection, id: string): Promise<JsonValue> {const resource = await s.get(db, id), repairDraft = await getDraft(db, id, null), protectedFields = await scalar(db, sql('review-fixture', 1), [id]); assert.equal(typeof protectedFields, 'string'); return {resource: parse(Buffer.from(ResourceSerde.encode(resource)).toString()), repairDraft: repairDraft === null ? null : parse(Buffer.from(DraftSerde.encode(repairDraft)).toString()), protected: String(protectedFields), revisions: await count(db, sql('review-fixture', 2), [id]), receipts: await count(db, sql('review-fixture', 3), [id]), sources: await count(db, sql('review-fixture', 4), [id])};}
export async function totalChanges(db: Connection): Promise<bigint> {return count(db, 'select total_changes()');}
