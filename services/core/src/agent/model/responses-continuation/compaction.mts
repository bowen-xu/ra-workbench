// Original responses_continuation/compaction.rs, c54f796. Installed wire bases stay provider data supplied by the durable window owner.
import { ModelError } from '@research-assistant/agent-core/model';
import type { ModelIdentity } from '@research-assistant/agent-core/protocol';
import { ownedValueEqual } from '@research-assistant/agent-core/primitives';
import type { JsonValue } from '@research-assistant/workbench-backend-sdk/json-wire';
import { field } from '../responses-decoder.mts';
import type { ResponsesContinuation } from '../responses-continuation.mts';
import { legacyCanonicalPosition } from '../responses-transport.mts';

const add = (left: bigint, right: bigint): bigint => {
  const value = left + right;
  if (value > (1n << 64n) - 1n)
    throw new ModelError('BudgetExceeded');
  return value;
};

export function authorityPrefix(input: readonly JsonValue[]): bigint {
  let length = 0n;
  for (const item of input) {
    if (!['developer', 'system'].includes(String(field(item, 'role'))))
      break;
    length++;
  }
  return length;
}

export function authorityBoundary(input: readonly JsonValue[], explicit: bigint | null): bigint {
  const boundary = explicit ?? authorityPrefix(input);
  if (boundary < 0n || boundary > BigInt(input.length) || input.slice(0, Number(boundary)).some(item => !['developer', 'system'].includes(String(field(item, 'role'))))) {
    throw new ModelError('InvalidRequest');
  }
  return boundary;
}

export function windowWithCanonical(items: readonly JsonValue[], canonical: readonly JsonValue[]): JsonValue[] {
  const position = Number(legacyCanonicalPosition(items));
  return [
    ...structuredClone(items.slice(0, position)),
    ...structuredClone(canonical),
    ...structuredClone(items.slice(position)),
  ];
}

export function bindCompactionSync(owner: ResponsesContinuation, account: string, model: ModelIdentity, item: JsonValue, retainedInputs: bigint): void {
  if (!ownedValueEqual(model, owner.model)) {
    throw new ModelError('UnsupportedCapability');
  }
  const id = field(item, 'id');
  if (!['compaction', 'compaction_summary'].includes(String(field(item, 'type'))) || typeof field(item, 'encrypted_content') !== 'string' || id !== null && typeof id !== 'string') {
    throw new ModelError('UnsupportedCapability');
  }
  owner.budget(item);
  owner.checkCredentials(account, true);
  const state = owner.state;
  if (state !== null) {
    if (state.actual_model.providerId !== owner.model.providerId) {
      throw new ModelError('UnsupportedCapability');
    }
    const position = add(authorityBoundary(state.normalized_prefix, state.authority_items), retainedInputs);
    if (position >= BigInt(state.wire_prefix.length) || !ownedValueEqual(state.wire_prefix[Number(position)], item)) {
      throw new ModelError('InvalidStream');
    }
  }
  owner.compaction = {
    kind: 'Opaque',
    item: structuredClone(item),
    retained_inputs: retainedInputs,
  };
}

export function bindWindowWithCanonicalSync(owner: ResponsesContinuation, account: string, model: ModelIdentity, items: readonly JsonValue[], canonicalInputs: bigint): void {
  if (!ownedValueEqual(model, owner.model)) {
    throw new ModelError('UnsupportedCapability');
  }
  if (items.some(item => item === null || typeof item !== 'object' || Array.isArray(item) || Object.keys(item).length === 0)) {
    throw new ModelError('InvalidStream');
  }
  owner.budget(items);
  owner.checkCredentials(account, true);
  const state = owner.state;
  if (state !== null) {
    if (state.actual_model.providerId !== owner.model.providerId || state.actual_model.modelId !== owner.model.modelId) {
      throw new ModelError('UnsupportedCapability');
    }
    const start = authorityBoundary(state.normalized_prefix, state.authority_items);
    const canonicalEnd = add(start, canonicalInputs);
    if (canonicalEnd > BigInt(state.normalized_prefix.length)) {
      throw new ModelError('InvalidStream');
    }
    const expected = windowWithCanonical(items, state.normalized_prefix.slice(Number(start), Number(canonicalEnd)));
    const end = add(start, BigInt(expected.length));
    if (end > BigInt(state.wire_prefix.length) || !ownedValueEqual(state.wire_prefix.slice(Number(start), Number(end)), expected)) {
      throw new ModelError('InvalidStream');
    }
  }
  owner.compaction = {
    kind: 'Window',
    items: structuredClone(items),
    canonical_inputs: canonicalInputs,
  };
}

export function expandCompaction(owner: ResponsesContinuation, input: readonly JsonValue[], authorityItems: bigint | null): JsonValue[] {
  const installed = owner.compaction;
  if (installed === null)
    return structuredClone([...input]);
  const authority = authorityBoundary(input, authorityItems);
  if (installed.kind === 'Window') {
    const end = add(authority, installed.canonical_inputs);
    if (end > BigInt(input.length))
      throw new ModelError('InvalidRequest');
    return [
      ...structuredClone(input.slice(0, Number(authority))),
      ...windowWithCanonical(installed.items, input.slice(Number(authority), Number(end))),
      ...structuredClone(input.slice(Number(end))),
    ];
  }
  const position = add(authority, installed.retained_inputs);
  if (position > BigInt(input.length) || input.slice(Number(authority), Number(position)).some(item => field(item, 'role') !== 'user')) {
    throw new ModelError('InvalidRequest');
  }
  return [
    ...structuredClone(input.slice(0, Number(position))),
    structuredClone(installed.item),
    ...structuredClone(input.slice(Number(position))),
  ];
}

export function checkCompactionModel(owner: ResponsesContinuation, actual: ModelIdentity): void {
  if (owner.compaction !== null && (actual.providerId !== owner.model.providerId || actual.modelId !== owner.model.modelId)) {
    throw new ModelError('UnsupportedCapability');
  }
}
