// Original responses_request.rs, c54f796. Fixed Codex ResponsesApiRequest contract; Apache-2.0, Copyright 2025 OpenAI.
import { ModelError, validateModelRequest, argumentsJson, type ModelRequest, type ModelCapabilities, type ToolDefinition, type ModelOutputItem } from '@research-assistant/agent-core/model';
import type { AssistantMessagePhase } from '@research-assistant/agent-core/protocol';
import { compareRustStrings } from '@research-assistant/agent-core/primitives';
import { encodeCanonicalJsonValue, type JsonValue } from '@research-assistant/workbench-backend-sdk/json-wire';
import { render, sliceUtf8 } from './responses-native.mts';

export const ResponsesEndpointKind = { Platform: 'Platform', ChatGpt: 'ChatGpt' } as const;
export type ResponsesEndpointKind = typeof ResponsesEndpointKind[keyof typeof ResponsesEndpointKind];
const encodePhase = (phase: AssistantMessagePhase): string => {
  if (phase === 'commentary')
    return 'commentary';
  if (phase === 'finalAnswer')
    return 'final_answer';
  throw new ModelError('InvalidRequest');
};

export function encodeResponsesCompactionRequest(request: ModelRequest, capabilities: ModelCapabilities, endpoint: ResponsesEndpointKind): Record<string, JsonValue> {
  const body = encodeResponsesRequest(request, capabilities, endpoint);
  if (!Array.isArray(body.input))
    throw new ModelError('InvalidRequest');
  body.input.push({ type: 'compaction_trigger' });
  return body;
}

export function encodeResponsesRequest(request: ModelRequest, capabilities: ModelCapabilities, endpoint: ResponsesEndpointKind): Record<string, JsonValue> {
  validateModelRequest(request, capabilities);
  const input: JsonValue[] = [];
  for (const message of request.messages) {
    switch (message.kind) {
      case 'canonicalOutput':
        if (message.item.native !== null) {
          input.push(render(message.item));
        } else if (message.item.normalized !== null) {
          const value = encodeCommonOutput(message.item.normalized);
          if (value !== null)
            input.push(value);
        } else {
          throw new ModelError('InvalidRequest');
        }
        break;
      case 'system':
      case 'developer':
        input.push({ role: 'developer', content: message.text });
        break;
      case 'user':
        input.push({
          role: 'user',
          content: message.content.map(part => part.kind === 'text' ? { type: 'input_text', text: part.text } : {
            type: 'input_image',
            image_url: `data:${part.mediaType};base64,${Buffer.from(part.bytes).toString('base64')}`,
          }),
        });
        break;
      case 'assistant': {
        const parts: JsonValue[] = [];
        for (const part of message.content) {
          if (part.kind !== 'text')
            throw new ModelError('UnsupportedCapability');
          parts.push({ type: 'output_text', text: part.text });
        }
        if (parts.length !== 0) {
          const value: Record<string, JsonValue> = {
            type: 'message',
            role: 'assistant',
            content: parts,
          };
          if (message.phase !== null)
            value.phase = encodePhase(message.phase);
          input.push(value);
        }
        for (const call of message.toolCalls) {
          const item: Record<string, JsonValue> = {
            type: 'function_call',
            call_id: call.callId,
            name: call.name,
            arguments: argumentsJson(call),
          };
          if (call.namespace !== null)
            item.namespace = call.namespace;
          input.push(item);
        }
        break;
      }
      case 'toolResult':
        input.push({
          type: 'function_call_output',
          call_id: message.callId,
          output: message.isError ? new TextDecoder().decode(encodeCanonicalJsonValue({ is_error: true, content: message.content })) : message.content,
        });
        break;
    }
  }
  const encodedTools = encodeTools(request.tools);
  if (request.webSearch === 'live' || request.webSearch === 'cached') {
    encodedTools.push({
      type: 'web_search',
      external_web_access: request.webSearch === 'live',
    });
  }
  const body: Record<string, JsonValue> = {
    model: request.model.modelId,
    input,
    stream: true,
    store: false,
    parallel_tool_calls: request.parallelToolCalls,
    tools: encodedTools,
    tool_choice: 'auto',
    include: ['reasoning.encrypted_content'],
  };
  if (request.reasoningEffort !== null) {
    body.reasoning = { effort: request.reasoningEffort };
  }
  if (endpoint === 'Platform') {
    body.max_output_tokens = BigInt(request.maxOutputTokens);
  } else {
    body.instructions = '';
  }
  return body;
}

export function encodeTools(tools: readonly ToolDefinition[]): JsonValue[] {
  const result: Record<string, JsonValue>[] = [];
  const namespaces = new Map<string, number>();
  for (const tool of tools) {
    const fn = {
      type: 'function',
      name: tool.name,
      description: tool.description,
      parameters: tool.parameters,
      strict: false,
    };
    if (tool.namespace === null) {
      result.push(fn);
    } else {
      let index = namespaces.get(tool.namespace);
      if (index === undefined) {
        index = result.length;
        namespaces.set(tool.namespace, index);
        result.push({
          type: 'namespace',
          name: tool.namespace,
          description: `Tools in the ${tool.namespace} namespace.`,
          tools: [],
        });
      }
      const members = result[index]?.tools;
      if (!Array.isArray(members))
        throw new ModelError('InvalidRequest');
      members.push(fn);
    }
  }
  for (const index of namespaces.values()) {
    const members = result[index]?.tools;
    if (!Array.isArray(members))
      throw new ModelError('InvalidRequest');
    members.sort((a, b) => compareRustStrings((a as Record<string, JsonValue>).name as string, (b as Record<string, JsonValue>).name as string));
  }
  return result;
}

export function encodeCommonOutput(item: ModelOutputItem): JsonValue | null {
  switch (item.type) {
    case 'reasoningSummary': {
      const parts: JsonValue[] = [];
      for (const [index, part] of item.parts.entries()) {
        if (part.index !== String(index))
          throw new ModelError('UnsupportedCapability');
        const end = part.startByte + part.lenByte;
        if (end > (1n << 64n) - 1n)
          throw new ModelError('InvalidRequest');
        let text;
        try {
          text = sliceUtf8(item.text, part.startByte, end);
        } catch {
          throw new ModelError('InvalidRequest');
        }
        parts.push({ type: 'summary_text', text });
      }
      return {
        type: 'reasoning',
        id: item.itemId,
        summary: parts,
      };
    }
    case 'message': {
      if (item.text === '')
        return null;
      const value: Record<string, JsonValue> = {
        type: 'message',
        role: 'assistant',
        content: [{ type: 'output_text', text: item.text }],
      };
      if (item.phase !== null)
        value.phase = encodePhase(item.phase);
      return value;
    }
    case 'toolCall': {
      const value: Record<string, JsonValue> = {
        type: 'function_call',
        call_id: item.callId,
        name: item.name,
        arguments: item.rawArgumentsJson,
      };
      if (item.namespace !== null)
        value.namespace = item.namespace;
      return value;
    }
  }
}
