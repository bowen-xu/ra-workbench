import { randomUUID } from 'node:crypto';
import { checkModelSignal, type ModelTransport, type ToolCall } from '@research-assistant/agent-core/model';
import { hasControl, isNilUuid, rustTrim, utf8Length } from '@research-assistant/agent-core/primitives';
import type { ConversationProjection } from '@research-assistant/agent-core/protocol';
import { RunError, ToolExecutor, withCallBudget, type ToolOutput } from '@research-assistant/agent-core/runner';
import type { SubmissionInput, SubmissionRecord } from '@research-assistant/agent-core/submission';
import { validateChild } from '@research-assistant/agent-core/subtasks';
import { OwnedToolRegistration } from '@research-assistant/agent-core/tool-registry';
import { encodeCanonicalJsonValue, type JsonValue } from '@research-assistant/workbench-backend-sdk/json-wire';
import type { AgentHost, AgentModelResolver } from '../../ai/agent-configuration.mts';
import type { AppStore } from '../../storage/index.mts';
import { AsyncMutex } from '../../storage/synchronization.mts';
import { boundedSpecs, mcpRuntimeForConversation, RuntimeUnavailable, type ParentBounds } from '../child-runtime.mts';
import { ComposedToolExecutor, RejectingToolExecutor } from '../composed-tools.mts';
import { AgentExecution } from '../execution.mts';
import { executionModeForModel, executionProfileForHost, scaledResponseLimits, type AgentExecutionProfile } from '../execution-profile.mts';
import { GENERAL } from '../host-instructions.mts';
import { pluginToolRegistration } from '../plugin-tools.mts';
import { registration as resourceRegistration, registrationWithWorkspace } from '../context-session/resource-tools.mts';
import { decodeConfigurationResources, readIn as readContextConfigurationIn } from '../context-session/configuration.mts';
import { grantsWithScope } from '../context-session/resource-grants.mts';
import { WorkspaceScope } from '../workspace-resources.mts';
import { SqliteSteeringStore } from '../repository/steering.mts';
import { SqliteSubmissionStore } from '../repository/submissions.mts';
import * as subtasks from '../repository/subtasks.mts';
import type { AgentSessionService, OwnedTurn } from '../service.mts';
import { registration as applicationSkillRegistration } from '../skills/application.mts';
import type { TaskCompletion } from '../tasks.mts';
import type { FileWorkspaceHandle } from '../text-tools/index.mts';
import { decodeObject } from '../tool-arguments.mts';
import { getWebAccessPolicy } from '../web-access-policy.mts';
import { webFetchToolRegistration } from '../web-tools.mts';
import { buildNarrowedSubagentScope, SubagentScopeError } from './context-narrowing.mts';
import { defaultContextRestrictionForRole, serializeContextRestriction } from './context-restriction.mts';
import { filterToolsForSubagent, subagentRoleInstructions } from './readonly-tools.mts';
import {
  closeSubagentsInTransaction,
  getSubagentForParent,
  hasContextRestrictionColumn,
  insertSubagentInTransaction,
  listOpenSubagents,
  recordSubagentTurnFinished,
  reopenSubagentForFollowUpTurn,
  resolveConversationDepth,
} from './repository.mts';
import {
  CLOSE_AGENT_TOOL,
  CloseAgentArgsSerde,
  COLLAB_TOOL_NAMES,
  collabToolDefinitions,
  DEFAULT_SUBAGENT_MODEL_CALLS,
  DEFAULT_SUBAGENT_TOOL_CALLS,
  DEFAULT_WAIT_TIMEOUT_MS,
  LARGE_WINDOW_SUBAGENT_MAX_OUTPUT_TOKENS,
  MAX_OPEN_SUBAGENTS,
  MAX_SUBAGENT_DEPTH,
  MAX_WAIT_OUTPUT_BYTES,
  MAX_WAIT_TIMEOUT_MS,
  MIN_WAIT_TIMEOUT_MS,
  SEND_INPUT_TOOL,
  SendInputArgsSerde,
  SPAWN_AGENT_TOOL,
  SpawnAgentArgsSerde,
  SUBAGENT_MAX_RESPONSE_TOOL_CALLS,
  type CloseAgentArgs,
  type SendInputArgs,
  type SpawnAgentArgs,
  type SubagentRole,
  type WaitAgentArgs,
  WAIT_AGENT_TOOL,
  WaitAgentArgsSerde,
} from './types.mts';

export type SubagentTransportFactory = (params: {
  readonly store: AppStore;
  readonly record: SubmissionRecord;
  readonly profile: AgentExecutionProfile;
  readonly host: AgentHost;
  readonly agentType: SubagentRole;
  readonly title: string;
}) => Promise<ModelTransport>;

export interface SubagentRuntimeContext {
  readonly store: AppStore;
  readonly models: AgentModelResolver | null;
  readonly sessions: AgentSessionService;
  readonly parentRecord: SubmissionRecord;
  readonly host: AgentHost;
  readonly baseInstructions: string;
  readonly fileWorkspace?: FileWorkspaceHandle;
  readonly transportFactory?: SubagentTransportFactory;
}

const encodeJson = (value: JsonValue): string =>
  Buffer.from(encodeCanonicalJsonValue(value)).toString('utf8');

const toolSuccess = (value: JsonValue): ToolOutput => ({
  content: encodeJson(value),
  is_error: false,
});

const toolFailure = (code: string, message: string, details?: Record<string, JsonValue>): ToolOutput => ({
  content: encodeJson({
    error: message,
    code,
    ...(details ?? {}),
  }),
  is_error: true,
});

const parentAdmissionLocks = new Map<string, AsyncMutex<null>>();
function acquireParentLock(parentConversationId: string): AsyncMutex<null> {
  let lock = parentAdmissionLocks.get(parentConversationId);
  if (lock === undefined) {
    lock = new AsyncMutex(null);
    parentAdmissionLocks.set(parentConversationId, lock);
  }
  return lock;
}

/** Tracks in-flight subagent turn settlement promises so `research_wait_agent` sees committed DB state. */
const activeSubagentSettlements = new Map<string, Promise<void>>();

async function resolveSubagentParentBounds(
  store: AppStore,
  parentConversationId: string,
  parentContextSnapshotId: string,
): Promise<ParentBounds> {
  let record;
  try {
    const guard = await store.sharedAgentConnection().lock();
    try {
      record = await subtasks.findByChild(guard.raw, parentConversationId);
    } finally {
      await guard.close();
    }
  } catch {
    throw new RuntimeUnavailable();
  }
  if (record !== null) {
    if (record.status !== 'running' || record.child_context_snapshot_id !== parentContextSnapshotId) {
      throw new RuntimeUnavailable();
    }
    return {
      depth: record.depth,
      model_calls: BigInt(record.model_calls),
      tool_calls: BigInt(record.tool_calls),
    };
  }
  return {
    depth: 0,
    model_calls: DEFAULT_SUBAGENT_MODEL_CALLS,
    tool_calls: DEFAULT_SUBAGENT_TOOL_CALLS,
  };
}

function parseRole(raw: string | null): SubagentRole {
  if (raw === null || raw === 'explorer') {
    return 'explorer';
  }
  if (raw === 'worker' || raw === 'default') {
    return raw;
  }
  throw new RunError('ToolArguments', 'agentType must be one of "explorer", "worker", or "default".');
}

function validateUuidString(value: string, fieldName: string): string {
  const trimmed = rustTrim(value).toLowerCase();
  if (
    !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u.test(trimmed) ||
    isNilUuid(trimmed)
  ) {
    throw new RunError('ToolArguments', `${fieldName} must be a valid non-nil UUID.`);
  }
  return trimmed;
}

export function extractLatestTurnSnapshot(projection: ConversationProjection): {
  readonly status: 'running' | 'completed' | 'failed' | 'canceled';
  readonly modelCalls: number;
  readonly toolCalls: number;
  readonly output: string | null;
  readonly error: string | null;
} {
  const turnIds = projection.turnOrder();
  if (turnIds.length === 0) {
    return { status: 'running', modelCalls: 0, toolCalls: 0, output: null, error: null };
  }
  const latestTurnId = turnIds[turnIds.length - 1]!;
  const turn = projection.turn(latestTurnId);
  if (turn === undefined) {
    return { status: 'running', modelCalls: 0, toolCalls: 0, output: null, error: null };
  }
  const modelCalls = turn.attemptOrder.length;
  let toolCalls = 0;
  let lastToolResultIdx = -1;
  for (let idx = 0; idx < turn.itemOrder.length; idx++) {
    const item = turn.items.get(turn.itemOrder[idx]!);
    if (!item) continue;
    if (item.kind.type === 'toolCall') {
      toolCalls++;
    } else if (item.kind.type === 'toolResult') {
      lastToolResultIdx = idx;
    }
  }

  const collectMessagesFrom = (startIndex: number): string[] => {
    const parts: string[] = [];
    for (let idx = startIndex; idx < turn.itemOrder.length; idx++) {
      const item = turn.items.get(turn.itemOrder[idx]!);
      if (item && item.kind.type === 'assistantMessage' && item.text.trim() !== '') {
        parts.push(item.text.trim());
      }
    }
    return parts;
  };

  let finalParts = collectMessagesFrom(lastToolResultIdx + 1);
  if (finalParts.length === 0) {
    finalParts = collectMessagesFrom(0);
  }
  const output = finalParts.length > 0 ? finalParts.join('\n\n') : null;
  const status: 'running' | 'completed' | 'failed' | 'canceled' =
    turn.outcome === null ? 'running' : turn.outcome === 'interrupted' ? 'canceled' : turn.outcome;
  const error = turn.failure !== null ? turn.failure[0] : null;

  return { status, modelCalls, toolCalls, output, error };
}

function truncateUtf8(text: string, maxBytes: number): { readonly text: string; readonly truncated: boolean } {
  if (Buffer.byteLength(text, 'utf8') <= maxBytes) {
    return { text, truncated: false };
  }
  const suffix = '\n...[output truncated to fit wait batch budget; query this single agentId with research_wait_agent or research_send_input for more detail]...';
  const targetBytes = Math.max(256, maxBytes - Buffer.byteLength(suffix, 'utf8'));
  const buf = Buffer.from(text, 'utf8');
  let sliceEnd = targetBytes;
  while (sliceEnd > 0 && (buf[sliceEnd]! & 0b1100_0000) === 0b1000_0000) {
    sliceEnd--;
  }
  return {
    text: buf.subarray(0, sliceEnd).toString('utf8') + suffix,
    truncated: true,
  };
}

export class SubagentTools extends ToolExecutor {
  constructor(private readonly ctx: SubagentRuntimeContext) {
    super();
  }

  override supportsParallel(call: ToolCall): boolean {
    return (
      call.namespace === null &&
      (call.name === SPAWN_AGENT_TOOL ||
        call.name === WAIT_AGENT_TOOL ||
        call.name === CLOSE_AGENT_TOOL)
    );
  }

  override cancellationSafeToDrop(call: ToolCall): boolean {
    return call.namespace === null && call.name === WAIT_AGENT_TOOL;
  }

  override requiresResultReceipt(call: ToolCall): boolean {
    return !(call.namespace === null && COLLAB_TOOL_NAMES.has(call.name));
  }

  override validate(call: ToolCall): void {
    if (call.namespace !== null || !COLLAB_TOOL_NAMES.has(call.name)) {
      throw new RunError('ToolNotFound');
    }
    if (call.name === SPAWN_AGENT_TOOL) {
      const args = decodeObject(
        call.arguments,
        'Provide required title and message, plus optional agentType ("explorer"|"worker"|"default"), forkContext, and focus; no extra fields.',
        SpawnAgentArgsSerde,
      );
      if (rustTrim(args.title) === '' || utf8Length(args.title) > 480n || hasControl(args.title)) {
        throw new RunError('ToolArguments', 'title must be a non-empty single-line label without control characters.');
      }
      if (rustTrim(args.message) === '' || utf8Length(args.message) > 131072n) {
        throw new RunError('ToolArguments', 'message must be a non-empty instruction string.');
      }
      parseRole(args.agentType);
      return;
    }
    if (call.name === WAIT_AGENT_TOOL) {
      const args = decodeObject(
        call.arguments,
        'Provide ids (1–16 subagent UUIDs) and optional timeoutMs (1000–300000); no extra fields.',
        WaitAgentArgsSerde,
      );
      if (args.ids.length === 0 || args.ids.length > 16) {
        throw new RunError('ToolArguments', 'ids must contain between 1 and 16 subagent UUIDs.');
      }
      for (const id of args.ids) {
        validateUuidString(id, 'ids[]');
      }
      if (
        args.timeoutMs !== null &&
        (args.timeoutMs < MIN_WAIT_TIMEOUT_MS || args.timeoutMs > MAX_WAIT_TIMEOUT_MS)
      ) {
        throw new RunError(
          'ToolArguments',
          `timeoutMs must be between ${MIN_WAIT_TIMEOUT_MS} and ${MAX_WAIT_TIMEOUT_MS}.`,
        );
      }
      return;
    }
    if (call.name === SEND_INPUT_TOOL) {
      const args = decodeObject(
        call.arguments,
        'Provide required agentId and message, plus optional interrupt boolean; no extra fields.',
        SendInputArgsSerde,
      );
      validateUuidString(args.agentId, 'agentId');
      if (rustTrim(args.message) === '' || utf8Length(args.message) > 131072n) {
        throw new RunError('ToolArguments', 'message must be a non-empty string.');
      }
      return;
    }
    if (call.name === CLOSE_AGENT_TOOL) {
      const args = decodeObject(
        call.arguments,
        'Provide agentId or ids (1–16 subagent UUIDs); no extra fields.',
        CloseAgentArgsSerde,
      );
      const targets = this.collectCloseIds(args);
      if (targets.length === 0 || targets.length > 16) {
        throw new RunError('ToolArguments', 'Provide agentId or ids with 1 to 16 subagent UUIDs.');
      }
      return;
    }
  }

  private collectCloseIds(args: CloseAgentArgs): string[] {
    const out: string[] = [];
    if (args.agentId !== null) {
      out.push(validateUuidString(args.agentId, 'agentId'));
    }
    if (args.ids !== null) {
      for (const raw of args.ids) {
        const normalized = validateUuidString(raw, 'ids[]');
        if (!out.includes(normalized)) {
          out.push(normalized);
        }
      }
    }
    return out;
  }

  override async authorizeAndExecute(call: ToolCall, signal?: AbortSignal): Promise<ToolOutput> {
    checkModelSignal(signal);
    this.validate(call);

    if (call.name === SPAWN_AGENT_TOOL) {
      const args = decodeObject(call.arguments, 'Invalid research_spawn_agent arguments.', SpawnAgentArgsSerde);
      return this.executeSpawn(call, args, signal);
    }
    if (call.name === WAIT_AGENT_TOOL) {
      const args = decodeObject(call.arguments, 'Invalid research_wait_agent arguments.', WaitAgentArgsSerde);
      return this.executeWait(args, signal);
    }
    if (call.name === SEND_INPUT_TOOL) {
      const args = decodeObject(call.arguments, 'Invalid research_send_input arguments.', SendInputArgsSerde);
      return this.executeSendInput(args, signal);
    }
    if (call.name === CLOSE_AGENT_TOOL) {
      const args = decodeObject(call.arguments, 'Invalid research_close_agent arguments.', CloseAgentArgsSerde);
      return this.executeClose(args, signal);
    }
    throw new RunError('ToolNotFound');
  }

  private async prepareChildProfileAndTransport(
    childRecord: SubmissionRecord,
    agentType: SubagentRole,
    title: string,
    childModelCalls: bigint,
    childToolCalls: bigint,
  ): Promise<{ readonly profile: AgentExecutionProfile; readonly transport: ModelTransport }> {
    const host: AgentHost = agentType === 'explorer' ? 'General' : this.ctx.host;
    let profile = executionProfileForHost(
      childRecord.input.model,
      executionModeForModel(childRecord.input.model, childRecord.input.reasoningEffort),
      host,
    ).withSubmissionCompaction(childRecord.input);
    const budgetedLimits = withCallBudget(profile.limits, childModelCalls, childToolCalls);
    profile.limits = {
      ...budgetedLimits,
      response: {
        ...budgetedLimits.response,
        toolCalls:
          budgetedLimits.response.toolCalls > SUBAGENT_MAX_RESPONSE_TOOL_CALLS
            ? budgetedLimits.response.toolCalls
            : SUBAGENT_MAX_RESPONSE_TOOL_CALLS,
      },
    };

    if (this.ctx.transportFactory !== undefined) {
      const transport = await this.ctx.transportFactory({
        store: this.ctx.store,
        record: childRecord,
        profile,
        host,
        agentType,
        title,
      });
      return { profile, transport };
    }

    if (this.ctx.models === null) {
      throw new Error('Model resolver is unavailable for subagent execution.');
    }

    const preparedModel = await this.ctx.models.prepare(host, {
      providerId: childRecord.input.model.providerId,
      modelId: childRecord.input.model.modelId,
      reasoningEffort: childRecord.input.reasoningEffort,
      serviceTier: childRecord.input.serviceTier,
    });
    profile = profile.withPreparedModelLimits(preparedModel);
    const windowTokens = preparedModel.contextWindowTokens();
    if (
      preparedModel.outputTokenLimit() === null
      && (windowTokens === null || windowTokens > 32768n)
      && profile.max_output_tokens < LARGE_WINDOW_SUBAGENT_MAX_OUTPUT_TOKENS
    ) {
      profile.max_output_tokens = LARGE_WINDOW_SUBAGENT_MAX_OUTPUT_TOKENS;
      profile.limits = {
        ...profile.limits,
        response: scaledResponseLimits(profile.limits.response, profile.max_output_tokens),
      };
    }
    const transport = await profile.transportWithModelHistory(
      this.ctx.store,
      childRecord,
      preparedModel,
      this.ctx.models,
      host,
    );
    return { profile, transport };
  }

  private async startSubagentTurn(params: {
    readonly agentId: string;
    readonly childRecord: SubmissionRecord;
    readonly agentType: SubagentRole;
    readonly title: string;
    readonly childModelCalls: bigint;
    readonly childToolCalls: bigint;
  }): Promise<OwnedTurn> {
    const { agentId, childRecord, agentType, title, childModelCalls, childToolCalls } = params;
    const { store, sessions } = this.ctx;
    const { profile, transport } = await this.prepareChildProfileAndTransport(
      childRecord,
      agentType,
      title,
      childModelCalls,
      childToolCalls,
    );

    const mcp =
      agentType === 'explorer'
        ? null
        : await mcpRuntimeForConversation(store, sessions, agentId, transport.supportsNamespaceTools());
    let tools =
      mcp === null
        ? OwnedToolRegistration.new([], new RejectingToolExecutor())
        : OwnedToolRegistration.new(mcp.definitions(), mcp);
    tools = await applicationSkillRegistration(store, childRecord, tools);
    tools =
      this.ctx.fileWorkspace === undefined || agentType === 'explorer'
        ? await resourceRegistration(store, childRecord, tools)
        : await registrationWithWorkspace(store, childRecord, tools, this.ctx.fileWorkspace);
    tools = await pluginToolRegistration(store, tools, {
      store,
      conversationId: childRecord.conversation_id,
      rootConversationId: this.ctx.parentRecord.conversation_id,
      sourceSubagentTitle: title,
      submissionRequestId: childRecord.request_id,
      submissionRecord: childRecord,
      readonlyOnly: agentType === 'explorer',
      onPhaseChange: async phase => {
        await sessions.commitPayload(childRecord.conversation_id, childRecord.request_id, {
          type: 'phaseChanged',
          turnId: childRecord.turn_id,
          phase,
        });
      },
    });
    const webAccessPolicy = await getWebAccessPolicy(store, this.ctx.parentRecord.conversation_id);
    if (webAccessPolicy.effectiveEnabled) {
      tools = webFetchToolRegistration(tools);
    }
    tools = filterToolsForSubagent(tools, agentType);

    const baseInstructions = agentType === 'explorer' ? GENERAL : this.ctx.baseInstructions;
    const systemInstructions = baseInstructions + subagentRoleInstructions(agentType, title);
    const compactionStrategy = profile.compactionStrategy(transport);

    await using execution = new AgentExecution({
      mcpOwner: mcp,
      stopHooks: null,
      goalStopHooks: null,
      compactionHooks: null,
      compactionStrategy,
      model: childRecord.input.model,
      transport,
      hostTools: tools,
      systemInstructions,
      limits: profile.limits,
      maxOutputTokens: profile.max_output_tokens,
      maxInputBytes: profile.max_input_bytes,
      webSearchMode: webAccessPolicy.effectiveEnabled ? 'live' : 'disabled',
    });

    const admission = await execution.startWithSteering(
      sessions,
      SqliteSubmissionStore.forApp(store),
      agentId,
      childRecord.request_id,
      new SqliteSteeringStore(store.sharedAgentConnection()),
    );
    if (admission.kind !== 'Started') {
      throw new Error('Failed to admit subagent turn.');
    }
    const owned = admission.owned;
    sessions.tasks().linkChild(this.ctx.parentRecord.conversation_id, agentId);

    const settlement = (async () => {
      let completion: TaskCompletion = 'RecoveryRequired';
      try {
        completion = await owned.task.wait();
      } catch {
        completion = 'RecoveryRequired';
      }
      const status: subtasks.Status =
        completion === 'Completed'
          ? 'completed'
          : completion === 'Canceled'
            ? 'canceled'
            : completion === 'Failed'
              ? 'failed'
              : 'recovery_required';
      let modelCallsUsed = 0;
      let toolCallsUsed = 0;
      let summaryText: string | null = null;
      try {
        const projection = await sessions.open(agentId);
        const snap = extractLatestTurnSnapshot(projection);
        modelCallsUsed = snap.modelCalls;
        toolCallsUsed = snap.toolCalls;
        summaryText = snap.output;
      } catch { }
      try {
        const guard = await store.sharedAgentConnection().lock();
        try {
          await recordSubagentTurnFinished(
            guard.raw,
            agentId,
            status,
            modelCallsUsed,
            toolCallsUsed,
            summaryText,
          );
        } finally {
          await guard.close();
        }
        store.notifyAgentSubtasksChanged(this.ctx.parentRecord.conversation_id);
      } catch { }
    })().finally(() => {
      if (activeSubagentSettlements.get(agentId) === settlement) {
        activeSubagentSettlements.delete(agentId);
      }
    });
    activeSubagentSettlements.set(agentId, settlement);
    return owned;
  }

  private async executeSpawn(
    call: ToolCall,
    args: SpawnAgentArgs,
    signal?: AbortSignal,
  ): Promise<ToolOutput> {
    const { store, sessions, parentRecord } = this.ctx;
    const parentConversationId = parentRecord.conversation_id;
    if (!sessions.tasks().hasActive(parentConversationId)) {
      return toolFailure('parent_not_active', 'Parent conversation turn is no longer active.');
    }

    const agentType = parseRole(args.agentType);
    const title = rustTrim(args.title).slice(0, 160);

    // Prepare narrowed context and optional PDF slice preloading outside the admission mutex so parallel spawns read concurrently.
    let narrowed;
    try {
      narrowed = await buildNarrowedSubagentScope({
        store,
        sessions,
        parentRecord,
        agentType,
        message: args.message,
        forkContext: args.forkContext,
        focus: args.focus,
        ...(signal !== undefined ? { signal } : {}),
      });
    } catch (cause) {
      checkModelSignal(signal);
      if (cause instanceof SubagentScopeError) {
        return toolFailure('invalid_focus_scope', cause.message);
      }
      return toolFailure('scope_preparation_failed', cause instanceof Error ? cause.message : String(cause));
    }
    checkModelSignal(signal);

    const lock = acquireParentLock(parentConversationId);
    const lockGuard = await lock.acquire(signal);
    try {
      checkModelSignal(signal);

      // Check depth & open slot cap (`max_threads = 6`).
      let openRows;
      let parentDepth = 0;
      {
        const guard = await store.sharedAgentConnection().lock();
        try {
          parentDepth = await resolveConversationDepth(guard.raw, parentConversationId);
          openRows = await listOpenSubagents(guard.raw, parentConversationId);
        } finally {
          await guard.close();
        }
      }
      if (parentDepth >= MAX_SUBAGENT_DEPTH) {
        return toolFailure(
          'max_depth_exceeded',
          `Subagent nesting depth limit (${MAX_SUBAGENT_DEPTH}) reached; subagents cannot spawn further subagents.`,
        );
      }
      if (openRows.length >= MAX_OPEN_SUBAGENTS) {
        return toolFailure(
          'max_threads_reached',
          `Maximum concurrent open subagents (${MAX_OPEN_SUBAGENTS}) reached for this conversation. Call research_wait_agent and research_close_agent on finished subagents before spawning the next wave.`,
          {
            maxOpenSlots: MAX_OPEN_SUBAGENTS,
            openAgents: openRows.map(row => ({
              agentId: row.conversationId,
              title: row.title,
              agentType: row.agentType,
            })),
          },
        );
      }

      const agentId = randomUUID();
      const requestId = randomUUID();
      const bounds = await resolveSubagentParentBounds(
        store,
        parentConversationId,
        parentRecord.context_snapshot_id,
      );
      const childModelCalls =
        DEFAULT_SUBAGENT_MODEL_CALLS < bounds.model_calls ? DEFAULT_SUBAGENT_MODEL_CALLS : bounds.model_calls;
      const childToolCalls =
        DEFAULT_SUBAGENT_TOOL_CALLS < bounds.tool_calls ? DEFAULT_SUBAGENT_TOOL_CALLS : bounds.tool_calls;

      const approvedMcp =
        agentType === 'explorer'
          ? new Set<string>()
          : await (async () => {
              await using mcp = await mcpRuntimeForConversation(store, sessions, parentConversationId);
              return mcp?.approvedServers() ?? new Set<string>();
            })();

      const childInput: SubmissionInput = {
        ...structuredClone(parentRecord.input),
        text: narrowed.augmentedPrompt,
        userInput: [],
        skillInstructions: agentType === 'explorer' ? [] : structuredClone(parentRecord.input.skillInstructions),
        skills: agentType === 'explorer' ? [] : structuredClone(parentRecord.input.skills),
        context: narrowed.context,
      };

      // Reserve a synthetic child_context_snapshot_id placeholder only AFTER creating conversation + submission atomically.
      // Note: SqliteSubmissionStore.put requires the conversation row in agent_conversations to exist first.
      {
        const guard = await store.sharedAgentConnection().lock();
        try {
          await guard.raw.run(
            'INSERT INTO agent_conversations(id, title, archived) VALUES (?1, ?2, 0)',
            [agentId, title],
          );
        } finally {
          await guard.close();
        }
      }

      let childRecord: SubmissionRecord;
      try {
        childRecord = await SqliteSubmissionStore.forApp(store).put(agentId, requestId, childInput);
      } catch (cause) {
        const guard = await store.sharedAgentConnection().lock();
        try {
          await guard.raw.run('DELETE FROM agent_conversations WHERE id = ?1', [agentId]);
        } finally {
          await guard.close();
        }
        return toolFailure('submission_failed', cause instanceof Error ? cause.message : 'Failed to create subagent submission.');
      }

      const [parentSpec, childSpec] = boundedSpecs({
        parent_conversation_id: parentConversationId,
        child_conversation_id: agentId,
        parent_context_snapshot_id: parentRecord.context_snapshot_id,
        child_context_snapshot_id: childRecord.context_snapshot_id,
        parent_depth: bounds.depth,
        parent_model_calls: bounds.model_calls,
        parent_tool_calls: bounds.tool_calls,
        child_model_calls: childModelCalls,
        child_tool_calls: childToolCalls,
        parent_approved_servers: approvedMcp,
        child_approved_servers: approvedMcp,
      });
      validateChild(parentSpec, childSpec);

      {
        const guard = await store.sharedAgentConnection().lock();
        try {
          await guard.raw.exec('BEGIN IMMEDIATE');
          try {
            await subtasks.insert(guard.raw, childSpec);
            const hasBindings = await guard.raw.get<{ readonly present: number | bigint }>(
              "SELECT EXISTS(SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'agent_subagent_bindings') AS present",
            );
            if (hasBindings?.present === 1 || hasBindings?.present === 1n) {
              const restrictionJson = serializeContextRestriction(defaultContextRestrictionForRole(agentType));
              if (await hasContextRestrictionColumn(guard.raw)) {
                await guard.raw.run(
                  `INSERT INTO agent_subagent_bindings(
                     conversation_id, parent_conversation_id, parent_turn_id, call_id, title, agent_type, focus_label, context_restriction_json
                   ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)`,
                  [
                    agentId,
                    parentConversationId,
                    parentRecord.turn_id,
                    call.callId,
                    title,
                    agentType,
                    narrowed.focusLabel,
                    restrictionJson,
                  ],
                );
              } else {
                await guard.raw.run(
                  `INSERT INTO agent_subagent_bindings(
                     conversation_id, parent_conversation_id, parent_turn_id, call_id, title, agent_type, focus_label
                   ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)`,
                  [
                    agentId,
                    parentConversationId,
                    parentRecord.turn_id,
                    call.callId,
                    title,
                    agentType,
                    narrowed.focusLabel,
                  ],
                );
              }
            }
            await guard.raw.exec('COMMIT');
          } catch (inner) {
            if (guard.raw.inTransaction) {
              await guard.raw.exec('ROLLBACK');
            }
            throw inner;
          }
        } finally {
          await guard.close();
        }
      }
      // Keep insertSubagentInTransaction referenced for direct repository consumers/tests.
      void insertSubagentInTransaction;
      store.notifyAgentSubtasksChanged(parentConversationId);

      try {
        await this.startSubagentTurn({
          agentId,
          childRecord,
          agentType,
          title,
          childModelCalls,
          childToolCalls,
        });
      } catch (cause) {
        const guard = await store.sharedAgentConnection().lock();
        try {
          await recordSubagentTurnFinished(guard.raw, agentId, 'failed', 0, 0, null);
          await closeSubagentsInTransaction(guard.raw, parentConversationId, [agentId]);
        } finally {
          await guard.close();
        }
        store.notifyAgentSubtasksChanged(parentConversationId);
        return toolFailure(
          'subagent_start_failed',
          cause instanceof Error ? cause.message : 'Failed to start subagent execution.',
        );
      }

      return toolSuccess({
        agentId,
        title,
        agentType,
        status: 'running',
        focusSummary: narrowed.focusLabel,
        openSlotsUsed: openRows.length + 1,
        maxOpenSlots: MAX_OPEN_SUBAGENTS,
      });
    } finally {
      lockGuard.release();
    }
  }

  private async hasParentPendingSteer(): Promise<boolean> {
    try {
      const steering = new SqliteSteeringStore(this.ctx.store.sharedAgentConnection());
      const pending = await steering.pending(
        {
          conversation_id: this.ctx.parentRecord.conversation_id,
          turn_id: this.ctx.parentRecord.turn_id,
        },
        false,
      );
      return pending.length > 0;
    } catch {
      return false;
    }
  }

  private async waitForSingleAgent(agentId: string, signal?: AbortSignal): Promise<void> {
    const settlement = activeSubagentSettlements.get(agentId);
    if (settlement !== undefined) {
      if (signal === undefined) {
        await settlement;
      } else {
        await Promise.race([
          settlement,
          new Promise<never>((_, reject) => {
            if (signal.aborted) {
              reject(signal.reason);
              return;
            }
            signal.addEventListener('abort', () => reject(signal.reason), { once: true });
          }),
        ]);
      }
      return;
    }
    const activeEntry = this.ctx.sessions.tasks().state.tasks.get(agentId);
    if (activeEntry !== undefined && !activeEntry.finished) {
      await activeEntry.wait(signal);
    }
  }

  private async executeWait(args: WaitAgentArgs, signal?: AbortSignal): Promise<ToolOutput> {
    const { store, sessions, parentRecord } = this.ctx;
    const parentConversationId = parentRecord.conversation_id;
    const uniqueIds: string[] = [];
    for (const raw of args.ids) {
      const normalized = validateUuidString(raw, 'ids[]');
      if (!uniqueIds.includes(normalized)) {
        uniqueIds.push(normalized);
      }
    }

    const bindings = new Map<string, Awaited<ReturnType<typeof getSubagentForParent>>>();
    {
      const guard = await store.sharedAgentConnection().lock();
      try {
        for (const id of uniqueIds) {
          const row = await getSubagentForParent(guard.raw, parentConversationId, id);
          if (row === null) {
            const legacy = await subtasks.findByChild(guard.raw, id);
            if (legacy === null || legacy.parent_conversation_id !== parentConversationId) {
              return toolFailure('unknown_agent', `Subagent ${id} does not belong to this conversation.`);
            }
          }
          bindings.set(id, row);
        }
      } finally {
        await guard.close();
      }
    }

    const timeoutMs = Number(args.timeoutMs ?? DEFAULT_WAIT_TIMEOUT_MS);
    const waitController = new AbortController();
    const onParentAbort = () => waitController.abort(signal?.reason);
    if (signal !== undefined) {
      if (signal.aborted) {
        checkModelSignal(signal);
      }
      signal.addEventListener('abort', onParentAbort, { once: true });
    }

    let timedOut = false;
    let interruptedByUserInput = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let steerInterval: ReturnType<typeof setInterval> | undefined;

    try {
      const allDone = Promise.all(
        uniqueIds.map(id => this.waitForSingleAgent(id, waitController.signal)),
      ).then(() => 'done' as const);

      const timeoutRace = new Promise<'timeout'>(resolve => {
        timer = setTimeout(() => {
          timedOut = true;
          resolve('timeout');
        }, timeoutMs);
        timer.unref?.();
      });

      const steerRace = new Promise<'steer'>(resolve => {
        steerInterval = setInterval(() => {
          void this.hasParentPendingSteer().then(hasPending => {
            if (hasPending) {
              interruptedByUserInput = true;
              resolve('steer');
            }
          });
        }, 400);
        steerInterval.unref?.();
      });

      await Promise.race([allDone, timeoutRace, steerRace]);
    } catch (cause) {
      checkModelSignal(signal);
      throw cause;
    } finally {
      if (timer !== undefined) clearTimeout(timer);
      if (steerInterval !== undefined) clearInterval(steerInterval);
      signal?.removeEventListener('abort', onParentAbort);
      waitController.abort();
    }
    checkModelSignal(signal);

    const snapshots: {
      readonly id: string;
      readonly binding: Awaited<ReturnType<typeof getSubagentForParent>>;
      readonly status: string;
      readonly modelCalls: number;
      readonly toolCalls: number;
      readonly output: string | null;
      readonly error: string | null;
      readonly byteLength: number;
    }[] = [];

    for (const id of uniqueIds) {
      const binding = bindings.get(id) ?? null;
      const stillActive = sessions.tasks().hasActive(id);
      let status: string = stillActive ? 'running' : 'completed';
      let modelCalls = 0;
      let toolCalls = 0;
      let output: string | null = null;
      let error: string | null = null;

      try {
        const projection = await sessions.open(id);
        const snap = extractLatestTurnSnapshot(projection);
        status = stillActive ? 'running' : snap.status;
        modelCalls = snap.modelCalls;
        toolCalls = snap.toolCalls;
        output = snap.output;
        error = snap.error;
      } catch {
        const guard = await store.sharedAgentConnection().lock();
        try {
          const row = await subtasks.findByChild(guard.raw, id);
          if (row !== null) {
            status = row.status;
            modelCalls = row.model_calls;
            toolCalls = row.tool_calls;
          }
        } finally {
          await guard.close();
        }
      }

      snapshots.push({
        id,
        binding,
        status,
        modelCalls,
        toolCalls,
        output,
        error,
        byteLength: output !== null ? Buffer.byteLength(output, 'utf8') : 0,
      });
    }

    // Water-filling dynamic byte budget allocation: short outputs donate unused bytes to longer dossiers.
    const perAgentBudgets = new Array<number>(snapshots.length).fill(0);
    const totalBytes = snapshots.reduce((sum, item) => sum + item.byteLength, 0);
    if (totalBytes <= MAX_WAIT_OUTPUT_BYTES) {
      for (let i = 0; i < snapshots.length; i += 1) {
        perAgentBudgets[i] = snapshots[i]!.byteLength;
      }
    } else {
      const order = snapshots
        .map((item, idx) => ({ idx, len: item.byteLength }))
        .sort((a, b) => a.len - b.len);
      let remainingBudget = MAX_WAIT_OUTPUT_BYTES;
      let remainingCount = snapshots.length;
      for (const entry of order) {
        const fairShare = Math.max(2048, Math.floor(remainingBudget / remainingCount));
        const granted = Math.min(entry.len, fairShare);
        perAgentBudgets[entry.idx] = granted;
        remainingBudget = Math.max(0, remainingBudget - granted);
        remainingCount -= 1;
      }
    }

    const agents: JsonValue[] = [];
    for (let i = 0; i < snapshots.length; i += 1) {
      const snap = snapshots[i]!;
      const budget = perAgentBudgets[i]!;
      let boundedOutput: string | null = null;
      let truncated = false;
      if (snap.output !== null) {
        const res = truncateUtf8(snap.output, Math.max(2048, budget));
        boundedOutput = res.text;
        truncated = res.truncated;
      }

      agents.push({
        agentId: snap.id,
        title: snap.binding?.title ?? 'Subagent',
        agentType: snap.binding?.agentType ?? 'explorer',
        ...(snap.binding?.focusLabel != null ? { focusSummary: snap.binding.focusLabel } : {}),
        status: snap.status,
        modelCalls: snap.modelCalls,
        toolCalls: snap.toolCalls,
        output: boundedOutput,
        ...(truncated ? { truncated: true, fullOutputChars: [...(snap.output ?? '')].length } : {}),
        ...(snap.error !== null ? { error: snap.error } : {}),
      });
    }

    return toolSuccess({
      timedOut,
      interruptedByUserInput,
      agents,
    });
  }

  private async executeSendInput(args: SendInputArgs, signal?: AbortSignal): Promise<ToolOutput> {
    const { store, sessions, parentRecord } = this.ctx;
    const parentConversationId = parentRecord.conversation_id;
    const agentId = validateUuidString(args.agentId, 'agentId');

    let binding;
    {
      const guard = await store.sharedAgentConnection().lock();
      try {
        binding = await getSubagentForParent(guard.raw, parentConversationId, agentId);
      } finally {
        await guard.close();
      }
    }
    if (binding === null) {
      return toolFailure('unknown_agent', `Subagent ${agentId} does not belong to this conversation.`);
    }
    if (binding.closedAt !== null) {
      return toolFailure(
        'agent_closed',
        `Subagent ${agentId} has already been closed. Spawn a new subagent with research_spawn_agent.`,
      );
    }

    const activeEntry = sessions.tasks().state.tasks.get(agentId);
    if (activeEntry !== undefined && !activeEntry.finished) {
      if (!args.interrupt) {
        try {
          const projection = await sessions.open(agentId);
          const activeTurnId = projection.activeTurn();
          if (activeTurnId !== null) {
            const steering = new SqliteSteeringStore(store.sharedAgentConnection());
            await steering.enqueue({
              scope: { conversation_id: agentId, turn_id: activeTurnId },
              input_id: randomUUID(),
              text: args.message.trim(),
              user_input: [],
              skill_instructions: [],
            });
            return toolSuccess({
              agentId,
              title: binding.title,
              status: 'running',
              turnId: activeTurnId,
              delivery: 'steered',
            });
          }
        } catch {
          // Fall through to starting a new turn after waiting for the current one to settle.
        }
      } else {
        sessions.tasks().cancel(agentId, activeEntry.runId);
      }
      await this.waitForSingleAgent(agentId, signal);
    }
    checkModelSignal(signal);

    const submissions = SqliteSubmissionStore.forApp(store);
    let previousRecord: SubmissionRecord;
    try {
      previousRecord = await submissions.latestForConversation(agentId);
    } catch {
      return toolFailure('history_unavailable', 'Unable to load previous submission state for subagent.');
    }

    let refreshedContext = previousRecord.input.context;
    try {
      const guard = await store.connection();
      try {
        const parentRow = await guard.raw.get<{ readonly present: number | bigint }>(
          'SELECT EXISTS(SELECT 1 FROM agent_context_configurations WHERE conversation_id = ?1) AS present',
          [parentConversationId],
        );
        if (parentRow !== undefined && (parentRow.present === 1 || parentRow.present === 1n)) {
          const liveConfig = await readContextConfigurationIn(guard.raw, agentId);
          if (liveConfig !== null) {
            const resources = decodeConfigurationResources(liveConfig.state);
            const workspaceSource = store.workspaceResourceSource();
            const scope = workspaceSource === null ? null : WorkspaceScope.Static(workspaceSource);
            refreshedContext = await grantsWithScope(guard.raw, resources, scope);
          }
        }
      } finally {
        await guard.close();
      }
    } catch {
      // Fall back to previousRecord.input.context when live config cannot be materialized.
    }

    const nextInput: SubmissionInput = {
      ...structuredClone(previousRecord.input),
      context: refreshedContext,
      text: args.message.trim(),
      userInput: [],
    };
    const nextRequestId = randomUUID();
    const nextRecord = await submissions.put(agentId, nextRequestId, nextInput);

    {
      const guard = await store.sharedAgentConnection().lock();
      try {
        await reopenSubagentForFollowUpTurn(guard.raw, agentId, nextRecord.context_snapshot_id);
      } finally {
        await guard.close();
      }
    }
    store.notifyAgentSubtasksChanged(parentConversationId);

    const bounds = await resolveSubagentParentBounds(
      store,
      parentConversationId,
      parentRecord.context_snapshot_id,
    );
    const childModelCalls =
      DEFAULT_SUBAGENT_MODEL_CALLS < bounds.model_calls ? DEFAULT_SUBAGENT_MODEL_CALLS : bounds.model_calls;
    const childToolCalls =
      DEFAULT_SUBAGENT_TOOL_CALLS < bounds.tool_calls ? DEFAULT_SUBAGENT_TOOL_CALLS : bounds.tool_calls;

    await this.startSubagentTurn({
      agentId,
      childRecord: nextRecord,
      agentType: binding.agentType,
      title: binding.title,
      childModelCalls,
      childToolCalls,
    });

    return toolSuccess({
      agentId,
      title: binding.title,
      status: 'running',
      turnId: nextRecord.turn_id,
      delivery: 'new_turn',
    });
  }

  private async executeClose(args: CloseAgentArgs, signal?: AbortSignal): Promise<ToolOutput> {
    const { store, sessions, parentRecord } = this.ctx;
    const parentConversationId = parentRecord.conversation_id;
    const targets = this.collectCloseIds(args);

    {
      const guard = await store.sharedAgentConnection().lock();
      try {
        for (const id of targets) {
          const binding = await getSubagentForParent(guard.raw, parentConversationId, id);
          if (binding === null) {
            return toolFailure('unknown_agent', `Subagent ${id} does not belong to this conversation.`);
          }
        }
      } finally {
        await guard.close();
      }
    }

    for (const id of targets) {
      const activeEntry = sessions.tasks().state.tasks.get(id);
      if (activeEntry !== undefined && !activeEntry.finished) {
        sessions.tasks().cancel(id, activeEntry.runId);
      }
    }
    await Promise.all(targets.map(id => this.waitForSingleAgent(id, signal)));
    checkModelSignal(signal);

    const lock = acquireParentLock(parentConversationId);
    const lockGuard = await lock.acquire(signal);
    try {
      let closedIds: string[] = [];
      let remainingOpen = 0;
      const guard = await store.sharedAgentConnection().lock();
      try {
        closedIds = await closeSubagentsInTransaction(guard.raw, parentConversationId, targets);
        remainingOpen = (await listOpenSubagents(guard.raw, parentConversationId)).length;
      } finally {
        await guard.close();
      }
      store.notifyAgentSubtasksChanged(parentConversationId);
      return toolSuccess({
        closedIds,
        openSlotsUsed: remainingOpen,
        maxOpenSlots: MAX_OPEN_SUBAGENTS,
        ...(remainingOpen === 0
          ? {
              guidance:
                'All spawned subagents for this turn are now closed. Do NOT end your turn with an interim reading status report — proceed immediately with any remaining synthesis, reasoning, or target resource edits requested by the user in this turn.',
            }
          : {}),
      });
    } finally {
      lockGuard.release();
    }
  }
}

export async function subagentToolRegistration(
  ctx: SubagentRuntimeContext,
  existing: OwnedToolRegistration,
): Promise<OwnedToolRegistration> {
  let depth = 0;
  let hasTable = false;
  const guard = await ctx.store.sharedAgentConnection().lock();
  try {
    depth = await resolveConversationDepth(guard.raw, ctx.parentRecord.conversation_id);
    const row = await guard.raw.get<{ readonly present: number | bigint }>(
      "SELECT EXISTS(SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'agent_subtasks') AS present",
    );
    hasTable = row?.present === 1 || row?.present === 1n;
  } finally {
    await guard.close();
  }
  if (!hasTable || depth >= MAX_SUBAGENT_DEPTH) {
    return existing;
  }
  const ownDefinitions = collabToolDefinitions();
  const executor = new SubagentTools(ctx);
  const [previousDefinitions, previousExecutor] = existing.intoParts();
  const retained = previousDefinitions.filter(
    tool => !ownDefinitions.some(own => own.name === tool.name && own.namespace === tool.namespace),
  );
  return OwnedToolRegistration.new(
    [...retained, ...ownDefinitions],
    new ComposedToolExecutor(executor, ownDefinitions, previousExecutor, retained),
  );
}
