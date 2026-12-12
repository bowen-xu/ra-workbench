import { setSensitiveHeader } from '../runtime/sensitive-headers.mts';
// Original one-request Streamable HTTP MCP boundary. Credentials never follow redirects.
import { decodeResponse, encodeRequest, type Request, type Response } from '@research-assistant/agent-core/mcp';

const SESSION_HEADER = 'Mcp-Session-Id';
export const MAX_RESPONSE_BYTES = 4 * 1024 * 1024;
const MESSAGES = {
  Request: 'MCP HTTP request failed',
  Budget: 'MCP HTTP response exceeded its budget',
  Protocol: 'MCP HTTP response was not valid JSON-RPC',
  Timeout: 'MCP HTTP response timed out',
};

export class McpHttpError extends Error {
  constructor(readonly kind: keyof typeof MESSAGES) {
    super(MESSAGES[kind]);
    this.name = 'McpHttpError';
  }
}
export { McpHttpError as Error };

export class Client {
  private readonly url: URL;
  private readonly headers: Headers;
  private sessionId: string | null = null;
  constructor(url: string, secret: string | null = null) {
    try {
      this.url = new URL(url);
      this.headers = new Headers({ accept: 'application/json, text/event-stream' });
      if (secret !== null) {
        setSensitiveHeader(this.headers, 'authorization', `Bearer ${secret}`);
      }
    } catch {
      throw new McpHttpError('Request');
    }
  }
  async request(request: Request, waitMs: number, signal?: AbortSignal): Promise<Response> {
    const controller = new AbortController();
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, waitMs);
    const cancel = () => controller.abort(signal?.reason);
    signal?.addEventListener('abort', cancel, { once: true });
    if (signal?.aborted)
      cancel();
    let reader: ReadableStreamDefaultReader<Uint8Array> | undefined;
    try {
      const headers = new Headers(this.headers);
      const authorization = this.headers.get('authorization');
      if (authorization !== null) {
        setSensitiveHeader(headers, 'authorization', authorization);
      }
      headers.set('content-type', 'application/json');
      if (this.sessionId !== null)
        headers.set(SESSION_HEADER, this.sessionId);
      let response: globalThis.Response;
      try {
        response = await fetch(this.url, {
          method: 'POST',
          headers,
          body: Buffer.from(encodeRequest(request)),
          redirect: 'manual',
          signal: controller.signal,
        });
      } catch {
        throw new McpHttpError('Request');
      }
      const session = response.headers.get(SESSION_HEADER);
      if (session !== null)
        this.sessionId = session;
      if (!response.ok)
        throw new McpHttpError('Request');
      const chunks: Uint8Array[] = [];
      let count = 0;
      if (response.body) {
        reader = response.body.getReader();
        for (;;) {
          let result: ReadableStreamReadResult<Uint8Array>;
          try {
            result = await reader.read();
          } catch {
            throw new McpHttpError('Request');
          }
          if (result.done)
            break;
          if (count + result.value.length > MAX_RESPONSE_BYTES) {
            throw new McpHttpError('Budget');
          }
          count += result.value.length;
          chunks.push(result.value);
        }
      }
      const bytes = Buffer.concat(chunks, count);
      let body: Uint8Array = bytes;
      if (bytes.subarray(0, 5).equals(Buffer.from('data:')) || bytes.includes(Buffer.from('\ndata:'))) {
        let found: Buffer | undefined;
        for (let offset = 0; offset <= bytes.length;) {
          const newline = bytes.indexOf(10, offset);
          const end = newline < 0 ? bytes.length : newline;
          const line = bytes.subarray(offset, end);
          offset = end + 1;
          if (!line.subarray(0, 5).equals(Buffer.from('data:')))
            continue;
          let start = 5, finish = line.length;
          while (start < finish && [9, 10, 11, 12, 13, 32].includes(line[start]!))
            start++;
          while (finish > start && [9, 10, 11, 12, 13, 32].includes(line[finish - 1]!))
            finish--;
          if (start < finish) {
            found = line.subarray(start, finish);
            break;
          }
        }
        if (!found)
          throw new McpHttpError('Protocol');
        body = found;
      }
      try {
        return decodeResponse(body, request.id);
      } catch {
        throw new McpHttpError('Protocol');
      }
    } catch (cause) {
      if (timedOut)
        throw new McpHttpError('Timeout');
      if (signal?.aborted)
        throw signal.reason;
      throw cause;
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener('abort', cancel);
      if (reader) {
        try {
          await reader.cancel();
        } catch { }
      }
      reader?.releaseLock();
    }
  }
}
