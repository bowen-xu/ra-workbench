// Original responses_continuation.rs, c54f796. Bounded replay for one owner/model/account; opaque facts never enter normalized UI history.
import { ModelError } from '@research-assistant/agent-core/model';
import { ModelIdentitySerde, type ModelIdentity } from '@research-assistant/agent-core/protocol';
import { isNilUuid, rustTrim, ownedValueEqual, utf8Length } from '@research-assistant/agent-core/primitives';
import { defineSerde } from '@research-assistant/workbench-backend-sdk/serde';
import { encodeCanonicalJsonValue, decodeJsonValue, type JsonValue } from '@research-assistant/workbench-backend-sdk/json-wire';
import { ResponsesReceiptSink } from './responses-transport/receipts.mts';
import type { ResponsesReceipt } from './responses-transport.mts';
import type { ResponsesInputKind, PreparedResponsesInput } from './responses-metadata.mts';
import * as compaction from './responses-continuation/compaction.mts';
import * as inheritance from './responses-continuation/inheritance.mts';
import * as captured from './responses-continuation/captured.mts';
import { field } from './responses-decoder.mts';

export type InstalledCompaction = {
  readonly kind: 'Opaque';
  readonly item: JsonValue;
  readonly retained_inputs: bigint;
} | {
  readonly kind: 'Window';
  readonly items: readonly JsonValue[];
  readonly canonical_inputs: bigint;
};

export interface Checkpoint {
  request_id: string;
  origin_scope_id: string | null;
  actual_model: ModelIdentity;
  normalized_prefix: JsonValue[];
  wire_prefix: JsonValue[];
  authority_items: bigint | null;
}

export interface StoredCheckpoint {
  schema_version: number;
  scope_id: string;
  model: ModelIdentity;
  credential_scope: string | null;
  checkpoint: Checkpoint | null;
}
export const CheckpointSerde = defineSerde<Checkpoint>({
  kind: 'struct',
  denyUnknown: true,
  fields: {
    request_id: { shape: { kind: 'uuid' } },
    origin_scope_id: { shape: { kind: 'option', item: { kind: 'uuid' } }, default: null },
    actual_model: { shape: ModelIdentitySerde.shape },
    normalized_prefix: { shape: { kind: 'array', item: { kind: 'json' } } },
    wire_prefix: { shape: { kind: 'array', item: { kind: 'json' } } },
    authority_items: { shape: { kind: 'option', item: { kind: 'usize' } }, default: null },
  },
});
export const StoredCheckpointSerde = defineSerde<StoredCheckpoint>({
  kind: 'struct',
  denyUnknown: true,
  fields: {
    schema_version: { shape: { kind: 'u32' } },
    scope_id: { shape: { kind: 'uuid' } },
    model: { shape: ModelIdentitySerde.shape },
    credential_scope: { shape: { kind: 'option', item: { kind: 'uuid' } } },
    checkpoint: { shape: { kind: 'option', item: CheckpointSerde.shape } },
  },
});

export class ResponsesContinuation extends ResponsesReceiptSink {
  state: Checkpoint | null = null;
  credential_scope: string | null = null;
  compaction: InstalledCompaction | null = null;
  constructor(public scope_id_value: string, readonly model: ModelIdentity, readonly max_bytes: bigint) {
    super();
    if (isNilUuid(scope_id_value) || max_bytes === 0n || rustTrim(model.providerId) === '' || rustTrim(model.modelId) === '') {
      throw new ModelError('InvalidRequest');
    }
  }
  static new(scopeId: string, model: ModelIdentity, maxBytes: bigint) {
    return new ResponsesContinuation(scopeId, structuredClone(model), maxBytes);
  }
  scopeId() {
    return this.scope_id_value;
  }
  savedRequestId() {
    return this.state !== null && this.state.origin_scope_id === null ? this.state.request_id : null;
  }
  encodeCheckpoint(): string {
    const schema = this.state?.authority_items != null ? 3 : 2;
    let bytes;
    try {
      bytes = encodeCanonicalJsonValue(decodeJsonValue(StoredCheckpointSerde.encode({
        schema_version: schema,
        scope_id: this.scope_id_value,
        model: this.model,
        credential_scope: this.credential_scope,
        checkpoint: this.state,
      })));
    } catch {
      throw new ModelError('InvalidRequest');
    }
    if (BigInt(bytes.length) > this.max_bytes)
      throw new ModelError('BudgetExceeded');
    return new TextDecoder().decode(bytes);
  }
  static restore(scopeId: string, model: ModelIdentity, maxBytes: bigint, encoded: string): ResponsesContinuation {
    if (utf8Length(encoded) > maxBytes)
      throw new ModelError('BudgetExceeded');
    let stored: StoredCheckpoint;
    try {
      stored = StoredCheckpointSerde.decode(Buffer.from(encoded));
    } catch {
      throw new ModelError('InvalidStream');
    }
    if (![1, 2, 3].includes(stored.schema_version) || stored.scope_id !== scopeId || !ownedValueEqual(stored.model, model) || stored.credential_scope !== null && isNilUuid(stored.credential_scope)) {
      throw new ModelError('InvalidStream');
    }
    const saved = stored.checkpoint;
    if (saved !== null && (isNilUuid(saved.request_id) || stored.credential_scope === null || saved.actual_model.providerId !== model.providerId || rustTrim(saved.actual_model.modelId) === '' || saved.normalized_prefix.length === 0 || saved.wire_prefix.length === 0 || saved.origin_scope_id !== null && (isNilUuid(saved.origin_scope_id) || saved.origin_scope_id === scopeId) || stored.schema_version === 1 && saved.origin_scope_id !== null)) {
      throw new ModelError('InvalidStream');
    }
    const result = new ResponsesContinuation(scopeId, structuredClone(model), maxBytes);
    if (saved !== null) {
      if (stored.schema_version === 3 && saved.authority_items === null) {
        throw new ModelError('InvalidStream');
      }
      try {
        compaction.authorityBoundary(saved.normalized_prefix, saved.authority_items);
      } catch {
        throw new ModelError('InvalidStream');
      }
    }
    result.credential_scope = stored.credential_scope;
    result.state = saved;
    return result;
  }
  checkCredentials(identity: string, bind: boolean): void {
    if (isNilUuid(identity))
      throw new ModelError('Authentication');
    if (this.credential_scope === identity)
      return;
    if (this.credential_scope === null && bind) {
      this.credential_scope = identity;
      return;
    }
    throw new ModelError('Authentication');
  }
  expand(state: Checkpoint | null, model: ModelIdentity, input: readonly JsonValue[], authorityItems: bigint | null): JsonValue[] {
    if (!ownedValueEqual(model, this.model))
      throw new ModelError('InvalidRequest');
    let result: JsonValue[];
    if (state === null) {
      result = this.expandCompaction(input, authorityItems);
    } else if (state.origin_scope_id !== null) {
      const old = compaction.authorityBoundary(state.normalized_prefix, state.authority_items);
      const current = compaction.authorityBoundary(input, authorityItems);
      if (!ownedValueEqual(state.wire_prefix.slice(0, Number(old)), state.normalized_prefix.slice(0, Number(old)))) {
        throw new ModelError('InvalidStream');
      }
      const history = state.normalized_prefix.slice(Number(old));
      if (!prefix(input.slice(Number(current)), history)) {
        throw new ModelError('InvalidRequest');
      }
      result = [
        ...structuredClone(input.slice(0, Number(current))),
        ...structuredClone(state.wire_prefix.slice(Number(old))),
        ...structuredClone(input.slice(Number(current) + history.length)),
      ];
    } else {
      if (!prefix(input, state.normalized_prefix)) {
        throw new ModelError('InvalidRequest');
      }
      result = [...structuredClone(state.wire_prefix), ...structuredClone(input.slice(state.normalized_prefix.length))];
    }
    this.budget(result);
    return result;
  }
  budget(value: JsonValue): void {
    let bytes;
    try {
      bytes = encodeCanonicalJsonValue(value);
    } catch {
      throw new ModelError('InvalidRequest');
    }
    if (BigInt(bytes.length) > this.max_bytes)
      throw new ModelError('BudgetExceeded');
  }
  override async prepareWithAuthority(account: string, model: ModelIdentity, input: readonly JsonValue[], kind: ResponsesInputKind) {
    return this.prepareScopedSync(account, model, input, kind.authorityItems(), kind.textCompaction());
  }
  override async prepareWithMetadata(account: string, model: ModelIdentity, input: readonly JsonValue[], kind: ResponsesInputKind): Promise<PreparedResponsesInput> {
    return {
      input: this.prepareScopedSync(account, model, input, kind.authorityItems(), kind.textCompaction()),
      metadata: null,
    };
  }
  override async prepareTextCompactionInput(account: string, model: ModelIdentity, input: readonly JsonValue[]) {
    return this.prepareTextSync(account, model, input);
  }
  async prepareInput(account: string, model: ModelIdentity, input: readonly JsonValue[]) {
    return this.prepareSync(account, model, input);
  }
  async preserve(receipt: ResponsesReceipt) {
    this.preserveSync(receipt);
  }
  prepareSync(account: string, model: ModelIdentity, input: readonly JsonValue[]) {
    return this.prepareScopedSync(account, model, input, null, false);
  }
  prepareTextSync(account: string, model: ModelIdentity, input: readonly JsonValue[]) {
    return this.prepareScopedSync(account, model, input, null, true);
  }
  prepareScopedSync(account: string, model: ModelIdentity, input: readonly JsonValue[], authorityItems: bigint | null, textCompaction: boolean): JsonValue[] {
    compaction.authorityBoundary(input, authorityItems);
    this.checkCredentials(account, true);
    try {
      return this.expand(this.state, model, input, authorityItems);
    } catch (error) {
      if (textCompaction && error instanceof ModelError && error.code === 'InvalidRequest') {
        return this.expand(null, model, input, authorityItems);
      }
      throw error;
    }
  }
  preserveSync(receipt: ResponsesReceipt): void {
    compaction.authorityBoundary(receipt.normalized_input, receipt.authority_items);
    if (isNilUuid(receipt.request_id) || rustTrim(receipt.model.modelId) === '') {
      throw new ModelError('InvalidStream');
    }
    this.checkCredentials(receipt.credential_scope_id, false);
    this.checkCompactionModel(receipt.model);
    const previous = this.state;
    if (previous !== null && previous.origin_scope_id === null && previous.request_id === receipt.request_id) {
      const normalized = [...structuredClone(receipt.normalized_input), ...projectOutput(receipt.output)];
      const wire = [...structuredClone(receipt.input), ...structuredClone(receipt.output)];
      if (ownedValueEqual(receipt.requested_model, this.model) && ownedValueEqual(previous.actual_model, receipt.model) && ownedValueEqual(previous.normalized_prefix, normalized) && ownedValueEqual(previous.wire_prefix, wire) && previous.authority_items === receipt.authority_items) {
        return;
      }
      throw new ModelError('InvalidRequest');
    }
    if (!ownedValueEqual(this.expand(this.state, receipt.requested_model, receipt.normalized_input, receipt.authority_items), receipt.input)) {
      throw new ModelError('InvalidRequest');
    }
    if (receipt.model.providerId !== this.model.providerId) {
      throw new ModelError('InvalidStream');
    }
    const normalizedPrefix = [...structuredClone(receipt.normalized_input), ...projectOutput(receipt.output)];
    const wirePrefix = [...structuredClone(receipt.input), ...structuredClone(receipt.output)];
    this.budget([normalizedPrefix, wirePrefix]);
    this.state = {
      request_id: receipt.request_id,
      origin_scope_id: null,
      actual_model: structuredClone(receipt.model),
      normalized_prefix: normalizedPrefix,
      wire_prefix: wirePrefix,
      authority_items: receipt.authority_items,
    };
  }
  bindCompactionSync(account: string, model: ModelIdentity, item: JsonValue, retainedInputs: bigint) {
    return compaction.bindCompactionSync(this, account, model, item, retainedInputs);
  }
  bindWindowSync(account: string, model: ModelIdentity, items: readonly JsonValue[]) {
    return this.bindWindowWithCanonicalSync(account, model, items, 0n);
  }
  bindWindowWithCanonicalSync(account: string, model: ModelIdentity, items: readonly JsonValue[], canonicalInputs: bigint) {
    return compaction.bindWindowWithCanonicalSync(this, account, model, items, canonicalInputs);
  }
  expandCompaction(input: readonly JsonValue[], authorityItems: bigint | null) {
    return compaction.expandCompaction(this, input, authorityItems);
  }
  checkCompactionModel(actual: ModelIdentity) {
    return compaction.checkCompactionModel(this, actual);
  }
  withDurableToolResults(results: readonly JsonValue[]) {
    return inheritance.withDurableToolResults(this, results);
  }
  inheritForTurn(newScope: string, aliases: ReadonlyMap<string, string>) {
    return inheritance.inheritForTurn(this, newScope, aliases);
  }
  prepareCapturedLegacy(targetScope: string, account: string, model: ModelIdentity, input: captured.CapturedLegacyInput, aliases: ReadonlyMap<string, string>, durableResults: ReadonlyMap<string, readonly [string, boolean]>) {
    return captured.prepareCapturedLegacy(this, targetScope, account, model, input, aliases, durableResults);
  }
}
export type { CapturedLegacyInput } from './responses-continuation/captured.mts';
export const prefix = (values: readonly JsonValue[], head: readonly JsonValue[]): boolean => values.length >= head.length && head.every((item, index) => ownedValueEqual(item, values[index]));

export function projectOutput(output: readonly JsonValue[]): JsonValue[] {
  const result: JsonValue[] = [];
  for (const item of output) {
    switch (field(item, 'type')) {
      case 'reasoning': break;
      case 'message': {
        if (field(item, 'role') !== 'assistant')
          throw new ModelError('InvalidStream');
        const content = field(item, 'content');
        if (!Array.isArray(content))
          throw new ModelError('InvalidStream');
        let text = '';
        for (const part of content) {
          const type = field(part, 'type');
          const key = type === 'output_text' ? 'text' : type === 'refusal' ? 'refusal' : null;
          if (key === null)
            throw new ModelError('UnsupportedResponseType');
          const value = field(part, key);
          if (typeof value !== 'string')
            throw new ModelError('InvalidStream');
          text += value;
        }
        if (text !== '') {
          const value: Record<string, JsonValue> = {
            type: 'message',
            role: 'assistant',
            content: [{ type: 'output_text', text }],
          };
          const phase = field(item, 'phase');
          if (phase === 'commentary' || phase === 'final_answer') {
            value.phase = phase;
          } else if (phase !== null && typeof phase !== 'string')
            throw new ModelError('InvalidStream');
          result.push(value);
        }
        break;
      }
      case 'function_call': {
        const raw = field(item, 'arguments');
        if (typeof raw !== 'string')
          throw new ModelError('InvalidStream');
        let args;
        try {
          args = decodeJsonValue(Buffer.from(raw));
        } catch {
          throw new ModelError('InvalidStream');
        }
        const callId = field(item, 'call_id'), name = field(item, 'name');
        if (args === null || typeof args !== 'object' || Array.isArray(args) || typeof callId !== 'string' || callId === '' || typeof name !== 'string' || name === '') {
          throw new ModelError('InvalidStream');
        }
        result.push({
          type: 'function_call',
          call_id: callId,
          name,
          arguments: new TextDecoder().decode(encodeCanonicalJsonValue(args)),
        });
        break;
      }
      default: throw new ModelError('UnsupportedResponseType');
    }
  }
  return result;
}
