// Original responses_continuation/captured.rs, c54f796. Read-only v1-3 bridge; source handles come from captured history, never matching text/latest-tail search.
import { ModelError, tool_output } from '@research-assistant/agent-core/model';
import type { ModelIdentity } from '@research-assistant/agent-core/protocol';
import { ownedValueEqual } from '@research-assistant/agent-core/primitives';
import { decodeJsonValue, encodeCanonicalJsonValue, type JsonValue } from '@research-assistant/workbench-backend-sdk/json-wire';
import { field } from '../responses-decoder.mts';
import type { ResponsesContinuation, Checkpoint } from '../responses-continuation.mts';
import { authorityBoundary } from './compaction.mts';
import { remapPairs } from './inheritance.mts';

export interface CapturedLegacyInput {
  readonly input: readonly JsonValue[];
  readonly authority_items: bigint;
  readonly covered_end: bigint;
}

export function prepareCapturedLegacy(owner: ResponsesContinuation, targetScope: string, account: string, model: ModelIdentity, captured: CapturedLegacyInput, aliases: ReadonlyMap<string, string>, durableResults: ReadonlyMap<string, readonly [string, boolean]>): JsonValue[] {
  const { input, authority_items: authority, covered_end: coveredEnd } = captured;
  owner.checkCredentials(account, false);
  if (!ownedValueEqual(owner.model, model)) {
    throw new ModelError('UnsupportedCapability');
  }
  const checkpoint = owner.state;
  if (checkpoint === null)
    throw new ModelError('UnsupportedCapability');
  const oldAuthority = authorityBoundary(checkpoint.normalized_prefix, checkpoint.authority_items);
  const end = authority + BigInt(checkpoint.normalized_prefix.length) - oldAuthority;
  if (end > (1n << 64n) - 1n || end !== coveredEnd) {
    throw new ModelError('UnsupportedCapability');
  }
  const calls = new Set<string>();
  for (const item of checkpoint.normalized_prefix) {
    if (field(item, 'type') === 'function_call') {
      const id = field(item, 'call_id');
      if (typeof id !== 'string')
        throw new ModelError('InvalidStream');
      calls.add(id);
    }
  }
  const selected = new Map<string, string>();
  for (const id of calls) {
    const alias = aliases.get(id);
    if (alias === undefined)
      throw new ModelError('UnsupportedCapability');
    selected.set(id, alias);
  }
  const results: JsonValue[] = [];
  for (const item of input) {
    if (field(item, 'type') !== 'function_call_output')
      continue;
    const stable = field(item, 'call_id');
    if (typeof stable !== 'string')
      throw new ModelError('InvalidRequest');
    const matching = [...selected].filter(([, value]) => value === stable).map(([key]) => key);
    if (matching.length > 1)
      throw new ModelError('InvalidStream');
    const id = matching[0];
    if (id !== undefined) {
      const result = structuredClone(item) as Record<string, JsonValue>;
      result.call_id = id;
      const full = durableResults.get(stable);
      if (full !== undefined) {
        reconcileFullToolResult(checkpoint, id, full[0], full[1], result);
      }
      results.push(result);
    }
  }
  checkpoint.origin_scope_id = null;
  owner.withDurableToolResults(results);
  if (owner.state === null)
    throw new ModelError('InvalidStream');
  remapPairs(owner.state, selected);
  owner.state.origin_scope_id = targetScope !== owner.scope_id_value ? owner.scope_id_value : null;
  owner.scope_id_value = targetScope;
  return owner.prepareScopedSync(account, model, input, authority, false);
}

export function reconcileFullToolResult(checkpoint: Checkpoint, callId: string, full: string, isError: boolean, current: JsonValue): void {
  const output = field(current, 'output');
  if (typeof output !== 'string')
    throw new ModelError('InvalidRequest');
  const view = decodeToolView(output, isError);
  if (!tool_output.isBoundedToolOutput(full, view)) {
    throw new ModelError('InvalidRequest');
  }
  const positions = checkpoint.normalized_prefix.flatMap((item, index) => field(item, 'type') === 'function_call_output' && field(item, 'call_id') === callId ? [index] : []);
  if (positions.length === 0)
    return;
  if (positions.length !== 1)
    throw new ModelError('InvalidStream');
  const old = checkpoint.normalized_prefix[positions[0]!];
  if (ownedValueEqual(old, current))
    return;
  const oldOutput = field(old, 'output');
  if (typeof oldOutput !== 'string')
    throw new ModelError('InvalidStream');
  const oldView = decodeToolView(oldOutput, isError);
  if (!tool_output.isBoundedToolOutput(full, oldView)) {
    throw new ModelError('InvalidStream');
  }
  const wirePositions = checkpoint.wire_prefix.flatMap((item, index) => field(item, 'type') === 'function_call_output' && field(item, 'call_id') === callId && field(item, 'output') === oldOutput ? [index] : []);
  if (wirePositions.length !== 1)
    throw new ModelError('InvalidStream');
  (checkpoint.normalized_prefix[positions[0]!] as Record<string, JsonValue>).output = output;
  (checkpoint.wire_prefix[wirePositions[0]!] as Record<string, JsonValue>).output = output;
}

export function decodeToolView(output: string, isError: boolean): string {
  if (!isError)
    return output;
  let value;
  try {
    value = decodeJsonValue(Buffer.from(output));
  } catch {
    throw new ModelError('InvalidRequest');
  }
  const content = field(value, 'content');
  if (typeof content !== 'string')
    throw new ModelError('InvalidRequest');
  const canonical = new TextDecoder().decode(encodeCanonicalJsonValue({ is_error: true, content }));
  if (output !== canonical)
    throw new ModelError('InvalidRequest');
  return content;
}
