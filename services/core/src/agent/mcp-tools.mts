// Original host-owned MCP tool adapter. One mutex/deadline owns dispatch; uncertain replies never authorize a retry.
import metadata from '../../package.json' with { type: 'json' };
import { performance } from 'node:perf_hooks';
import { ToolExecutor, RunError } from '@research-assistant/agent-core/runner';
import type { ToolCall } from '@research-assistant/agent-core/model';
import { encodeRequest, decodeToolsList, decodeToolResult, decodeThreadHint, type ToolSpec, type Request, type Response } from '@research-assistant/agent-core/mcp';
import type { ExtensionRegistry } from '@research-assistant/agent-core/extensions';
import type { JsonValue } from '@research-assistant/workbench-backend-sdk/json-wire';
import { AsyncMutex } from '../storage/synchronization.mts';
import { StdioClient } from './mcp-stdio.mts';
import { Client as HttpClient } from './mcp-http.mts';

export class Client {
  constructor(readonly kind: 'stdio' | 'http', readonly inner: StdioClient | HttpClient) { }
  request(request: Request, timeoutMs: number, signal?: AbortSignal) {
    return this.inner.request(request, timeoutMs, signal);
  }
}

export class McpTools extends ToolExecutor {
  private readonly client: AsyncMutex<Client>;
  private readonly approved = new Int32Array(new SharedArrayBuffer(4));
  private readonly nextRequest = new BigUint64Array(new SharedArrayBuffer(8));
  constructor(private readonly id: string, private readonly version: string, client: Client, private readonly specs: readonly ToolSpec[], approved: boolean, private readonly timeoutMs: number) {
    super();
    if (!/[^\p{White_Space}]/u.test(id) || !/[^\p{White_Space}]/u.test(version) || specs.length === 0 || specs.some(tool => Buffer.byteLength(tool.name) > 512)) {
      throw new RunError('ToolRejected');
    }
    this.client = new AsyncMutex(client);
    Atomics.store(this.approved, 0, Number(approved));
    Atomics.store(this.nextRequest, 0, 1n);
  }
  async threadHint(conversation: string) {
    if (this.id !== 'notes' || !this.isApproved() || !this.specs.some(tool => tool.name === 'thread_hint')) {
      throw new RunError('ToolRejected');
    }
    const response = await this.callRequest({ name: 'thread_hint', _meta: { threadId: conversation } });
    try {
      return decodeThreadHint(response);
    } catch {
      throw new RunError('ToolUnavailable');
    }
  }
  private async callRequest(params: JsonValue): Promise<Response> {
    const deadline = performance.now() + this.timeoutMs;
    const id = Atomics.add(this.nextRequest, 0, 1n);
    const request: Request = {
      jsonrpc: '2.0',
      id,
      method: 'tools/call',
      params,
    };
    try {
      encodeRequest(request);
    } catch {
      throw new RunError('ToolArguments', 'MCP request exceeds the supported wire contract');
    }
    let timer: ReturnType<typeof setTimeout> | undefined;
    const acquisition = this.client.acquire();
    let lease;
    try {
      lease = await Promise.race([
        acquisition,
        new Promise<null>(resolve => {
          timer = setTimeout(() => resolve(null), Math.max(0, deadline - performance.now()));
        }),
      ]);
      if (lease === null) {
        void acquisition.then(value => value.release());
        throw new RunError('ToolUnavailable');
      }
      if (performance.now() >= deadline || lease.value.kind === 'stdio' && (lease.value.inner as StdioClient).isFailed()) {
        throw new RunError('ToolUnavailable');
      }
      try {
        return await lease.value.request(request, Math.max(0, deadline - performance.now()));
      } catch {
        throw new RunError('ToolOutcomeUnknown');
      }
    } finally {
      if (timer)
        clearTimeout(timer);
      lease?.release();
    }
  }
  static newAuthorized(serverId: string, revision: string, client: StdioClient, tools: readonly ToolSpec[], registry: ExtensionRegistry, approved: ReadonlySet<string>, timeoutMs: number) {
    const result = new McpTools(serverId, revision, new Client('stdio', client), tools, false, timeoutMs);
    result.authorizeWithRegistry(registry, approved);
    return result;
  }
  static discover(serverId: string, revision: string, client: StdioClient, approved: boolean, timeoutMs: number) {
    return McpTools.discoverClient(serverId, revision, new Client('stdio', client), approved, timeoutMs);
  }
  static async discoverClient(serverId: string, revision: string, client: Client, approved: boolean, timeoutMs: number) {
    try {
      await client.request({
        jsonrpc: '2.0',
        id: 1n,
        method: 'initialize',
        params: {
          protocolVersion: '2025-06-18',
          capabilities: {},
          clientInfo: { name: 'research-assistant', version: metadata.version },
        },
      }, timeoutMs);
      const response = await client.request({
        jsonrpc: '2.0',
        id: 2n,
        method: 'tools/list',
        params: {},
      }, timeoutMs);
      const tools = decodeToolsList(response);
      const result = new McpTools(serverId, revision, client, tools, approved, timeoutMs);
      Atomics.store(result.nextRequest, 0, 3n);
      return result;
    } catch (cause) {
      if (cause instanceof RunError)
        throw cause;
      throw new RunError('ToolUnavailable');
    }
  }
  definitions() {
    return this.specs.map(tool => ({
      namespace: null,
      name: this.qualified(tool.name),
      description: tool.description,
      parameters: structuredClone(tool.inputSchema),
    }));
  }
  handles(name: string) {
    return this.specs.some(tool => this.qualified(tool.name) === name);
  }
  toolSpecs() {
    return this.specs;
  }
  authorizeWithRegistry(registry: ExtensionRegistry, approved: ReadonlySet<string>) {
    for (const tool of this.specs) {
      try {
        registry.authorize(this.id, this.version, this.qualified(tool.name), approved);
      } catch {
        throw new RunError('ToolRejected');
      }
    }
    Atomics.store(this.approved, 0, 1);
  }
  serverId() {
    return this.id;
  }
  isApproved() {
    return Atomics.load(this.approved, 0) !== 0;
  }
  revision() {
    return this.version;
  }
  private qualified(name: string) {
    return `${this.id}__${name}`;
  }
  private selected(call: ToolCall) {
    if (!this.isApproved() || !call.name.startsWith(this.id + '__')) {
      throw new RunError('ToolRejected');
    }
    const name = call.name.slice(this.id.length + 2);
    if (!this.specs.some(tool => tool.name === name))
      throw new RunError('ToolRejected');
    return name;
  }
  override resolveName(name: string) {
    return this.handles(name) ? 'registered' as const : 'notFound' as const;
  }
  validate(call: ToolCall) {
    this.selected(call);
  }
  async authorizeAndExecute(call: ToolCall) {
    const name = this.selected(call);
    const response = await this.callRequest({ name, arguments: call.arguments });
    let result;
    try {
      result = decodeToolResult(response);
    } catch {
      throw new RunError('ToolOutcomeUnknown');
    }
    return { content: result.content, is_error: result.isError };
  }
}
