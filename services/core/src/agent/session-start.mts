/** Starting a saved submission is one flow (plan 4.5, third extension point). What
 * differs is the kind of submission: it names the model host and the system
 * instructions, says whether the host's execution tools and hooks take part (a caller
 * that owns the model side runs without the hooks), composes
 * its own tools and starts its admitted turn. Everything after that is the same for
 * every kind: the host's execution tools and workspace, the hook spill tool, the
 * source tools and the tools the selected packages declare, the stop and compaction
 * hooks, the execution owner and the turn. The tools and context sources a package
 * declares therefore reach every kind the same way. */
import type {CompactionHooks} from '@research-assistant/agent-core/context/compaction-hooks';
import type {CompactionStrategy} from '@research-assistant/agent-core/context/compaction-strategy';
import type {ModelTransport} from '@research-assistant/agent-core/model';
import type {SubmissionRecord} from '@research-assistant/agent-core/submission';
import type {OwnedToolRegistration} from '@research-assistant/agent-core/tool-registry';
import type {AgentHost} from '../ai/agent-configuration.mts';
import type {AppStore} from '../storage/index.mts';
import {registration as resourceRegistration} from './context-session/resource-tools.mts';
import type {HookWorkspaceHandle} from './compaction-hook-factory.mts';
import {registration as hookSpillRegistration} from './compaction-hook-spill/tool.mts';
import {AgentExecution, NativeStopBinding} from './execution.mts';
import type {AgentExecutionProfile} from './execution-profile.mts';
import {registrationWithHooks} from './host-execution.mts';
import type {McpToolProvider} from './mcp-runtime.mts';
import type {AgentModelResolver} from './model.mts';
import {pluginToolRegistration} from './plugin-tools.mts';
import type {AgentSessionService, SubmissionAdmission} from './service.mts';

export interface SessionKind {
  /** The model host the turn is prepared for: its hooks and its compaction strategy. */
  readonly host: AgentHost;
  /** The system instructions of every request of the turn. */
  readonly instructions: string;
  /** Whether the host registers its execution tools and workspace ahead of the other tools. */
  readonly executionTools: boolean;
  /** Whether the host's stop hooks and compaction hooks are prepared for the turn. */
  readonly hooks: boolean;
}
export interface PreparedSession {
  readonly record: SubmissionRecord;
  readonly profile: AgentExecutionProfile;
  readonly transport: ModelTransport;
  /** The conversation's MCP runtime. The execution owner retains it for the turn. */
  readonly mcp: McpToolProvider | null;
  /** The kind's own tools with the application's skills and the MCP tools, composed as the kind composes them. */
  readonly tools: OwnedToolRegistration;
}
/** The step of the flow that could not prepare the turn. Each start reports it in its own error. */
export type SessionStartFailure = 'tools' | 'hooks' | 'start';

/** Adds what every kind shares to the kind's tools and starts the turn. */
/** `models` is the resolver the host's hooks are prepared with; a kind without hooks needs none. */
export async function startPrepared(store: AppStore, models: AgentModelResolver | null, sessions: AgentSessionService, kind: SessionKind, prepared: PreparedSession,
  start: (execution: AgentExecution) => Promise<SubmissionAdmission>, failure: (phase: SessionStartFailure) => Error): Promise<SubmissionAdmission> {
  let tools = prepared.tools, workspace: HookWorkspaceHandle = null;
  if (kind.executionTools) {
    let registered; try {registered = await registrationWithHooks(store, prepared.record, sessions, tools);} catch {throw failure('tools');}
    tools = registered.tools; workspace = registered.workspace;
    if (process.platform === 'darwin') try {tools = hookSpillRegistration(store, prepared.record, prepared.profile, workspace, tools);} catch {throw failure('tools');}
  }
  tools = await resourceRegistration(store, prepared.record, tools);
  tools = await pluginToolRegistration(store, tools);
  let stopHooks: NativeStopBinding | null = null, compactionHooks: CompactionHooks | null = null, compactionStrategy: CompactionStrategy | null = null;
  try {
    if (kind.hooks) {
      if (models === null) throw failure('hooks');
      if (process.platform === 'darwin') stopHooks = await NativeStopBinding.prepare(models, kind.host, store, prepared.record, workspace);
      compactionHooks = await models.prepareCompactionHooksForProfile(kind.host, prepared.record, prepared.profile, workspace);
    }
    compactionStrategy = prepared.profile.compactionStrategy(prepared.transport);
  } catch {throw failure('hooks');}
  await using execution = new AgentExecution({mcpOwner: prepared.mcp, stopHooks, compactionHooks, compactionStrategy, model: prepared.record.input.model, transport: prepared.transport,
    hostTools: tools, systemInstructions: kind.instructions, limits: prepared.profile.limits, maxOutputTokens: prepared.profile.max_output_tokens, maxInputBytes: prepared.profile.max_input_bytes});
  try {return await start(execution);} catch {throw failure('start');}
}
