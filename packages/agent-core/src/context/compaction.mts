// Original deterministic projection from context/compaction.rs, c54f796; Codex-derived boundaries, Apache-2.0.
import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex } from '@noble/hashes/utils.js';
import { encodeCanonicalJsonValue } from '@research-assistant/workbench-backend-sdk/json-wire';
import { CompletedModelItemSerde } from '../model/types.wire.mts';
import type { ContentPart, ModelMessage } from '../model/types.mts';
import { saturatingUsizeAdd, utf8Length, utf8Prefix } from '../primitives.mts';

export interface CompactionRecord {
  readonly original_message_count: bigint;
  readonly retained_message_count: bigint;
  readonly omitted_message_count: bigint;
  readonly original_bytes: bigint;
  readonly retained_bytes: bigint;
  readonly history_sha256: string;
  readonly summary_input: string;
}

export interface CompactedHistory {
  readonly messages: readonly ModelMessage[];
  readonly record: CompactionRecord;
}

export interface CompactionPolicy {
  readonly trigger_bytes: bigint;
  readonly request_max_bytes: bigint;
  readonly summary_max_bytes: bigint;
}

export class CompactionError extends Error {
  constructor(readonly code: 'InvalidBudget' | 'NoUserMessage') {
    super(code === 'InvalidBudget' ? 'compaction budget is invalid'
      : 'history cannot be compacted without retaining a user message');
    this.name = 'CompactionError';
  }
}

export function validateCompactionPolicy(policy: CompactionPolicy): void {
  if (policy.trigger_bytes === 0n || policy.request_max_bytes === 0n || policy.summary_max_bytes === 0n
    || policy.trigger_bytes < policy.request_max_bytes) {
    throw new CompactionError('InvalidBudget');
  }
}

export function compactIfNeeded(history: readonly ModelMessage[], policy: CompactionPolicy): CompactedHistory | null {
  validateCompactionPolicy(policy);
  const bytes = history.reduce((sum, message) => sum + messageBytes(message), 0n);
  return bytes < policy.trigger_bytes ? null : compactHistory(history, policy.request_max_bytes, policy.summary_max_bytes);
}

export function compactHistory(history: readonly ModelMessage[], maxBytes: bigint, summaryMaxBytes: bigint): CompactedHistory {
  if (maxBytes === 0n || summaryMaxBytes === 0n) {
    throw new CompactionError('InvalidBudget');
  }
  const sizes = history.map(messageBytes);
  const originalBytes = sizes.reduce((a, b) => a + b, 0n);
  const historySha256 = hashHistory(history);
  if (originalBytes <= maxBytes) {
    return {
      messages: structuredClone(history),
      record: {
        original_message_count: BigInt(history.length),
        retained_message_count: BigInt(history.length),
        omitted_message_count: 0n,
        original_bytes: originalBytes,
        retained_bytes: originalBytes,
        history_sha256: historySha256,
        summary_input: '',
      },
    };
  }
  const first = history.findIndex(message => message.kind !== 'system' && message.kind !== 'developer');
  const systemEnd = first === -1 ? history.length : first;
  let start: number | null = null;
  for (let cursor = history.length - 1; cursor >= systemEnd; cursor--) {
    if (history[cursor]?.kind !== 'user')
      continue;
    const candidateBytes = [...sizes.slice(cursor), ...sizes.slice(0, systemEnd)].reduce((a, b) => a + b, 0n);
    if (candidateBytes > maxBytes)
      break;
    start = cursor;
  }
  if (start === null)
    throw new CompactionError('NoUserMessage');
  const messages = structuredClone([...history.slice(0, systemEnd), ...history.slice(start)]);
  if (!messages.some(message => message.kind === 'user')) {
    throw new CompactionError('NoUserMessage');
  }
  return {
    messages,
    record: {
      original_message_count: BigInt(history.length),
      retained_message_count: BigInt(systemEnd + history.length - start),
      omitted_message_count: BigInt(Math.max(0, start - systemEnd)),
      original_bytes: originalBytes,
      retained_bytes: messages.reduce((sum, message) => sum + messageBytes(message), 0n),
      history_sha256: historySha256,
      summary_input: boundedText(history.slice(systemEnd, start), summaryMaxBytes),
    },
  };
}

function messageBytes(message: ModelMessage): bigint {
  switch (message.kind) {
    case 'system':
    case 'developer': return utf8Length(message.text);
    case 'canonicalOutput': try {
      return BigInt(CompletedModelItemSerde.encode(message.item).length);
    } catch {
      return (1n << 64n) - 1n;
    }
    case 'user':
    case 'assistant': {
      let content = message.content.reduce((sum, part) => sum + (part.kind === 'text' ? utf8Length(part.text) : BigInt(part.bytes.length)), 0n);
      if (message.kind === 'assistant') {
        for (const call of message.toolCalls) {
          content = saturatingUsizeAdd(saturatingUsizeAdd(content, call.rawArgumentsJson === null
            ? BigInt(encodeCanonicalJsonValue(call.arguments).length) : utf8Length(call.rawArgumentsJson)), call.namespace === null ? 0n : utf8Length(call.namespace));
        }
      }
      return content;
    }
    case 'toolResult': return utf8Length(message.content);
  }
}

function boundedText(messages: readonly ModelMessage[], maxBytes: bigint): string {
  let result = '';
  for (const message of messages) {
    let role: string;
    let texts: string[];
    switch (message.kind) {
      case 'system':
      case 'developer':
        role = message.kind;
        texts = [message.text];
        break;
      case 'canonicalOutput': {
        const item = message.item.normalized;
        role = item?.type === 'reasoningSummary' ? 'reasoning-summary' : item === null ? 'provider-native' : 'assistant';
        texts = item?.type === 'message' || item?.type === 'reasoningSummary' ? [item.text] : [];
        break;
      }
      case 'user':
      case 'assistant':
        role = message.kind;
        texts = message.content.flatMap(part => part.kind === 'text' ? [part.text] : []);
        break;
      case 'toolResult':
        role = 'tool';
        texts = [message.content];
        break;
    }
    if (result !== '')
      result += '\n';
    result += role + ': ' + texts.join('\n');
    if (utf8Length(result) >= maxBytes)
      break;
  }
  return truncateTextToBytes(result, maxBytes);
}

export function truncateTextToBytes(text: string, maxBytes: bigint): string {
  return utf8Prefix(text, maxBytes);
}
/** Source-private hash helper is exported for the same-module original test port. */
export function hashHistory(history: readonly ModelMessage[]): string {
  const hash = sha256.create(), text = new TextEncoder();
  const tag = (value: string): void => {
    hash.update(text.encode(value));
  };
  const bytes = (value: Uint8Array): void => {
    const length = new Uint8Array(8);
    new DataView(length.buffer).setBigUint64(0, BigInt(value.length), true);
    hash.update(length);
    hash.update(value);
  };
  const string = (value: string): void => bytes(text.encode(value));
  const parts = (content: readonly ContentPart[]): void => {
    for (const part of content) {
      if (part.kind === 'text') {
        tag('text\0');
        string(part.text);
      } else {
        tag('image\0');
        string(part.mediaType);
        bytes(part.bytes);
      }
    }
  };
  for (const message of history) {
    switch (message.kind) {
      case 'system':
      case 'developer':
        tag(message.kind + '\0');
        string(message.text);
        break;
      case 'canonicalOutput':
        tag('canonical\0');
        bytes(CompletedModelItemSerde.encode(message.item));
        break;
      case 'user':
        tag('user\0');
        parts(message.content);
        break;
      case 'assistant':
        tag('assistant\0');
        if (message.phase !== null) {
          tag('phase\0');
          string({
            commentary: 'Commentary',
            reasoning: 'Reasoning',
            finalAnswer: 'FinalAnswer',
          }[message.phase]);
        }
        parts(message.content);
        for (const call of message.toolCalls) {
          string(call.callId);
          string(call.name);
          if (call.namespace !== null) {
            tag('namespace\0');
            string(call.namespace);
          }
          bytes(encodeCanonicalJsonValue(call.arguments));
          if (call.rawArgumentsJson !== null) {
            tag('raw_arguments\0');
            string(call.rawArgumentsJson);
          }
        }
        break;
      case 'toolResult':
        tag('tool\0');
        string(message.callId);
        string(message.content);
        hash.update(new Uint8Array([Number(message.isError)]));
        break;
    }
  }
  return bytesToHex(hash.digest());
}
