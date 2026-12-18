// Original model/chat_request.rs, c54f796. Canonical history remains intact; unsupported Chat projections fail before HTTP.
import { ModelError, validateModelRequest, argumentsJson, type ModelMessage, type ModelCapabilities, type ModelRequest } from '@research-assistant/agent-core/model';
import { encodeCanonicalJsonValue, type JsonValue } from '@research-assistant/workbench-backend-sdk/json-wire';
import * as compatibility from './responses-chat-compatibility.mts';

export const OutputTokenParameter = { MaxTokens: 'MaxTokens', MaxCompletionTokens: 'MaxCompletionTokens' } as const;
export type OutputTokenParameter = typeof OutputTokenParameter[keyof typeof OutputTokenParameter];

function geminiLeadingVersion(modelId: string): number {
  if (!modelId.startsWith('gemini-')) {
    return -1;
  }
  const match = /^(\d+(?:\.\d+)?)(?=-|$)/u.exec(modelId.slice('gemini-'.length));
  if (match === null) {
    return -1;
  }
  const parsed = Number(match[1]);
  return Number.isFinite(parsed) ? parsed : -1;
}

/**
 * Normalizes a requested reasoning_effort for Gemini's OpenAI-compatible chat endpoint so
 * legacy persisted values (e.g. "none" on Gemini 3/4/Gemma 4, or "max") never trigger HTTP 400.
 * Returning null omits reasoning_effort and lets the provider apply the model's native default.
 */
export function resolveGeminiWireReasoningEffort(modelId: string, effort: string): string | null {
  const trimmed = modelId.trim().toLowerCase();
  const normalized = trimmed.startsWith('models/') ? trimmed.slice('models/'.length) : trimmed;
  const value = effort.trim().toLowerCase();
  if (value === '') {
    return null;
  }
  // Google's OpenAI-compat schema rejects "max" on all models; map to "high".
  const mapped = value === 'max' ? 'high' : value;
  if (!['none', 'minimal', 'low', 'medium', 'high', 'xhigh'].includes(mapped)) {
    return null;
  }
  if (normalized.startsWith('gemma-')) {
    return mapped === 'minimal' || mapped === 'high' ? mapped : null;
  }
  const version = geminiLeadingVersion(normalized);
  if (version > 0 && version < 3) {
    if (mapped === 'minimal') {
      return null;
    }
    if (mapped === 'none' && !normalized.includes('flash')) {
      return null;
    }
    if (mapped === 'xhigh') {
      return 'high';
    }
    return mapped;
  }
  if (version >= 4) {
    if (mapped === 'none' || mapped === 'minimal') {
      return null;
    }
    return mapped;
  }
  // Gemini 3.x and unversioned aliases (*-latest): "none" fails on Pro/Flash-Lite and doesn't disable thinking on 3.8+,
  // "minimal" fails on Pro/3.7+/latest, and "xhigh" fails on all pre-4 models.
  if (mapped === 'none') {
    return null;
  }
  if (mapped === 'minimal' && !(normalized.includes('flash-lite') || (version >= 3 && version < 3.7 && normalized.includes('flash')))) {
    return null;
  }
  if (mapped === 'xhigh') {
    return 'high';
  }
  return mapped;
}

export function encode(request: ModelRequest, capabilities: ModelCapabilities, tokenParameter: OutputTokenParameter): Record<string, JsonValue> {
  return encodeWithDeveloperRole(request, capabilities, tokenParameter, false);
}

export function encodeWithDeveloperRole(request: ModelRequest, capabilities: ModelCapabilities, tokenParameter: OutputTokenParameter, developerRole: boolean): Record<string, JsonValue> {
  validateModelRequest(request, capabilities);
  if (request.tools.some(tool => tool.namespace !== null)) {
    throw new ModelError('UnsupportedCapability');
  }
  const messages = canonicalMessages(request.messages, developerRole);
  let pendingResults = 0;
  for (const item of messages) {
    if (item.role === 'assistant') {
      if (pendingResults !== 0)
        throw new ModelError('UnsupportedCapability');
      pendingResults = Array.isArray(item.tool_calls) ? item.tool_calls.length : 0;
    } else if (item.role === 'tool')
      pendingResults--;
  }
  const isGemini = request.model.providerId === 'gemini';
  const normalizedModelId = isGemini && request.model.modelId.startsWith('models/')
    ? request.model.modelId.slice('models/'.length)
    : request.model.modelId;
  const body: Record<string, JsonValue> = {
    model: normalizedModelId,
    messages,
    stream: true,
    n: 1n,
    stream_options: { include_usage: true },
  };
  body[tokenParameter === 'MaxTokens' ? 'max_tokens' : 'max_completion_tokens'] = BigInt(request.maxOutputTokens);
  if (request.reasoningEffort !== null) {
    const wireEffort = isGemini
      ? resolveGeminiWireReasoningEffort(normalizedModelId, request.reasoningEffort)
      : request.reasoningEffort;
    if (wireEffort !== null) {
      body.reasoning_effort = wireEffort;
    }
  }
  if (request.tools.length !== 0) {
    body.tools = request.tools.map(tool => ({
      type: 'function',
      function: {
        name: tool.name,
        description: tool.description,
        parameters: tool.parameters,
      },
    }));
    if (!isGemini) {
      body.parallel_tool_calls = request.parallelToolCalls;
    }
  }
  return body;
}

export function message(value: ModelMessage, developerRole: boolean): Record<string, JsonValue> {
  switch (value.kind) {
    case 'system': return { role: 'system', content: value.text };
    case 'developer':
      if (!developerRole)
        throw new ModelError('UnsupportedCapability');
      return { role: 'developer', content: value.text };
    case 'user': return {
      role: 'user',
      content: value.content.map(part => part.kind === 'text' ? { type: 'text', text: part.text } : {
        type: 'image_url',
        image_url: { url: `data:${part.mediaType};base64,${Buffer.from(part.bytes).toString('base64')}` },
      }),
    };
    case 'assistant': {
      let text = '';
      for (const part of value.content) {
        if (part.kind !== 'text')
          throw new ModelError('UnsupportedCapability');
        text += part.text;
      }
      const out: Record<string, JsonValue> = { role: 'assistant', content: text === '' ? null : text };
      if (value.toolCalls.length !== 0) {
        if (value.toolCalls.some(call => call.namespace !== null)) {
          throw new ModelError('UnsupportedCapability');
        }
        out.tool_calls = value.toolCalls.map(call => ({
          id: call.callId,
          type: 'function',
          function: { name: call.name, arguments: argumentsJson(call) },
        }));
      }
      return out;
    }
    case 'toolResult': return {
      role: 'tool',
      tool_call_id: value.callId,
      content: value.isError ? new TextDecoder().decode(encodeCanonicalJsonValue({ is_error: true, content: value.content })) : value.content,
    };
    case 'canonicalOutput': throw new ModelError('InvalidRequest');
  }
}

export function canonicalMessages(messages: readonly ModelMessage[], developerRole: boolean): Record<string, JsonValue>[] {
  const result: Record<string, JsonValue>[] = [];
  let previousCall = false;
  for (const item of messages) {
    if (item.kind !== 'canonicalOutput') {
      result.push(message(item, developerRole));
      previousCall = false;
      continue;
    }
    compatibility.validate(item.item);
    const common = item.item.normalized;
    if (common === null || common.type === 'reasoningSummary') {
      throw new ModelError('UnsupportedCapability');
    }
    const extraContent = compatibility.chatExtraContent(item.item);
    if (common.type === 'message') {
      result.push({
        role: 'assistant',
        content: common.text === '' ? null : common.text,
        ...(extraContent !== null ? { extra_content: extraContent } : {}),
      });
      previousCall = false;
    } else {
      const call: Record<string, JsonValue> = {
        id: common.callId,
        type: 'function',
        function: { name: common.name, arguments: common.rawArgumentsJson },
        ...(extraContent !== null ? { extra_content: extraContent } : {}),
      };
      if (previousCall) {
        const last = result.at(-1), calls = last?.tool_calls;
        if (!Array.isArray(calls))
          throw new ModelError('InvalidRequest');
        calls.push(call);
      } else {
        result.push({
          role: 'assistant',
          content: null,
          tool_calls: [call],
        });
      }
      previousCall = true;
    }
  }
  return result;
}
