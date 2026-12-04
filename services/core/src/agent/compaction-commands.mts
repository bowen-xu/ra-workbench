// Original core/agent/compaction_commands.rs, c54f796. Confirmed /compact uses the existing session/task owner.
import {defineSerde} from '@research-assistant/workbench-backend-sdk/serde';
import type {JsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import {isNilUuid, rustTrim, ownedValueEqual} from '@research-assistant/agent-core/primitives';
import {ModelError, ModelTransport, type ModelRequest} from '@research-assistant/agent-core/model';
import {ModelIdentitySerde, type ModelIdentity} from '@research-assistant/agent-core/protocol';
import type {ConversationId} from '@research-assistant/agent-core/conversation';
import {SubmissionError, type SubmissionRecord} from '@research-assistant/agent-core/submission';
import type {OwnedToolRegistration} from '@research-assistant/agent-core/tool-registry';
import type {ContextCheckpoint} from '@research-assistant/agent-core/context/checkpoint';
import type {AppStore} from '../storage/index.mts';
import {AgentExecution} from './execution.mts';
import {executionModeForModel, executionProfileForHost, type AgentExecutionProfile} from './execution-profile.mts';
import {AgentHost, type AgentModelResolver} from './model.mts';
import {AppImageMaterializer, SqliteSubmissionStore} from './repository/submissions.mts';
import {WorkerRetention} from './repository/catalog/worker-retention.mts';
import {AgentSessionService, SubmissionRunError, type SubmissionAdmission} from './service.mts';
import {SessionCommandError, MAX_SAFE_SEQ} from './session-commands.mts';
import {TaskRegistryError} from './tasks.mts';
import {StartResponse} from './submission-response.mts';
import {WritingSubmissionService} from './writing-submission.mts';
import * as readingSubmission from './reading-submission.mts';
import * as noteSubmission from './note-submission.mts';
import * as readingNoteSubmission from './reading-note-submission.mts';
import * as queuedCompaction from './repository/input-queue/queued-compaction.mts';
import * as instructions from './host-instructions.mts';
import * as writingStart from './writing-start.mts';
import type {PreparedCompactionHooks} from './compaction-hook-factory.mts';
import * as catalog from './compaction-commands/catalog.mts';
import * as preparation from './compaction-commands/preparation.mts';
export * as preparation from './compaction-commands/preparation.mts';
export type Host = {kind: 'manuscript'; manuscriptId: string} | {kind: 'paper'; paperId: string; paperContextSnapshotId: string} | {kind: 'note'; pageId: string} | {kind: 'readingNote'; readingNoteId: string};
export const HostSerde = defineSerde<Host>({kind: 'enum', tag: 'kind', variants: [{name: 'manuscript', shape: {kind: 'struct', denyUnknown: true, fields: {manuscriptId: {shape: {kind: 'uuid'}}}}}, {name: 'paper', shape: {kind: 'struct', denyUnknown: true, fields: {paperId: {shape: {kind: 'string'}}, paperContextSnapshotId: {shape: {kind: 'string'}}}}}, {name: 'note', shape: {kind: 'struct', denyUnknown: true, fields: {pageId: {shape: {kind: 'uuid'}}}}}, {name: 'readingNote', shape: {kind: 'struct', denyUnknown: true, fields: {readingNoteId: {shape: {kind: 'uuid'}}}}}]});
export const Host = {instructions(host: Host, store: AppStore): string | null {switch (host.kind) {case 'manuscript': return instructions.WRITING; case 'paper': return store.sessionKinds()?.instructions(host.kind) ?? null; case 'note': case 'readingNote': return instructions.NOTES;}}, modelHost(host: Host): AgentHost {switch (host.kind) {case 'manuscript': return AgentHost.Writing; case 'paper': return AgentHost.Reading; case 'note': case 'readingNote': return AgentHost.Notes;}}};
export interface StartRequest {conversationId: string; requestId: string; contextSnapshotId: string; expectedRevision: bigint; model: ModelIdentity; host: Host}
export const StartRequestSerde = defineSerde<StartRequest>({kind: 'struct', denyUnknown: true, fields: {conversationId: {shape: {kind: 'uuid'}}, requestId: {shape: {kind: 'uuid'}}, contextSnapshotId: {shape: {kind: 'uuid'}}, expectedRevision: {shape: {kind: 'u64'}}, model: {shape: ModelIdentitySerde.shape}, host: {shape: HostSerde.shape}}});
export class CompactionCommandError extends Error {
  constructor(readonly kind: 'InvalidInput' | 'HostUnavailable' | 'ConfirmationMismatch' | 'UnsupportedModel' | 'ModelUnavailable' | 'HistoryChanged' | 'Session' | 'Busy' | 'RecoveryRequired', readonly original?: SessionCommandError, readonly expected?: bigint, readonly actual?: bigint) {super(original?.message ?? kind); this.name = 'CompactionCommandError';}
  static from(error: unknown): CompactionCommandError {if (!(error instanceof SubmissionRunError)) throw error; switch (error.kind) {case 'HistoryChanged': return new CompactionCommandError('HistoryChanged', undefined, error.expected, error.actual); case 'Session': return new CompactionCommandError('Session', SessionCommandError.from(error.original)); case 'Input': if (error.original instanceof SubmissionError && error.original.code === 'Conflict') return new CompactionCommandError('ConfirmationMismatch'); break; case 'Task': if (error.original instanceof TaskRegistryError && ['Active', 'Capacity'].includes(error.original.kind)) return new CompactionCommandError('Busy');} return new CompactionCommandError('RecoveryRequired');}
  toJSON(): JsonValue {const code = this.kind[0]!.toLowerCase() + this.kind.slice(1); return this.kind === 'HistoryChanged' ? {code, reason: {expected: this.expected!, actual: this.actual!}} : this.kind === 'Session' ? {code, reason: this.original!.toJSON()} : {code};}
}
export {CompactionCommandError as Error};
export const CompactionCommandErrorSerde = defineSerde<CompactionCommandError>({kind: 'custom', read() {throw new Error('compaction error is serialize-only');}, write(value) {return (value as CompactionCommandError).toJSON();}});
export async function execute(store: AppStore, models: AgentModelResolver, sessions: AgentSessionService, request: StartRequest): Promise<StartResponse> {return executeRetaining(store, models, sessions, request, new WorkerRetention());}
export const agentStartCompaction = execute;
export const agentReadWritingCompactionStartStatus = (service: WritingSubmissionService, request: StartRequest) => writingStart.readCompactionStartStatus(service, request);
export async function executeRetaining(store: AppStore, models: AgentModelResolver, sessions: AgentSessionService, request: StartRequest, retention: WorkerRetention): Promise<StartResponse> {
  const conversationId = request.conversationId, requestId = request.requestId, host = Host.modelHost(request.host), catalogHost = structuredClone(request.host);
  const admitted = await startPreparedRetaining(store, sessions, request, retention, async (record, profile) => {
    let prepared; try {prepared = await models.prepare(host, {providerId: record.input.model.providerId, modelId: record.input.model.modelId, reasoningEffort: record.input.reasoningEffort, serviceTier: record.input.serviceTier});} catch {throw new CompactionCommandError('ModelUnavailable');}
    let transport; try {transport = await profile.transportWithModelHistory(store, record, prepared, models, host);} catch {throw new CompactionCommandError('ModelUnavailable');}
    const registered = await catalog.prepare(store, sessions, structuredClone(record), models, catalogHost, profile, transport.supportsNamespaceTools());
    let hooks; try {hooks = await models.prepareCompactionHooksForProfile(host, record, profile, registered.workspace);} catch {throw new CompactionCommandError('ModelUnavailable');}
    return [transport, hooks, registered.tools];
  });
  return StartResponse.fromAdmission(conversationId, requestId, admitted);
}
export async function restore(store: AppStore, request: StartRequest): Promise<SubmissionRecord> {
  const conversationId = request.conversationId, requestId = request.requestId;
  try {switch (request.host.kind) {case 'manuscript': return await WritingSubmissionService.fromAppStore(store).restoreRecord({conversation_id: conversationId, request_id: requestId, manuscript_id: request.host.manuscriptId}); case 'paper': return await readingSubmission.restore(store, {conversationId, requestId, paperId: request.host.paperId, paperContextSnapshotId: request.host.paperContextSnapshotId}); case 'note': return await noteSubmission.restore(store, {conversationId, requestId, pageId: request.host.pageId}); case 'readingNote': return await readingNoteSubmission.restore(store, {conversationId, requestId, readingNoteId: request.host.readingNoteId});}} catch {throw new CompactionCommandError('HostUnavailable');}
}
export type PreparedCompaction = readonly [ModelTransport, PreparedCompactionHooks, OwnedToolRegistration];
export async function startPreparedRetaining(store: AppStore, sessions: AgentSessionService, request: StartRequest, retention: WorkerRetention, factory: (record: SubmissionRecord, profile: AgentExecutionProfile) => Promise<PreparedCompaction>): Promise<SubmissionAdmission> {
  try {
  if ([request.conversationId, request.requestId, request.contextSnapshotId].some(isNilUuid) || request.expectedRevision > MAX_SAFE_SEQ) throw new CompactionCommandError('InvalidInput');
  const record = await restore(store, request);
  if (record.context_snapshot_id !== request.contextSnapshotId || !ownedValueEqual(record.input.model, request.model) || rustTrim(record.input.text) !== '/compact') throw new CompactionCommandError('ConfirmationMismatch');
  await preparation.validateFrozenFence(store, request);
  const submissions = SqliteSubmissionStore.forApp(store); let existing;
  try {existing = await sessions.existingCompaction(submissions, record);} catch (cause) {throw CompactionCommandError.from(cause);}
  if (existing !== null) return existing;
  let queued; try {queued = await queuedClaimWorker(store, record.conversation_id, record.request_id, retention);} catch {throw new CompactionCommandError('HostUnavailable');} if (!queued.ok) throw queued.error;
  const id = request.conversationId as ConversationId; let actual;
  try {actual = (await sessions.open(id)).seq();} catch (cause) {throw new CompactionCommandError('Session', SessionCommandError.from(cause));}
  if (actual !== request.expectedRevision) throw new CompactionCommandError('HistoryChanged', undefined, request.expectedRevision, actual);
  let profile: AgentExecutionProfile; try {profile = executionProfileForHost(record.input.model, executionModeForModel(record.input.model, record.input.reasoningEffort), Host.modelHost(request.host)).withSubmissionCompaction(record.input);} catch {throw new CompactionCommandError('UnsupportedModel');}
  const [inner, compactionHooks, hostTools] = await factory(structuredClone(record), profile.clone());
  if (!ownedValueEqual(await restore(store, request), record)) throw new CompactionCommandError('ConfirmationMismatch');
  const transport = new BoundTransport(store, structuredClone(request), record, inner); let compactionStrategy;
  try {compactionStrategy = profile.compactionStrategy(transport);} catch {throw new CompactionCommandError('UnsupportedModel');}
  // The instructions are those of the package that provides the kind of session; without one the host is unavailable.
  const systemInstructions = Host.instructions(request.host, store); if (systemInstructions === null) throw new CompactionCommandError('HostUnavailable');
  const execution = new AgentExecution({stopHooks: null, compactionHooks, model: request.model, compactionStrategy, transport, hostTools, systemInstructions, limits: profile.limits, maxOutputTokens: profile.max_output_tokens, maxInputBytes: profile.max_input_bytes});
  try {return await execution.startConfirmedCompaction(sessions, submissions, {conversation_id: id, request_id: request.requestId, expected_revision: request.expectedRevision}, new AppImageMaterializer(store));} catch (cause) {throw CompactionCommandError.from(cause);}
  } finally {await retention[Symbol.asyncDispose]();}
}
export function queuedClaimWorker(store: AppStore, conversation: string, request: string, retention: WorkerRetention): Promise<{ok: true} | {ok: false; error: CompactionCommandError}> {
  return retention.spawn(async () => {let db; try {db = await store.connection();} catch {return {ok: false, error: new CompactionCommandError('HostUnavailable')};} try {try {await queuedCompaction.requireStartableIn(db.raw, conversation, request);} catch {return {ok: false, error: new CompactionCommandError('ConfirmationMismatch')};} return {ok: true};} finally {await db.close();}});
}
export class BoundTransport extends ModelTransport {
  constructor(readonly store: AppStore, readonly request: StartRequest, readonly record: SubmissionRecord, readonly inner: ModelTransport) {super();}
  override toolOutputPolicy() {return this.inner.toolOutputPolicy();}
  override preTurnCompaction(...args: Parameters<ModelTransport['preTurnCompaction']>) {return this.inner.preTurnCompaction(...args);}
  override prepareContextPolicy(...args: Parameters<ModelTransport['prepareContextPolicy']>) {return this.inner.prepareContextPolicy(...args);}
  override preparedCompactionStrategy() {return this.inner.preparedCompactionStrategy();}
  override supportsCompactionKind(...args: Parameters<ModelTransport['supportsCompactionKind']>) {return this.inner.supportsCompactionKind(...args);}
  override async validateCompactionWindow(checkpoint: ContextCheckpoint, request: ModelRequest, signal?: AbortSignal): Promise<void> {await this.authorizeRequest(request, signal); await this.inner.validateCompactionWindow(checkpoint, request, signal);}
  override contextAccounting() {return this.inner.contextAccounting();}
  override capabilities() {return this.inner.capabilities();}
  override supportsNamespaceTools() {return this.inner.supportsNamespaceTools();}
  override async authorizeRequest(request: ModelRequest, signal?: AbortSignal): Promise<void> {if(signal?.aborted)throw new ModelError('Canceled');let saved; try {saved = await restore(this.store, this.request);} catch {throw new ModelError('InvalidRequest');} if(signal?.aborted)throw new ModelError('Canceled');if (!ownedValueEqual(saved, this.record) || !ownedValueEqual(request.model, this.record.input.model)) throw new ModelError('InvalidRequest');}
  override async startTextCompaction(request: ModelRequest, signal?: AbortSignal) {await this.authorizeRequest(request, signal); return this.inner.startTextCompaction(request, signal);}
  override async start(request: ModelRequest, signal?: AbortSignal) {await this.authorizeRequest(request, signal); return this.inner.start(request, signal);}
}

// Same Core bindings used by the original in-module regression tests.
export {WorkerRetention};
