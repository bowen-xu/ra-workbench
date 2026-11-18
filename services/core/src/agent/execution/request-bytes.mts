// Original execution/request_bytes.rs: UTF-8 content protection, independent from tokenization.
import type {ModelMessage, ContentPart, ToolCall} from '@research-assistant/agent-core/model';
import {argumentsJson, validateCompletedModelItem} from '@research-assistant/agent-core/model';
import {encodeCanonicalJsonValue, encodeJsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import {ReasoningSummarySerde} from '@research-assistant/workbench-backend-sdk/agent-shapes';
const length = (text: string): bigint => BigInt(Buffer.byteLength(text));
const contentBytes = (parts: readonly ContentPart[]): bigint => parts.reduce((sum, part) => sum + (part.kind === 'text' ? length(part.text) : BigInt(part.bytes.length)), 0n);
const callBytes = (call: ToolCall): bigint => length(call.callId) + length(call.name) + length(argumentsJson(call)) + (call.namespace === null ? 0n : BigInt(encodeJsonValue(call.namespace).length));
export function messageBytes(messages: readonly ModelMessage[]): bigint | null {
  try {let total = 0n; for (const message of messages) {
    let bytes: bigint;
    switch (message.kind) {
      case 'system': case 'developer': bytes = length(message.text); break;
      case 'toolResult': bytes = length(message.callId) + length(message.content); break;
      case 'user': bytes = contentBytes(message.content); break;
      case 'assistant': bytes = contentBytes(message.content) + message.toolCalls.reduce((sum, call) => sum + callBytes(call), 0n); break;
      case 'canonicalOutput': {
        const item = message.item; validateCompletedModelItem(item); const common = item.normalized;
        bytes = common === null ? 0n : common.type === 'message' ? length(common.text) : common.type === 'reasoningSummary' ? length(common.itemId) + length(common.text) + BigInt(encodeJsonValue(common.parts).length) : length(common.callId) + length(common.name) + length(common.rawArgumentsJson) + (common.namespace === null ? 0n : BigInt(encodeJsonValue(common.namespace).length));
        if (item.native !== null) bytes += BigInt(encodeCanonicalJsonValue(item.native).length); break;
      }
    }
    total += bytes; if (total > 0xffff_ffff_ffff_ffffn) return null;
  } return total;} catch {return null;}
}
