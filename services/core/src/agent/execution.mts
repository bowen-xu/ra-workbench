import type {McpToolProvider} from './mcp-runtime.mts';
// Original core/agent/execution.rs, c54f796: compose the unique runner and durable session owners.
import {randomUUID} from 'node:crypto';
import {ModelTransport, ModelError, type ModelMessage, type ContentPart, type ToolDefinition, type ModelRequest, type ModelIdentity, type ModelStream} from '@research-assistant/agent-core/model';
import {TurnRunner, RunError, RetryWait, RunIdSource, type RunLimits} from '@research-assistant/agent-core/runner';
import {ToolRegistration, ToolRegistry, type OwnedToolRegistration} from '@research-assistant/agent-core/tool-registry';
import type {ConversationId} from '@research-assistant/agent-core/conversation';
import type {ConversationProjection} from '@research-assistant/agent-core/protocol';
import {SubmissionError, type SubmissionRecord, type SubmissionStore, type ImageMaterializer} from '@research-assistant/agent-core/submission';
import type {SteeringStore} from '@research-assistant/agent-core/steering';
import type {CompactionHooks} from '@research-assistant/agent-core/context/compaction-hooks';
import type {CompactionStrategy} from '@research-assistant/agent-core/context/compaction-strategy';
import type {ContextCheckpoint} from '@research-assistant/agent-core/context/checkpoint';
import {TokenBudgetTools} from '@research-assistant/agent-core/context/token-budget/tools';
import {encodeCanonicalJsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import {AgentCancellation, runCancellableTurnWithSamplingContext} from './cancellation.mts';
import {AgentSessionService, SessionTurnInput, type SubmissionAdmission} from './service.mts';
import {ServiceTurnSink} from './turn-sink.mts';
import type {AgentModelResolver, AgentHost} from '../ai/agent-configuration.mts';
import {AgentModelPreparationError} from '../ai/agent-configuration.mts';
import type {AppStore} from '../storage/index.mts';
import {findByChild} from './repository/subtasks.mts';
import {SqliteStopHookAudit} from './repository/stop-hook-audit.mts';
import {NativeStopRuntime, type NativeStopHandlers} from './compaction-hook-config/native.mts';
import type {StopTarget} from './stop-hook-process.mts';
import type {HookWorkspaceHandle} from './compaction-hook-factory.mts';
import {resource} from './context-session/resource-grants.mts';
import {SubmissionTools, definitions} from './source-tools.mts';
import {NativeTokenBudgetTools} from './execution/token-budget-tools.mts';
import {NativeSamplingContext} from './execution/sampling.mts';
import {messageBytes} from './execution/request-bytes.mts';
import {contextInputLimit} from './execution/context-budget.mts';
import {request} from './execution/request.mts';
import {compactHistory, compactHistorySelected} from './execution/compaction.mts';
import {compactionAttempt} from './execution/compaction/attempt.mts';
import {resetContextWindow} from './execution/compaction/reset.mts';
import {startCompaction, startConfirmedCompaction} from './execution/manual-compaction.mts';
import {runCompactSessionStart, runCompactionHook} from './execution/compaction-hooks.mts';
export type {CompactionStart} from './execution/manual-compaction.mts';
export * as resourceContext from './execution/resource-context.mts';
export type RetainedUserImages = Map<string, ContentPart[]>;
export interface RequestPreparation {compactOnly: boolean; signal: AgentCancellation; materializer: ImageMaterializer | null; toolDefinitions: readonly ToolDefinition[]; canonicalOut: ModelMessage[] | null; retainedImagesOut: RetainedUserImages}
export const sameModel = (a: ModelIdentity, b: ModelIdentity): boolean => a.providerId === b.providerId && a.modelId === b.modelId && a.revision === b.revision;
export function imageError(cause: unknown): ModelError {return new ModelError(cause instanceof SubmissionError && cause.code === 'Unavailable' ? 'Unavailable' : 'InvalidRequest');}
export async function canceled<T>(signal: AgentCancellation, operation: (signal: AbortSignal) => Promise<T>): Promise<T> {
  if (signal.isCancelled()) throw RunError.fromModel(new ModelError('Canceled')); const owner = new AbortController(); let settled = false;
  const running = operation(owner.signal); const cancellation = signal.cancelled().then(() => {if (!settled) {owner.abort(); throw RunError.fromModel(new ModelError('Canceled'));} return running;});
  try {return await Promise.race([running, cancellation]);} finally {settled = true;}
}
export function checkBudget(messages: readonly ModelMessage[], tools: readonly ToolDefinition[], limit: bigint): void {let remaining = limit; const consume = (bytes: bigint): void => {if (bytes > remaining) throw new RunError('Budget'); remaining -= bytes;}; for (const tool of tools) {consume(BigInt(Buffer.byteLength(tool.name))); consume(BigInt(Buffer.byteLength(tool.namespace ?? ''))); consume(BigInt(Buffer.byteLength(tool.description))); consume(BigInt(encodeCanonicalJsonValue(tool.parameters).length));} const bytes = messageBytes(messages); if (bytes === null) throw new RunError('Budget'); consume(bytes);}
export class NativeStopBinding {
  constructor(readonly handlers: NativeStopHandlers, readonly audit: SqliteStopHookAudit, readonly target: StopTarget) {}
  static async prepare(models: AgentModelResolver, host: AgentHost, store: AppStore, record: SubmissionRecord, workspace: HookWorkspaceHandle): Promise<NativeStopBinding | null> {let child; const guard = await store.sharedAgentConnection().lock(); try {try {child = await findByChild(guard.raw, record.conversation_id);} catch {throw new AgentModelPreparationError('Settings');}} finally {await guard.close();} const target: StopTarget = child === null ? {kind: 'stop'} : {kind: 'subagentStop', agent_id: child.child_conversation_id, agent_type: 'default', agent_transcript_path: null}; const handlers = await models.prepareStopHooks(host, record, workspace, target); return handlers === null ? null : new NativeStopBinding(handlers, new SqliteStopHookAudit(store.sharedAgentConnection()), target);}
}
class NativeIds extends RunIdSource {override nextId(): string {return randomUUID();}}
class TokioRetryWait extends RetryWait {constructor(readonly cancellation: AgentCancellation) {super();} override async wait(delayMs: bigint): Promise<void> {if (this.cancellation.isCancelled()) throw RunError.fromModel(new ModelError('Canceled')); let timer: ReturnType<typeof setTimeout> | undefined; try {await Promise.race([new Promise<void>(resolve => {timer = setTimeout(resolve, Number(delayMs));}), this.cancellation.cancelled().then(() => {throw RunError.fromModel(new ModelError('Canceled'));})]);} finally {clearTimeout(timer);}}}
export class BudgetedTransport extends ModelTransport {
  constructor(readonly inner: ModelTransport, readonly limit: bigint) {super();}
  override toolOutputHistoryPrepared() {return true;} override toolOutputPolicy() {return this.inner.toolOutputPolicy();}
  override preTurnCompaction(...args: Parameters<ModelTransport['preTurnCompaction']>) {return this.inner.preTurnCompaction(...args);}
  override prepareContextPolicy() {return this.inner.prepareContextPolicy();} override authorizeRequest(request: ModelRequest) {return this.inner.authorizeRequest(request);}
  override preparedCompactionStrategy() {return this.inner.preparedCompactionStrategy();} override supportsCompactionKind(...args: Parameters<ModelTransport['supportsCompactionKind']>) {return this.inner.supportsCompactionKind(...args);}
  override validateCompactionWindow(...args: Parameters<ModelTransport['validateCompactionWindow']>) {return this.inner.validateCompactionWindow(...args);}
  override tokenBudgetPolicy() {return this.inner.tokenBudgetPolicy();} override contextAccounting() {return this.inner.contextAccounting();} override capabilities() {return this.inner.capabilities();} override supportsNamespaceTools() {return this.inner.supportsNamespaceTools();}
  private budget(request: ModelRequest): void {try {checkBudget(request.messages, request.tools, this.limit);} catch {throw new ModelError('BudgetExceeded');} this.inner.contextAccounting()?.check(request.model, request.messages, request.tools);}
  override async startTextCompaction(request: ModelRequest): Promise<ModelStream> {this.budget(request); return this.inner.startTextCompaction(request);} override async start(request: ModelRequest): Promise<ModelStream> {this.budget(request); return this.inner.start(request);}
}
export interface ExecutionOptions {mcpOwner?: McpToolProvider | null;stopHooks: NativeStopBinding | null; compactionHooks: CompactionHooks | null; model: ModelIdentity; transport: ModelTransport; compactionStrategy: CompactionStrategy | null; hostTools: OwnedToolRegistration; systemInstructions: string; limits: RunLimits; maxOutputTokens: number; maxInputBytes: bigint}
export class AgentExecution implements AsyncDisposable {
  readonly mcpOwner:McpToolProvider|null;
  async [Symbol.asyncDispose]():Promise<void>{await this.mcpOwner?.[Symbol.asyncDispose]();}
  readonly stopHooks: NativeStopBinding | null; readonly compactionHooks: CompactionHooks | null; readonly model: ModelIdentity; readonly transport: ModelTransport; readonly compactionStrategy: CompactionStrategy | null; readonly hostTools: OwnedToolRegistration; readonly systemInstructions: string; readonly limits: RunLimits; readonly maxOutputTokens: number; readonly maxInputBytes: bigint;
  constructor(options: ExecutionOptions) {Object.assign(this, options);this.mcpOwner=options.mcpOwner?.retain()??null;}
  consumingCheckpoint(stored: ContextCheckpoint | null): ContextCheckpoint | null {if (stored === null) return null; const strategy = this.compactionStrategy; if (!strategy?.acceptsBinding(stored.binding)) throw RunError.fromModel(new ModelError('UnsupportedCapability')); return {...stored, binding: {...stored.binding, model: this.model}};}
  checkContextBudget(messages: readonly ModelMessage[], tools: readonly ToolDefinition[]): void {this.checkContextWindow(messages, tools, null);}
  checkContextWindow(messages: readonly ModelMessage[], tools: readonly ToolDefinition[], checkpoint: ContextCheckpoint | null): void {checkBudget(messages, tools, this.contextInputLimit(checkpoint)); this.transport.contextAccounting()?.checkWindow(this.model, messages, tools, checkpoint);}
  shouldCompactContext(messages: readonly ModelMessage[], tools: readonly ToolDefinition[], checkpoint: ContextCheckpoint | null): boolean {const policy = this.transport.tokenBudgetPolicy(), accounting = this.transport.contextAccounting(); if (policy !== null) {const binding = this.compactionStrategy?.binding(); if (!binding || binding.kind !== 'reset_window' || !sameModel(binding.model, this.model) || accounting === null) throw RunError.fromModel(new ModelError('UnsupportedCapability')); return policy.status(accounting, this.model, messages, tools, checkpoint).token_limit_reached;} return accounting?.shouldCompactWindow(this.model, messages, tools, checkpoint) ?? false;}
  start(service: AgentSessionService, submissions: SubmissionStore, id: ConversationId, requestId: string): Promise<SubmissionAdmission> {return this.startWithSteering(service, submissions, id, requestId, null);}
  startWithImages(service: AgentSessionService, submissions: SubmissionStore, materializer: ImageMaterializer, id: ConversationId, requestId: string): Promise<SubmissionAdmission> {return this.startWithImagesAndSteering(service, submissions, materializer, id, requestId, null);}
  startWithImagesAndSteering(service: AgentSessionService, submissions: SubmissionStore, materializer: ImageMaterializer, id: ConversationId, requestId: string, steering: SteeringStore | null): Promise<SubmissionAdmission> {return service.startSubmission(submissions, id, requestId, (record, history, signal) => this.run(service, submissions, record, history, signal, steering, materializer));}
  startWithSteering(service: AgentSessionService, submissions: SubmissionStore, id: ConversationId, requestId: string, steering: SteeringStore | null): Promise<SubmissionAdmission> {return service.startSubmission(submissions, id, requestId, (record, history, signal) => this.run(service, submissions, record, history, signal, steering, null));}
  async run(service: AgentSessionService, submissions: SubmissionStore, record: SubmissionRecord, history: ConversationProjection, signal: AgentCancellation, steering: SteeringStore | null, materializer: ImageMaterializer | null): Promise<void> {
    await using retainedMcp=this.mcpOwner?.retain()??null;
    const sink = new ServiceTurnSink(service, record.conversation_id, record.request_id), tokenBudget = NativeTokenBudgetTools.new(this, service, record, signal), budgetTools = new TokenBudgetTools(tokenBudget), sourceTools = new SubmissionTools(record); let registry;
    try {registry = ToolRegistry.fromRegistrations([this.hostTools.borrowed(), budgetTools.registration(), ToolRegistration.new(record.input.context.some(source => resource(source) !== null) ? [] : definitions(record), sourceTools)]);} catch {await sink.emit({type: 'turnFinished', turnId: record.turn_id, outcome: 'failed'}); throw RunError.fromModel(new ModelError('InvalidRequest'));}
    const canonical: ModelMessage[] = [], retainedImages: RetainedUserImages = new Map(); let prepared;
    try {if (signal.isCancelled()) throw RunError.fromModel(new ModelError('Canceled')); if (tokenBudget !== null) {try {await service.prepareTokenBudgetWindow(record.conversation_id, record.turn_id);} catch (cause) {if (cause.code === 'PersistenceDiagnostic') throw RunError.fromModel(new ModelError('PersistenceDiagnostic', cause.diagnostic)); throw new RunError('EventSink');}} prepared = await this.request(service, submissions, record, history, {compactOnly: false, signal, materializer, toolDefinitions: registry.definitions(), canonicalOut: canonical, retainedImagesOut: retainedImages});}
    catch (cause) {const error = cause as RunError; if (error.isEventSink()) throw error; const canceled = error.modelError?.code === 'Canceled', attemptId = randomUUID(); await sink.emit({type: 'phaseChanged', turnId: record.turn_id, phase: 'runningModel'}); await sink.emit({type: 'modelRequestStarted', turnId: record.turn_id, attemptId, model: record.input.model}); await sink.emit({type: 'modelRequestFailed', turnId: record.turn_id, attemptId, error: error.message, retryable: false, category: error.failureCategory()}); await sink.emit({type: 'turnFinished', turnId: record.turn_id, outcome: canceled ? 'canceled' : 'failed'}); throw error;}
    const transport = new BudgetedTransport(this.transport, this.maxInputBytes), input = steering === null ? null : new SessionTurnInput(service, steering, {conversation_id: record.conversation_id, turn_id: record.turn_id}, submissions, new Set(record.input.skill_instructions.map(prompt => prompt.identity)));
    const stopRuntime = process.platform === 'darwin' && this.stopHooks !== null ? new NativeStopRuntime(this.stopHooks.handlers, service, this.stopHooks.audit, record, signal, 'default', this.stopHooks.target) : null;
    const sampling = new NativeSamplingContext(this, service, submissions, record, signal, canonical, retainedImages, tokenBudget, stopRuntime);
    await runCancellableTurnWithSamplingContext(new TurnRunner(transport, registry, sink, new NativeIds(), this.limits), record.turn_id, prepared, signal.clone(), input, new TokioRetryWait(signal.clone()), sampling);
  }
  contextInputLimit = contextInputLimit; request = request; compactHistory = compactHistory; compactHistorySelected = compactHistorySelected; compactionAttempt = compactionAttempt; resetContextWindow = resetContextWindow; startCompaction = startCompaction; startConfirmedCompaction = startConfirmedCompaction; runCompactSessionStart = runCompactSessionStart; runCompactionHook = runCompactionHook;
}
