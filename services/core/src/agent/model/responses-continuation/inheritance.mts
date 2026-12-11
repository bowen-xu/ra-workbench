// Original responses_continuation/inheritance.rs, c54f796. Only already durable results complete pending calls; provider wire facts retain original identities.
import { ModelError } from '@research-assistant/agent-core/model';
import { isNilUuid, ownedValueEqual } from '@research-assistant/agent-core/primitives';
import type { JsonValue } from '@research-assistant/workbench-backend-sdk/json-wire';
import { field } from '../responses-decoder.mts';
import type { ResponsesContinuation, Checkpoint } from '../responses-continuation.mts';

export function withDurableToolResults(owner: ResponsesContinuation, results: readonly JsonValue[]): ResponsesContinuation {
  const checkpoint = owner.state;
  if (checkpoint === null || checkpoint.origin_scope_id !== null) {
    throw new ModelError('InvalidRequest');
  }
  const pending = new Set<string>();
  const used = new Set<string>();
  const completed = new Map<string, JsonValue>();
  for (const item of checkpoint.normalized_prefix) {
    const type = field(item, 'type');
    if (type === 'function_call') {
      const id = field(item, 'call_id');
      if (typeof id !== 'string' || used.has(id))
        throw new ModelError('InvalidStream');
      used.add(id);
      pending.add(id);
    } else if (type === 'function_call_output') {
      const id = field(item, 'call_id');
      if (typeof id !== 'string' || !pending.delete(id)) {
        throw new ModelError('InvalidStream');
      }
      completed.set(id, structuredClone(item));
    } else if (type === 'message' && field(item, 'role') === 'assistant') { }
    else if (pending.size !== 0)
      throw new ModelError('InvalidStream');
  }
  const supplied = new Set<string>();
  for (const result of results) {
    const id = field(result, 'call_id');
    if (typeof id !== 'string' || field(result, 'type') !== 'function_call_output' || typeof field(result, 'output') !== 'string' || supplied.has(id)) {
      throw new ModelError('InvalidStream');
    }
    supplied.add(id);
    if (completed.has(id)) {
      if (!ownedValueEqual(completed.get(id), result)) {
        throw new ModelError('InvalidStream');
      }
    } else if (pending.delete(id)) {
      checkpoint.normalized_prefix.push(structuredClone(result));
      checkpoint.wire_prefix.push(structuredClone(result));
    } else {
      throw new ModelError('InvalidStream');
    }
  }
  if (pending.size !== 0)
    throw new ModelError('InvalidRequest');
  owner.encodeCheckpoint();
  return owner;
}

export function inheritForTurn(owner: ResponsesContinuation, newScope: string, aliases: ReadonlyMap<string, string>): ResponsesContinuation {
  if (isNilUuid(newScope) || newScope === owner.scope_id_value || owner.state === null || owner.state.origin_scope_id !== null) {
    throw new ModelError('InvalidRequest');
  }
  remapPairs(owner.state, aliases);
  owner.state.origin_scope_id = owner.scope_id_value;
  owner.scope_id_value = newScope;
  owner.encodeCheckpoint();
  return owner;
}

export function remapPairs(checkpoint: Checkpoint, aliases: ReadonlyMap<string, string>): void {
  const calls = new Set<string>(), results = new Set<string>();
  for (const value of checkpoint.normalized_prefix) {
    const type = field(value, 'type');
    if (type !== 'function_call' && type !== 'function_call_output')
      continue;
    const seen = type === 'function_call' ? calls : results;
    const id = field(value, 'call_id');
    if (typeof id !== 'string')
      throw new ModelError('InvalidStream');
    const alias = aliases.get(id);
    if (alias !== undefined) {
      if (seen.has(id) || alias === '')
        throw new ModelError('InvalidStream');
      seen.add(id);
      (value as Record<string, JsonValue>).call_id = alias;
    }
  }
  if (calls.size !== aliases.size || results.size !== aliases.size) {
    throw new ModelError('InvalidStream');
  }
}
