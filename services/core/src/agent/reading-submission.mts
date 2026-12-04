import {defineSerde} from '@research-assistant/workbench-backend-sdk/serde';
// Original core/agent/reading_submission.rs, c54f796. The command wire of a submission of
// the reading kind, as the application names it; the flow itself is kind-submission.mts's
// for every kind a package provides (plan 5.18, third step, fifth item). The scope the
// package reads is assembled here from the fields the wire still names.
import {UserInputSerde} from '@research-assistant/workbench-backend-sdk/agent-shapes';
import {decodeJsonValue, type JsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import type {UserInput} from '@research-assistant/agent-api';
import {SubmissionInputSerde, type SubmissionInput, type SubmissionRecord} from '@research-assistant/agent-core/submission';
import type {ModelSelection} from './model.mts';
import {RetrievalSelection, RetrievalSelectionSerde} from './retrieval-context.mts';
import {ConfigOverrideSerde, type ConfigOverride} from './config.mts';
import {ModelSelectionSerde, type AgentModelResolver} from './model.mts';
import type {AppStore} from '../storage/index.mts';
import type {Connection} from '../storage/connection.mts';
import type {SqlFailureKind} from '../data-interface/sql-immediate/types.mts';
import * as kind from './kind-submission.mts';
import {UnknownSerde, type Unknown} from './kind-submission/transaction.mts';
import {SourceFailure} from './reading-submission/source-failure.mts';
import * as prepareStatus from './reading-submission/prepare-status.mts';
export {StorageFailure} from './kind-submission.mts';
export {SourceFailure};
export * as transaction from './kind-submission/transaction.mts';
export * as prepareStatus from './reading-submission/prepare-status.mts';
export interface PrepareRequest {conversationId: string; requestId: string; paperId: string; paperContextSnapshotId: string; expectedContextHash: string; retrieval: RetrievalSelection | null; text: string; userInput: readonly UserInput[]; model: ModelSelection | null; sessionConfig: ConfigOverride | null; turnConfig: ConfigOverride | null}
// The model selection is resolved lazily, like the retrieval selection: this module is reached from the model module's own import graph, and must not read its exports while they are being initialised.
export const PrepareRequestSerde = defineSerde<PrepareRequest>({kind: 'struct', denyUnknown: true, fields: {conversationId: {shape: {kind: 'uuid'}}, requestId: {shape: {kind: 'uuid'}}, paperId: {shape: {kind: 'string'}}, paperContextSnapshotId: {shape: {kind: 'string'}}, expectedContextHash: {shape: {kind: 'string'}}, retrieval: {shape: {kind: 'option', item: {kind: 'ref', resolve: () => RetrievalSelectionSerde.shape}}, default: null}, text: {shape: {kind: 'string'}}, userInput: {shape: {kind: 'array', item: UserInputSerde.shape}, default: []}, model: {shape: {kind: 'option', item: {kind: 'ref', resolve: () => ModelSelectionSerde.shape}}}, sessionConfig: {shape: {kind: 'option', item: ConfigOverrideSerde.shape}, default: null}, turnConfig: {shape: {kind: 'option', item: ConfigOverrideSerde.shape}, default: null}}});
export interface Receipt {conversationId: string; requestId: string; paperId: string; paperContextSnapshotId: string}
export const ReceiptSerde = defineSerde<Receipt>({kind: 'struct', denyUnknown: true, fields: {conversationId: {shape: {kind: 'uuid'}}, requestId: {shape: {kind: 'uuid'}}, paperId: {shape: {kind: 'string'}}, paperContextSnapshotId: {shape: {kind: 'string'}}}});
const MESSAGES = {InvalidInput: 'invalid paper submission', Unbound: 'paper conversation binding unavailable', Conflict: 'paper snapshot changed; review the selected sources again', ModelUnavailable: 'paper model configuration unavailable', Budget: 'paper submission source exceeds its budget', Unavailable: 'paper submission unavailable', OutcomeUnknown: 'paper submission outcome unknown', Source: '', Storage: 'paper submission storage failure'} as const;
export class Error extends globalThis.Error {
  constructor(readonly kind: keyof typeof MESSAGES, readonly detail: Unknown | SourceFailure | kind.StorageFailure | null = null) {super(kind === 'Source' && detail instanceof SourceFailure ? detail.message : MESSAGES[kind]); this.name = 'PaperSubmissionError';}
  code(): string {return this.kind === 'Source' ? (this.detail as SourceFailure).code() : this.kind.slice(0, 1).toLowerCase() + this.kind.slice(1);}
  toJSON(): JsonValue {
    if (this.kind === 'Source') return (this.detail as SourceFailure).toJSON();
    if (this.kind === 'Storage') return {code: 'storage', reason: (this.detail as kind.StorageFailure).toJSON()};
    if (this.kind === 'OutcomeUnknown') return {outcomeUnknown: decodeJsonValue(UnknownSerde.encode(this.detail as Unknown))};
    return this.code();
  }
}
// Original boundary only implements Serialize, never Deserialize.
export const ErrorSerde = defineSerde<Error>({kind: 'custom', read() {throw new globalThis.Error('paper error is serialize-only');}, write(value) {return (value as Error).toJSON();}});
export const READING_KIND = 'paper';
/** The scope the package of the reading kind reads: the snapshot, its hash and the retrieval selection. */
export const scopeOf = (snapshotId: string, contextHash: string | undefined, retrieval: RetrievalSelection | null): kind.Scope => ({snapshotId, ...(contextHash === undefined ? {} : {contextHash}), ...(retrieval === null ? {} : {retrieval: decodeJsonValue(RetrievalSelectionSerde.encode(retrieval))})});
export const prepareRequestOf = (request: PrepareRequest): kind.PrepareRequest => ({conversationId: request.conversationId, requestId: request.requestId, binding: {kind: READING_KIND, resourceId: request.paperId}, scope: scopeOf(request.paperContextSnapshotId, request.expectedContextHash, request.retrieval), text: request.text, userInput: request.userInput, model: request.model, sessionConfig: request.sessionConfig, turnConfig: request.turnConfig});
export const receiptOf = (receipt: Receipt): kind.Receipt => ({conversationId: receipt.conversationId, requestId: receipt.requestId, binding: {kind: READING_KIND, resourceId: receipt.paperId}, scope: {snapshotId: receipt.paperContextSnapshotId}});
const bound = (conversationId: string, paperId: string): {conversationId: string; binding: {kind: string; resourceId: string}} => ({conversationId, binding: {kind: READING_KIND, resourceId: paperId}});
/** A failure of the flow in the error of the wire, which also knows the host's source failure. */
export const failureOf = (cause: unknown): unknown => cause instanceof kind.Error ? new Error(cause.kind, cause.detail) : cause;
export const previewOf = (value: kind.Preview): Preview => new Preview(value.conversationId, value.requestId, value.binding.resourceId, String(value.scope.snapshotId), value.turnId, value.contextSnapshotId, value.input);
const receiptIdentity = (request: PrepareRequest): Receipt => ({conversationId: request.conversationId, requestId: request.requestId, paperId: request.paperId, paperContextSnapshotId: request.paperContextSnapshotId});
export class Preview {
  readonly schemaVersion = 1;
  constructor(readonly conversationId: string, readonly requestId: string, readonly paperId: string, readonly paperContextSnapshotId: string, readonly turnId: string, readonly contextSnapshotId: string, readonly input: SubmissionInput) {}
  static fromRecord(record: SubmissionRecord, receipt: Receipt): Preview {return previewOf(new kind.Preview(record.conversation_id, record.request_id, {kind: READING_KIND, resourceId: receipt.paperId}, {snapshotId: receipt.paperContextSnapshotId}, record.turn_id, record.context_snapshot_id, record.input));}
}
export const PreviewSerde = defineSerde<Preview>({kind: 'struct', denyUnknown: false, fields: {schemaVersion: {shape: {kind: 'u8'}}, conversationId: {shape: {kind: 'uuid'}}, requestId: {shape: {kind: 'uuid'}}, paperId: {shape: {kind: 'string'}}, paperContextSnapshotId: {shape: {kind: 'string'}}, turnId: {shape: {kind: 'uuid'}}, contextSnapshotId: {shape: {kind: 'uuid'}}, input: {shape: SubmissionInputSerde.shape}}});
export async function agentPreparePaperSubmission(store: AppStore, models: AgentModelResolver, request: PrepareRequest): Promise<Preview> {try {return previewOf(await kind.agentPrepareSubmission(store, models, prepareRequestOf(request)));} catch (cause) {throw failureOf(cause);}}
export const agentPreparePaperSubmissionProven = (store: AppStore, models: AgentModelResolver, request: PrepareRequest, expectedEpoch: string | null): Promise<prepareStatus.Response> => prepareProven(store, models, request, expectedEpoch);
export async function prepareProven(store: AppStore, models: AgentModelResolver, request: PrepareRequest, expectedEpoch: string | null): Promise<prepareStatus.Response> {try {return prepareStatus.responseOf(request, await kind.prepareProven(store, models, prepareRequestOf(request), expectedEpoch));} catch (cause) {throw failureOf(cause);}}
export async function agentRestorePaperSubmission(store: AppStore, request: Receipt): Promise<Preview> {return Preview.fromRecord(await restore(store, request), request);}
export async function prepare(store: AppStore, models: AgentModelResolver, request: PrepareRequest): Promise<SubmissionRecord> {try {return await kind.prepare(store, models, prepareRequestOf(request));} catch (cause) {throw failureOf(cause);}}
/** The family of the receipt of a preparation: the one family of every kind a package provides. */
export const PAPER_PREPARE_FAMILY = kind.PREPARE_FAMILY;
export function preparationIdentity(request: PrepareRequest, expectedEpoch: string | null): ReturnType<typeof kind.preparationIdentity> {try {return kind.preparationIdentity(prepareRequestOf(request), expectedEpoch);} catch (cause) {throw failureOf(cause);}}
export function preparationOf(request: PrepareRequest, expectedEpoch: string | null): ReturnType<typeof kind.preparationOf> {try {return kind.preparationOf(prepareRequestOf(request), expectedEpoch);} catch (cause) {throw failureOf(cause);}}
export function requirePreparation(store: AppStore, scope: {readonly conversationId: string; readonly paperId: string}): ReturnType<typeof kind.requirePreparation> {const asking = kind.requirePreparation(store, bound(scope.conversationId, scope.paperId)); return asking.catch((cause: unknown) => {throw failureOf(cause);});}
export const preparationStorageFailure = (request: PrepareRequest, code: SqlFailureKind | 'Unmanaged', phase: string, safeCause: string, detail: Parameters<typeof kind.preparationStorageFailure>[4] = {}): Error => failureOf(kind.preparationStorageFailure(prepareRequestOf(request), code, phase, safeCause, detail)) as Error;
export const preparationFailure = (request: PrepareRequest, cause: unknown): Error => failureOf(kind.preparationFailure(prepareRequestOf(request), cause)) as Error;
export async function readPrepared(store: AppStore, request: PrepareRequest): Promise<SubmissionRecord> {try {return await kind.readPrepared(store, prepareRequestOf(request));} catch (cause) {throw failureOf(cause);}}
export const storageError = (error: unknown): Error => failureOf(kind.storageError(error)) as Error;
/** Asks the provider of the kind to confirm a scope: the conversation's binding and the resource, and with a submission its saved snapshot. */
export async function confirmScope(store: AppStore, conversation: string, resource: string, submission: {requestId: string; snapshotId: string} | null): Promise<void> {try {await kind.confirmScope(store, bound(conversation, resource), submission === null ? null : {requestId: submission.requestId, scope: {snapshotId: submission.snapshotId}});} catch (cause) {throw failureOf(cause);}}
export async function checkBound(db: Connection, conversation: string, resource: string): Promise<void> {try {await kind.checkBound(db, conversation, resource);} catch (cause) {throw failureOf(cause);}}
export function validateHostRecord(record: SubmissionRecord, paper: string): void {try {kind.validateHostRecord(record, {kind: READING_KIND, resourceId: paper});} catch (cause) {throw failureOf(cause);}}
export async function restore(store: AppStore, receipt: Receipt): Promise<SubmissionRecord> {try {return await kind.restore(store, receiptOf(receipt));} catch (cause) {throw failureOf(cause);}}
export const previewError = (cause: unknown): Error => failureOf(kind.previewError(cause)) as Error;
export const submissionError = (cause: unknown): Error => failureOf(kind.submissionError(cause)) as Error;
