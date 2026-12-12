// Port of model/tool_intent.rs at Workbench c54f796; raw arguments never grant execution authority.
// Original Codex ResponseItem/tools-router adaptation, Apache-2.0.
import { decodeJsonValue, encodeCanonicalJsonValue } from '@research-assistant/workbench-backend-sdk/json-wire';
import type { JsonValue } from '@research-assistant/workbench-backend-sdk/json-wire';
import { ModelError } from './types.mts';
import type { ToolCall, ToolCallIntent } from './types.wire.mts';
import { argumentsJson, jsonValueEqual } from './completed.mts';
import { rustTrim } from '../primitives.mts';
import { MAX_EVENT_NAME_CHARS } from '../protocol/event.mts';

export function validateToolIdentity(callId: string, name: string): void {
  if (rustTrim(callId) === '' || rustTrim(name) === '') {
    throw new ModelError('InvalidStream');
  }
  if ([...callId].length > MAX_EVENT_NAME_CHARS || [...name].length > MAX_EVENT_NAME_CHARS) {
    throw new ModelError('BudgetExceeded');
  }
}

export interface StoredIntent {
  readonly callId: string;
  readonly name: string;
  readonly namespace?: string | null;
  readonly arguments?: JsonValue;
  readonly rawArgumentsJson?: string | null;
}

export function intentFromStored(stored: StoredIntent): ToolCallIntent {
  const hasArguments = Object.hasOwn(stored, 'arguments');
  const raw = stored.rawArgumentsJson;
  let rawArgumentsJson: string;
  if (raw != null && hasArguments) {
    let parsed: JsonValue;
    try {
      parsed = decodeJsonValue(new TextEncoder().encode(raw));
    } catch {
      throw new ModelError('InvalidStream');
    }
    if (!jsonValueEqual(parsed, stored.arguments ?? null)) {
      throw new ModelError('InvalidStream');
    }
    rawArgumentsJson = raw;
  } else if (raw != null) {
    rawArgumentsJson = raw;
  } else if (hasArguments) {
    rawArgumentsJson = new TextDecoder().decode(encodeCanonicalJsonValue(stored.arguments ?? null));
  } else {
    throw new ModelError('InvalidStream');
  }
  return {
    callId: stored.callId,
    name: stored.name,
    rawArgumentsJson,
    namespace: stored.namespace ?? null,
  };
}

export function intentFromCall(call: ToolCall): ToolCallIntent {
  validateToolIdentity(call.callId, call.name);
  return {
    callId: call.callId,
    name: call.name,
    namespace: call.namespace,
    rawArgumentsJson: argumentsJson(call),
  };
}

export class ToolCallParseError extends Error {
  constructor(cause: unknown) {
    super(cause instanceof Error ? cause.message : 'invalid tool arguments JSON', { cause });
    this.name = 'ToolCallParseError';
  }
}

export function parseToolCall(intent: ToolCallIntent): ToolCall {
  let argumentsValue: JsonValue;
  try {
    argumentsValue = decodeJsonValue(new TextEncoder().encode(intent.rawArgumentsJson));
  } catch (cause) {
    throw new ToolCallParseError(cause);
  }
  return {
    callId: intent.callId,
    name: intent.name,
    namespace: intent.namespace,
    arguments: argumentsValue,
    rawArgumentsJson: intent.rawArgumentsJson,
  };
}
