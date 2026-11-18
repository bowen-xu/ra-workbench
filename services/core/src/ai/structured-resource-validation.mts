// Original core/ai/structured_resource_validation.rs, Workbench c54f796.
import type {Connection} from '../storage/connection.mts';
import type {PaperReadingSource} from './paper-reading-source.mts';
import type {GenerationPolicySource} from './generation-policy.mts';
import type {JsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import type {UnreviewedSelectionInputV1} from '@research-assistant/workbench-backend-sdk/review-selection';
import type {AiEvidenceBundle, AiEvidenceItem} from './model.mts';
import {AiError} from './error.mts';
import {text, integer, type SqlRow} from './sql-values.mts';
import {ExplicitEvidenceError, explicitEvidenceFor, type ExplicitReadingEvidence, SourceReadFailure} from './structured-resource-validation/explicit.mts';
import {Failure, Flow} from './structured-resource-validation/flow.mts';
export * from './structured-resource-validation/flow.mts';
export * from './structured-resource-validation/explicit.mts';
export interface StructuredPolicy<P = never> {
  validateEditableTemplate(value: JsonValue): JsonValue;
  validate(kind: string, value: JsonValue, evidence: AiEvidenceBundle): JsonValue;
}
export interface ReadingValidationEvidence extends ExplicitReadingEvidence {validationLatestSnapshot(db: Connection, paper: string): Promise<string | null>}
export interface ValidationSources<P = never, Policy extends StructuredPolicy<P> = StructuredPolicy<P>> {policy: Policy; reading: ReadingValidationEvidence}
export interface StaticStructuredPolicy extends StructuredPolicy<never> {selectUnreviewed(input: UnreviewedSelectionInputV1): readonly string[]}
export function policySource(policy: GenerationPolicySource): StaticStructuredPolicy {
  return {validateEditableTemplate(value) {try {return policy.editableTemplate(value);} catch (cause) {throw Flow.original(new AiError('InvalidInput', String(cause)));}}, validate(kind, value, evidence) {try {return policy.structured(kind, value, evidence);} catch (cause) {throw Flow.original(cause);}}, selectUnreviewed(input) {return policy.unreviewedFields(input.pendingFieldIds, input.protectedFieldIds, input.reviewedFieldIds);}};
}
export function readingEvidenceSource(reading: PaperReadingSource): ReadingValidationEvidence {
  return {async validationLatestSnapshot(db, paper) {try {return await reading.validationLatestSnapshot(db, paper);} catch {throw SourceReadFailure.static();}}, async snapshotHash(db, snapshot, paper) {try {return await reading.snapshotHash(db, snapshot, paper);} catch {throw SourceReadFailure.static();}}, async snapshotEvidenceRows(db, snapshot) {try {return await reading.snapshotEvidenceRows(db, snapshot);} catch {throw SourceReadFailure.static();}}};
}
export async function validateWith<P>(sources: ValidationSources<P>, db: Connection, paper: string, kind: string, value: JsonValue, source: string | null): Promise<JsonValue> {
  let bundle: AiEvidenceBundle;
  try {bundle = await evidenceWith(sources.reading, db, paper, source);} catch (cause) {throw Flow.fail((cause as Failure<string>).mapError(message => new AiError('InvalidInput', message)));}
  return sources.policy.validate(kind, value, bundle);
}
export async function validateManyWith<P>(sources: ValidationSources<P>, db: Connection, paper: string, kind: string, value: JsonValue, sourceIds: readonly string[]): Promise<JsonValue> {
  if (sourceIds.length === 0) return validateWith(sources, db, paper, kind, value, null);
  let bundle: AiEvidenceBundle;
  try {const first = await evidenceWith(sources.reading, db, paper, sourceIds[0]!); const items = [...first.items]; for (const source of sourceIds.slice(1)) items.push(...(await evidenceWith(sources.reading, db, paper, source)).items); bundle = {...first, items};} catch (cause) {throw Flow.fail((cause as Failure<string>).mapError(message => new AiError('InvalidInput', message)));}
  return sources.policy.validate(kind, value, bundle);
}
export async function evidenceWith(reading: ReadingValidationEvidence, db: Connection, paper: string, source: string | null): Promise<AiEvidenceBundle> {
  if (source !== null) {try {return await explicitEvidenceFor(reading, db, paper, source);} catch (cause) {throw (cause as ExplicitEvidenceError).intoFailure();}}
  let snapshot: string | null;
  try {snapshot = await reading.validationLatestSnapshot(db, paper);} catch (cause) {throw ExplicitEvidenceError.read('无法读取文献来源', cause as SourceReadFailure).intoFailure();}
  const items: AiEvidenceItem[] = [];
  if (snapshot !== null) {
    let rows; try {rows = await reading.snapshotEvidenceRows(db, snapshot);} catch (cause) {throw ExplicitEvidenceError.read('无法读取冻结原文', cause as SourceReadFailure).intoFailure();}
    for (const [id, attachment, sha, page, quote, currentSha] of rows) items.push({...item(paper, id, attachment, sha, page, quote), currentAnchorStatus: anchorStatus(currentSha, sha)});
  }
  try {const rows = await db.all('select citation_key,attachment_id,content_sha256,page_index,quote_exact from ai_evidence_items where paper_id=?1 order by created_at,id', [paper]) as SqlRow[]; for (const row of rows) items.push(item(paper, text(row, 'citation_key'), text(row, 'attachment_id'), text(row, 'content_sha256'), integer(row, 'page_index'), text(row, 'quote_exact')));} catch (cause) {throw Failure.sql('无法读取历史原文', 'source-read', cause);}
  return bundle(snapshot ?? '', 'structured-resource-v1', items);
}
export function anchorStatus(current: string, frozen: string): string {return current.length === 0 ? 'missing' : current !== frozen ? 'stale' : 'page_level';}
export function bundle(id: string, version: string, items: AiEvidenceItem[]): AiEvidenceBundle {return {id, runId: '', scopeHash: '', retrievalConfigVersion: version, validationStatus: 'valid', createdAt: '', items};}
export function item(paper: string, id: string, attachment: string, sha: string, page: bigint, quote: string): AiEvidenceItem {return {id, citationKey: id, ordinal: 0n, anchorId: '', paperId: paper, paperTitle: '', attachmentId: attachment, contentSha256: sha, pageIndex: page, pageLabel: null, quoteExact: quote, quotePrefix: '', quoteSuffix: '', contextText: '', relationKind: 'context', validationStatus: 'valid', currentAnchorStatus: 'page_level', createdAt: ''};}
