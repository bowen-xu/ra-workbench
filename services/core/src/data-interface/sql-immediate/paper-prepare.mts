import {rustTrim} from '../value-functions.mts';
import {createHash} from 'node:crypto';
import {decodeJsonValue, encodeCanonicalJsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import {UserInputSerde} from '@research-assistant/workbench-backend-sdk/agent-shapes';
import {SubmissionError} from '@research-assistant/agent-core/submission';
import {ownedValueEqual} from '@research-assistant/agent-core/primitives';
import {CatalogError} from '@research-assistant/agent-core/conversation';
import type {ModelIdentity} from '@research-assistant/agent-core/protocol';
import type {SubmissionRecord} from '@research-assistant/agent-core/submission';
import type {ReadFence} from '@research-assistant/data-runtime';
import type {Connection} from '../../storage/connection.mts';
import type {AppStore} from '../../storage/app-store.mts';
import * as readingSubmission from '../../agent/reading-submission.mts';
import * as submissions from '../../agent/repository/submissions.mts';
import type {PaperContextReader, ReadingNeed} from '../../agent/reading-context.mts';
import {isPaperContextError} from '../../agent/reading-context.mts';
import type {ReplayObservation} from '../../agent/reading-context.mts';
import {SqlRepositoryError} from '../../agent/repository/sql-error.mts';
import {submissionImageReferencesFromPreview} from '../../ai/paper-context/agent-preview.mts';
import type {PaperContextError} from '../../ai/paper-reading-contracts.mts';
import {Flow} from '../../ai/structured-resource-validation.mts';
import type {ReceiptIdentity, SqlImmediateReceipt, SqlImmediateDiagnostic, SqlFailureKind} from './types.mts';
import {SqlImmediateFailure, diagnostic} from './types.mts';
import * as receipts from './receipts.mts';
import type {SourcePause} from './writing-source.mts';
export const PAPER_PREPARE_FAMILY = 'agent.paper.submission.prepare';
export class PaperPrepareIntent {
  constructor(readonly request: readingSubmission.PrepareRequest, readonly expectedEpoch: string | null) {}
  operation(): string {return this.request.requestId;}
}
export interface PaperPrepareSource {readonly store: AppStore; readonly model: readonly [ModelIdentity, string | null, string | null];}
export type PaperPrepareStatus = {readonly kind: 'committed'; readonly record: SubmissionRecord; readonly receipt: SqlImmediateReceipt}
  | {readonly kind: 'unconfirmed'; readonly detail: SqlImmediateDiagnostic};
export function identity(command: PaperPrepareIntent): ReceiptIdentity {
  const request = command.request; const nil = '00000000-0000-0000-0000-000000000000';
  if (request.conversationId === nil || request.requestId === nil || Buffer.byteLength(request.text) > 1048576 || command.expectedEpoch === nil) throw new SqlImmediateFailure('Domain', new CatalogError('InvalidInput'));
  try {request.retrieval?.validate();} catch {throw new SqlImmediateFailure('Domain', new CatalogError('InvalidInput'));}
  let bytes;
  try {bytes = encodeCanonicalJsonValue({schemaVersion: 1n, request: decodeJsonValue(readingSubmission.PrepareRequestSerde.encode(request)),
    ...(command.expectedEpoch === null ? {} : {expectedEpoch: command.expectedEpoch})});}
  catch {throw new SqlImmediateFailure('Domain', new CatalogError('InvalidInput'));}
  return {operationId: command.operation(), kind: PAPER_PREPARE_FAMILY, version: 1,
    fingerprint: createHash('sha256').update('agent.paper.submission.prepare:1:').update(bytes).digest()};
}
export function checkEpoch(command: PaperPrepareIntent, fence: ReadFence): void {
  if (command.expectedEpoch !== null && command.expectedEpoch !== fence.epoch) throw new SqlImmediateFailure('Conflict', diagnostic(command.operation(), fence, 'paper-prepare-epoch', 'data_epoch_changed'));
}
export function corrupt(command: PaperPrepareIntent, fence: ReadFence, cause: string): SqlImmediateFailure {return new SqlImmediateFailure('Corrupt', diagnostic(command.operation(), fence, 'paper-prepare', cause));}
export function mapError(command: PaperPrepareIntent, fence: ReadFence, error: unknown): SqlImmediateFailure {
  if (!(error instanceof readingSubmission.Error)) throw error;
  const map: Record<readingSubmission.Error['kind'], readonly [SqlFailureKind,string]> = {InvalidInput: ['Invalid','paper_preparation_invalid_input'], Unbound: ['Invalid','paper_preparation_unbound'],
    Conflict: ['Conflict','paper_preparation_conflict'], ModelUnavailable: ['Unavailable','paper_preparation_model_unavailable'], Budget: ['Invalid','paper_preparation_budget'],
    Unavailable: ['Unavailable','paper_preparation_unavailable'], OutcomeUnknown: ['Corrupt','paper_preparation_nested_unknown'], Storage: ['Corrupt','paper_preparation_nested_storage'], Source: ['Corrupt','paper_preparation_nested_source_failure']};
  const [kind, cause] = map[error.kind]; return new SqlImmediateFailure(kind, diagnostic(command.operation(), fence, 'paper-prepare', cause));
}
export function previewFailure(command: PaperPrepareIntent, fence: ReadFence, error: unknown): SqlImmediateFailure {
  if (!isPaperContextError(error)) throw error;
  if (error === 'corrupt') return corrupt(command, fence, 'paper_prepare_snapshot_invalid');
  const kinds: Record<Exclude<PaperContextError,'corrupt'>, readingSubmission.Error['kind']> = {invalidInput:'InvalidInput',unavailable:'Unavailable',conflict:'Conflict',budget:'Budget'};
  return mapError(command, fence, new readingSubmission.Error(kinds[error]));
}
function storage(command: PaperPrepareIntent, fence: ReadFence, phase: string, cause: unknown): SqlImmediateFailure {if (!(cause instanceof Error)) throw cause; return receipts.storage(command.operation(), fence, phase, cause);}
export function staticFailure(flow: unknown): never {if (flow instanceof Flow && flow.kind === 'fail') throw flow.failure.error; throw flow;}
async function recordIn(db: Connection, command: PaperPrepareIntent, fence: ReadFence): Promise<submissions.ObservedSubmission | null> {
  try {return await submissions.readSqlObserved(db, command.request.conversationId, command.operation());}
  catch (cause) {if (!(cause instanceof SqlRepositoryError)) throw cause; if (cause.kind === 'Sql') throw storage(command, fence, 'paper-prepare-read', cause.original); if (!(cause.original instanceof SubmissionError)) throw cause.original; throw corrupt(command, fence, 'paper_prepare_record_invalid');}
}
export async function replayWithReader(reader: PaperContextReader, pause: SourcePause<ReadingNeed>, db: Connection,
  command: PaperPrepareIntent, fence: ReadFence, receipt: SqlImmediateReceipt | null): Promise<SubmissionRecord | null> {
  const request = command.request;
  try {await readingSubmission.checkBinding(db, request.conversationId, request.paperId);} catch (cause) {throw mapError(command, fence, cause);}
  const observed = await recordIn(db, command, fence);
  if (!receipt && !observed) {
    let row; try {row = await db.get('select exists(select 1 from agent_paper_submission_scopes where conversation_id=?1 and request_id=?2) or exists(select 1 from agent_submission_images where conversation_id=?1 and request_id=?2) as partial', request.conversationId, request.requestId);}
    catch (cause) {throw storage(command, fence, 'paper-prepare-read', cause);}
    if (row?.partial === 1 || row?.partial === 1n) throw corrupt(command, fence, 'paper_prepare_orphaned_data'); return null;
  }
  if (!receipt) throw new SqlImmediateFailure('Conflict', diagnostic(command.operation(), fence, 'paper-prepare', 'legacy_paper_preparation_without_receipt'));
  if (!observed) throw corrupt(command, fence, 'paper_prepare_record_missing');
  const record = observed.record; let scope: ReplayObservation['scope']; let grants;
  try {const row = await db.get('select turn_id,paper_id,paper_context_snapshot_id,context_hash from agent_paper_submission_scopes where conversation_id=?1 and request_id=?2', request.conversationId, request.requestId);
    if (row === undefined) scope = null;
    else {const {turn_id,paper_id,paper_context_snapshot_id,context_hash} = row;
      if (typeof turn_id !== 'string' || typeof paper_id !== 'string' || typeof paper_context_snapshot_id !== 'string' || typeof context_hash !== 'string') throw new TypeError('invalid paper preparation scope columns');
      scope = [turn_id,paper_id,paper_context_snapshot_id,context_hash];
    }
  } catch (cause) {throw storage(command, fence, 'paper-prepare-scope', cause);}
  try {const present = (await db.get('select exists(select 1 from agent_turn_resource_grants where turn_id=?1) as present', record.turn_id))?.present; grants = present === 1 || present === 1n;}
  catch (cause) {throw storage(command, fence, 'paper-prepare-grants', cause);}
  let manifest;
  try {manifest = await submissions.readImageManifest(db, request.conversationId, request.requestId);}
  catch (cause) {if (!(cause instanceof SubmissionError)) throw cause; if (cause.code === 'Unavailable') throw mapError(command, fence, new readingSubmission.Error('Unavailable')); throw corrupt(command, fence, 'paper_prepare_image_manifest_invalid');}
  await pause.capture(reader.observeReplay({receipt, submission: observed, scope, grants, images: manifest})
    .catch((flow:unknown) => {if (!(flow instanceof Flow)) throw flow; throw flow.mapError((error:unknown) => previewFailure(command, fence, error));}), fence);
  const preview = await pause.capture(reader.preview(db, {paperId: request.paperId, snapshotId: request.paperContextSnapshotId, expectedContextHash: request.expectedContextHash})
    .catch((flow:unknown) => {if (!(flow instanceof Flow)) throw flow; throw flow.mapError((error:unknown) => previewFailure(command, fence, error));}), fence);
  let expectedImages;
  try {expectedImages = await submissionImageReferencesFromPreview(preview, db);} catch (cause) {throw previewFailure(command, fence, cause);}
  let valid = true; try {readingSubmission.validateRecordWithImages(record, request.paperId, request.paperContextSnapshotId, manifest.length !== 0);} catch {valid = false;}
  if (!scope || scope[0] !== record.turn_id || scope[1] !== request.paperId || scope[2] !== request.paperContextSnapshotId
    || scope[3] !== request.expectedContextHash || !grants || record.input.text !== request.text
    || !Buffer.from(encodeCanonicalJsonValue(record.input.userInput.map(value=>decodeJsonValue(UserInputSerde.encode(value))))).equals(Buffer.from(encodeCanonicalJsonValue(request.userInput.map(value=>decodeJsonValue(UserInputSerde.encode(value))))))
    || !ownedValueEqual(manifest,expectedImages) || !valid) throw corrupt(command, fence, 'paper_prepare_result_invalid');
  return observed.record;
}
