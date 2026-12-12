// Original application-owned configuration/discovery/registry/approval assembly; models cannot create servers.
import { ToolExecutor, RunError } from '@research-assistant/agent-core/runner';
import type { ToolCall, ToolDefinition } from '@research-assistant/agent-core/model';
import { ExtensionRegistry } from '@research-assistant/agent-core/extensions';
import type { JsonCredentialStore } from '../ai/credential.mts';
import type { ConfiguredServer } from './mcp-config.mts';
import { Client as HttpClient } from './mcp-http.mts';
import { StdioClient } from './mcp-stdio.mts';
import { Client, McpTools } from './mcp-tools.mts';
import { NamespacedMcpRuntime } from './mcp-runtime/namespaced.mts';
import { RuntimeOwnership } from './mcp-runtime/ownership.mts';

export { NamespacedMcpRuntime };

export class CredentialError extends Error {
  constructor() {
    super('credential handle is unavailable');
    this.name = 'CredentialError';
  }
}

export interface CredentialResolver {
  resolve(handle: string): ReadonlyMap<string, string> | Promise<ReadonlyMap<string, string>>;
}

class NoCredentials implements CredentialResolver {
  resolve(_handle: string): ReadonlyMap<string, string> {
    throw new CredentialError();
  }
}

export class JsonMcpCredentialResolver implements CredentialResolver {
  constructor(private readonly store: JsonCredentialStore) { }
  async resolve(handle: string) {
    try {
      const secret = await this.store.resolveMcp(handle);
      return new Map([['RESEARCH_ASSISTANT_MCP_SECRET', secret.expose()]]);
    } catch {
      throw new CredentialError();
    }
  }
}
const MESSAGES = {
  Process: 'MCP server process could not start',
  Discovery: 'MCP server discovery failed',
  Registration: 'MCP server registration was rejected',
  Authorization: 'MCP server authorization was rejected',
};

export class McpRuntimeError extends Error {
  constructor(readonly kind: keyof typeof MESSAGES) {
    super(MESSAGES[kind]);
    this.name = 'McpRuntimeError';
  }
}
export { McpRuntimeError as Error };

export interface McpToolProvider extends ToolExecutor, AsyncDisposable {
  retain(): McpToolProvider;
  definitions(): ToolDefinition[];
  approvedServers(): Set<string>;
  namespacedView(): McpToolProvider;
}

function registerAdapter(registry: ExtensionRegistry, tools: McpTools[], server: ConfiguredServer, adapter: McpTools, approved: ReadonlySet<string>) {
  try {
    registry.register({
      environment_id: server.environmentId,
      server_id: server.serverId,
      revision: server.revision,
      tools: adapter.toolSpecs().map(tool => ({
        name: tool.name,
        description: tool.description,
        input_schema: tool.inputSchema,
      })),
    });
  } catch {
    throw new McpRuntimeError('Registration');
  }
  try {
    adapter.authorizeWithRegistry(registry, approved);
  } catch {
    throw new McpRuntimeError('Authorization');
  }
  tools.push(adapter);
}

async function resolveServerCredentials(
  server: ConfiguredServer,
  credentials: CredentialResolver,
): Promise<ReadonlyMap<string, string>> {
  if (server.credentialHandle === null) {
    return new Map();
  }
  try {
    return await credentials.resolve(server.credentialHandle);
  } catch {
    throw new McpRuntimeError('Authorization');
  }
}

async function discoverServerAdapter(
  server: ConfiguredServer,
  resolvedCredentials: ReadonlyMap<string, string>,
  timeoutMs: number,
  ownedStdioClients: StdioClient[],
): Promise<McpTools> {
  if (server.transport.kind === 'stdio') {
    const spec = server.processSpec();
    if (!spec) {
      throw new McpRuntimeError('Process');
    }
    const environment = new Map(spec.environment);
    for (const [key, value] of resolvedCredentials) {
      if (environment.has(key)) {
        throw new McpRuntimeError('Authorization');
      }
      environment.set(key, value);
    }

    let client: StdioClient;
    try {
      client = StdioClient.spawn({ ...spec, environment });
      ownedStdioClients.push(client);
    } catch {
      throw new McpRuntimeError('Process');
    }

    try {
      return await McpTools.discover(server.serverId, server.revision, client, false, timeoutMs);
    } catch {
      throw new McpRuntimeError('Discovery');
    }
  }

  let client: HttpClient;
  try {
    client = new HttpClient(
      server.transport.url,
      resolvedCredentials.get('RESEARCH_ASSISTANT_MCP_SECRET') ?? null,
    );
  } catch {
    throw new McpRuntimeError('Process');
  }

  try {
    return await McpTools.discoverClient(
      server.serverId,
      server.revision,
      new Client('http', client),
      false,
      timeoutMs,
    );
  } catch {
    throw new McpRuntimeError('Discovery');
  }
}

function compareServerIdentities(
  a: readonly [string, string, string],
  b: readonly [string, string, string],
): number {
  for (let index = 0; index < 3; index++) {
    const compared = Buffer.compare(Buffer.from(a[index]!), Buffer.from(b[index]!));
    if (compared !== 0) {
      return compared;
    }
  }
  return 0;
}

export class McpRuntime extends ToolExecutor implements McpToolProvider {
  private readonly release: () => Promise<void>;

  private constructor(
    private readonly extensionRegistry: ExtensionRegistry,
    readonly adapters: readonly McpTools[],
    private readonly serverIdentities: readonly (readonly [string, string, string])[],
    private readonly lifetime: RuntimeOwnership,
  ) {
    super();
    this.release = lifetime.acquire();
  }

  retain(): McpRuntime {
    return new McpRuntime(this.extensionRegistry, this.adapters, this.serverIdentities, this.lifetime);
  }

  [Symbol.asyncDispose](): Promise<void> {
    return this.release();
  }

  scoped(allowedServers: ReadonlySet<string>) {
    return new ScopedMcpRuntime(this, new Set(allowedServers));
  }

  namespaced(allowedServers: ReadonlySet<string>) {
    return new NamespacedMcpRuntime(this, new Set(allowedServers));
  }

  static build(servers: readonly ConfiguredServer[], approved: ReadonlySet<string>, timeoutMs: number) {
    return McpRuntime.buildWithCredentials(servers, approved, timeoutMs, new NoCredentials());
  }

  static async buildWithCredentials(
    servers: readonly ConfiguredServer[],
    approved: ReadonlySet<string>,
    timeoutMs: number,
    credentials: CredentialResolver,
  ) {
    validateServerIdentities(servers);
    const registry = new ExtensionRegistry();
    const tools: McpTools[] = [];
    const identities: [string, string, string][] = [];
    const clients: StdioClient[] = [];

    try {
      for (const server of servers.filter(item => item.enabled)) {
        identities.push([server.serverId, server.environmentId, server.revision]);
        const resolved = await resolveServerCredentials(server, credentials);
        const adapter = await discoverServerAdapter(server, resolved, timeoutMs, clients);
        registerAdapter(registry, tools, server, adapter, approved);
      }
      identities.sort(compareServerIdentities);
      return new McpRuntime(registry, tools, identities, new RuntimeOwnership(() => closeClients(clients)));
    } catch (cause) {
      try {
        await closeClients(clients);
      } catch (cleanup) {
        throw new AggregateError([cause, cleanup], 'MCP discovery and client cleanup failed', { cause });
      }
      throw cause;
    }
  }
  registry() {
    return this.extensionRegistry;
  }
  tools() {
    return [...this.adapters];
  }
  definitions() {
    return this.adapters.flatMap(adapter => adapter.definitions());
  }
  identities() {
    return this.serverIdentities;
  }
  executor(call: ToolCall) {
    this.lifetime.assertLive();
    const tool = this.adapters.find(tool => tool.handles(call.name));
    if (!tool)
      throw new RunError('ToolNotFound');
    return tool;
  }
  approvedServers() {
    return new Set(this.adapters.filter(tool => tool.isApproved()).map(tool => tool.serverId()));
  }
  namespacedView() {
    return this.namespaced(this.approvedServers());
  }
  async threadHint(conversation: string) {
    await using retained = this.retain();
    const adapter = this.adapters.find(tool => tool.serverId() === 'notes' && tool.isApproved());
    if (!adapter)
      return null;
    try {
      return await adapter.threadHint(conversation);
    } catch {
      return null;
    }
  }
  override resolveName(name: string) {
    return this.adapters.some(tool => tool.handles(name)) ? 'registered' as const : 'notFound' as const;
  }
  validate(call: ToolCall) {
    return this.executor(call).validate(call);
  }
  async authorizeAndExecute(call: ToolCall) {
    await using retained = this.retain();
    return await this.executor(call).authorizeAndExecute(call);
  }
  override async resultCommitted(call: ToolCall) {
    await using retained = this.retain();
    return await this.executor(call).resultCommitted(call);
  }
}

export function validateServerIdentities(servers: readonly ConfiguredServer[]) {
  const ids = new Set<string>();
  for (const server of servers.filter(server => server.enabled)) {
    if (ids.has(server.serverId))
      throw new McpRuntimeError('Registration');
    ids.add(server.serverId);
  }
}

export class ScopedMcpRuntime extends ToolExecutor implements McpToolProvider {
  private readonly runtime: McpRuntime;
  constructor(runtime: McpRuntime, private readonly allowedServers: Set<string>) {
    super();
    this.runtime = runtime.retain();
  }
  retain(): ScopedMcpRuntime {
    return new ScopedMcpRuntime(this.runtime, new Set(this.allowedServers));
  }
  [Symbol.asyncDispose](): Promise<void> {
    return this.runtime[Symbol.asyncDispose]();
  }
  private executor(call: ToolCall) {
    const tool = this.runtime.executor(call);
    if (!this.allowedServers.has(tool.serverId()))
      throw new RunError('ToolRejected');
    return tool;
  }
  definitions() {
    return this.runtime.adapters.filter(tool => this.allowedServers.has(tool.serverId())).flatMap(tool => tool.definitions());
  }
  approvedServers() {
    return new Set(this.allowedServers);
  }
  namespacedView() {
    return this.runtime.namespaced(this.allowedServers);
  }
  override resolveName(name: string) {
    return this.runtime.resolveName(name);
  }
  validate(call: ToolCall) {
    return this.executor(call).validate(call);
  }
  async authorizeAndExecute(call: ToolCall) {
    await using retained = this.retain();
    return await this.executor(call).authorizeAndExecute(call);
  }
  override async resultCommitted(call: ToolCall) {
    await using retained = this.retain();
    return await this.executor(call).resultCommitted(call);
  }
}

async function closeClients(clients: readonly StdioClient[]): Promise<void> {
  const errors: unknown[] = [];
  for (const client of clients) {
    try {
      await client[Symbol.asyncDispose]();
    } catch (cause) {
      errors.push(cause);
    }
  }
  if (errors.length)
    throw new AggregateError(errors, 'MCP client cleanup failed');
}
