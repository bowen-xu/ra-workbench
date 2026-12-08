import {isJsonObject} from '@research-assistant/agent-core/primitives';
// Original resource_tools/evidence.rs: freeze only this submission's authorized attachment/page scopes.
import {decodeJsonValue, encodeCanonicalJsonValue, type JsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import {object} from '@research-assistant/agent-core/text-patch/address';
import type {ContextText, SubmissionRecord} from '@research-assistant/agent-core/submission';
import type {Connection} from '../../../storage/connection.mts';
import type {PaperReadingSource} from '../../../ai/paper-reading-source.mts';
import type {SnapshotItemGeometry} from '../../../ai/paper-reading-contracts.mts';
import {explicitEvidence, ExplicitEvidenceError, type ExplicitReadingEvidence} from '../../../ai/structured-resource-validation/explicit.mts';
import {Failure, FailureCause} from '../../../ai/structured-resource-validation/flow.mts';
import {freezeStructuredSources} from '../../../ai/index.mts';
import {SafeDatabaseError} from '../../../runtime-plugins/native/safe-database-error.mts';
import {Error} from '../error.mts';
import {resource} from '../resource-grants.mts';
import type {ResourceTools, Entry} from '../resource-tools.mts';
import type {LabelAnswers} from '../label-questions.mts';
import type {InventoryAnswers} from '../inventory-questions.mts';
import type {OwnershipAnswers} from '../ownership-questions.mts';
export interface FrozenReadingEvidence extends ExplicitReadingEvidence {frozenBelongs(db: Connection, snapshot: string, paper: string): Promise<boolean>; itemGeometry(db: Connection, snapshot: string, item: string): Promise<SnapshotItemGeometry | null>}
export class StaticFrozenReadingEvidence implements FrozenReadingEvidence {
  constructor(readonly source: PaperReadingSource) {}
  snapshotHash(...args: Parameters<PaperReadingSource['snapshotHash']>) {return this.source.snapshotHash(...args);}
  snapshotEvidenceRows(...args: Parameters<PaperReadingSource['snapshotEvidenceRows']>) {return this.source.snapshotEvidenceRows(...args);}
  async frozenBelongs(db: Connection, snapshot: string, paper: string): Promise<boolean> {try {return await this.source.frozenEvidenceBelongs(db, snapshot, paper);} catch {return false;}}
  async itemGeometry(db: Connection, snapshot: string, item: string): Promise<SnapshotItemGeometry | null> {try {return await this.source.itemGeometry(db, snapshot, item);} catch {throw Failure.original(new Error('Unavailable'));}}
}
export async function frozenSourceSnapshot(source: PaperReadingSource, db: Connection, record: SubmissionRecord, paper: string): Promise<string | null> {try {return await frozenSourceSnapshotWith(new StaticFrozenReadingEvidence(source), db, record, paper);} catch {return null;}}
export async function frozenSourceSnapshotWith(reading: FrozenReadingEvidence, db: Connection, record: SubmissionRecord, paper: string): Promise<string | null> {
  let bound: string | null = null; try {const row = await db.get('select b.id from ai_evidence_bundles b join agent_legacy_ai_run_bindings r on r.ai_run_id=b.run_id where r.conversation_id=?1 and r.request_id=?2 limit 1', [record.conversation_id, record.request_id]); if (typeof row?.id === 'string') bound = row.id;} catch {/* Original optional read ignores errors. */} if (bound !== null && await reading.frozenBelongs(db, bound, paper)) return bound;
  for (const source of record.input.context) if (resource(source) !== null && source.anchor !== null) {let id; try {const anchor = decodeJsonValue(Buffer.from(source.anchor)); id = isJsonObject(anchor) ? anchor.sourceSnapshotId : null;} catch {continue;} if (typeof id === 'string' && await reading.frozenBelongs(db, id, paper)) return id;} return null;
}
function withinScope(file: string, pages: readonly number[], scopes: readonly (readonly [string, number | null])[]): boolean {return scopes.some(([id, page]) => id === file && page === null) || pages.length !== 0 && pages.every(page => scopes.some(([id, allowed]) => id === file && allowed === page));}
export async function frozenView(source: PaperReadingSource, db: Connection, paper: string, snapshot: string, file: string, page: number | null, scopes: readonly (readonly [string, number | null])[]): Promise<JsonValue> {try {return await frozenViewWith(new StaticFrozenReadingEvidence(source), db, paper, snapshot, file, page, scopes);} catch (cause) {throw cause instanceof Failure ? cause.error : cause;}}
export async function frozenViewWith(reading: FrozenReadingEvidence, db: Connection, paper: string, snapshot: string, file: string, page: number | null, scopes: readonly (readonly [string, number | null])[]): Promise<JsonValue> {
  let evidence; try {evidence = await explicitEvidence(reading, db, paper, snapshot);} catch (cause) {if (!(cause instanceof ExplicitEvidenceError)) throw cause; throw cause.intoFailure().mapError(() => new Error('SourceUnavailable'));} const items: JsonValue[] = [];
  for (const item of evidence.items) {if (item.attachmentId !== file) continue; let metadata: SnapshotItemGeometry | null;
    try {const row = await db.get('select parse_run_id,raw_ref,item_kind,regions_json from ai_docling_evidence_context_items where evidence_item_id=?1', [item.id]); metadata = row === undefined ? null : [String(row.parse_run_id), String(row.raw_ref), String(row.item_kind), String(row.regions_json)];} catch (cause) {throw new Failure(new Error('Unavailable'), FailureCause.SourceDatabase(SafeDatabaseError.sql('source-geometry', cause)));}
    metadata ??= await reading.itemGeometry(db, snapshot, item.citationKey); let regions: JsonValue; try {regions = metadata === null ? [] : decodeJsonValue(Buffer.from(metadata[3]));} catch {throw Failure.original(new Error('Unavailable'));}
    const pages: number[] = item.pageIndex >= 0n && item.pageIndex <= 0xffff_ffffn ? [Number(item.pageIndex)] : []; if (!Array.isArray(regions)) throw Failure.original(new Error('Unavailable'));
    for (const region of regions) {const value = isJsonObject(region) ? region.pageIndex : null; if (typeof value !== 'bigint' || value < 0n || value > 0xffff_ffffn) throw Failure.original(new Error('Unavailable')); pages.push(Number(value));}
    if (!withinScope(file, pages, scopes) || page !== null && pages.some(position => position !== page)) continue;
    items.push({evidenceItemId: item.citationKey, attachmentId: item.attachmentId, attachmentSha256: item.contentSha256, parseRunId: metadata?.[0] ?? null, rawRef: metadata?.[1] ?? null, pageIndex: item.pageIndex, regions, kind: metadata?.[2] ?? 'text', quoteExact: item.quoteExact});
  } return {kind: 'frozen_structured_evidence_v1', snapshotId: snapshot, items};
}
export async function structuredPdfSource(this: ResourceTools, db: Connection, entry: Entry, inventories?: InventoryAnswers, labels?: LabelAnswers, ownership?: OwnershipAnswers): Promise<ContextText> {
  const selected = entry.resource; if (selected?.kind !== 'paper' || selected.attachmentId === null) throw new Error('InvalidInput'); const paper = selected.resourceId, file = selected.attachmentId, page = selected.pageIndex, scopes = (await this.entries(db, labels, inventories, ownership)).flatMap(entry => entry.resource?.kind === 'paper' && entry.resource.resourceId === paper && entry.resource.attachmentId !== null ? [[entry.resource.attachmentId, entry.resource.pageIndex] as [string, number | null]] : []);
  scopes.sort(([a, x], [b, y]) => Buffer.compare(Buffer.from(a), Buffer.from(b)) || (x === null ? y === null ? 0 : -1 : y === null ? 1 : x - y)); const unique = scopes.filter((scope, i) => i === 0 || scope[0] !== scopes[i - 1]![0] || scope[1] !== scopes[i - 1]![1]);
  let source; try {source = this.store.requirePaperReadingSource();} catch {throw new Error('SourceUnavailable');} let snapshot = await frozenSourceSnapshot(source, db, this.record, paper), value: JsonValue;
  if (snapshot !== null) value = await frozenView(source, db, paper, snapshot, file, page, unique);
  else {let frozen; try {frozen = await freezeStructuredSources(source, db, paper, unique);} catch {throw new Error('SourceUnavailable');} try {value = decodeJsonValue(Buffer.from(frozen.text));} catch {throw new Error('Unavailable');} if (!isJsonObject(value) || !Array.isArray(value.items)) throw new Error('Unavailable'); const items = value.items.filter((item: JsonValue) => isJsonObject(item) && item.attachmentId === file && (page === null || item.pageIndex === BigInt(page) && Array.isArray(item.regions) && item.regions.every((region: JsonValue) => isJsonObject(region) && region.pageIndex === BigInt(page)))); value = {...value, items}; snapshot = frozen.snapshotId;}
  const proof = {kind: 'structuredEvidenceRead', paperId: paper, snapshotId: snapshot, scopes: unique}, path = object('library', [paper]);
  try {await db.run('insert into agent_text_read_scopes(conversation_id,scope_request_id,path,version,snapshot_json) values(?1,?2,?3,?4,?5) on conflict(conversation_id,scope_request_id,path) do update set version=excluded.version,snapshot_json=excluded.snapshot_json', [this.record.conversation_id, this.record.request_id, path, snapshot, Buffer.from(encodeCanonicalJsonValue(proof)).toString()]);} catch {throw new Error('Unavailable');}
  return {...entry.identity, text: Buffer.from(encodeCanonicalJsonValue(value)).toString(), revision: snapshot};
}
