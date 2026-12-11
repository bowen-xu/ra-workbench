// Codex session/mod.rs::build_initial_context, pinned e363b08c9175ac1cbe5893615dd2cb9ddf95043b.
// Copyright 2025 OpenAI, Apache-2.0. Original Workbench mcp/thread_hint.rs.
import type { Response } from '../mcp.wire.mts';
import { McpError } from '@research-assistant/agent-api/mcp';
import { jsonField, MAX_TOOL_RESULT_BYTES, validateResponse } from '../mcp.mts';
import { utf8Length } from '../primitives.mts';

export function decodeThreadHint(response: Response): string | null {
  validateResponse(response);
  if (response.error !== null)
    throw new McpError('InvalidTools');
  if (response.result === null)
    throw new McpError('InvalidTools');
  const blocks = jsonField(response.result.some, 'content');
  if (!Array.isArray(blocks))
    return null;
  let text = '';
  for (const block of blocks) {
    const body = jsonField(block, 'text');
    if (typeof body !== 'string' || body === '')
      continue;
    const separator = text === '' ? 0n : 1n;
    if (utf8Length(text) + separator + utf8Length(body) > MAX_TOOL_RESULT_BYTES) {
      throw new McpError('ToolBudget');
    }
    if (separator !== 0n)
      text += '\n';
    text += body;
  }
  return text === '' ? null : text;
}
