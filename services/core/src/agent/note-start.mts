// Original agent/note_start.rs, c54f796: explicit saved-note confirmation through the application runner.
import { defineSerde } from '@research-assistant/workbench-backend-sdk/serde';
import type { JsonValue } from '@research-assistant/workbench-backend-sdk/json-wire';
import { ownedValueEqual } from '@research-assistant/agent-core/primitives';
import { ModelTransport, ModelError, checkModelSignal, type ModelRequest, type ModelStream, type ToolCall } from '@research-assistant/agent-core/model';
import { ModelIdentitySerde, type ModelIdentity } from '@research-assistant/agent-core/protocol';
import { RunError, ToolExecutor, withCallBudget, type ToolOutput } from '@research-assistant/agent-core/runner';
import { OwnedToolRegistration } from '@research-assistant/agent-core/tool-registry';
import type { SubmissionRecord } from '@research-assistant/agent-core/submission';
import type { AppStore } from '../storage/index.mts';
import { AgentExecutionModeSerde, executionProfile, type AgentExecutionMode, type AgentExecutionProfile } from './execution-profile.mts';
import type { AgentModelResolver } from './model.mts';
import { ComposedToolExecutor } from './composed-tools.mts';
import { Resource, type SourceReceipt } from './note-submission/source.mts';
import * as submission from './note-submission.mts';
import { SqliteSubmissionStore } from './repository/submissions.mts';
import { SqliteConversationCatalog } from './repository/catalog.mts';
import { SqliteSteeringStore } from './repository/steering.mts';
import type { AgentSessionService, SubmissionAdmission } from './service.mts';
import { StartResponse } from './submission-response.mts';
import type { CommandError, Confirmation } from './queue-contract.mts';
import * as queueAdmission from './note-queue-admission.mts';
import { mcpRuntimeForConversation } from './child-runtime.mts';
import * as noteTools from './note-tools.mts';
import { tools as applicationTools } from './skills/application.mts';
import { startPrepared, type SessionKind, type SessionStartFailure } from './session-start.mts';
import { NOTES } from './host-instructions.mts';
import { NoteChildTool, definition as childDefinition } from './note-child-tool.mts';

export interface StartRequest {
  conversationId: string;
  requestId: string;
  pageId: string;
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
    pageId: { shape: { kind: 'uuid' } },
    contextSnapshotId: { shape: { kind: 'uuid' } },
    model: { shape: ModelIdentitySerde.shape },
    mode: { shape: AgentExecutionModeSerde.shape },
  },
});

export interface SelectedStartRequest {
  receipt: SourceReceipt;
  contextSnapshotId: string;
  model: ModelIdentity;
  mode: AgentExecutionMode;
  callLimits: readonly [bigint, bigint] | null;
}

export function intoSelected(request: StartRequest): SelectedStartRequest {
  return {
    receipt: {
      conversationId: request.conversationId,
      requestId: request.requestId,
      resource: Resource.Page(request.pageId),
    },
    contextSnapshotId: request.contextSnapshotId,
    model: request.model,
    mode: request.mode,
    callLimits: null,
  };
}

export class Error extends globalThis.Error {
  constructor(readonly kind: 'UnsupportedModel' | 'ConfirmationMismatch' | 'Preparation' | 'ModelUnavailable' | 'RecoveryRequired' | 'Queue', readonly original: submission.Error | CommandError | null = null) {
    super(kind);
    this.name = 'NoteStartError';
  }
  static fromQueue(cause: unknown): Error {
    if (!(cause instanceof queueAdmission.Error))
      throw cause;
    return cause.kind === 'ConfirmationMismatch' ? new Error('ConfirmationMismatch') : cause.kind === 'Queue' ? new Error('Queue', cause.original) : new Error('RecoveryRequired');
  }
  toJSON(): JsonValue {
    return {
      code: this.kind.slice(0, 1).toLowerCase() + this.kind.slice(1),
      ...(this.kind === 'Preparation' || this.kind === 'Queue' ? { reason: this.original!.toJSON() } : {}),
    };
  }
}
export const ErrorSerde = defineSerde<Error>({
  kind: 'custom',
  read() {
    throw new globalThis.Error('note start error is serialize-only');
  },
  write(value) {
    return (value as Error).toJSON();
  },
});

export async function agentStartNoteSubmission(store: AppStore, models: AgentModelResolver, sessions: AgentSessionService, request: StartRequest): Promise<StartResponse> {
  return StartResponse.fromAdmission(request.conversationId, request.requestId, await start(store, models, sessions, request));
}
export const start = (store: AppStore, models: AgentModelResolver, sessions: AgentSessionService, request: StartRequest): Promise<SubmissionAdmission> => startSelected(store, models, sessions, intoSelected(request));
export const startBounded = (store: AppStore, models: AgentModelResolver, sessions: AgentSessionService, request: StartRequest, modelCalls: bigint, toolCalls: bigint): Promise<SubmissionAdmission> => startSelected(store, models, sessions, { ...intoSelected(request), callLimits: [modelCalls, toolCalls] });
export const startSelected = (store: AppStore, models: AgentModelResolver, sessions: AgentSessionService, request: SelectedStartRequest): Promise<SubmissionAdmission> => startSelectedInQueue(store, models, sessions, request, null);

export function startSelectedInQueue(store: AppStore, models: AgentModelResolver, sessions: AgentSessionService, request: SelectedStartRequest, queue: Confirmation | null): Promise<SubmissionAdmission> {
  return startSelectedWithResolvedProfile(store, sessions, request, queue, models, async (record, profile) => {
    let prepared;
    try {
      prepared = await models.prepare('Notes', {
        providerId: record.input.model.providerId,
        modelId: record.input.model.modelId,
        reasoningEffort: record.input.reasoningEffort,
        serviceTier: record.input.serviceTier,
      });
    } catch {
      throw new Error('ModelUnavailable');
    }
    const resolvedProfile = profile.withPreparedModelLimits(prepared);
    try {
      const transport = await resolvedProfile.transportWithModelHistory(store, record, prepared, models, 'Notes');
      return { transport, profile: resolvedProfile };
    } catch {
      throw new Error('ModelUnavailable');
    }
  });
}
export type TransportFactory = (record: SubmissionRecord, profile: AgentExecutionProfile) => Promise<ModelTransport>;
type ResolvedTransportFactory = (record: SubmissionRecord, profile: AgentExecutionProfile) => Promise<{
  readonly transport: ModelTransport;
  readonly profile: AgentExecutionProfile;
}>;
/** Only native callers supply the original factory. Credentials are not refreshed on a replayed turn. */
export function startSelectedChecked(store: AppStore, sessions: AgentSessionService, request: SelectedStartRequest, queue: Confirmation | null, models: AgentModelResolver | null, factory: TransportFactory): Promise<SubmissionAdmission> {
  return startSelectedWithResolvedProfile(store, sessions, request, queue, models, async (record, profile) => ({
    transport: await factory(record, profile.clone()),
    profile,
  }));
}

async function startSelectedWithResolvedProfile(store: AppStore, sessions: AgentSessionService, request: SelectedStartRequest, queue: Confirmation | null, models: AgentModelResolver | null, factory: ResolvedTransportFactory): Promise<SubmissionAdmission> {
  const receipt = request.receipt;
  let record;
  try {
    record = await submission.restoreSelected(store, receipt);
  } catch (cause) {
    if (!(cause instanceof submission.Error))
      throw cause;
    throw new Error('Preparation', cause);
  }
  if (record.context_snapshot_id !== request.contextSnapshotId || !ownedValueEqual(record.input.model, request.model)) {
    throw new Error('ConfirmationMismatch');
  }
  let profile;
  try {
    profile = executionProfile(record.input.model, request.mode).withSubmissionCompaction(record.input);
  } catch {
    throw new Error('UnsupportedModel');
  }
  if (request.callLimits !== null) {
    profile.limits = withCallBudget(profile.limits, request.callLimits[0], request.callLimits[1]);
    if (profile.limits.model_calls === 0n)
      throw new Error('UnsupportedModel');
  }
  if (record.input.reasoningEffort !== null && !profile.capabilities.reasoningEfforts.includes(record.input.reasoningEffort)) {
    throw new Error('UnsupportedModel');
  }
  try {
    await queueAdmission.checkOrigin(store, receipt, record, queue);
  } catch (cause) {
    throw Error.fromQueue(cause);
  }
  let history;
  try {
    history = await sessions.open(record.conversation_id);
  } catch {
    throw new Error('RecoveryRequired');
  }
  const turn = history.turn(record.turn_id);
  if (turn !== undefined) {
    if (queue !== null) {
      try {
        await queueAdmission.admit(store, receipt, record, queue);
      } catch (cause) {
        throw Error.fromQueue(cause);
      }
    }
    return {
      kind: 'AlreadyStarted',
      turn_id: record.turn_id,
      outcome: turn.outcome,
    };
  }
  const { transport, profile: resolvedProfile } = await factory(structuredClone(record), profile.clone());
  profile = resolvedProfile;
  let repeated;
  try {
    repeated = await submission.restoreSelected(store, receipt);
  } catch (cause) {
    if (!(cause instanceof submission.Error))
      throw cause;
    throw new Error('Preparation', cause);
  }
  if (!ownedValueEqual(repeated, record))
    throw new Error('ConfirmationMismatch');
  if (queue !== null) {
    try {
      await queueAdmission.admit(store, receipt, record, queue);
    } catch (cause) {
      throw Error.fromQueue(cause);
    }
  }
  await using mcp = process.platform === 'win32' ? null : await mcpRuntimeForConversation(store, sessions, receipt.conversationId, transport.supportsNamespaceTools());
  const selectedBase: ToolExecutor = receipt.resource.kind === 'page' ? new noteTools.NoteTools(store, {
    conversationId: receipt.conversationId,
    requestId: receipt.requestId,
    pageId: receipt.resource.id(),
  }, record) : new ReadOnlyNoteTools();
  const selected: ToolExecutor = models === null ? selectedBase : new NoteChildTool({
    store,
    catalog: SqliteConversationCatalog.fromAppStore(store),
    models,
    sessions,
    parentConversationId: receipt.conversationId,
    parentTurnId: record.turn_id,
    contextSnapshotId: record.context_snapshot_id,
    resource: receipt.resource,
    fallback: selectedBase,
    mcp: mcp ?? null,
    record,
  });
  const definitions = models === null ? (receipt.resource.kind === 'page' ? noteTools.definitions() : []) : [childDefinition(), ...(receipt.resource.kind === 'page' ? noteTools.definitions() : [])];
  let skills;
  try {
    skills = await applicationTools(store, record);
  } catch {
    throw new Error('RecoveryRequired');
  }
  const skillDefinitions = skills.definitions();
  const primary = new ComposedToolExecutor(selected, [...definitions], skills, skillDefinitions);
  definitions.push(...skillDefinitions);
  const mcpDefinitions = mcp?.definitions() ?? [];
  definitions.push(...mcpDefinitions);
  const tools = new ComposedToolExecutor(primary, definitions.filter(definition => !mcpDefinitions.some(mcp => mcp.name === definition.name && mcp.namespace === definition.namespace)), mcp, mcpDefinitions);
  // The host's hooks are prepared with the model resolver; a caller that supplies the transport runs without them.
  const kind: SessionKind = {
    host: 'Notes',
    instructions: NOTES,
    executionTools: true,
    hooks: models !== null,
    goalModeAllowedByDefault: false,
  };
  const failed = (_phase: SessionStartFailure) => new Error('RecoveryRequired');
  return startPrepared(store, models, sessions, kind, {
    record,
    profile,
    transport: new BoundTransport(store, receipt, record, transport),
    mcp,
    tools: OwnedToolRegistration.new(definitions, tools),
  }, execution => execution.startWithSteering(sessions, SqliteSubmissionStore.forApp(store), record.conversation_id, record.request_id, new SqliteSteeringStore(store.sharedAgentConnection())), failed);
}

export class BoundTransport extends ModelTransport {
  constructor(readonly store: AppStore, readonly receipt: SourceReceipt, readonly record: SubmissionRecord, readonly inner: ModelTransport) {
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
      saved = await submission.restoreSelected(this.store, this.receipt);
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

export class ReadOnlyNoteTools extends ToolExecutor {
  override validate(_call: ToolCall): never {
    throw new RunError('ToolRejected');
  }
  override async authorizeAndExecute(_call: ToolCall): Promise<ToolOutput> {
    throw new RunError('ToolRejected');
  }
}
// start_with_factory/start_selected_with_factory/start_selected_with_tools_factory are individually cfg(test).
