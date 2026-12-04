// Original agent/reading_start.rs, c54f796: confirm the same frozen submission before every request.
// The wire of the reading kind over the start flow of every kind a package provides (plan 5.18, third step, fifth item).
import {defineSerde} from '@research-assistant/workbench-backend-sdk/serde';
import {decodeJsonValue, type JsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import {ModelIdentitySerde, type ModelIdentity} from '@research-assistant/agent-core/protocol';
import type {ModelTransport} from '@research-assistant/agent-core/model';
import type {SubmissionRecord} from '@research-assistant/agent-core/submission';
import type {AppStore} from '../storage/index.mts';
import {AgentExecutionModeSerde, type AgentExecutionMode, type AgentExecutionProfile} from './execution-profile.mts';
import type {AgentModelResolver} from './model.mts';
import {AgentSessionService, type SubmissionAdmission} from './service.mts';
import {StartResponse} from './submission-response.mts';
import * as submission from './reading-submission.mts';
import * as kindStart from './kind-start.mts';
export * as status from './reading-start/status.mts';
export {BoundTransport, composeHostTools, hostToolDefinitions as readingHostToolDefinitions} from './kind-start.mts';
export interface StartRequest {conversationId: string; requestId: string; paperId: string; paperContextSnapshotId: string; contextSnapshotId: string; model: ModelIdentity; mode: AgentExecutionMode}
export const StartRequestSerde = defineSerde<StartRequest>({kind: 'struct', denyUnknown: true, fields: {conversationId: {shape: {kind: 'uuid'}}, requestId: {shape: {kind: 'uuid'}}, paperId: {shape: {kind: 'string'}}, paperContextSnapshotId: {shape: {kind: 'string'}}, contextSnapshotId: {shape: {kind: 'uuid'}}, model: {shape: ModelIdentitySerde.shape}, mode: {shape: AgentExecutionModeSerde.shape}}});
export class Error extends globalThis.Error {
  constructor(readonly kind: 'UnsupportedModel' | 'ConfirmationMismatch' | 'Preparation' | 'ModelUnavailable' | 'RecoveryRequired', readonly original: submission.Error | null = null) {super(kind); this.name = 'ReadingStartError';}
  toJSON(): JsonValue {return {code: this.kind.slice(0, 1).toLowerCase() + this.kind.slice(1), ...(this.kind === 'Preparation' ? {reason: this.original!.toJSON()} : {})};}
}
export const ErrorSerde = defineSerde<Error>({kind: 'custom', read() {throw new globalThis.Error('reading start error is serialize-only');}, write(value) {return (value as Error).toJSON();}});
/** The request of the wire as the flow reads it: the binding and the scope the package confirms. */
export const startRequestOf = (request: StartRequest): kindStart.StartRequest => ({conversationId: request.conversationId, requestId: request.requestId, binding: {kind: submission.READING_KIND, resourceId: request.paperId}, scope: {snapshotId: request.paperContextSnapshotId}, contextSnapshotId: request.contextSnapshotId, model: request.model, mode: request.mode});
/** The flow's failure in the error of the wire. */
export const failureOf = (cause: unknown): unknown => cause instanceof kindStart.Error ? new Error(cause.kind, submission.failureOf(cause.original) as submission.Error | null) : cause;
export async function agentStartPaperSubmission(store: AppStore, models: AgentModelResolver, sessions: AgentSessionService, request: StartRequest, expectedEpoch: string | null): Promise<StartResponse> {
  try {return await kindStart.agentStartSubmission(store, models, sessions, startRequestOf(request), expectedEpoch);} catch (cause) {throw failureOf(cause);}
}
/** The flow's answer, its failure in the error of the wire. */
function through<T>(operation: Promise<T>): Promise<T> {return operation.catch((cause: unknown) => {throw failureOf(cause);});}
export const start = (store: AppStore, models: AgentModelResolver, sessions: AgentSessionService, request: StartRequest): Promise<SubmissionAdmission> => through(kindStart.start(store, models, sessions, startRequestOf(request)));
export const startWithEpoch = (store: AppStore, models: AgentModelResolver, sessions: AgentSessionService, request: StartRequest, expectedEpoch: string | null): Promise<SubmissionAdmission> => through(kindStart.startWithEpoch(store, models, sessions, startRequestOf(request), expectedEpoch));
export const startBounded = (store: AppStore, models: AgentModelResolver, sessions: AgentSessionService, request: StartRequest, modelCalls: bigint, toolCalls: bigint): Promise<SubmissionAdmission> => through(kindStart.startBounded(store, models, sessions, startRequestOf(request), modelCalls, toolCalls));
/** The turn over the transport the application prepared. Tests supply their own transport here. */
export const startTransport = (store: AppStore, models: AgentModelResolver, sessions: AgentSessionService, request: StartRequest, receipt: submission.Receipt, record: SubmissionRecord, profile: AgentExecutionProfile, transport: ModelTransport): Promise<SubmissionAdmission> => through(kindStart.startTransport(store, models, sessions, startRequestOf(request), submission.receiptOf(receipt), record, profile, transport));
