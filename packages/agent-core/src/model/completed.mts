// Port of model/completed.rs at Workbench c54f796.
import { decodeJsonValue, encodeJsonValue, encodeCanonicalJsonValue } from '@research-assistant/workbench-backend-sdk/json-wire';
import type { JsonValue } from '@research-assistant/workbench-backend-sdk/json-wire';
import { defineSerde } from '@research-assistant/workbench-backend-sdk/serde';
import { NativeItemData, NativeItemError, MAX_NATIVE_ITEM_BYTES } from '../protocol/native-item.mts';
import { NativeItemDataSerde } from '../protocol/native-item.wire.mts';
import { ReasoningSummaryPartSerde } from '../protocol/reasoning.wire.mts';
import { validateSummaryParts } from '../protocol/reasoning.mts';
import { isNilUuid, isJsonObject, utf8Length } from '../primitives.mts';
import { ModelError } from './types.mts';
import type { ModelMessage } from './types.mts';
import type { ToolCall, CompletedModelItem, CapturedHistoryRef } from './types.wire.mts';
import { validateToolIdentity } from './tool-intent.mts';

export function jsonValueEqual(left: JsonValue, right: JsonValue): boolean {
  if (left === right)
    return true;
  if (left === null || right === null || typeof left !== 'object' || typeof right !== 'object') {
    return false;
  }
  if (Array.isArray(left) || Array.isArray(right)) {
    return Array.isArray(left) && Array.isArray(right)
      && left.length === right.length && left.every((value, index) => jsonValueEqual(value, right[index] ?? null));
  }
  if (!isJsonObject(left) || !isJsonObject(right))
    return false;
  const entries = Object.entries(left);
  return entries.length === Object.keys(right).length && entries.every(([key, value]) => {
    const other = right[key];
    return Object.hasOwn(right, key) && other !== undefined && jsonValueEqual(value, other);
  });
}

export function argumentsJson(call: ToolCall): string {
  if (call.rawArgumentsJson !== null) {
    let parsed: JsonValue;
    try {
      parsed = decodeJsonValue(new TextEncoder().encode(call.rawArgumentsJson));
    } catch {
      throw new ModelError('InvalidStream');
    }
    if (!jsonValueEqual(parsed, call.arguments)) {
      throw new ModelError('InvalidStream');
    }
    return call.rawArgumentsJson;
  }
  return new TextDecoder().decode(encodeCanonicalJsonValue(call.arguments));
}
const partsSerde = defineSerde<readonly import('../protocol/reasoning.wire.mts').ReasoningSummaryPart[]>({
  kind: 'array',
  item: { kind: 'ref', resolve: () => ReasoningSummaryPartSerde.shape },
});

export function completedMetadataBytes(item: CompletedModelItem): bigint {
  let native = 0n, namespace = 0n;
  try {
    if (item.native !== null) {
      native = BigInt(NativeItemDataSerde.encode(item.native).length);
    }
    if (item.normalized?.type === 'toolCall' && item.normalized.namespace !== null) {
      namespace = BigInt(encodeJsonValue(item.normalized.namespace).length);
    } else if (item.normalized?.type === 'reasoningSummary') {
      namespace = BigInt(partsSerde.encode(item.normalized.parts).length);
    }
  } catch {
    throw new ModelError('InvalidStream');
  }
  const total = native + namespace;
  if (total > (1n << 64n) - 1n)
    throw new ModelError('BudgetExceeded');
  return total;
}

export function validateCompletedModelItem(item: CompletedModelItem): void {
  if (item.normalized === null && item.native === null || item.canonicalItemId !== null && isNilUuid(item.canonicalItemId)) {
    throw new ModelError('InvalidStream');
  }
  if (item.native !== null) {
    try {
      NativeItemData.fromWire(item.native).validate();
    } catch (error) {
      throw new ModelError(error instanceof NativeItemError && error.code === 'ByteLimit' ? 'BudgetExceeded' : 'InvalidStream');
    }
  }
  if (completedMetadataBytes(item) > BigInt(MAX_NATIVE_ITEM_BYTES)) {
    throw new ModelError('BudgetExceeded');
  }
  const normalized = item.normalized;
  if (normalized?.type === 'message') {
    if (normalized.itemId === '' || utf8Length(normalized.itemId) > 1024n || normalized.phase === 'reasoning'
      || item.native?.item_id != null && item.native.item_id !== normalized.itemId) {
      throw new ModelError('InvalidStream');
    }
  } else if (normalized?.type === 'toolCall') {
    validateToolIdentity(normalized.callId, normalized.name);
  } else if (normalized?.type === 'reasoningSummary') {
    if (normalized.itemId === '' || utf8Length(normalized.itemId) > 1024n || !validateSummaryParts(normalized.text, normalized.parts)
      || item.native?.item_id != null && item.native.item_id !== normalized.itemId) {
      throw new ModelError('InvalidStream');
    }
  }
  if (normalized === null && item.native !== null && ['message', 'function_call'].includes(item.native.item_type)) {
    throw new ModelError('InvalidStream');
  }
}

export function hasToolCalls(message: ModelMessage): boolean {
  return message.kind === 'assistant' ? message.toolCalls.length !== 0
    : message.kind === 'canonicalOutput' && message.item.normalized?.type === 'toolCall';
}
export function* toolCallIdentities(message: ModelMessage): IterableIterator<readonly [string, string]> {
  if (message.kind === 'assistant') {
    for (const call of message.toolCalls)
      yield [call.callId, call.name];
  } else if (message.kind === 'canonicalOutput' && message.item.normalized?.type === 'toolCall') {
    const call = message.item.normalized;
    yield [call.callId, call.name];
  }
}

export function validateCapturedHistory(captured: CapturedHistoryRef): void {
  const turns = new Set<string>(), users = new Set<string>();
  if (isNilUuid(captured.conversationId) || captured.afterSeq > captured.throughSeq || captured.throughSeq > 9007199254740991n) {
    throw new ModelError('InvalidRequest');
  }
  for (const turn of captured.turns) {
    if (isNilUuid(turn.turnId) || turns.has(turn.turnId)) {
      throw new ModelError('InvalidRequest');
    }
    turns.add(turn.turnId);
    for (const id of turn.userItemIds) {
      if (isNilUuid(id) || users.has(id))
        throw new ModelError('InvalidRequest');
      users.add(id);
    }
  }
}
