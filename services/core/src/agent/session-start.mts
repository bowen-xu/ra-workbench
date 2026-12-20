/** Starting a saved submission is one flow (plan 4.5, third extension point). What
 * differs is the kind of submission: it names the model host and the system
 * instructions, says whether the host's execution tools and hooks take part (a caller
 * that owns the model side runs without the hooks), composes
 * its own tools and starts its admitted turn. Everything after that is the same for
 * every kind: the host's execution tools and workspace, the hook spill tool, the
 * source tools and the tools the selected packages declare, the stop and compaction
 * hooks, the execution owner and the turn. The tools and context sources a package
 * declares therefore reach every kind the same way. */
import type { CompactionHooks } from '@research-assistant/agent-core/context/compaction-hooks';
import type { CompactionStrategy } from '@research-assistant/agent-core/context/compaction-strategy';
import type { ModelTransport } from '@research-assistant/agent-core/model';
import type { SubmissionRecord } from '@research-assistant/agent-core/submission';
import type { OwnedToolRegistration } from '@research-assistant/agent-core/tool-registry';
import type { AgentHost } from '../ai/agent-configuration.mts';
import type { AppStore } from '../storage/index.mts';
import { registration as resourceRegistration, registrationWithWorkspace } from './context-session/resource-tools.mts';
import type { FileWorkspaceHandle } from './text-tools/index.mts';
import type { HookWorkspaceHandle } from './compaction-hook-factory.mts';
import { registration as hookSpillRegistration } from './compaction-hook-spill/tool.mts';
import { AgentExecution, NativeStopBinding } from './execution.mts';
import {
  getGoalContinuationCoordinator,
  type GoalContinuationCoordinator,
  type GoalContinuationStarter,
} from './goal-continuation.mts';
import {
  getConversationGoal,
  isGoalModeAllowedForConversation,
  loadActiveGoalContextXml,
} from './goal-state.mts';
import { goalToolRegistration } from './goal-tools.mts';
import type { AgentExecutionProfile } from './execution-profile.mts';
import { registrationWithHooks } from './host-execution.mts';
import { probeHostOfflineSandboxCapability } from './process.mts';
import type { McpToolProvider } from './mcp-runtime.mts';
import type { AgentModelResolver } from './model.mts';
import { pluginToolRegistration } from './plugin-tools.mts';
import { getWebAccessPolicy } from './web-access-policy.mts';
import { webFetchToolRegistration } from './web-tools.mts';
import { subagentToolRegistration } from './subagents/index.mts';
import type { AgentSessionService, SubmissionAdmission } from './service.mts';

export interface SessionKind {
  /** The model host the turn is prepared for: its hooks and its compaction strategy. */
  readonly host: AgentHost;
  /** The system instructions of every request of the turn. */
  readonly instructions: string;
  /** Whether the host registers its execution tools and workspace ahead of the other tools. */
  readonly executionTools: boolean;
  /** Whether the host's stop hooks and compaction hooks are prepared for the turn. */
  readonly hooks: boolean;
  /** Default Goal Mode eligibility when no per-conversation policy row is persisted. */
  readonly goalModeAllowedByDefault?: boolean;
}

export interface PreparedSession {
  readonly record: SubmissionRecord;
  readonly profile: AgentExecutionProfile;
  readonly transport: ModelTransport;
  /** The conversation's MCP runtime. The execution owner retains it for the turn. */
  readonly mcp: McpToolProvider | null;
  /** The kind's own tools with the application's skills and the MCP tools, composed as the kind composes them. */
  readonly tools: OwnedToolRegistration;
  /** The hook workspace, when the kind composes the host's execution tools itself instead
   * of registering them here: the spill tool and the hooks are prepared over it the same way. */
  readonly workspace?: HookWorkspaceHandle;
  /** The file workspace the source tools read through, when the kind's tools have one. */
  readonly fileWorkspace?: FileWorkspaceHandle;
  /** Optional cross-turn Goal Mode auto-continuation starter invoked after turn completion. */
  readonly startContinuationTurn?: GoalContinuationStarter;
  /** Marks turns automatically started by GoalContinuationCoordinator so stall state persists across waves. */
  readonly isGoalContinuationTurn?: boolean;
  /** Optional custom coordinator override (primarily for deterministic testing). */
  readonly goalContinuationCoordinator?: GoalContinuationCoordinator;
}
/** The step of the flow that could not prepare the turn. Each start reports it in its own error. */
export type SessionStartFailure = 'tools' | 'hooks' | 'start';
/** Adds what every kind shares to the kind's tools and starts the turn. */
/** `models` is the resolver the host's hooks are prepared with; a kind without hooks needs none. */
/** `failure` is told the step that could not prepare the turn and what it failed with; each start reports it in its own error. */
export async function startPrepared(store: AppStore, models: AgentModelResolver | null, sessions: AgentSessionService, kind: SessionKind, prepared: PreparedSession, start: (execution: AgentExecution) => Promise<SubmissionAdmission>, failure: (phase: SessionStartFailure, cause: unknown) => Error): Promise<SubmissionAdmission> {
  let tools = prepared.tools;
  let workspace: HookWorkspaceHandle = prepared.workspace ?? null;
  if (kind.executionTools) {
    let registered;
    try {
      registered = await registrationWithHooks(store, prepared.record, sessions, tools);
    } catch (cause) {
      throw failure('tools', cause);
    }
    tools = registered.tools;
    workspace = registered.workspace;
  }
  // The spill tool goes with the hook workspace, whichever tools brought it: the host's, or the kind's own when it composes them with the host's execution tools.
  if ((kind.executionTools || prepared.workspace !== undefined) && (await probeHostOfflineSandboxCapability()).available) {
    try {
      tools = hookSpillRegistration(store, prepared.record, prepared.profile, workspace, tools);
    } catch (cause) {
      throw failure('tools', cause);
    }
  }
  // The source tools read through the file workspace the kind's tools have, where they have one.
  tools = prepared.fileWorkspace === undefined ? await resourceRegistration(store, prepared.record, tools) : await registrationWithWorkspace(store, prepared.record, tools, prepared.fileWorkspace);
  tools = await pluginToolRegistration(store, tools, {
    store,
    conversationId: prepared.record.conversation_id,
    submissionRequestId: prepared.record.request_id,
    submissionRecord: prepared.record,
    onPhaseChange: async phase => {
      await sessions.commitPayload(prepared.record.conversation_id, prepared.record.request_id, {
        type: 'phaseChanged',
        turnId: prepared.record.turn_id,
        phase,
      });
    },
  });
  const webAccessPolicy = await getWebAccessPolicy(store, prepared.record.conversation_id);
  if (webAccessPolicy.effectiveEnabled) {
    tools = webFetchToolRegistration(tools);
  }
  tools = await subagentToolRegistration({
    store,
    models,
    sessions,
    parentRecord: prepared.record,
    host: kind.host,
    baseInstructions: kind.instructions,
    ...(prepared.fileWorkspace !== undefined ? { fileWorkspace: prepared.fileWorkspace } : {}),
  }, tools);
  let stopHooks: NativeStopBinding | null = null;
  let compactionHooks: CompactionHooks | null = null;
  let compactionStrategy: CompactionStrategy | null = null;
  if (kind.hooks) {
    if (models === null)
      throw failure('hooks', undefined);
    try {
      stopHooks = await NativeStopBinding.prepare(models, kind.host, store, prepared.record, workspace);
      compactionHooks = await models.prepareCompactionHooksForProfile(kind.host, prepared.record, prepared.profile, workspace);
    } catch (cause) {
      throw failure('hooks', cause);
    }
  }
  const defaultGoalAllowed = kind.goalModeAllowedByDefault ?? true;
  const goalModeAllowed = await isGoalModeAllowedForConversation(
    store,
    prepared.record.conversation_id,
    defaultGoalAllowed,
  );
  const activeGoalAtStart = goalModeAllowed
    ? (await getConversationGoal(store, prepared.record.conversation_id))?.status === 'active'
    : false;
  if (goalModeAllowed) {
    tools = goalToolRegistration(store, prepared.record.conversation_id, tools, {
      defaultAllowed: defaultGoalAllowed,
    });
  }
  const goalContextProvider = goalModeAllowed
    ? () => loadActiveGoalContextXml(store, prepared.record.conversation_id, defaultGoalAllowed)
    : null;
  try {
    compactionStrategy = prepared.profile.compactionStrategy(prepared.transport);
  } catch (cause) {
    throw failure('hooks', cause);
  }
  await using execution = new AgentExecution({
    mcpOwner: prepared.mcp,
    stopHooks,
    goalStopHooks: null,
    goalContextProvider,
    compactionHooks,
    compactionStrategy,
    model: prepared.record.input.model,
    transport: prepared.transport,
    hostTools: tools,
    systemInstructions: kind.instructions,
    limits: prepared.profile.limits,
    maxOutputTokens: prepared.profile.max_output_tokens,
    maxInputBytes: prepared.profile.max_input_bytes,
    webSearchMode: webAccessPolicy.effectiveEnabled ? 'live' : 'disabled',
  });
  let admission: SubmissionAdmission;
  try {
    admission = await start(execution);
  } catch (cause) {
    throw failure('start', cause);
  }
  if (
    goalModeAllowed &&
    admission.kind === 'Started' &&
    prepared.startContinuationTurn !== undefined
  ) {
    const coordinator =
      prepared.goalContinuationCoordinator ?? getGoalContinuationCoordinator(sessions);
    void coordinator.observeTurn({
      store,
      sessions,
      record: prepared.record,
      owned: admission.owned,
      defaultAllowed: defaultGoalAllowed,
      goalActiveAtTurnStart: activeGoalAtStart,
      isContinuationTurn: prepared.isGoalContinuationTurn === true,
      startContinuationTurn: prepared.startContinuationTurn,
    });
  }
  return admission;
}
