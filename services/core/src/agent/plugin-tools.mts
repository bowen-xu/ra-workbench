/** Agent tools a package declares over its own operations (plan 4.5). Core owns the
 * qualified name, argument and result bounds, concurrency admission, two-phase receipts,
 * interactive risk approval, cancellation and call journaling; the package owns what the
 * arguments mean and the answer. The model sees `<plugin id>__<name>`, qualified like an
 * MCP server's tool, so a package can shadow neither a tool of Core nor one of another
 * package. A failure the package declared for the operation comes back to the model as an
 * error result it can act on; a failure of the plugin machinery around the operation ends
 * the call as unavailable (or outcome-unknown when a write could not confirm rollback). */
import { createHash } from 'node:crypto';
import { checkModelSignal, type ToolCall, type ToolDefinition } from '@research-assistant/agent-core/model';
import { RunError, ToolExecutor, ToolNameResolution, type ToolOutput } from '@research-assistant/agent-core/runner';
import { OwnedToolRegistration } from '@research-assistant/agent-core/tool-registry';
import { encodeCanonicalJsonValue, isJsonObject, type JsonValue } from '@research-assistant/workbench-backend-sdk/json-wire';
import { resolvePluginAgentToolSemantics, type PluginAgentTool } from '../plugin-data/agent-tools.mts';
import { PluginDataError, PluginDeclaredError } from '../plugin-data/errors.mts';
import type { AppStore } from '../storage/index.mts';
import { ComposedToolExecutor } from './composed-tools.mts';
import {
  grantPluginToolForSession,
  isPluginToolGranted,
  type PluginToolApprovalDecision,
} from './plugin-tool-approvals.mts';

const MAX_ARGUMENT_BYTES = 64 * 1024;
const MAX_RESULT_BYTES = 1024 * 1024;
const MAX_REQUEST_ID_LENGTH = 128;
const ARGUMENTS = '插件工具的参数必须是不超过 64 KiB 的 JSON 对象。';
const RESULT_TOO_LARGE = '插件工具的结果超过 1 MiB，没有完整返回；请缩小查询范围后重试。';

/** One operation of the package that provides the tool. */
export interface PluginToolCall {
  readonly packageKey: string;
  readonly capability: string;
  readonly operation: string;
  readonly payload: JsonValue;
  readonly requestId?: string;
  readonly signal?: AbortSignal;
}
export type PluginToolRunner = (call: PluginToolCall) => Promise<JsonValue>;

/** What a package offers: its identity and the tools it declares. */
export interface PluginToolPackage {
  readonly pluginId: string;
  readonly packageKey: string;
  readonly agentTools: readonly PluginAgentTool[];
}

/** Optional verified session binding injected by Core into session-scoped plugin tools. */
export interface PluginToolSessionContext {
  readonly conversationId: string;
  readonly resourceKind: string;
  readonly resourceId: string;
}

/** Per-session execution & approval context passed by Core when registering plugin tools. */
export interface PluginToolExecutionContext {
  readonly store?: AppStore;
  readonly conversationId?: string;
  readonly submissionRequestId?: string;
  readonly grantedTools?: ReadonlySet<string>;
  readonly readonlyOnly?: boolean;
  readonly approvalTimeoutMs?: number;
  readonly onPhaseChange?: (phase: 'awaitingApproval' | 'runningTools') => Promise<void>;
}

export interface PendingPluginToolReceipt {
  readonly requestId: string;
  readonly toolName: string;
}

function deriveOperationRequestId(
  context: PluginToolExecutionContext | undefined,
  sessionContext: PluginToolSessionContext | undefined,
  pluginId: string,
  toolName: string,
  callId: string,
): string {
  const conversationId = context?.conversationId ?? sessionContext?.conversationId ?? 'anonymous';
  const submissionPart = context?.submissionRequestId ?? 'turn';
  const candidate = `${conversationId}:${submissionPart}:${callId}`;
  if (candidate.length > 0 && candidate.length <= MAX_REQUEST_ID_LENGTH) {
    return candidate;
  }
  const digest = createHash('sha256')
    .update(`${conversationId}\0${submissionPart}\0${pluginId}\0${toolName}\0${callId}`)
    .digest('hex');
  return `pt-${digest}`;
}

export class PluginTools extends ToolExecutor {
  private readonly uncommittedReceipts = new Map<string, PendingPluginToolReceipt>();

  private constructor(
    readonly pluginId: string,
    private readonly packageKey: string,
    private readonly declared: readonly PluginAgentTool[],
    private readonly runner: PluginToolRunner,
    private readonly sessionContext?: PluginToolSessionContext,
    private readonly executionContext?: PluginToolExecutionContext,
  ) {
    super();
  }

  /** Null for a package that declares no matching tool. */
  static new(
    package_: PluginToolPackage,
    runner: PluginToolRunner,
    sessionContext?: PluginToolSessionContext,
    executionContext?: PluginToolExecutionContext,
  ): PluginTools | null {
    const filtered = executionContext?.readonlyOnly
      ? package_.agentTools.filter(tool => resolvePluginAgentToolSemantics(tool).sideEffect === 'readonly')
      : package_.agentTools;
    return filtered.length === 0
      ? null
      : new PluginTools(package_.pluginId, package_.packageKey, filtered, runner, sessionContext, executionContext);
  }

  private static qualified(pluginId: string, name: string): string {
    return `${pluginId}__${name}`;
  }

  definitions(): ToolDefinition[] {
    return this.declared.map(tool => {
      const parameters: JsonValue = structuredClone(tool.parameters) as JsonValue;
      return {
        namespace: null,
        name: PluginTools.qualified(this.pluginId, tool.name),
        description: tool.description,
        parameters,
      };
    });
  }

  private trySelect(call: ToolCall): PluginAgentTool | undefined {
    const prefix = `${this.pluginId}__`;
    return call.namespace === null && call.name.startsWith(prefix)
      ? this.declared.find(item => call.name === PluginTools.qualified(this.pluginId, item.name))
      : undefined;
  }

  private selected(call: ToolCall): PluginAgentTool {
    const tool = this.trySelect(call);
    if (tool === undefined) {
      throw new RunError('ToolRejected');
    }
    return tool;
  }

  override resolveName(name: string): ToolNameResolution {
    return this.declared.some(tool => PluginTools.qualified(this.pluginId, tool.name) === name)
      ? ToolNameResolution.Registered
      : ToolNameResolution.NotFound;
  }

  override supportsParallel(call: ToolCall): boolean {
    const tool = this.trySelect(call);
    if (tool === undefined) return false;
    const semantics = resolvePluginAgentToolSemantics(tool);
    return semantics.sideEffect === 'readonly' && semantics.concurrency === 'parallel';
  }

  override cancellationSafeToDrop(call: ToolCall): boolean {
    const tool = this.trySelect(call);
    if (tool === undefined) return false;
    return resolvePluginAgentToolSemantics(tool).sideEffect === 'readonly';
  }

  override requiresResultReceipt(call: ToolCall): boolean {
    const tool = this.trySelect(call);
    if (tool === undefined) return true;
    return resolvePluginAgentToolSemantics(tool).requiresResultReceipt;
  }

  pendingReceiptFor(callId: string): PendingPluginToolReceipt | undefined {
    return this.uncommittedReceipts.get(callId);
  }

  override async resultCommitted(call: ToolCall): Promise<void> {
    this.uncommittedReceipts.delete(call.callId);
  }

  validate(call: ToolCall): void {
    this.selected(call);
    // The package judges the meaning of the arguments; Core bounds what travels to it.
    if (!isJsonObject(call.arguments) || Buffer.byteLength(encodeCanonicalJsonValue(call.arguments)) > MAX_ARGUMENT_BYTES) {
      throw new RunError('ToolArguments', ARGUMENTS);
    }
  }

  private async ensureAuthorized(
    tool: PluginAgentTool,
    call: ToolCall,
    signal?: AbortSignal,
  ): Promise<ToolOutput | null> {
    const semantics = resolvePluginAgentToolSemantics(tool);
    if (!semantics.requiresApproval) {
      return null;
    }
    const qualifiedName = PluginTools.qualified(this.pluginId, tool.name);
    if (this.executionContext?.grantedTools?.has(qualifiedName)) {
      return null;
    }
    const store = this.executionContext?.store;
    const conversationId = this.executionContext?.conversationId ?? this.sessionContext?.conversationId;
    if (store === undefined || conversationId === undefined) {
      return error(
        'tool_approval_required',
        '该高风险插件工具需要会话授权与用户审批，当前上下文未绑定可审批会话。',
        { toolName: qualifiedName },
      );
    }
    if (await isPluginToolGranted(store, conversationId, qualifiedName)) {
      return null;
    }

    await this.executionContext?.onPhaseChange?.('awaitingApproval');
    let decision: PluginToolApprovalDecision | 'timeout';
    try {
      decision = await store.pluginToolApprovals().ask(
        {
          conversationId,
          callId: call.callId,
          pluginId: this.pluginId,
          toolName: qualifiedName,
          displayToolName: tool.name,
          description: tool.description,
          argumentsJson: new TextDecoder().decode(encodeCanonicalJsonValue(call.arguments)),
          riskLevel: semantics.riskLevel,
        },
        {
          ...(signal === undefined ? {} : { signal }),
          ...(this.executionContext?.approvalTimeoutMs === undefined
            ? {}
            : { timeoutMs: this.executionContext.approvalTimeoutMs }),
          onChanged: changedConversationId => store.notifyAgentPluginToolsApprovalChanged(changedConversationId),
        },
      );
    } finally {
      if (!signal?.aborted) {
        await this.executionContext?.onPhaseChange?.('runningTools');
      }
    }

    if (decision === 'allow_session') {
      await grantPluginToolForSession(store, conversationId, qualifiedName);
      return null;
    }
    if (decision === 'allow_once') {
      return null;
    }
    if (decision === 'deny') {
      return error('tool_approval_denied', '用户拒绝了本次高风险插件工具调用。', { toolName: qualifiedName });
    }
    return error('tool_approval_timeout', '等待用户审批超时，本次插件工具调用未执行。', { toolName: qualifiedName });
  }

  override async authorizeAndExecute(call: ToolCall, signal?: AbortSignal): Promise<ToolOutput> {
    this.validate(call);
    checkModelSignal(signal);
    const tool = this.selected(call);
    const semantics = resolvePluginAgentToolSemantics(tool);

    const deniedOutput = await this.ensureAuthorized(tool, call, signal);
    if (deniedOutput !== null) {
      return deniedOutput;
    }
    checkModelSignal(signal);

    const needsOperationReceipt = semantics.sideEffect === 'mutating' || semantics.requiresResultReceipt;
    const operationRequestId = needsOperationReceipt
      ? deriveOperationRequestId(this.executionContext, this.sessionContext, this.pluginId, tool.name, call.callId)
      : undefined;
    if (operationRequestId !== undefined) {
      this.uncommittedReceipts.set(call.callId, {
        requestId: operationRequestId,
        toolName: PluginTools.qualified(this.pluginId, tool.name),
      });
    }

    let content: string;
    try {
      const payload: JsonValue = this.sessionContext === undefined
        ? structuredClone(call.arguments)
        : { session: { ...this.sessionContext }, arguments: structuredClone(call.arguments) };
      const result = await this.runner({
        packageKey: this.packageKey,
        capability: tool.capability,
        operation: tool.operation,
        payload,
        ...(operationRequestId === undefined ? {} : { requestId: operationRequestId }),
        ...(signal === undefined ? {} : { signal }),
      });
      content = new TextDecoder().decode(encodeCanonicalJsonValue(result));
    } catch (cause) {
      if (cause instanceof PluginDeclaredError) {
        if (!semantics.requiresResultReceipt) {
          this.uncommittedReceipts.delete(call.callId);
        }
        return error(cause.code, cause.message, cause.details);
      }
      const outcomeUnknown = cause instanceof PluginDataError && cause.outcome === 'unknown';
      if (!outcomeUnknown) {
        this.uncommittedReceipts.delete(call.callId);
      }
      checkModelSignal(signal);
      throw new RunError(outcomeUnknown ? 'ToolOutcomeUnknown' : 'ToolUnavailable');
    }
    return Buffer.byteLength(content) > MAX_RESULT_BYTES
      ? error('result_too_large', RESULT_TOO_LARGE)
      : { content, is_error: false };
  }
}

function error(code: string, message: string, details: Readonly<Record<string, JsonValue>> = {}): ToolOutput {
  return {
    content: new TextDecoder().decode(encodeCanonicalJsonValue({
      code,
      message,
      ...details,
    })),
    is_error: true,
  };
}

/** The tools of the packages selected for this run. */
export interface PluginToolSet {
  readonly executor: ToolExecutor;
  readonly definitions: readonly ToolDefinition[];
}

export interface PluginToolSource {
  tools(): Promise<PluginToolSet | null>;
  toolsForSession?(context: PluginToolExecutionContext): Promise<PluginToolSet | null>;
}

function composePluginToolSet(
  packages: readonly PluginToolPackage[],
  runner: PluginToolRunner,
  executionContext?: PluginToolExecutionContext,
): PluginToolSet | null {
  let executor: ToolExecutor | null = null;
  let definitions: ToolDefinition[] = [];
  for (const data of packages) {
    const tools = PluginTools.new(data, runner, undefined, executionContext);
    if (tools === null) continue;
    const own = tools.definitions();
    executor = executor === null ? tools : new ComposedToolExecutor(executor, definitions, tools, own);
    definitions = [...definitions, ...own];
  }
  return executor === null ? null : { executor, definitions };
}

export function pluginToolSource(packages: readonly PluginToolPackage[], runner: PluginToolRunner): PluginToolSource {
  let built: Promise<PluginToolSet | null> | undefined;
  return {
    tools: () => (built ??= Promise.resolve(composePluginToolSet(packages, runner))),
    toolsForSession: async context => composePluginToolSet(packages, runner, context),
  };
}

/** Adds the packages' tools after the tools a session already has, the way resource
 * tools and skills are added. Nothing changes when no package declares a tool. */
export async function pluginToolRegistration(
  store: AppStore,
  existing: OwnedToolRegistration,
  executionContext?: PluginToolExecutionContext,
): Promise<OwnedToolRegistration> {
  const source = store.agentToolSource();
  if (source === null) return existing;
  const plugins =
    executionContext !== undefined && source.toolsForSession !== undefined
      ? await source.toolsForSession({ store, ...executionContext })
      : await source.tools();
  if (plugins === null) return existing;
  const [definitions, tools] = existing.intoParts();
  return OwnedToolRegistration.new(
    [...definitions, ...plugins.definitions],
    new ComposedToolExecutor(tools, definitions, plugins.executor, plugins.definitions),
  );
}
