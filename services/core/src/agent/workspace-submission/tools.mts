// Original tool composition over frozen handlers. Child creation remains unavailable for new turns, as in the original.
import { ToolExecutor, RunError, ToolNameResolution, ToolOutcomeDiagnostic, type ToolOutput } from '@research-assistant/agent-core/runner';
import type { ToolCall, ToolDefinition } from '@research-assistant/agent-core/model';
import { ownedValueEqual } from '@research-assistant/agent-core/primitives';
import { CatalogDataFailure } from '@research-assistant/agent-core/conversation';
import { SpawnRequest } from '@research-assistant/agent-core/subtasks';
import type { SubmissionRecord } from '@research-assistant/agent-core/submission';
import { defineSerde } from '@research-assistant/workbench-backend-sdk/serde';
import { encodeCanonicalJsonValue } from '@research-assistant/workbench-backend-sdk/json-wire';
import type { AppStore } from '../../storage/index.mts';
import type { AgentSessionService } from '../service.mts';
import type { SqliteConversationCatalog } from '../repository.mts';
import type { AgentModelResolver } from '../model.mts';
import type { WorkspaceSubmissionService } from '../workspace-submission.mts';
import type { McpToolProvider } from '../mcp-runtime.mts';
import type { SkillTools } from '../skills/tools.mts';
import { EXEC, PROCESS, type ShellTools } from '../shell-tools.mts';
import { decodeObject } from '../tool-arguments.mts';
import { RejectingToolExecutor } from '../composed-tools.mts';
import { workspacePaths } from '../context-session/permissions.mts';
import * as childCreation from '../child-creation.mts';
import * as childCommands from '../workspace-child-commands.mts';
import * as childArchive from '../child-archive.mts';
import * as childSubmission from '../child-submission.mts';
import { mcpRuntimeForConversation, TrackingFailure } from '../child-runtime.mts';
import { bindingKind } from '../session-kinds.mts';
import type { PluginTools } from '../plugin-tools.mts';
import { WorkspaceBuildTools } from '../workspace-build-tools.mts';
import { probeHostOfflineSandboxCapability } from '../process.mts';
import { requiredResourceOf } from './scope.mts';
import * as skillTools from './skill-tools.mts';
import { GitTools, STATUS, LOG, DIFF } from './tools/git.mts';
import { WorkspaceTools, REVIEW_CHANGES, READ_CHANGE } from './tools/workspace.mts';
import { PatchTools, APPLY_PATCH } from './tools/patch.mts';
import { compose } from './tools/owned-workspace.mts';
import { workspaceSessionKind } from '../workspace-scope.mts';
import { jsonText, sameJson } from '../text-tools/json.mts';

export const SPAWN_SUBTASK = 'research_spawn_subtask';

export interface ChildSpawnContext {
  store: AppStore;
  catalog: SqliteConversationCatalog;
  service: WorkspaceSubmissionService;
  models: AgentModelResolver;
  sessions: AgentSessionService;
  parentConversationId: string;
  parentTurnId: string;
  contextSnapshotId: string;
  resourceId: string;
  approvedServers: Set<string>;
}
const SpawnArgsSerde = defineSerde<{
  prompt: string;
}>({
  kind: 'struct',
  denyUnknown: true,
  fields: { prompt: { shape: { kind: 'string' } } },
});

class ChildSpawnTool extends ToolExecutor {
  constructor(readonly context: ChildSpawnContext) {
    super();
  }
  static definition(): ToolDefinition {
    return {
      namespace: null,
      name: SPAWN_SUBTASK,
      description: 'Delegate a bounded, workspace-scoped research task to a separate child conversation. The child inherits the current frozen context and can never expand the parent budget or approved tools. Use only for work that can proceed independently; the returned child conversation remains separate from this history.',
      parameters: {
        type: 'object',
        properties: { prompt: {
            type: 'string',
            minLength: 1n,
            maxLength: 16384n,
          } },
        required: ['prompt'],
        additionalProperties: false,
      },
    };
  }
  static parse(call: ToolCall, contextSnapshotId: string, approvedServers: Set<string>) {
    if (call.name !== SPAWN_SUBTASK || encodeCanonicalJsonValue(call.arguments).length > 32 * 1024) {
      throw new RunError('ToolRejected');
    }
    const args = decodeObject(call.arguments, 'Provide the required prompt string; no extra fields are accepted.', SpawnArgsSerde);
    const request = new SpawnRequest({
      prompt: args.prompt,
      context_snapshot_id: contextSnapshotId,
      model_calls: 1n,
      tool_calls: 1n,
      approved_servers: new Set(approvedServers),
    });
    try {
      request.validate();
    } catch {
      throw new RunError('ToolRejected');
    }
    return [args, request] as const;
  }
  override childCreationIntent(call: ToolCall) {
    return call.name === SPAWN_SUBTASK ? childCreation.intent(childCreation.workspaceToolChildId(this.context.parentTurnId, call.callId), {
      kind: workspaceSessionKind(this.context.store),
      resourceId: this.context.resourceId,
    }, 'Workspace') : null;
  }
  validate(call: ToolCall) {
    ChildSpawnTool.parse(call, this.context.contextSnapshotId, this.context.approvedServers);
  }
  async authorizeAndExecute(call: ToolCall) {
    const [args] = ChildSpawnTool.parse(call, this.context.contextSnapshotId, this.context.approvedServers);
    const child = childCreation.workspaceToolChildId(this.context.parentTurnId, call.callId);
    try {
      const response = await childCommands.spawnWorkspaceChildWithId(this.context.store, this.context.catalog, this.context.service, this.context.models, this.context.sessions, {
        parentConversationId: this.context.parentConversationId,
        parentTurnId: this.context.parentTurnId,
        resourceId: this.context.resourceId,
        approvedServers: this.context.approvedServers,
        prompt: args.prompt,
      }, child);
      try {
        return {
          content: Buffer.from(childCommands.ResponseSerde.encode(response)).toString(),
          is_error: false,
        };
      } catch {
        throw new RunError('ToolUnavailable');
      }
    } catch (cause) {
      if (cause instanceof RunError)
        throw cause;
      if (!(cause instanceof childCommands.WorkspaceChildError))
        throw cause;
      return workspaceChildFailure(this.context, child, cause);
    }
  }
}

function workspaceChildFailure(context: ChildSpawnContext, child: string, error: childCommands.Error): ToolOutput {
  const original = error.original;
  if (error.kind === 'ArchiveMutation') {
    if (!(original instanceof childArchive.ArchiveFailure))
      throw error;
    throw childArchive.unresolvedToolError(original, child);
  }
  if (error.kind === 'ChildSubmissionUnconfirmed') {
    if (!(original instanceof childSubmission.SubmissionFailure))
      throw error;
    throw childSubmission.toolError(original, child, context.parentConversationId, context.parentTurnId, context.contextSnapshotId);
  }
  if (error.kind === 'ChildTrackingUnconfirmed') {
    if (!(original instanceof TrackingFailure))
      throw error;
    throw original.toolError(child, context.parentConversationId, context.parentTurnId, context.contextSnapshotId);
  }
  if (error.kind === 'CatalogMutation' && original instanceof childCreation.CreationFailure && original.reason.kind === 'Data' && original.reason.original instanceof CatalogDataFailure && ['Unknown', 'Partial', 'ExternalUnknown', 'RecoveryRequired'].includes(original.reason.original.kind)) {
    const failure = original;
    const data = original.reason.original;
    const expected = childCreation.intent(child, { kind: workspaceSessionKind(context.store), resourceId: context.resourceId }, 'Workspace');
    if (!ownedValueEqual(failure.creation, childCreation.CreationIntent.from(expected)) || data.diagnostic.operationId !== expected.operation_id) {
      throw new RunError('ToolOutcomeUnknown');
    }
    let diagnostic;
    try {
      diagnostic = ToolOutcomeDiagnostic.tryFromValue({
        code: 'CHILD_CREATION_UNCONFIRMED',
        phase: data.diagnostic.phase,
        safeCause: data.diagnostic.safeCause,
        conversationId: context.parentConversationId,
        turnId: context.parentTurnId,
        contextSnapshotId: context.contextSnapshotId,
        resourceId: context.resourceId,
        requestId: expected.operation_id,
        resultId: child,
        sqliteCode: data.diagnostic.sqliteCode,
        sqliteExtendedCode: data.diagnostic.sqliteExtendedCode === null ? null : BigInt(data.diagnostic.sqliteExtendedCode),
      });
    } catch {
      throw new RunError('ToolOutcomeUnknown');
    }
    throw new RunError('ToolOutcomeUnknownDiagnostic', diagnostic);
  }
  let text;
  try {
    text = Buffer.from(childCommands.ErrorSerde.encode(error)).toString();
  } catch {
    text = 'childSpawnFailed';
  }
  return {
    content: `child task could not be started (${text}) ; no child history was exposed`,
    is_error: true,
  };
}

export class WorkspaceSessionTools extends ToolExecutor implements AsyncDisposable {
  private ownedMcp: McpToolProvider | null = null;
  retainMcpOwner(): this {
    this.ownedMcp ??= this.mcpRuntime?.retain() ?? null;
    return this;
  }
  async [Symbol.asyncDispose](): Promise<void> {
    await this.ownedMcp?.[Symbol.asyncDispose]();
  }
  constructor(readonly skills: SkillTools, readonly kindTools: PluginTools | null, readonly git: GitTools | null, readonly workspaceBuild: WorkspaceBuildTools | null, readonly workspace: WorkspaceTools, readonly shell: ShellTools | null, readonly patch: PatchTools | null, readonly mcpRuntime: McpToolProvider | null, readonly childSpawn: ChildSpawnTool | null) {
    super();
  }
  fileWorkspace() {
    return this.workspace.fileWorkspace();
  }
  hookWorkspace() {
    return this.workspace.hookWorkspace();
  }
  definitions(): ToolDefinition[] {
    const definitions = [...this.skills.definitions()];
    if (this.kindTools !== null)
      definitions.push(...this.kindTools.definitions());
    if (this.git !== null)
      definitions.push(...this.git.definitions());
    if (this.workspaceBuild !== null) {
      definitions.push(...this.workspaceBuild.definitions());
    }
    definitions.push(...this.workspace.definitions());
    if (process.platform !== 'win32' && this.patch !== null) {
      definitions.push(...this.patch.definitions());
    }
    if (this.childSpawn !== null)
      definitions.push(ChildSpawnTool.definition());
    if (process.platform !== 'win32' && this.mcpRuntime !== null) {
      definitions.push(...this.mcpRuntime.definitions());
    }
    if (this.shell !== null) {
      definitions.push(...this.shell.definitions());
    }
    return definitions;
  }
  executor(call: ToolCall): ToolExecutor {
    if (call.namespace === null && call.name === SPAWN_SUBTASK) {
      return new RejectingToolExecutor();
    }
    if (call.namespace !== null) {
      if (process.platform !== 'win32' && this.mcpRuntime !== null && this.mcpRuntime.resolveQualifiedName(call.namespace, call.name) === ToolNameResolution.Registered) {
        return this.mcpRuntime;
      }
      return new RejectingToolExecutor();
    }
    if (process.platform !== 'win32' && this.mcpRuntime !== null && this.mcpRuntime.resolveName(call.name) === ToolNameResolution.Registered) {
      return this.mcpRuntime;
    }
    if (this.kindTools !== null && this.kindTools.resolveName(call.name) === ToolNameResolution.Registered) {
      return this.kindTools;
    }
    if ([STATUS, LOG, DIFF].includes(call.name) && this.git !== null)
      return this.git;
    if (this.workspaceBuild !== null && this.workspaceBuild.resolveName(call.name) === ToolNameResolution.Registered) {
      return this.workspaceBuild;
    }
    if ([REVIEW_CHANGES, READ_CHANGE].includes(call.name))
      return this.workspace;
    if (process.platform !== 'win32' && call.name === APPLY_PATCH && this.patch !== null) {
      return this.patch;
    }
    if ([EXEC, PROCESS].includes(call.name) && this.shell !== null) {
      return this.shell;
    }
    return this.skills;
  }
  override childCreationIntent(call: ToolCall) {
    return this.executor(call).childCreationIntent(call);
  }
  override resolveName(name: string) {
    return this.definitions().some(tool => tool.namespace === null && tool.name === name) ? ToolNameResolution.Registered : ToolNameResolution.NotFound;
  }
  override resolveQualifiedName(namespace: string | null, name: string) {
    return namespace === null ? this.resolveName(name) : process.platform !== 'win32' && this.mcpRuntime !== null ? this.mcpRuntime.resolveQualifiedName(namespace, name) : ToolNameResolution.NotFound;
  }
  override cancelPending(call: ToolCall) {
    return this.executor(call).cancelPending(call);
  }
  override supportsParallel(call: ToolCall) {
    return this.executor(call).supportsParallel(call);
  }
  override cancellationSafeToDrop(call: ToolCall) {
    return this.executor(call).cancellationSafeToDrop(call);
  }
  override requiresResultReceipt(call: ToolCall) {
    return this.executor(call).requiresResultReceipt(call);
  }
  override finalizationCall() {
    return this.workspace.finalizationCall();
  }
  override releaseForFinalization() {
    return this.workspace.releaseForFinalization();
  }
  validate(call: ToolCall) {
    return this.executor(call).validate(call);
  }
  authorizeAndExecute(call: ToolCall, signal?: AbortSignal) {
    return this.executor(call).authorizeAndExecute(call, signal);
  }
  override resultCommitted(call: ToolCall) {
    return this.executor(call).resultCommitted(call);
  }
}

async function resolveKindTools(store: AppStore, record: SubmissionRecord, sessions: AgentSessionService): Promise<PluginTools | null> {
  const kind = await bindingKind(store, record.conversation_id);
  if (kind === null)
    return null;
  const providers = store.sessionKinds();
  if (providers === null)
    return null;
  return providers.sessionTools(
    kind,
    {
      conversationId: record.conversation_id,
      resourceKind: kind,
      resourceId: requiredResourceOf(record),
    },
    {
      store,
      conversationId: record.conversation_id,
      submissionRequestId: record.request_id,
      onPhaseChange: async phase => {
        await sessions.commitPayload(record.conversation_id, record.request_id, {
          type: 'phaseChanged',
          turnId: record.turn_id,
          phase,
        });
      },
    },
  );
}

export async function forSubmission(store: AppStore, record: SubmissionRecord, sessions: AgentSessionService) {
  if (process.platform !== 'win32') {
    await using mcp = await mcpRuntimeForConversation(store, sessions, record.conversation_id);
    return (await forSubmissionWithMcp(store, record, sessions, mcp)).retainMcpOwner();
  }
  const skills = await skillTools.forSubmission(store, record);
  const kindTools = await resolveKindTools(store, record, sessions);
  const git = workspacePaths(record) !== null ? null : await GitTools.forSubmission(store, record);
  const workspace = await WorkspaceTools.new(store, record);
  return new WorkspaceSessionTools(skills, kindTools, git, null, workspace, null, null, null, null);
}
export const forSubmissionWithMcp = (store: AppStore, record: SubmissionRecord, sessions: AgentSessionService, mcp: McpToolProvider | null) => forSubmissionWithMcpAndChild(store, record, sessions, mcp, null);

export async function forSubmissionWithMcpAndChild(store: AppStore, record: SubmissionRecord, sessions: AgentSessionService, mcp: McpToolProvider | null, childContext: ChildSpawnContext | null) {
  const skills = await skillTools.forSubmission(store, record);
  const kindTools = await resolveKindTools(store, record, sessions);
  const git = workspacePaths(record) !== null ? null : await GitTools.forSubmission(store, record);
  let workspace = await WorkspaceTools.new(store, record);
  let shell: ShellTools | null = null;
  let workspaceBuild: WorkspaceBuildTools | null = null;
  if ((await probeHostOfflineSandboxCapability()).available) {
    [workspace, shell, workspaceBuild] = await compose(store, record, sessions, workspace);
  }
  const patch = process.platform !== 'win32' ? await PatchTools.forSubmission(store, record) : null;
  void childContext;
  return new WorkspaceSessionTools(skills, kindTools, git, workspaceBuild, workspace, shell, patch, process.platform !== 'win32' ? mcp : null, null);
}
// Same Core bindings used by the original in-module regression tests.
export { ChildSpawnTool, workspaceChildFailure };
