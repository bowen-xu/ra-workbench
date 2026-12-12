// Original checkpoint/messages.rs storage and restore algorithms, Workbench c54f796.
import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex } from '@noble/hashes/utils.js';
import { decodeJsonValue } from '@research-assistant/workbench-backend-sdk/json-wire';
import type { StoredCall, StoredContent, StoredMessage } from '../checkpoint.wire.mts';
import type { ContentPart, ModelMessage } from '../../model/types.mts';
import { jsonValueEqual, validateCompletedModelItem } from '../../model/completed.mts';
import { CompactionFailure } from '../compaction-strategy.mts';
import { isNilUuid, rustTrim } from '../../primitives.mts';

const invalid = (): never => {
  throw new CompactionFailure('InvalidOutput');
};

function validateItem(item: Parameters<typeof validateCompletedModelItem>[0]): void {
  try {
    validateCompletedModelItem(item);
  } catch {
    invalid();
  }
}

export function validateRetained(messages: readonly StoredMessage[], allowDeveloper: boolean): void {
  const pending = new Set<string>(), used = new Set<string>();
  const addCall = (id: string): void => {
    if (used.has(id) || pending.has(id))
      invalid();
    used.add(id);
    pending.add(id);
  };
  for (const message of messages) {
    let content: readonly StoredContent[] | null = null;
    switch (message.role) {
      case 'developer':
        if (!allowDeveloper || message.text === '' || pending.size !== 0)
          invalid();
        break;
      case 'user':
        if (message.source_item_id !== null && isNilUuid(message.source_item_id) || pending.size !== 0) {
          invalid();
        }
        content = message.content;
        break;
      case 'assistant':
        for (const call of message.tool_calls) {
          if (call.call_id === '' || call.name === '')
            invalid();
          if (call.raw_arguments_json !== null) {
            try {
              if (!jsonValueEqual(decodeJsonValue(new TextEncoder().encode(call.raw_arguments_json)), call.arguments)) {
                invalid();
              }
            } catch {
              invalid();
            }
          }
          addCall(call.call_id);
        }
        content = message.content;
        break;
      case 'canonical_output':
        validateItem(message.item);
        if (message.item.normalized?.type === 'toolCall') {
          addCall(message.item.normalized.callId);
        }
        break;
      case 'tool_result':
        if (!pending.delete(message.call_id))
          invalid();
        break;
    }
    if (content?.some(part => part.type === 'image' && (rustTrim(part.media_type) === '' || part.byte_length === 0n
      || !/^[0-9a-fA-F]{64}$/u.test(part.sha256)))) {
      invalid();
    }
  }
  if (pending.size !== 0)
    invalid();
}

export function storeMessages(messages: readonly ModelMessage[]): StoredMessage[] {
  return messages.map(message => {
    switch (message.kind) {
      case 'system': return invalid();
      case 'developer': return { role: 'developer', text: message.text };
      case 'canonicalOutput':
        validateItem(message.item);
        return { role: 'canonical_output', item: structuredClone(message.item) };
      case 'user': return {
        role: 'user',
        content: storeParts(message.content),
        source_item_id: message.sourceItemId,
      };
      case 'assistant': return {
        role: 'assistant',
        content: storeParts(message.content),
        phase: message.phase,
        tool_calls: message.toolCalls.map(call => ({
          call_id: call.callId,
          name: call.name,
          namespace: call.namespace,
          arguments: structuredClone(call.arguments),
          raw_arguments_json: call.rawArgumentsJson,
        })),
      };
      case 'toolResult': return {
        role: 'tool_result',
        call_id: message.callId,
        content: message.content,
        is_error: message.isError,
      };
    }
  });
}

function storeParts(parts: readonly ContentPart[]): StoredContent[] {
  return parts.map(part => part.kind === 'text' ? { type: 'text', text: part.text }
    : {
      type: 'image',
      media_type: part.mediaType,
      sha256: bytesToHex(sha256(part.bytes)),
      byte_length: BigInt(part.bytes.length),
    });
}

export function restoreMessages(messages: readonly StoredMessage[], images: (hash: string) => Uint8Array | null): ModelMessage[] {
  const parts = (content: readonly StoredContent[]): ContentPart[] => content.map(part => {
    if (part.type === 'text')
      return { kind: 'text', text: part.text };
    const bytes = images(part.sha256) ?? invalid();
    if (BigInt(bytes.length) !== part.byte_length || bytesToHex(sha256(bytes)) !== part.sha256) {
      invalid();
    }
    return {
      kind: 'image',
      mediaType: part.media_type,
      bytes,
    };
  });
  return messages.map(message => {
    switch (message.role) {
      case 'developer': return { kind: 'developer', text: message.text };
      case 'canonical_output':
        validateItem(message.item);
        return { kind: 'canonicalOutput', item: structuredClone(message.item) };
      case 'user': return {
        kind: 'user',
        content: parts(message.content),
        sourceItemId: message.source_item_id,
      };
      case 'assistant': return {
        kind: 'assistant',
        content: parts(message.content),
        phase: message.phase,
        toolCalls: message.tool_calls.map(call => ({
          callId: call.call_id,
          name: call.name,
          namespace: call.namespace,
          arguments: structuredClone(call.arguments),
          rawArgumentsJson: call.raw_arguments_json,
        })),
      };
      case 'tool_result': return {
        kind: 'toolResult',
        callId: message.call_id,
        content: message.content,
        isError: message.is_error,
      };
    }
  });
}
