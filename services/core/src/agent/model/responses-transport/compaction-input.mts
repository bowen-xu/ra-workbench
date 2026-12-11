import { isJsonObject } from '@research-assistant/agent-core/primitives';
// Original compaction_input.rs, c54f796. Codex prompt-only normalization e363b08c, Apache-2.0, Copyright 2025 OpenAI; never persisted into the journal.
import { v5 as uuidV5 } from '../../../runtime/uuid.mts';
import { ModelError, type ModelRequest } from '@research-assistant/agent-core/model';
import type { JsonValue } from '@research-assistant/workbench-backend-sdk/json-wire';
import { field } from '../responses-decoder.mts';

export * as budget from './compaction-input/budget.mts';
export const SYNTHETIC_NAMESPACE = '90d38d3e-6a5b-4d52-bfe2-2f1e634bfac4';
export const IMAGE_OMITTED = 'image content omitted because you do not support image input';
export const AUDIO_OMITTED = 'audio content omitted because you do not support audio input';

export function prepareRequest(request: ModelRequest, vision: boolean): ModelRequest {
  const prepared = structuredClone(request);
  if (vision)
    return prepared;
  return {
    ...prepared,
    messages: prepared.messages.map(message => message.kind === 'user' || message.kind === 'assistant' ? {
      ...message,
      content: message.content.map(part => part.kind === 'image' ? { kind: 'text' as const, text: IMAGE_OMITTED } : part),
    } : message),
  };
}
export const outputKind = (kind: JsonValue): string | null => ['function_call_output', 'custom_tool_call_output', 'tool_search_output'].includes(String(kind)) ? kind as string : null;
export const callOutputKind = (kind: JsonValue): string | null => kind === 'function_call' || kind === 'local_shell_call' ? 'function_call_output' : kind === 'custom_tool_call' ? 'custom_tool_call_output' : kind === 'tool_search_call' ? 'tool_search_output' : null;

export function normalizeBody(body: Record<string, JsonValue>, vision: boolean): void {
  const input = body.input;
  if (!Array.isArray(input))
    throw new ModelError('InvalidRequest');
  const outputs = new Set<string>();
  const calls = new Set<string>();
  const key = (kind: string, id: string) => kind + '\0' + id;
  for (const item of input) {
    const id = field(item, 'call_id');
    if (typeof id !== 'string')
      continue;
    const output = outputKind(field(item, 'type'));
    const call = callOutputKind(field(item, 'type'));
    if (output !== null)
      outputs.add(key(output, id));
    if (call !== null)
      calls.add(key(call, id));
  }
  const normalized: JsonValue[] = [];
  for (const item of input) {
    const id = field(item, 'call_id');
    const kind = field(item, 'type');
    const output = outputKind(kind);
    const call = callOutputKind(kind);
    if (output !== null && typeof id === 'string' && !calls.has(key(output, id)) && !(output === 'tool_search_output' && field(item, 'execution') === 'server')) {
      continue;
    }
    normalized.push(structuredClone(item));
    if (call !== null && typeof id === 'string' && !outputs.has(key(call, id))) {
      const source = field(item, 'id');
      normalized.push(missingOutput(call, id, typeof source === 'string' ? source : null));
    }
  }
  for (const item of normalized)
    normalizeMedia(item, vision);
  body.input = normalized;
}

export function normalizeRestoredMedia(body: Record<string, JsonValue>, vision: boolean): void {
  if (!Array.isArray(body.input))
    throw new ModelError('InvalidRequest');
  for (const item of body.input)
    normalizeMedia(item, vision);
}

export function missingOutput(kind: string, callId: string, sourceId: string | null): JsonValue {
  const prefix = kind === 'tool_search_output' ? 'tso' : kind === 'custom_tool_call_output' ? 'ctco' : 'fco';
  const output: Record<string, JsonValue> = kind === 'tool_search_output' ? {
    type: kind,
    call_id: callId,
    status: 'completed',
    execution: 'client',
    tools: [],
  } : {
    type: kind,
    call_id: callId,
    output: 'aborted',
  };
  if (sourceId !== null && sourceId !== '') {
    output.id = `${prefix}_${uuidV5(`${prefix}:${sourceId}`, SYNTHETIC_NAMESPACE)}`;
  }
  return output;
}

export function normalizeMedia(item: JsonValue, vision: boolean): void {
  if (!isJsonObject(item))
    return;
  let parts: JsonValue | undefined;
  const kind = item.type;
  if ((kind === 'message' || kind === undefined) && Object.hasOwn(item, 'role')) {
    parts = item.content;
  } else if (kind === 'function_call_output' || kind === 'custom_tool_call_output') {
    parts = item.output;
  } else if (kind === 'image_generation_call' && !vision) {
    Object.assign(item, { result: '' });
    return;
  }
  if (Array.isArray(parts)) {
    for (let index = 0; index < parts.length; index++) {
      const type = field(parts[index], 'type');
      const reason = type === 'input_image' && !vision ? IMAGE_OMITTED : type === 'input_audio' ? AUDIO_OMITTED : null;
      if (reason !== null)
        parts[index] = { type: 'input_text', text: reason };
    }
  }
}
