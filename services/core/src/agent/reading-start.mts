// Original agent/reading_start.rs, c54f796: confirm the same frozen submission before every request.
import {defineSerde} from '@research-assistant/workbench-backend-sdk/serde';
import {decodeJsonValue, type JsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import {ownedValueEqual} from '@research-assistant/agent-core/primitives';
import {ModelIdentitySerde, type ModelIdentity} from '@research-assistant/agent-core/protocol';
import {ModelError, ModelTransport,checkModelSignal, type ModelRequest, type ModelStream, type ToolDefinition} from '@research-assistant/agent-core/model';
import {withCallBudget, type ToolExecutor} from '@research-assistant/agent-core/runner';
import {OwnedToolRegistration} from '@research-assistant/agent-core/tool-registry';
import type {SubmissionRecord} from '@research-assistant/agent-core/submission';
import type {AppStore} from '../storage/index.mts';
import {SqlImmediateFailure} from '../data-interface/sql-immediate/types.mts';
import {AgentExecution, NativeStopBinding} from './execution.mts';
import {AgentExecutionModeSerde, executionProfileForHost, type AgentExecutionMode, type AgentExecutionProfile} from './execution-profile.mts';
import type {AgentModelResolver} from './model.mts';
import {SqliteSubmissionStore, AppImageMaterializer} from './repository/submissions.mts';
import {SqliteSteeringStore} from './repository/steering.mts';
import {AgentSessionService, type SubmissionAdmission} from './service.mts';
import {StartResponse} from './submission-response.mts';
import {ComposedToolExecutor, RejectingToolExecutor} from './composed-tools.mts';
import * as submission from './reading-submission.mts';
import * as skillApplication from './skills/application.mts';
import {mcpRuntimeForConversation} from './child-runtime.mts';
import {registrationWithHooks} from './host-execution.mts';
import {registration as hookSpillRegistration} from './compaction-hook-spill/tool.mts';
import {registration as resourceRegistration} from './context-session/resource-tools.mts';
import {READING} from './host-instructions.mts';
export * as status from './reading-start/status.mts';
export interface StartRequest {conversationId: string; requestId: string; paperId: string; paperContextSnapshotId: string; contextSnapshotId: string; model: ModelIdentity; mode: AgentExecutionMode}
export const StartRequestSerde = defineSerde<StartRequest>({kind: 'struct', denyUnknown: true, fields: {conversationId: {shape: {kind: 'uuid'}}, requestId: {shape: {kind: 'uuid'}}, paperId: {shape: {kind: 'string'}}, paperContextSnapshotId: {shape: {kind: 'string'}}, contextSnapshotId: {shape: {kind: 'uuid'}}, model: {shape: ModelIdentitySerde.shape}, mode: {shape: AgentExecutionModeSerde.shape}}});
export class Error extends globalThis.Error {
  constructor(readonly kind: 'UnsupportedModel' | 'ConfirmationMismatch' | 'Preparation' | 'ModelUnavailable' | 'RecoveryRequired', readonly original: submission.Error | null = null) {super(kind); this.name = 'ReadingStartError';}
  toJSON(): JsonValue {return {code: this.kind.slice(0, 1).toLowerCase() + this.kind.slice(1), ...(this.kind === 'Preparation' ? {reason: this.original!.toJSON()} : {})};}
}
export const ErrorSerde = defineSerde<Error>({kind: 'custom', read() {throw new globalThis.Error('reading start error is serialize-only');}, write(value) {return (value as Error).toJSON();}});
export async function agentStartPaperSubmission(store: AppStore, models: AgentModelResolver, sessions: AgentSessionService, request: StartRequest, expectedEpoch: string | null): Promise<StartResponse> {const admitted = expectedEpoch === null ? await start(store, models, sessions, request) : await startWithEpoch(store, models, sessions, request, expectedEpoch); return StartResponse.fromAdmission(request.conversationId, request.requestId, admitted);}
export const start = (store: AppStore, models: AgentModelResolver, sessions: AgentSessionService, request: StartRequest): Promise<SubmissionAdmission> => startWithCallLimits(store, models, sessions, request, null, null);
export const startWithEpoch = (store: AppStore, models: AgentModelResolver, sessions: AgentSessionService, request: StartRequest, expectedEpoch: string | null): Promise<SubmissionAdmission> => startWithCallLimits(store, models, sessions, request, null, expectedEpoch);
export const startBounded = (store: AppStore, models: AgentModelResolver, sessions: AgentSessionService, request: StartRequest, modelCalls: bigint, toolCalls: bigint): Promise<SubmissionAdmission> => startWithCallLimits(store, models, sessions, request, [modelCalls, toolCalls], null);
async function startWithCallLimits(store: AppStore, models: AgentModelResolver, sessions: AgentSessionService, request: StartRequest, callLimits: readonly [bigint, bigint] | null, expectedEpoch: string | null): Promise<SubmissionAdmission> {
  if (store.nativeNoteTrace() === null) try {store.requirePaperReadingSource();} catch {throw new Error('Preparation', new submission.Error('Unavailable'));}
  if (expectedEpoch !== null) {const database = store.sharedAgentConnection(); if (!sessions.ownsData(database)) throw new Error('RecoveryRequired'); try {await database.checkCatalogEpoch(request.requestId, expectedEpoch, 'paper-start-epoch');} catch (cause) {if (cause instanceof SqlImmediateFailure) throw new Error('Preparation', submission.storageError(cause)); throw new Error('RecoveryRequired');}}
  let profile; try {profile = executionProfileForHost(request.model, request.mode, 'Reading');} catch {throw new Error('UnsupportedModel');}
  if (callLimits !== null) {profile.limits = withCallBudget(profile.limits, callLimits[0], callLimits[1]); if (profile.limits.model_calls === 0n) throw new Error('UnsupportedModel');}
  const receipt: submission.Receipt = {conversationId: request.conversationId, requestId: request.requestId, paperId: request.paperId, paperContextSnapshotId: request.paperContextSnapshotId};
  let record; try {record = await submission.restore(store, receipt);} catch (cause) {if (!(cause instanceof submission.Error)) throw cause; throw new Error('Preparation', cause);}
  if (record.context_snapshot_id !== request.contextSnapshotId || !ownedValueEqual(record.input.model, request.model)) throw new Error('ConfirmationMismatch');
  try {profile = profile.withSubmissionCompaction(record.input);} catch {throw new Error('UnsupportedModel');}
  if (record.input.reasoningEffort !== null && !profile.capabilities.reasoningEfforts.includes(record.input.reasoningEffort)) throw new Error('UnsupportedModel');
  let prepared; try {prepared = await models.prepare('Reading', {providerId: record.input.model.providerId, modelId: record.input.model.modelId, reasoningEffort: record.input.reasoningEffort, serviceTier: record.input.serviceTier});} catch {throw new Error('ModelUnavailable');}
  let transport; try {transport = await profile.transportWithModelHistory(store, record, prepared, models, 'Reading');} catch {throw new Error('ModelUnavailable');}
  return startTransport(store, models, sessions, request, record, profile, transport);
}
/** The turn over the transport the application prepared. Tests supply their own transport here. */
export async function startTransport(store: AppStore, models: AgentModelResolver, sessions: AgentSessionService, request: StartRequest, record: SubmissionRecord, profile: AgentExecutionProfile, transport: ModelTransport): Promise<SubmissionAdmission> {
  const receipt: submission.Receipt = {conversationId: request.conversationId, requestId: request.requestId, paperId: request.paperId, paperContextSnapshotId: request.paperContextSnapshotId};
  await using mcpRuntime = process.platform === 'win32' ? null : await mcpRuntimeForConversation(store, sessions, request.conversationId, transport.supportsNamespaceTools());
  const fallback: ToolExecutor = mcpRuntime ?? new RejectingToolExecutor();
  let skillTools; try {skillTools = await skillApplication.tools(store, record);} catch {throw new Error('RecoveryRequired');}
  const extensions = composeHostTools(new RejectingToolExecutor(), skillTools, skillTools.definitions(), fallback, mcpRuntime?.definitions() ?? []);
  let registered; try {registered = await registrationWithHooks(store, record, sessions, extensions);} catch {throw new Error('RecoveryRequired');}
  let hostTools = registered.tools;
  if (process.platform === 'darwin') try {hostTools = hookSpillRegistration(store, record, profile, registered.workspace, hostTools);} catch {throw new Error('RecoveryRequired');}
  hostTools = await resourceRegistration(store, record, hostTools);
  let stopHooks = null, compactionHooks, compactionStrategy;
  try {if (process.platform === 'darwin') stopHooks = await NativeStopBinding.prepare(models, 'Reading', store, record, registered.workspace); compactionHooks = await models.prepareCompactionHooksForProfile('Reading', record, profile, registered.workspace); compactionStrategy = profile.compactionStrategy(transport);} catch {throw new Error('RecoveryRequired');}
  await using execution = new AgentExecution({mcpOwner:mcpRuntime,stopHooks, compactionHooks, compactionStrategy, model: record.input.model, transport: new BoundTransport(store, receipt, record, transport), hostTools, systemInstructions: READING, limits: profile.limits, maxOutputTokens: profile.max_output_tokens, maxInputBytes: profile.max_input_bytes});
  try {return await execution.startWithImagesAndSteering(sessions, SqliteSubmissionStore.forApp(store), new AppImageMaterializer(store), request.conversationId, request.requestId, new SqliteSteeringStore(store.sharedAgentConnection()));} catch {throw new Error('RecoveryRequired');}
}
// Original host contributes no private built-in source definitions; AgentExecution owns those.
export function readingHostToolDefinitions(): ToolDefinition[] {return [];}
export function composeHostTools(child: ToolExecutor, skills: ToolExecutor, skillDefinitions: readonly ToolDefinition[], mcp: ToolExecutor, mcpDefinitions: readonly ToolDefinition[]): OwnedToolRegistration {
  const definitions = readingHostToolDefinitions(), primary = new ComposedToolExecutor(child, [...definitions], skills, skillDefinitions);
  definitions.push(...skillDefinitions); const combined = new ComposedToolExecutor(primary, [...definitions], mcp, mcpDefinitions); definitions.push(...mcpDefinitions); return OwnedToolRegistration.new(definitions, combined);
}
export class BoundTransport extends ModelTransport {
  constructor(readonly store: AppStore, readonly receipt: submission.Receipt, readonly record: SubmissionRecord, readonly inner: ModelTransport) {super();}
  override toolOutputPolicy() {return this.inner.toolOutputPolicy();}
  override preTurnCompaction(...args: Parameters<ModelTransport['preTurnCompaction']>) {return this.inner.preTurnCompaction(...args);}
  override prepareContextPolicy() {return this.inner.prepareContextPolicy();}
  override preparedCompactionStrategy() {return this.inner.preparedCompactionStrategy();}
  override supportsCompactionKind(...args: Parameters<ModelTransport['supportsCompactionKind']>) {return this.inner.supportsCompactionKind(...args);}
  override async validateCompactionWindow(...args: Parameters<ModelTransport['validateCompactionWindow']>) {await this.authorizeRequest(args[1]); return this.inner.validateCompactionWindow(...args);}
  override contextAccounting() {return this.inner.contextAccounting();}
  override capabilities() {return this.inner.capabilities();}
  override supportsNamespaceTools() {return this.inner.supportsNamespaceTools();}
  override async authorizeRequest(request: ModelRequest,signal?:AbortSignal): Promise<void> {checkModelSignal(signal);let saved; try {saved = await submission.restore(this.store, this.receipt);} catch {throw new ModelError('Unavailable');} if (!ownedValueEqual(saved, this.record) || !ownedValueEqual(request.model, this.record.input.model)) throw new ModelError('InvalidRequest');}
  override async startTextCompaction(request: ModelRequest,signal?:AbortSignal): Promise<ModelStream> {await this.authorizeRequest(request,signal); return this.inner.startTextCompaction(request,signal);}
  override async start(request: ModelRequest,signal?:AbortSignal): Promise<ModelStream> {await this.authorizeRequest(request,signal); return this.inner.start(request,signal);}
}
