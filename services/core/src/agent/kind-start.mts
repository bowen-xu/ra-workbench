/** Starting a saved submission of a kind a package provides (plan 4.5, third extension
 * point; plan 5.18, third step, fifth item; original agent/reading_start.rs, c54f796):
 * confirm the same frozen submission before every request. The request names the
 * conversation, the saved submission and the scope claimed for it; the package that
 * provides the kind confirms the scope, Core confirms its own record. */
import { randomUUID } from 'node:crypto';
import { defineSerde } from '@research-assistant/workbench-backend-sdk/serde';
import { decodeJsonValue, type JsonValue } from '@research-assistant/workbench-backend-sdk/json-wire';
import { ownedValueEqual, rustTrim } from '@research-assistant/agent-core/primitives';
import { ConversationBindingSerde, type ConversationBinding } from '@research-assistant/agent-core/conversation';
import { ModelIdentitySerde, type ModelIdentity } from '@research-assistant/agent-core/protocol';
import { ModelError, ModelTransport, checkModelSignal, type ModelRequest, type ModelStream, type ToolDefinition } from '@research-assistant/agent-core/model';
import { withCallBudget, type ToolExecutor } from '@research-assistant/agent-core/runner';
import { OwnedToolRegistration } from '@research-assistant/agent-core/tool-registry';
import type { SubmissionRecord } from '@research-assistant/agent-core/submission';
import type { AppStore } from '../storage/index.mts';
import { SqlImmediateFailure } from '../data-interface/sql-immediate/types.mts';
import { AgentExecutionModeSerde, executionProfileForHost, type AgentExecutionMode, type AgentExecutionProfile } from './execution-profile.mts';
import type { AgentModelResolver } from './model.mts';
import { SqliteSubmissionStore, AppImageMaterializer } from './repository/submissions.mts';
import { SqliteSteeringStore } from './repository/steering.mts';
import { AgentSessionService, type SubmissionAdmission } from './service.mts';
import { StartResponse } from './submission-response.mts';
import { ComposedToolExecutor, RejectingToolExecutor } from './composed-tools.mts';
import * as submission from './kind-submission.mts';
import * as skillApplication from './skills/application.mts';
import { mcpRuntimeForConversation } from './child-runtime.mts';
import { startPrepared, type SessionKind, type SessionStartFailure } from './session-start.mts';
import type { GoalContinuationStarter } from './goal-continuation.mts';
import { bindingKind } from './session-kinds.mts';
import { ScopeShape, type Scope } from './kind-submission/scope.mts';

export * as status from './kind-start/status.mts';

export interface StartRequest {
  conversationId: string;
  requestId: string;
  binding: ConversationBinding;
  scope: Scope;
  contextSnapshotId: string;
  model: ModelIdentity;
  mode: AgentExecutionMode;
}
export const StartRequestSerde = defineSerde<StartRequest>({
  kind: 'struct',
  denyUnknown: true,
  fields: {
    conversationId: { shape: { kind: 'uuid' } },
    requestId: { shape: { kind: 'uuid' } },
    binding: { shape: ConversationBindingSerde.shape },
    scope: { shape: ScopeShape },
    contextSnapshotId: { shape: { kind: 'uuid' } },
    model: { shape: ModelIdentitySerde.shape },
    mode: { shape: AgentExecutionModeSerde.shape },
  },
});

export class Error extends globalThis.Error {
  constructor(readonly kind: 'UnsupportedModel' | 'ConfirmationMismatch' | 'Preparation' | 'ModelUnavailable' | 'RecoveryRequired', readonly original: submission.Error | null = null) {
    super(kind);
    this.name = 'KindStartError';
  }
  toJSON(): JsonValue {
    return {
      code: this.kind.slice(0, 1).toLowerCase() + this.kind.slice(1),
      ...(this.kind === 'Preparation' ? { reason: this.original!.toJSON() } : {}),
    };
  }
}
export const ErrorSerde = defineSerde<Error>({
  kind: 'custom',
  read() {
    throw new globalThis.Error('submission start error is serialize-only');
  },
  write(value) {
    return (value as Error).toJSON();
  },
});

export async function agentStartSubmission(store: AppStore, models: AgentModelResolver, sessions: AgentSessionService, request: StartRequest, expectedEpoch: string | null): Promise<StartResponse> {
  const admitted = expectedEpoch === null ? await start(store, models, sessions, request) : await startWithEpoch(store, models, sessions, request, expectedEpoch);
  return StartResponse.fromAdmission(request.conversationId, request.requestId, admitted);
}
export const start = (store: AppStore, models: AgentModelResolver, sessions: AgentSessionService, request: StartRequest): Promise<SubmissionAdmission> => startWithCallLimits(store, models, sessions, request, null, null);
export const startWithEpoch = (store: AppStore, models: AgentModelResolver, sessions: AgentSessionService, request: StartRequest, expectedEpoch: string | null): Promise<SubmissionAdmission> => startWithCallLimits(store, models, sessions, request, null, expectedEpoch);
export const startBounded = (store: AppStore, models: AgentModelResolver, sessions: AgentSessionService, request: StartRequest, modelCalls: bigint, toolCalls: bigint): Promise<SubmissionAdmission> => startWithCallLimits(store, models, sessions, request, [modelCalls, toolCalls], null);

async function startWithCallLimits(store: AppStore, models: AgentModelResolver, sessions: AgentSessionService, request: StartRequest, callLimits: readonly [bigint, bigint] | null, expectedEpoch: string | null, isGoalContinuationTurn = false): Promise<SubmissionAdmission> {
  // The package that provides the conversation's kind prepares and confirms the submission.
  try {
    await submission.requirePreparation(store, request);
  } catch (cause) {
    if (!(cause instanceof submission.Error))
      throw cause;
    throw new Error('Preparation', cause);
  }
  if (expectedEpoch !== null) {
    const database = store.sharedAgentConnection();
    if (!sessions.ownsData(database))
      throw new Error('RecoveryRequired');
    try {
      await database.checkCatalogEpoch(request.requestId, expectedEpoch, 'submission-start-epoch');
    } catch (cause) {
      if (cause instanceof SqlImmediateFailure) {
        throw new Error('Preparation', submission.storageError(cause));
      }
      throw new Error('RecoveryRequired');
    }
  }
  let profile;
  try {
    profile = executionProfileForHost(request.model, request.mode, 'Reading');
  } catch {
    throw new Error('UnsupportedModel');
  }
  if (callLimits !== null) {
    profile.limits = withCallBudget(profile.limits, callLimits[0], callLimits[1]);
    if (profile.limits.model_calls === 0n)
      throw new Error('UnsupportedModel');
  }
  const receipt: submission.Receipt = {
    conversationId: request.conversationId,
    requestId: request.requestId,
    binding: structuredClone(request.binding),
    scope: structuredClone(request.scope),
  };
  let record;
  try {
    record = await submission.restore(store, receipt);
  } catch (cause) {
    if (!(cause instanceof submission.Error))
      throw cause;
    throw new Error('Preparation', cause);
  }
  if (record.context_snapshot_id !== request.contextSnapshotId || !ownedValueEqual(record.input.model, request.model)) {
    throw new Error('ConfirmationMismatch');
  }
  try {
    profile = profile.withSubmissionCompaction(record.input);
  } catch {
    throw new Error('UnsupportedModel');
  }
  if (record.input.reasoningEffort !== null && !profile.capabilities.reasoningEfforts.includes(record.input.reasoningEffort)) {
    throw new Error('UnsupportedModel');
  }
  let prepared;
  try {
    prepared = await models.prepare('Reading', {
      providerId: record.input.model.providerId,
      modelId: record.input.model.modelId,
      reasoningEffort: record.input.reasoningEffort,
      serviceTier: record.input.serviceTier,
    });
  } catch {
    throw new Error('ModelUnavailable');
  }
  try {
    profile = profile.withPreparedModelLimits(prepared);
  } catch {
    throw new Error('UnsupportedModel');
  }
  let transport;
  try {
    transport = await profile.transportWithModelHistory(store, record, prepared, models, 'Reading');
  } catch {
    throw new Error('ModelUnavailable');
  }
  const startContinuationTurn: GoalContinuationStarter = async ({ previousRecord, prompt }) => {
    const nextRequestId = randomUUID();
    const nextRecord = await submission.prepare(store, models, {
      conversationId: request.conversationId,
      requestId: nextRequestId,
      binding: structuredClone(request.binding),
      scope: structuredClone(request.scope),
      text: prompt,
      userInput: [],
      model: {
        provider_id: previousRecord.input.model.providerId,
        model_id: previousRecord.input.model.modelId,
        reasoning_effort: previousRecord.input.reasoningEffort,
        service_tier: previousRecord.input.serviceTier,
      },
      sessionConfig: null,
      turnConfig: null,
    });
    await startWithCallLimits(
      store,
      models,
      sessions,
      {
        ...request,
        requestId: nextRecord.request_id,
        contextSnapshotId: nextRecord.context_snapshot_id,
      },
      callLimits,
      null,
      true,
    );
  };
  return startTransport(store, models, sessions, request, receipt, record, profile, transport, {
    startContinuationTurn,
    isGoalContinuationTurn,
  });
}
/** The turn over the transport the application prepared. Tests supply their own transport here. */
export async function startTransport(
  store: AppStore,
  models: AgentModelResolver,
  sessions: AgentSessionService,
  request: StartRequest,
  receipt: submission.Receipt,
  record: SubmissionRecord,
  profile: AgentExecutionProfile,
  transport: ModelTransport,
  continuation?: {
    readonly startContinuationTurn?: GoalContinuationStarter;
    readonly isGoalContinuationTurn?: boolean;
  },
): Promise<SubmissionAdmission> {
  await using mcpRuntime = process.platform === 'win32' ? null : await mcpRuntimeForConversation(store, sessions, request.conversationId, transport.supportsNamespaceTools());
  const fallback: ToolExecutor = mcpRuntime ?? new RejectingToolExecutor();
  let skillTools;
  try {
    skillTools = await skillApplication.tools(store, record);
  } catch {
    throw new Error('RecoveryRequired');
  }
  const extensions = composeHostTools(new RejectingToolExecutor(), skillTools, skillTools.definitions(), fallback, mcpRuntime?.definitions() ?? []);
  // The instructions are those of the package that provides the kind the conversation is bound to.
  const bound = await bindingKind(store, request.conversationId);
  const instructions = bound === null ? null : store.sessionKinds()?.instructions(bound) ?? null;
  if (instructions === null) {
    throw new Error('Preparation', new submission.Error('Unavailable'));
  }
  const kind: SessionKind = {
    host: 'Reading',
    instructions,
    executionTools: true,
    hooks: true,
    goalModeAllowedByDefault: true,
  };
  const failed = (_phase: SessionStartFailure) => new Error('RecoveryRequired');
  return startPrepared(store, models, sessions, kind, {
    record,
    profile,
    transport: new BoundTransport(store, receipt, record, transport),
    mcp: mcpRuntime,
    tools: extensions,
    ...(continuation?.startContinuationTurn !== undefined
      ? { startContinuationTurn: continuation.startContinuationTurn }
      : {}),
    isGoalContinuationTurn: continuation?.isGoalContinuationTurn === true,
  }, execution => execution.startWithImagesAndSteering(sessions, SqliteSubmissionStore.forApp(store), new AppImageMaterializer(store), request.conversationId, request.requestId, new SqliteSteeringStore(store.sharedAgentConnection())), failed);
}
// Original host contributes no private built-in source definitions; AgentExecution owns those.
export function hostToolDefinitions(): ToolDefinition[] {
  return [];
}

export function composeHostTools(child: ToolExecutor, skills: ToolExecutor, skillDefinitions: readonly ToolDefinition[], mcp: ToolExecutor, mcpDefinitions: readonly ToolDefinition[]): OwnedToolRegistration {
  const definitions = hostToolDefinitions();
  const primary = new ComposedToolExecutor(child, [...definitions], skills, skillDefinitions);
  definitions.push(...skillDefinitions);
  const combined = new ComposedToolExecutor(primary, [...definitions], mcp, mcpDefinitions);
  definitions.push(...mcpDefinitions);
  return OwnedToolRegistration.new(definitions, combined);
}

export class BoundTransport extends ModelTransport {
  constructor(readonly store: AppStore, readonly receipt: submission.Receipt, readonly record: SubmissionRecord, readonly inner: ModelTransport) {
    super();
  }
  override toolOutputPolicy() {
    return this.inner.toolOutputPolicy();
  }
  override preTurnCompaction(...args: Parameters<ModelTransport['preTurnCompaction']>) {
    return this.inner.preTurnCompaction(...args);
  }
  override prepareContextPolicy() {
    return this.inner.prepareContextPolicy();
  }
  override preparedCompactionStrategy() {
    return this.inner.preparedCompactionStrategy();
  }
  override supportsCompactionKind(...args: Parameters<ModelTransport['supportsCompactionKind']>) {
    return this.inner.supportsCompactionKind(...args);
  }
  override async validateCompactionWindow(...args: Parameters<ModelTransport['validateCompactionWindow']>) {
    await this.authorizeRequest(args[1]);
    return this.inner.validateCompactionWindow(...args);
  }
  override contextAccounting() {
    return this.inner.contextAccounting();
  }
  override capabilities() {
    return this.inner.capabilities();
  }
  override supportsNamespaceTools() {
    return this.inner.supportsNamespaceTools();
  }
  override async authorizeRequest(request: ModelRequest, signal?: AbortSignal): Promise<void> {
    checkModelSignal(signal);
    let saved;
    try {
      saved = await submission.restore(this.store, this.receipt);
    } catch {
      throw new ModelError('Unavailable');
    }
    if (!ownedValueEqual(saved, this.record) || !ownedValueEqual(request.model, this.record.input.model)) {
      throw new ModelError('InvalidRequest');
    }
  }
  override async startTextCompaction(request: ModelRequest, signal?: AbortSignal): Promise<ModelStream> {
    await this.authorizeRequest(request, signal);
    return this.inner.startTextCompaction(request, signal);
  }
  override async start(request: ModelRequest, signal?: AbortSignal): Promise<ModelStream> {
    await this.authorizeRequest(request, signal);
    return this.inner.start(request, signal);
  }
}
