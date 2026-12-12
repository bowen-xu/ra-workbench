import { isJsonObject } from '@research-assistant/agent-core/primitives';
// Original MCP stdio framing on the shared process owner. Aborted/late replies poison the client.
import { FrameDecoder, encodeRequest, decodeResponse, McpError, type Request, type Response } from '@research-assistant/agent-core/mcp';
import { decodeJsonValue } from '@research-assistant/workbench-backend-sdk/json-wire';
import { OutputStream, PipeProcess, ProcessError, type PipeInput, type ProcessSpec } from './process.mts';

const MESSAGES = {
  Process: 'MCP process could not start or write',
  Protocol: 'MCP protocol rejected the response',
  Timeout: 'MCP response timed out',
  Closed: 'MCP process closed before responding',
  StderrBudget: 'MCP stderr exceeded its diagnostic budget',
};

export class McpStdioError extends Error {
  constructor(readonly kind: keyof typeof MESSAGES, readonly original?: unknown) {
    super(MESSAGES[kind], original === undefined ? undefined : { cause: original });
    this.name = 'McpStdioError';
  }
}
export { McpStdioError as Error };

export class StdioClient implements Disposable, AsyncDisposable {
  private readonly decoder = new FrameDecoder();
  private readonly pending: Uint8Array[] = [];
  private diagnostics = Buffer.alloc(0);
  private failed = false;
  private constructor(private readonly process: PipeProcess, private readonly input: PipeInput) { }
  static spawn(spec: ProcessSpec) {
    try {
      const [process, input] = PipeProcess.spawn(spec);
      return new StdioClient(process, input);
    } catch (cause) {
      throw new McpStdioError('Process', cause);
    }
  }
  isFailed() {
    return this.failed;
  }
  private poison() {
    this.failed = true;
    try {
      this.process.terminate();
    } catch { }
  }
  async request(request: Request, waitMs: number, signal?: AbortSignal): Promise<Response> {
    if (this.failed)
      throw new McpStdioError('Closed');
    let completed = false, timedOut = false;
    const controller = new AbortController();
    const timer = setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, waitMs);
    const cancel = () => controller.abort(signal?.reason);
    signal?.addEventListener('abort', cancel, { once: true });
    if (signal?.aborted)
      cancel();
    try {
      try {
        const response = await this.requestInner(request, controller.signal);
        completed = true;
        return response;
      } catch (cause) {
        if (timedOut) {
          this.poison();
          completed = true;
          throw new McpStdioError('Timeout');
        }
        if (signal?.aborted)
          throw signal.reason;
        completed = true;
        throw cause;
      }
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener('abort', cancel);
      if (!completed)
        this.poison();
    }
  }
  private async requestInner(request: Request, signal: AbortSignal) {
    let encoded: Uint8Array;
    try {
      encoded = encodeRequest(request);
    } catch (cause) {
      throw new McpStdioError('Protocol', cause);
    }
    const bytes = Buffer.concat([encoded, Buffer.from('\n')]);
    let written = 0;
    while (written < bytes.length) {
      let count: number;
      try {
        count = await this.input.write(bytes.subarray(written), signal);
      } catch (cause) {
        this.poison();
        if (signal.aborted)
          throw cause;
        throw new McpStdioError('Process', cause);
      }
      if (count === 0) {
        this.poison();
        throw new McpStdioError('Closed');
      }
      written += count;
    }
    let frame: Uint8Array;
    try {
      frame = await this.nextFrame(request.id, signal);
    } catch (cause) {
      this.poison();
      throw cause;
    }
    try {
      return decodeResponse(frame, request.id);
    } catch (cause) {
      this.poison();
      throw new McpStdioError('Protocol', cause);
    }
  }
  private async nextFrame(expectedId: bigint, signal: AbortSignal) {
    for (;;) {
      while (this.pending.length) {
        const frame = this.pending.shift()!;
        if (isNotification(frame))
          continue;
        try {
          decodeResponse(frame, expectedId);
        } catch (cause) {
          throw new McpStdioError('Protocol', cause);
        }
        return frame;
      }
      let chunk;
      try {
        chunk = await this.process.nextOutput(signal);
      } catch (cause) {
        if (signal.aborted)
          throw cause;
        throw new McpStdioError('Process', cause);
      }
      if (chunk === null)
        throw new McpStdioError('Closed');
      if (chunk.stream === OutputStream.Stdout) {
        try {
          this.pending.push(...this.decoder.push(chunk.bytes));
        } catch (cause) {
          throw new McpStdioError('Protocol', cause);
        }
      } else {
        this.diagnostics = Buffer.concat([this.diagnostics, chunk.bytes]);
        if (this.diagnostics.length > 16 * 1024)
          throw new McpStdioError('StderrBudget');
      }
    }
  }
  stderr() {
    return this.diagnostics;
  }
  async [Symbol.asyncDispose](): Promise<void> {
    this.failed = true;
    try {
      await this.process[Symbol.asyncDispose]();
    } finally {
      this.input.close();
    }
  }
  [Symbol.dispose]() {
    this.failed = true;
    this.process[Symbol.dispose]();
    this.input.close();
  }
}

export function isNotification(frame: Uint8Array) {
  let value;
  try {
    value = decodeJsonValue(frame);
  } catch {
    throw new McpStdioError('Protocol', new McpError('InvalidRequest'));
  }
  if (!isJsonObject(value))
    return false;
  if (Object.hasOwn(value, 'id'))
    return false;
  const method = value.method;
  if (typeof method !== 'string')
    return false;
  if (!/[^\p{White_Space}]/u.test(method) || Buffer.byteLength(method) > 128 || /\p{Cc}/u.test(method) || Object.hasOwn(value, 'params') && (value.params === undefined || !isJsonObject(value.params))) {
    throw new McpStdioError('Protocol', new McpError('InvalidRequest'));
  }
  return true;
}
