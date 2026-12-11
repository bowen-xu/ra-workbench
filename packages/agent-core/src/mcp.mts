// Original transport-neutral mcp.rs at Workbench c54f796; transports/credentials stay in hosts.
import { McpError } from '@research-assistant/agent-api/mcp';
import type { JsonValue } from '@research-assistant/workbench-backend-sdk/json-wire';
import { encodeCanonicalJsonValue } from '@research-assistant/workbench-backend-sdk/json-wire';
import { rustTrim, utf8Length, hasControl } from './primitives.mts';
import type { Request, Response } from './mcp.wire.mts';
import { RequestSerde, ResponseSerde } from './mcp.wire.mts';

export type { Request, Response, ErrorObject } from './mcp.wire.mts';
export { RequestSerde, ResponseSerde, ErrorObjectSerde } from './mcp.wire.mts';
export { FrameDecoder, McpError, McpError as Error } from '@research-assistant/agent-api/mcp';
export { normalizeModelNames } from './mcp/model-names.mts';
export type { McpModelName, McpRawName } from './mcp/model-names.mts';
export { decodeThreadHint } from './mcp/thread-hint.mts';
export const MAX_FRAME_BYTES = 2 * 1024 * 1024;
export const MAX_METHOD_BYTES = 128n;
export const MAX_TOOL_BYTES = 256n;
export const MAX_TOOLS = 512;
export const MAX_TOOL_DESCRIPTION_BYTES = 65536n;
export const MAX_TOOL_RESULT_BYTES = 1048576n;

export interface ToolSpec {
  readonly name: string;
  readonly description: string;
  readonly inputSchema: JsonValue;
}

export interface ToolResult {
  readonly content: string;
  readonly isError: boolean;
}

export function jsonField(value: JsonValue, key: string): JsonValue | undefined {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? (value as Readonly<Record<string, JsonValue>>)[key] : undefined;
}

export function jsonObject(value: unknown): value is Readonly<Record<string, JsonValue>> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

export function jsonText(value: JsonValue): string {
  return new TextDecoder().decode(encodeCanonicalJsonValue(value));
}

export function decodeRequest(frame: Uint8Array): Request {
  if (frame.length === 0 || frame.length > MAX_FRAME_BYTES) {
    throw new McpError('FrameBudget');
  }
  let request: Request;
  try {
    request = RequestSerde.decode(frame);
  } catch {
    throw new McpError('InvalidRequest');
  }
  validateRequest(request);
  return request;
}

export function encodeRequest(request: Request): Uint8Array {
  validateRequest(request);
  let bytes: Uint8Array;
  try {
    bytes = RequestSerde.encode(request);
  } catch {
    throw new McpError('InvalidRequest');
  }
  if (bytes.length > MAX_FRAME_BYTES)
    throw new McpError('FrameBudget');
  return bytes;
}

export function validateRequest(request: Request): void {
  if (request.jsonrpc !== '2.0' || rustTrim(request.method) === '' || utf8Length(request.method) > MAX_METHOD_BYTES || hasControl(request.method) || !jsonObject(request.params)) {
    throw new McpError('InvalidRequest');
  }
  if (request.method === 'initialize' || request.method === 'tools/list')
    return;
  if (request.method !== 'tools/call')
    throw new McpError('UnsupportedMethod');
  const name = jsonField(request.params, 'name');
  if (typeof name !== 'string' || rustTrim(name) === '' || utf8Length(name) > MAX_TOOL_BYTES || hasControl(name)) {
    throw new McpError('InvalidTool');
  }
  const args = jsonField(request.params, 'arguments');
  if (args !== undefined && !jsonObject(args))
    throw new McpError('InvalidTool');
}

export function encodeResponse(response: Response): Uint8Array {
  validateResponse(response);
  let bytes: Uint8Array;
  try {
    bytes = ResponseSerde.encode(response);
  } catch {
    throw new McpError('InvalidRequest');
  }
  if (bytes.length > MAX_FRAME_BYTES)
    throw new McpError('FrameBudget');
  return bytes;
}

export function decodeResponse(frame: Uint8Array, expectedId: bigint): Response {
  if (frame.length === 0 || frame.length > MAX_FRAME_BYTES) {
    throw new McpError('FrameBudget');
  }
  let response: Response;
  try {
    response = ResponseSerde.decode(frame);
  } catch {
    throw new McpError('InvalidRequest');
  }
  validateResponse(response);
  if (response.id !== expectedId)
    throw new McpError('InvalidRequest');
  return response;
}

export function decodeToolsList(response: Response): ToolSpec[] {
  if (response.error !== null)
    throw new McpError('Remote', response.error.message);
  const tools = response.result === null ? undefined : jsonField(response.result.some, 'tools');
  if (!Array.isArray(tools))
    throw new McpError('InvalidTools');
  if (tools.length > MAX_TOOLS)
    throw new McpError('ToolBudget');
  const seen = new Set<string>();
  const output: ToolSpec[] = [];
  for (const tool of tools) {
    const name = jsonField(tool, 'name');
    const rawDescription = jsonField(tool, 'description');
    const description = typeof rawDescription === 'string' ? rawDescription : '';
    const rawSchema = jsonField(tool, 'inputSchema');
    const inputSchema = rawSchema === undefined ? { type: 'object' } : rawSchema;
    if (typeof name !== 'string' || rustTrim(name) === '' || utf8Length(name) > MAX_TOOL_BYTES || hasControl(name) || utf8Length(description) > MAX_TOOL_DESCRIPTION_BYTES || !jsonObject(inputSchema) || seen.has(name)) {
      throw new McpError('InvalidTools');
    }
    seen.add(name);
    output.push({
      name,
      description,
      inputSchema,
    });
  }
  return output;
}

export function decodeToolResult(response: Response): ToolResult {
  if (response.error !== null)
    return { content: response.error.message, isError: true };
  if (response.result === null)
    throw new McpError('InvalidTools');
  const result = response.result.some;
  const isError = jsonField(result, 'isError') === true;
  const blocks = jsonField(result, 'content');
  let content: string;
  if (Array.isArray(blocks)) {
    const text = blocks.map(block => {
      const text = jsonField(block, 'text');
      return typeof text === 'string' ? text : jsonText(block);
    }).join('\n');
    const structured = jsonField(result, 'structuredContent');
    content = text === '' && structured !== undefined ? jsonText(structured) : text;
  } else {
    content = blocks === undefined ? jsonText(result) : jsonText(blocks);
  }
  if (utf8Length(content) > MAX_TOOL_RESULT_BYTES)
    throw new McpError('ToolBudget');
  return { content, isError };
}

export function validateResponse(response: Response): void {
  if (response.jsonrpc !== '2.0' || (response.result !== null) === (response.error !== null) || response.error !== null && (rustTrim(response.error.message) === '' || [...response.error.message].length > 1024 || hasControl(response.error.message))) {
    throw new McpError('InvalidRequest');
  }
}
