// Original deterministic namespace view: one complete catalog is normalized before child allowlist filtering.
import { normalizeModelNames, type McpModelName } from '@research-assistant/agent-core/mcp';
import { ToolExecutor, RunError } from '@research-assistant/agent-core/runner';
import type { ToolCall } from '@research-assistant/agent-core/model';
import type { McpRuntime, McpToolProvider } from '../mcp-runtime.mts';

export class NamespacedMcpRuntime extends ToolExecutor implements McpToolProvider {
  private readonly catalog: readonly McpModelName[];
  private readonly runtime: McpRuntime;
  constructor(runtime: McpRuntime, private readonly allowedServers: Set<string>) {
    super();
    this.catalog = normalizeModelNames(runtime.adapters.flatMap(server => server.toolSpecs().map(tool => ({
      server: server.serverId(),
      namespace: server.serverId(),
      callableName: tool.name,
      toolName: tool.name,
      connectorId: null,
    }))), true, []);
    this.runtime = runtime.retain();
  }
  retain(): NamespacedMcpRuntime {
    return new NamespacedMcpRuntime(this.runtime, new Set(this.allowedServers));
  }
  [Symbol.asyncDispose](): Promise<void> {
    return this.runtime[Symbol.asyncDispose]();
  }
  definitions() {
    return this.catalog.filter(entry => this.allowedServers.has(entry.raw.server)).map(entry => {
      const server = this.runtime.adapters.find(server => server.serverId() === entry.raw.server);
      if (!server)
        throw new Error('catalog server came from this runtime');
      const tool = server.toolSpecs().find(tool => tool.name === entry.raw.toolName);
      if (!tool)
        throw new Error('catalog tool came from this runtime');
      return {
        namespace: entry.namespace,
        name: entry.name,
        description: tool.description,
        parameters: structuredClone(tool.inputSchema),
      };
    });
  }
  private entry(namespace: string | null, name: string) {
    return this.catalog.find(entry => entry.namespace === namespace && entry.name === name);
  }
  private original(call: ToolCall) {
    const entry = this.entry(call.namespace, call.name);
    if (!entry)
      throw new RunError('ToolNotFound');
    if (!this.allowedServers.has(entry.raw.server)) {
      throw new RunError('ToolRejected');
    }
    const server = this.runtime.adapters.find(server => server.serverId() === entry.raw.server);
    if (!server)
      throw new RunError('ToolNotFound');
    return [server, {
        ...structuredClone(call),
        namespace: null,
        name: `${entry.raw.server}__${entry.raw.toolName}`,
      }] as const;
  }
  approvedServers() {
    return new Set(this.allowedServers);
  }
  namespacedView() {
    return this.retain();
  }
  override resolveQualifiedName(namespace: string | null, name: string) {
    return this.entry(namespace, name) ? 'registered' as const : 'notFound' as const;
  }
  validate(call: ToolCall) {
    const [server, original] = this.original(call);
    return server.validate(original);
  }
  async authorizeAndExecute(call: ToolCall) {
    await using retained = this.retain();
    const [server, original] = this.original(call);
    return await server.authorizeAndExecute(original);
  }
  override async resultCommitted(call: ToolCall) {
    await using retained = this.retain();
    const [server, original] = this.original(call);
    return await server.resultCommitted(original);
  }
}
