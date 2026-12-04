import {isJsonObject} from '@research-assistant/agent-core/primitives';
// Original core/agent/reading_submission.rs, c54f796: immutable-paper admission, without starting inference.
import {defineSerde} from '@research-assistant/workbench-backend-sdk/serde';
import {decodeJsonValue, type JsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import {CatalogError} from '@research-assistant/agent-core/conversation';
import type {ModelIdentity} from '@research-assistant/agent-core/protocol';
import type {UserInput} from '@research-assistant/agent-api';
import {UserInputSerde} from '@research-assistant/workbench-backend-sdk/agent-shapes';
import {SubmissionInputSerde, type SubmissionRecord, type SubmissionInput} from '@research-assistant/agent-core/submission';
import {isNilUuid, rustTrim} from '@research-assistant/agent-core/primitives';
import type {AppStore} from '../storage/index.mts';
import type {Connection} from '../storage/connection.mts';
import {SqlImmediateFailure, type SqlImmediateReceipt} from '../data-interface/sql-immediate/types.mts';
import {PaperPrepareIntent} from '../data-interface/sql-immediate/paper-prepare.mts';
import {AgentHost, type AgentModelResolver, ModelSelectionSerde, toAgentModelSelection, type ModelSelection} from './model.mts';
import {ConfigOverrideSerde, type ConfigOverride} from './config.mts';
import {RetrievalSelectionSerde, type RetrievalSelection} from './retrieval-context.mts';
import {read} from './repository/submissions.mts';
import {WorkerRetention} from './repository/catalog/worker-retention.mts';
import * as skillApplication from './skills/application.mts';
import * as profileSnapshot from './config/profile-snapshot.mts';
import {ProfileKind} from './config/profiles.mts';
import {bindingKinds, SessionKindFailure} from './session-kinds.mts';
import {SourceFailure} from './reading-submission/source-failure.mts';
import {UnknownSerde, type Unknown} from './reading-submission/transaction.mts';
import * as prepareStatus from './reading-submission/prepare-status.mts';
export {SourceFailure};
export {materializeWithReader} from './reading-submission/materialize.mts';
export * as transaction from './reading-submission/transaction.mts';
export * as prepareStatus from './reading-submission/prepare-status.mts';
export interface PrepareRequest {conversationId: string; requestId: string; paperId: string; paperContextSnapshotId: string; expectedContextHash: string; retrieval: RetrievalSelection | null; text: string; userInput: readonly UserInput[]; model: ModelSelection | null; sessionConfig: ConfigOverride | null; turnConfig: ConfigOverride | null}
export const PrepareRequestSerde = defineSerde<PrepareRequest>({kind: 'struct', denyUnknown: true, fields: {conversationId: {shape: {kind: 'uuid'}}, requestId: {shape: {kind: 'uuid'}}, paperId: {shape: {kind: 'string'}}, paperContextSnapshotId: {shape: {kind: 'string'}}, expectedContextHash: {shape: {kind: 'string'}}, retrieval: {shape: {kind: 'option', item: {kind: 'ref', resolve: () => RetrievalSelectionSerde.shape}}, default: null}, text: {shape: {kind: 'string'}}, userInput: {shape: {kind: 'array', item: UserInputSerde.shape}, default: []}, model: {shape: {kind: 'option', item: ModelSelectionSerde.shape}}, sessionConfig: {shape: {kind: 'option', item: ConfigOverrideSerde.shape}, default: null}, turnConfig: {shape: {kind: 'option', item: ConfigOverrideSerde.shape}, default: null}}});
export interface Receipt {conversationId: string; requestId: string; paperId: string; paperContextSnapshotId: string}
export const ReceiptSerde = defineSerde<Receipt>({kind: 'struct', denyUnknown: true, fields: {conversationId: {shape: {kind: 'uuid'}}, requestId: {shape: {kind: 'uuid'}}, paperId: {shape: {kind: 'string'}}, paperContextSnapshotId: {shape: {kind: 'string'}}}});
const MESSAGES = {InvalidInput: 'invalid paper submission', Unbound: 'paper conversation binding unavailable', Conflict: 'paper snapshot changed; review the selected sources again', ModelUnavailable: 'paper model configuration unavailable', Budget: 'paper submission source exceeds its budget', Unavailable: 'paper submission unavailable', OutcomeUnknown: 'paper submission outcome unknown', Source: '', Storage: 'paper submission storage failure'} as const;
export class StorageFailure {
  constructor(readonly code: string, readonly operationId: string, readonly epoch: string | null, readonly sqlFence: string | null, readonly phase: string, readonly safeCause: string, readonly sqliteCode: string | null, readonly sqliteExtendedCode: number | null) {}
  toJSON(): JsonValue {return {code: this.code, reason: {operationId: this.operationId, epoch: this.epoch, sqlFence: this.sqlFence, phase: this.phase, safeCause: this.safeCause, sqliteCode: this.sqliteCode, sqliteExtendedCode: this.sqliteExtendedCode === null ? null : BigInt(this.sqliteExtendedCode)}};}
}
export class Error extends globalThis.Error {
  constructor(readonly kind: keyof typeof MESSAGES, readonly detail: Unknown | SourceFailure | StorageFailure | null = null) {super(kind === 'Source' && detail instanceof SourceFailure ? detail.message : MESSAGES[kind]); this.name = 'PaperSubmissionError';}
  static workerUnsettled(request: PrepareRequest): Error {return new Error('OutcomeUnknown', {conversationId: request.conversationId, requestId: request.requestId, phase: 'paper-prepare-worker', safeCause: 'paper_submission_worker_unsettled', sqliteCode: null, sqliteExtendedCode: null});}
  code(): string {return this.kind === 'Source' ? (this.detail as SourceFailure).code() : this.kind.slice(0, 1).toLowerCase() + this.kind.slice(1);}
  toJSON(): JsonValue {
    if (this.kind === 'Source') return (this.detail as SourceFailure).toJSON();
    if (this.kind === 'Storage') return {code: 'storage', reason: (this.detail as StorageFailure).toJSON()};
    if (this.kind === 'OutcomeUnknown') return {outcomeUnknown: decodeJsonValue(UnknownSerde.encode(this.detail as Unknown))};
    return this.code();
  }
}
// Original boundary only implements Serialize, never Deserialize.
export const ErrorSerde = defineSerde<Error>({kind: 'custom', read() {throw new globalThis.Error('paper error is serialize-only');}, write(value) {return (value as Error).toJSON();}});
export function storageError(error: unknown): Error {
  if (!(error instanceof SqlImmediateFailure)) throw error;
  if (error.kind === 'Domain') {if (!(error.reason instanceof CatalogError)) throw error; const kind = error.reason.code; return new Error(kind === 'InvalidInput' ? 'InvalidInput' : kind === 'NotFound' ? 'Unbound' : kind === 'Conflict' ? 'Conflict' : 'Unavailable');}
  const detail = error.diagnostic()!;
  return new Error('Storage', new StorageFailure(error.code, detail.operationId, detail.epoch, detail.sqlFence, detail.phase, detail.safeCause, detail.sqliteCode, detail.sqliteExtendedCode));
}
export class Preview {
  readonly schemaVersion = 1;
  constructor(readonly conversationId: string, readonly requestId: string, readonly paperId: string, readonly paperContextSnapshotId: string, readonly turnId: string, readonly contextSnapshotId: string, readonly input: SubmissionInput) {}
  static fromRecord(record: SubmissionRecord, receipt: Receipt): Preview {return new Preview(record.conversation_id, record.request_id, receipt.paperId, receipt.paperContextSnapshotId, record.turn_id, record.context_snapshot_id, record.input);}
}
export const PreviewSerde = defineSerde<Preview>({kind: 'struct', denyUnknown: false, fields: {schemaVersion: {shape: {kind: 'u8'}}, conversationId: {shape: {kind: 'uuid'}}, requestId: {shape: {kind: 'uuid'}}, paperId: {shape: {kind: 'string'}}, paperContextSnapshotId: {shape: {kind: 'string'}}, turnId: {shape: {kind: 'uuid'}}, contextSnapshotId: {shape: {kind: 'uuid'}}, input: {shape: SubmissionInputSerde.shape}}});
export async function agentPreparePaperSubmission(store: AppStore, models: AgentModelResolver, request: PrepareRequest): Promise<Preview> {const receipt = requestReceipt(request); return Preview.fromRecord(await prepare(store, models, request), receipt);}
export const agentPreparePaperSubmissionProven = (store: AppStore, models: AgentModelResolver, request: PrepareRequest, expectedEpoch: string | null): Promise<prepareStatus.Response> => prepareProven(store, models, request, expectedEpoch);
export async function prepareProven(store: AppStore, models: AgentModelResolver, request: PrepareRequest, expectedEpoch: string | null): Promise<prepareStatus.Response> {const [record, receipt] = await prepareWithEpoch(store, models, request, expectedEpoch); if (receipt === null) throw new Error('Unavailable'); return prepareStatus.committed(request, record, receipt);}
export async function agentRestorePaperSubmission(store: AppStore, request: Receipt): Promise<Preview> {return Preview.fromRecord(await restore(store, request), request);}
export async function prepare(store: AppStore, models: AgentModelResolver, request: PrepareRequest): Promise<SubmissionRecord> {return (await prepareWithReceipt(store, models, request))[0];}
export const prepareWithReceipt = (store: AppStore, models: AgentModelResolver, request: PrepareRequest): Promise<readonly [SubmissionRecord, SqlImmediateReceipt | null]> => prepareWithEpoch(store, models, request, null);
function requestReceipt(request: PrepareRequest): Receipt {return {conversationId: request.conversationId, requestId: request.requestId, paperId: request.paperId, paperContextSnapshotId: request.paperContextSnapshotId};}
async function owned<T>(operation: () => Promise<T>, failed: () => Error): Promise<T> {
  // Reuse the existing Core retained operation owner. Preserve the Rust join/domain error layers.
  const owner = new WorkerRetention();
  let outcome: {ok: true; value: T} | {ok: false; error: unknown};
  try {outcome = await owner.spawn(async () => {try {return {ok: true as const, value: await operation()};} catch (error) {return {ok: false as const, error};}});} catch {throw failed();} finally {await owner[Symbol.asyncDispose]();}
  if (!outcome.ok) throw outcome.error;
  return outcome.value;
}
async function prepareWithEpoch(store: AppStore, models: AgentModelResolver, request: PrepareRequest, expectedEpoch: string | null): Promise<readonly [SubmissionRecord, SqlImmediateReceipt | null]> {
  if (isNilUuid(request.conversationId) || isNilUuid(request.requestId) || Buffer.byteLength(request.text) > 1_048_576) throw new Error('InvalidInput');
  try {request.retrieval?.validate();} catch {throw new Error('InvalidInput');}
  await owned(async () => {let guard; try {guard = await store.connection();} catch {throw new Error('Unavailable');} try {await checkBinding(guard.raw, request.conversationId, request.paperId);} finally {await guard.close();}}, () => new Error('Unavailable'));
  const intent = new PaperPrepareIntent(request, expectedEpoch), database = store.sharedAgentConnection();
  // The Rust implementation skips the managed replay/source owner in cfg(test)
  // fixtures. Worker-backed Core tests use the same explicit unmanaged branch;
  // production databases are always logged and retain the replay path.
  const managed = database.logged();
  if (expectedEpoch !== null && !managed) throw new Error('Unavailable');
  const binding = store.nativeNoteTrace();
  if (managed) {
    let replayed: readonly [SubmissionRecord, SqlImmediateReceipt] | null;
    if (binding !== null) replayed = await binding.service.replayPaperSubmission(store, binding.packageKey, intent);
    else {
      let source; try {source = store.requirePaperReadingSource();} catch {throw new Error('Unavailable');}
      replayed = await owned(async () => {try {return await database.replayPaperPrepareWithReceipt(intent, source);} catch (cause) {throw storageError(cause);}}, () => new Error('Unavailable'));
    }
    if (replayed !== null) return replayed;
  }
  let identity: ModelIdentity, reasoningEffort: string | null, serviceTier: string | null;
  {
    // Original drop(model): only immutable preparation facts leave this scope. No transport is started here.
    let model; try {model = await models.prepare(AgentHost.Reading, request.model === null ? null : toAgentModelSelection(request.model));} catch {throw new Error('ModelUnavailable');}
    identity = model.identity(); reasoningEffort = model.reasoningEffort(); serviceTier = model.serviceTier();
  }
  const selected = store.nativeNoteTrace();
  if (selected !== null) return selected.service.preparePaperSubmission(store, selected.packageKey, intent, [identity, reasoningEffort, serviceTier]);
  return owned(async () => {try {return await database.preparePaperWithReceipt(intent, {store, model: [identity, reasoningEffort, serviceTier]});} catch (cause) {throw storageError(cause);}}, () => new Error('Storage', new StorageFailure('DATA_SQL_COMMIT_UNKNOWN', request.requestId, null, null, 'paper-prepare-worker', 'worker_join_failed', null, null)));
}
/** Asks the package that provides the conversation's kind to confirm a scope: the
 * conversation's binding and the resource, and with a submission its saved scope and
 * sources. Core asks before it takes its own connection, because the operation takes
 * the connection for its own transaction. */
export async function confirmScope(store: AppStore, conversation: string, resource: string, submission: {requestId: string; snapshotId: string} | null): Promise<void> {
  let kinds: readonly string[];
  try {kinds = await bindingKinds(store, conversation, resource);} catch {throw new Error('Unavailable');}
  // A conversation not bound to the resource is not in its scope.
  if (kinds.length === 0) throw new Error('Unbound');
  const providers = store.sessionKinds(), kind = kinds[0]!;
  if (kinds.length !== 1 || providers === null || providers.provider(kind) === null) throw new Error('Unavailable');
  try {await providers.check(kind, {conversationId: conversation, resourceId: resource, submission});}
  catch (cause) {throw new Error(cause instanceof SessionKindFailure && cause.kind === 'unbound' ? 'Unbound' : 'Unavailable');}
}
/** What Core itself requires of a scope, in the caller's transaction: the conversation
 * is active and bound to the resource. What the resource is, and whether it is still
 * usable, is the providing package's decision (`confirmScope`). */
export async function checkBound(db: Connection, conversation: string, resource: string): Promise<void> {
  let allowed; try {allowed = (await db.get("select exists(select 1 from agent_conversation_bindings b\
             join agent_conversations c on c.id=b.conversation_id\
             where b.conversation_id=?1 and b.resource_id=?2\
             and c.archived=0) as allowed", [conversation, resource]))?.allowed;} catch {throw new Error('Unavailable');} if (!Boolean(allowed)) throw new Error('Unbound');
}
/** The host's own validation of a saved record, before a turn runs over it. */
function validateHostRecord(record: SubmissionRecord, paper: string): void {
  try {skillApplication.validate(record.input); profileSnapshot.validate(record.input, ProfileKind.Reading, 'paper:' + paper);} catch {throw new Error('Unavailable');}
}
export async function restore(store: AppStore, receipt: Receipt): Promise<SubmissionRecord> {
  if (isNilUuid(receipt.conversationId) || isNilUuid(receipt.requestId) || rustTrim(receipt.paperId) === '' || rustTrim(receipt.paperContextSnapshotId) === '') throw new Error('InvalidInput');
  return owned(async () => {
    // The package that provides the kind owns the scope: the binding, the item, the saved scope and the sources of the submission.
    await confirmScope(store, receipt.conversationId, receipt.paperId, {requestId: receipt.requestId, snapshotId: receipt.paperContextSnapshotId});
    let guard; try {guard = await store.connection();} catch {throw new Error('Unavailable');} const db = guard.raw;
    try {
      try {await db.exec('BEGIN DEFERRED');} catch {throw new Error('Unavailable');}
      try {
        await checkBound(db, receipt.conversationId, receipt.paperId);
        let record;
        try {record = await read(db, receipt.conversationId, receipt.requestId);} catch (cause) {throw submissionError(cause);} if (record === null) throw new Error('Unavailable');
        validateHostRecord(record, receipt.paperId); return record;
      } finally {try {await db.exec('ROLLBACK');} catch {/* Original read-only Transaction drop ignores rollback failure. */}}
    } finally {await guard.close();}
  }, () => new Error('Unavailable'));
}
/** The binding check of preparation and recovery, which still run in Core. */
export async function checkBinding(db: Connection, conversation: string, paper: string): Promise<void> {
  let allowed; try {allowed = (await db.get("select exists(select 1 from agent_conversation_bindings b\
             join agent_conversations c on c.id=b.conversation_id\
             join bibliographic_items p on p.id=b.resource_id\
             where b.conversation_id=?1 and b.resource_kind='paper' and b.resource_id=?2\
             and c.archived=0 and p.trashed_at is null) as allowed", [conversation, paper]))?.allowed;} catch {throw new Error('Unavailable');} if (!Boolean(allowed)) throw new Error('Unbound');
}
export function validateRecordWithImages(record: SubmissionRecord, paper: string, snapshot: string, hasImages: boolean): void {
  validateHostRecord(record, paper);
  if (record.input.context.length === 0 && !hasImages) throw new Error('Unbound');
  for (const source of record.input.context) {
    let anchor; try {if (source.anchor === null) throw new Error('Unavailable'); anchor = decodeJsonValue(Buffer.from(source.anchor));} catch {throw new Error('Unavailable');}
    const same = source.resourceId === paper && anchor !== null && isJsonObject(anchor) && anchor.paperId === paper && anchor?.snapshotId === snapshot;
    if (source.kind === 'paper' && same) continue;
    if (source.kind === 'retrieval' && same && anchor !== null && isJsonObject(anchor) && typeof anchor.traceId === 'string' && source.sourceId === 'retrieval:' + anchor.traceId) continue;
    throw new Error('Unbound');
  }
}
export function previewError(cause: unknown): Error {const kind = typeof cause === 'string' ? cause : cause !== null && typeof cause === 'object' && 'kind' in cause ? String(cause.kind) : ''; return new Error(kind === 'InvalidInput' || kind === 'invalidInput' ? 'InvalidInput' : kind === 'Conflict' || kind === 'conflict' ? 'Conflict' : kind === 'Budget' || kind === 'budget' ? 'Budget' : 'Unavailable');}
export function submissionError(cause: unknown): Error {const kind = cause !== null && typeof cause === 'object' && 'kind' in cause ? String(cause.kind) : ''; return new Error(kind === 'InvalidInput' ? 'InvalidInput' : kind === 'Conflict' ? 'Conflict' : 'Unavailable');}
