/** Agent tools a package declares over its own read operations (plan 4.5). Core owns the
 * qualified name, the argument and result bounds, cancellation and the record of the
 * call; the package owns what the arguments mean and the answer. The model sees
 * `<plugin id>__<name>`, qualified like an MCP server's tool, so a package can shadow
 * neither a tool of Core nor one of another package. A failure the package declared for
 * the operation comes back to the model as an error result it can act on; a failure of
 * the plugin machinery around the operation ends the call as unavailable. */
import { checkModelSignal, type ToolCall, type ToolDefinition } from '@research-assistant/agent-core/model';
import { RunError, ToolExecutor, ToolNameResolution, type ToolOutput } from '@research-assistant/agent-core/runner';
import { OwnedToolRegistration } from '@research-assistant/agent-core/tool-registry';
import { encodeCanonicalJsonValue, isJsonObject, type JsonValue } from '@research-assistant/workbench-backend-sdk/json-wire';
import type { PluginAgentTool } from '../plugin-data/agent-tools.mts';
import { PluginDataError, PluginDeclaredError } from '../plugin-data/errors.mts';
import type { AppStore } from '../storage/index.mts';
import { ComposedToolExecutor } from './composed-tools.mts';

const MAX_ARGUMENT_BYTES = 64 * 1024;
const MAX_RESULT_BYTES = 1024 * 1024;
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

export class PluginTools extends ToolExecutor {
  private constructor(readonly pluginId: string, private readonly packageKey: string, private readonly declared: readonly PluginAgentTool[], private readonly runner: PluginToolRunner, private readonly sessionContext?: PluginToolSessionContext) {
    super();
  }
  /** Null for a package that declares no tool. */
  static new(package_: PluginToolPackage, runner: PluginToolRunner, sessionContext?: PluginToolSessionContext): PluginTools | null {
    return package_.agentTools.length === 0 ? null : new PluginTools(package_.pluginId, package_.packageKey, package_.agentTools, runner, sessionContext);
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
  private selected(call: ToolCall): {
    readonly name: string;
    readonly capability: string;
    readonly operation: string;
  } {
    const prefix = `${this.pluginId}__`;
    const tool = call.namespace === null && call.name.startsWith(prefix)
      ? this.declared.find(item => call.name === PluginTools.qualified(this.pluginId, item.name)) : undefined;
    if (tool === undefined)
      throw new RunError('ToolRejected');
    return tool;
  }
  override resolveName(name: string): ToolNameResolution {
    return this.declared.some(tool => PluginTools.qualified(this.pluginId, tool.name) === name) ? ToolNameResolution.Registered : ToolNameResolution.NotFound;
  }
  // Every tool is a read of one package, whose operations queue behind each other.
  override supportsParallel(_call: ToolCall): boolean {
    return true;
  }
  override cancellationSafeToDrop(_call: ToolCall): boolean {
    return true;
  }
  validate(call: ToolCall): void {
    this.selected(call);
    // The package judges the meaning of the arguments; Core bounds what travels to it.
    if (!isJsonObject(call.arguments) || Buffer.byteLength(encodeCanonicalJsonValue(call.arguments)) > MAX_ARGUMENT_BYTES) {
      throw new RunError('ToolArguments', ARGUMENTS);
    }
  }
  override async authorizeAndExecute(call: ToolCall, signal?: AbortSignal): Promise<ToolOutput> {
    this.validate(call);
    checkModelSignal(signal);
    const tool = this.selected(call);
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
        ...(signal === undefined ? {} : { signal }),
      });
      content = new TextDecoder().decode(encodeCanonicalJsonValue(result));
    } catch (cause) {
      if (cause instanceof PluginDeclaredError) {
        return error(cause.code, cause.message, cause.details);
      }
      checkModelSignal(signal);
      // A read is rolled back or never started; only a write could leave its outcome unconfirmed.
      throw new RunError(cause instanceof PluginDataError && cause.outcome === 'unknown' ? 'ToolOutcomeUnknown' : 'ToolUnavailable');
    }
    return Buffer.byteLength(content) > MAX_RESULT_BYTES ? error('result_too_large', RESULT_TOO_LARGE) : { content, is_error: false };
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
/** The tools of the packages selected for this run. Built once, on the first session
 * that asks; a run does not change its packages. */
export interface PluginToolSet {
  readonly executor: ToolExecutor;
  readonly definitions: readonly ToolDefinition[];
}

export interface PluginToolSource {
  tools(): Promise<PluginToolSet | null>;
}

export function pluginToolSource(packages: readonly PluginToolPackage[], runner: PluginToolRunner): PluginToolSource {
  let built: Promise<PluginToolSet | null> | undefined;
  return { tools: () => built ??= build() };
  async function build(): Promise<PluginToolSet | null> {
    let executor: ToolExecutor | null = null;
    let definitions: ToolDefinition[] = [];
    for (const data of packages) {
      const tools = PluginTools.new(data, runner);
      if (tools === null)
        continue;
      const own = tools.definitions();
      executor = executor === null ? tools : new ComposedToolExecutor(executor, definitions, tools, own);
      definitions = [...definitions, ...own];
    }
    return executor === null ? null : { executor, definitions };
  }
}
/** Adds the packages' tools after the tools a session already has, the way resource
 * tools and skills are added. Nothing changes when no package declares a tool. */
export async function pluginToolRegistration(store: AppStore, existing: OwnedToolRegistration): Promise<OwnedToolRegistration> {
  const source = store.agentToolSource();
  const plugins = source === null ? null : await source.tools();
  if (plugins === null)
    return existing;
  const [definitions, tools] = existing.intoParts();
  return OwnedToolRegistration.new([...definitions, ...plugins.definitions], new ComposedToolExecutor(tools, definitions, plugins.executor, plugins.definitions));
}
