// Durable replacement-window algorithms from context/checkpoint.rs, Workbench c54f796.
// Adapted Codex e363b08c, Apache-2.0, Copyright 2025 OpenAI; hosts own atomic install and binary reads.
import { CompactionFailure, sameCompactionBinding, validateCompactionBinding } from './compaction-strategy.mts';
import type { CompactionBinding } from './compaction-strategy.mts';
import { ContextCheckpointSerde } from './checkpoint.wire.mts';
import type { ContextCheckpoint } from './checkpoint.wire.mts';
import type { ModelMessage } from '../model/types.mts';
import { isNilUuid, rustTrim } from '../primitives.mts';
import { restoreMessages, validateRetained } from './checkpoint/messages.mts';

export type { ContextCheckpoint, CanonicalContext, StoredContent, StoredMessage, StoredCall } from './checkpoint.wire.mts';
export { ContextCheckpointSerde, CanonicalContextSerde, StoredContentSerde, StoredMessageSerde, StoredCallSerde } from './checkpoint.wire.mts';
export { restoreMessages, storeMessages } from './checkpoint/messages.mts';
const invalid = (): never => {
  throw new CompactionFailure('InvalidOutput');
};
const MAX_USIZE = (1n << 64n) - 1n;

export function validateContextCheckpoint(checkpoint: ContextCheckpoint, maxBytes: bigint): void {
  const c = checkpoint;
  validateCompactionBinding(c.binding);
  if (![1, 2, 3, 4].includes(c.schema_version) || isNilUuid(c.window_id) || isNilUuid(c.conversation_id) || isNilUuid(c.turn_id)
    || c.source_watermark === 0n && (c.phase !== 'manual' || c.previous_window_id !== null || c.retained.length !== 0)
    || c.previous_window_id !== null && (isNilUuid(c.previous_window_id) || c.previous_window_id === c.window_id)
    || c.credential_scope_id !== null && isNilUuid(c.credential_scope_id)) {
    invalid();
  }
  if (c.schema_version === 4 && (c.binding.kind !== 'remote_window' || c.phase !== 'mid_turn' || c.retained.length !== 0)) {
    invalid();
  }
  const context = c.canonical_context;
  if (context === null && c.schema_version === 1 && c.binding.kind !== 'reset_window') {
    // Original legacy schema 1 stores no separately captured canonical context.
  } else if (context !== null && c.schema_version >= 2 && c.schema_version <= 4) {
    const validMessages = context.messages.every(message => message.role === 'user' && message.content.length !== 0
      || c.schema_version >= 3 && message.role === 'developer' && message.text !== '');
    const lastUser = c.retained.findLastIndex(message => message.role === 'user');
    const position = BigInt(lastUser === -1 ? c.retained.length : lastUser);
    const reset = c.binding.kind === 'reset_window' && c.retained.length === 0 && context.before_retained === 0n;
    const midTurn = c.phase === 'mid_turn' && ['text_summary', 'remote_opaque', 'remote_window'].includes(c.binding.kind)
      && context.before_retained === position;
    if (!validMessages || !(reset || midTurn))
      invalid();
    validateRetained(context.messages, c.schema_version >= 3);
  } else {
    invalid();
  }
  if (c.output.kind !== c.binding.kind) {
    throw new CompactionFailure('Incompatible');
  }
  const object = (value: unknown): boolean => value !== null && typeof value === 'object' && !Array.isArray(value);
  if (c.output.kind === 'reset_window' && c.credential_scope_id !== null
    || c.output.kind === 'text_summary' && rustTrim(c.output.value) === ''
    || c.output.kind === 'remote_opaque' && (!object(c.output.value) || c.credential_scope_id === null)
    || c.output.kind === 'remote_window' && (c.output.value.some(item => !object(item)) || c.credential_scope_id === null || c.retained.length !== 0)) {
    invalid();
  }
  validateRetained(c.retained, false);
  let bytes: bigint;
  try {
    bytes = BigInt(ContextCheckpointSerde.encode(c).length);
  } catch {
    return invalid();
  }
  if (bytes > maxBytes)
    throw new CompactionFailure('OutputBudget');
}

export function requireCheckpointCompatible(checkpoint: ContextCheckpoint, binding: CompactionBinding, credentialScope: string | null): void {
  if (!sameCompactionBinding(checkpoint.binding, binding) || checkpoint.credential_scope_id !== credentialScope) {
    throw new CompactionFailure('Incompatible');
  }
}

function restoreRetainedWindow(checkpoint: ContextCheckpoint, images: (hash: string) => Uint8Array | null): ModelMessage[] {
  const messages = restoreMessages(checkpoint.retained, images);
  const context = checkpoint.canonical_context;
  if (context !== null) {
    messages.splice(Number(context.before_retained), 0, ...restoreMessages(context.messages, images));
  }
  return messages;
}

export function restoreTextWindow(checkpoint: ContextCheckpoint, images: (hash: string) => Uint8Array | null): ModelMessage[] {
  validateContextCheckpoint(checkpoint, MAX_USIZE);
  if (checkpoint.output.kind !== 'text_summary') {
    throw new CompactionFailure('Incompatible');
  }
  const messages = restoreRetainedWindow(checkpoint, images);
  messages.push({
    kind: 'user',
    content: [{ kind: 'text', text: checkpoint.output.value }],
    sourceItemId: null,
  });
  return messages;
}

export function restoreOpaqueMessages(checkpoint: ContextCheckpoint, images: (hash: string) => Uint8Array | null): ModelMessage[] {
  validateContextCheckpoint(checkpoint, MAX_USIZE);
  if (checkpoint.output.kind !== 'remote_opaque') {
    throw new CompactionFailure('Incompatible');
  }
  return restoreRetainedWindow(checkpoint, images);
}

export function restoreResetWindow(checkpoint: ContextCheckpoint, images: (hash: string) => Uint8Array | null): ModelMessage[] {
  validateContextCheckpoint(checkpoint, MAX_USIZE);
  if (checkpoint.output.kind !== 'reset_window') {
    throw new CompactionFailure('Incompatible');
  }
  return restoreRetainedWindow(checkpoint, images);
}

export function restoreProviderWindowTail(checkpoint: ContextCheckpoint, images: (hash: string) => Uint8Array | null): ModelMessage[] {
  validateContextCheckpoint(checkpoint, MAX_USIZE);
  if (checkpoint.output.kind !== 'remote_window') {
    throw new CompactionFailure('Incompatible');
  }
  return restoreRetainedWindow(checkpoint, images);
}
