// Original structured_source/worker.rs. Short guard attempts; authorization and raw snapshot witnesses are re-read before publication.
import {isDeepStrictEqual} from 'node:util';
import type {ToolCall} from '@research-assistant/agent-core/model';
import type {SubmissionRecord} from '@research-assistant/agent-core/submission';
import type {PreparedPaperContextV1, SnapshotDigestInputV1, SnapshotProjectionInputV1, SnapshotProjectionV1} from '@research-assistant/workbench-backend-sdk/paper-context';
import {isJsonObject, decodeJsonValue, encodeCanonicalJsonValue, type JsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import type {AppStore} from '../../../../storage/app-store.mts';
import type {Connection} from '../../../../storage/connection.mts';
import type {OwnedWritingScope} from '../../../../agent/writing-resources.mts';
import {nativeScopeForContext} from '../../../../agent/writing-resources.mts';
import {Error as ContextError} from '../../../../agent/context-session/index.mts';
import * as structuredRuntime from '../../../../agent/context-session/resource-tools/structured-runtime.mts';
import {ResourceTools} from '../../../../agent/context-session/resource-tools.mts';
import type {InventoryAnswers} from '../../../../agent/context-session/inventory-questions.mts';
import {frozenSourceSnapshotWith, frozenViewWith, type FrozenReadingEvidence} from '../../../../agent/context-session/resource-tools/evidence.mts';
import {authorizedPages, frozenValue, restrictItems} from '../../../../ai/structured-sources.mts';
import {AiError} from '../../../../ai/error.mts';
import {Failure} from '../../../../ai/structured-resource-validation/flow.mts';
import {BoundaryFailure, type Outcome} from '../../../../hbs-storage/boundary.mts';
import {runMut} from '../../../../data-interface/guarded-transaction.mts';
import {PaperContextResources, type BuildCapture, type SnapshotCapture} from '../../../literature-context.mts';
import {OwnedTask} from '../../../native/owned-task.mts';
import {SourceReadError} from '../structured-source.mts';
export class Cache {scope: OwnedWritingScope | null = null; prepared: readonly [BuildCapture, PreparedPaperContextV1] | null = null; projected: readonly [SnapshotProjectionInputV1, SnapshotProjectionV1] | null = null; digested: readonly [SnapshotCapture, string] | null = null;}
export type Step = {kind: 'Complete'; value: JsonValue} | {kind: 'Build'; capture: BuildCapture} | {kind: 'Project'; input: SnapshotProjectionInputV1} | {kind: 'Digest'; capture: SnapshotCapture; input: SnapshotDigestInputV1};
export async function authorize(store: AppStore, record: SubmissionRecord, call: ToolCall): Promise<void> {
  const scope = await nativeScopeForContext(store, record);
  const inventories = await new ResourceTools(store, record, scope).inventoriesFor();
  let result;
  try {result = await new OwnedTask(async () => {
    let db; try {db = await store.connection();} catch {return {ok: false, error: SourceReadError.context(new ContextError('Unavailable'))} as const;}
    try {return await runMut(db, async raw => {let value: Outcome<void, SourceReadError>; try {autocommit(raw); await structuredRuntime.capture(store, record, raw, call, scope, inventories); value = {ok: true, value: undefined};} catch (cause) {value = {ok: false, error: cause instanceof SourceReadError ? cause : SourceReadError.context(cause as ContextError)};} return {value, unknown: raw.inTransaction};});} finally {await db.close();}
  }).take();} catch {throw SourceReadError.unsettled();}
  if (!result.ok) throw result.error;
}
export async function attempt(store: AppStore, record: SubmissionRecord, call: ToolCall, resources: PaperContextResources, cache: Cache): Promise<readonly [Cache, Outcome<Step, SourceReadError>]> {
  if (cache.scope === null) cache.scope = await nativeScopeForContext(store, record);
  const inventories = await new ResourceTools(store, record, cache.scope).inventoriesFor();
  let result; try {result = await new OwnedTask(async () => {
    let db; try {db = await store.connection();} catch {return {Err: SourceReadError.context(new ContextError('Unavailable'))};}
    try {return {Ok: await runMut(db, async raw => {
      let result: Outcome<Step, SourceReadError>; try {autocommit(raw); result = {ok: true, value: await attemptIn(store, record, call, resources, cache, raw, inventories)};} catch (cause) {if (!(cause instanceof SourceReadError)) throw cause; result = {ok: false, error: cause};}
      const failure = !result.ok ? result.error.value : null, unknown = raw.inTransaction || failure?.kind === 'Data' && (failure.error.outcome === 'unknown' || failure.error.rollbackError !== null) || failure?.kind === 'Published' && failure.outcome === 'unknown';
      return {value: [cache, result] as const, unknown};
    })};} finally {await db.close();}
  }).take();} catch {throw SourceReadError.unsettled();}
  if ('Err' in result) throw result.Err; return result.Ok!;
}
function autocommit(db: Connection): void {if (db.inTransaction) throw new SourceReadError({kind: 'Data', error: new BoundaryFailure(Failure.original(new AiError('TemporaryUnavailable')), 'source-owner', 'unknown')});}
async function attemptIn(store: AppStore, record: SubmissionRecord, call: ToolCall, resources: PaperContextResources, cache: Cache, db: Connection, inventories?: InventoryAnswers): Promise<Step> {
  let authorized; try {authorized = await structuredRuntime.capture(store, record, db, call, cache.scope, inventories);} catch (cause) {throw SourceReadError.context(cause as ContextError);}
  const reading = new ContextEvidence(resources); let snapshot: string | null;
  try {snapshot = await frozenSourceSnapshotWith(reading, db, record, authorized.paperId);} catch (cause) {throw new SourceReadError({kind: 'Context', failure: cause as Failure<ContextError>});}
  if (snapshot !== null) {let value; try {value = await frozenViewWith(reading, db, authorized.paperId, snapshot, authorized.attachmentId, authorized.pageIndex, authorized.scopes);} catch (cause) {throw new SourceReadError({kind: 'Context', failure: cause as Failure<ContextError>});} return publish(db, record, call, authorized, snapshot, value);}
  let pages; try {pages = authorizedPages(authorized.scopes);} catch {throw SourceReadError.context(new ContextError('SourceUnavailable'));}
  const attachments = [...pages.keys()].sort((a, b) => Buffer.compare(Buffer.from(a), Buffer.from(b))); let capture;
  try {capture = await resources.captureBuild(db, authorized.paperId, attachments);} catch (cause) {throw new SourceReadError({kind: 'Data', error: cause as BoundaryFailure<AiError>});}
  if (cache.prepared === null || !isDeepStrictEqual(cache.prepared[0], capture)) {cache.projected = null; cache.digested = null; return {kind: 'Build', capture};}
  const prepared = structuredClone(cache.prepared[1]);
  if (prepared.attachmentStatuses.some(source => source.parseStatus !== 'available')) throw SourceReadError.context(new ContextError('SourceUnavailable'));
  const contextItems = restrictItems(prepared.contextItems, pages), input: SnapshotProjectionInputV1 = {paperId: authorized.paperId, attachmentStatuses: prepared.attachmentStatuses, contextItems, imageHashes: {}};
  if (cache.projected === null || !isDeepStrictEqual(cache.projected[0], input)) {cache.digested = null; return {kind: 'Project', input};}
  const projection = cache.projected[1]; let captured;
  try {captured = await resources.captureSnapshot(db, projection);} catch (cause) {throw new SourceReadError({kind: 'Data', error: cause as BoundaryFailure<AiError>});}
  let digest: string | null = null;
  if (captured.existing !== null) {
    if (cache.digested === null || !isDeepStrictEqual(cache.digested[0], captured)) {const existing = captured.existing; return {kind: 'Digest', capture: captured, input: {contextSchemaVersion: existing.contextSchemaVersion, paperId: existing.paperId, attachments: existing.attachments, items: existing.items}};}
    digest = cache.digested[1];
  }
  // All authority/build/raw rows were re-read on this guard. No Native wait crosses the original repair transactions.
  let published; try {published = await resources.applySnapshot(db, authorized.paperId, projection, captured, digest);} catch (cause) {throw new SourceReadError({kind: 'Data', error: cause as BoundaryFailure<AiError>});}
  let value: JsonValue;
  try {value = filterReadValue(decodeJsonValue(encodeCanonicalJsonValue(frozenValue(published.id, contextItems) as JsonValue)), authorized);} catch (cause) {throw new SourceReadError({kind: 'Published', snapshotId: published.id, proofConfirmed: false, phase: 'source-result', outcome: 'committed', failure: Failure.original(cause instanceof ContextError ? cause : new ContextError('Unavailable'))});}
  return publish(db, record, call, authorized, published.id, value);
}
async function publish(db: Connection, record: SubmissionRecord, call: ToolCall, authorized: structuredRuntime.AuthorizedStructuredRead, snapshot: string, value: JsonValue): Promise<Step> {
  try {return {kind: 'Complete', value: await structuredRuntime.publish(db, record, call, authorized, snapshot, value)};} catch (cause) {const error = cause as structuredRuntime.ProofFailure; throw new SourceReadError({kind: 'Published', snapshotId: snapshot, proofConfirmed: error.confirmed, phase: error.confirmed ? 'source-result' : 'source-proof', outcome: error.confirmed ? 'committed' : 'unknown', failure: error.failure});}
}
export function filterReadValue(value: JsonValue, authorized: structuredRuntime.AuthorizedStructuredRead): JsonValue {
  if (!isJsonObject(value) || !Array.isArray(value.items)) throw new ContextError('Unavailable');
  const page = authorized.pageIndex === null ? null : BigInt(authorized.pageIndex);
  return {...value, items: value.items.filter(item => isJsonObject(item) && item.attachmentId === authorized.attachmentId && (page === null || item.pageIndex === page && Array.isArray(item.regions) && item.regions.every(region => isJsonObject(region) && region.pageIndex === page)))};
}
/** Original FrozenReadingEvidence impl only remaps the two Core source failures; no domain revalidation. */
class ContextEvidence implements FrozenReadingEvidence {
  constructor(readonly resources: PaperContextResources) {}
  snapshotHash(db: Connection, snapshot: string, paper: string) {return this.resources.snapshotHash(db, snapshot, paper);}
  snapshotEvidenceRows(db: Connection, snapshot: string) {return this.resources.snapshotEvidenceRows(db, snapshot);}
  async frozenBelongs(db: Connection, snapshot: string, paper: string): Promise<boolean> {try {return await this.resources.frozenBelongs(db, snapshot, paper);} catch (cause) {throw (cause as BoundaryFailure<AiError>).failure.mapError(() => new ContextError('SourceUnavailable'));}}
  async itemGeometry(db: Connection, snapshot: string, item: string) {try {return await this.resources.itemGeometry(db, snapshot, item);} catch (cause) {throw (cause as BoundaryFailure<AiError>).failure.mapError(() => new ContextError('Unavailable'));}}
}
