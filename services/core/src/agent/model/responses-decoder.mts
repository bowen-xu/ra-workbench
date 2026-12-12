import { isJsonObject } from '@research-assistant/agent-core/primitives';
import type { ModelIdentity } from '@research-assistant/agent-core/protocol';
// Original responses_decoder.rs, c54f796. Codex SSE output admission/identity e363b08c, Apache-2.0, Copyright 2025 OpenAI.
import { ModelError, type ModelStreamEvent } from '@research-assistant/agent-core/model';
import type { AssistantMessagePhase, ReasoningSummaryDraft } from '@research-assistant/agent-core/protocol';
import { isNilUuid, rustTrim, utf8Length } from '@research-assistant/agent-core/primitives';
import { decodeJsonValue, type JsonValue } from '@research-assistant/workbench-backend-sdk/json-wire';
import { defineSerde } from '@research-assistant/workbench-backend-sdk/serde';
import type { NativeScope } from './responses-native.mts';
import * as identity from './responses-decoder/identity.mts';
import * as items from './responses-decoder/items.mts';
import * as messages from './responses-decoder/messages.mts';
import * as reasoning from './responses-decoder/reasoning.mts';
import * as compaction from './responses-decoder/compaction.mts';
import * as failure from './responses-decoder/failure.mts';

export const field = (value: JsonValue | undefined, key: string): JsonValue => value !== undefined && isJsonObject(value) ? value[key] ?? null : null;

export function string(value: JsonValue, key: string): string {
  const item = field(value, key);
  if (typeof item !== 'string' || item === '')
    throw new ModelError('InvalidStream');
  return item;
}
const usageEnvelope = defineSerde<{
  response: {
    usage: {
      input_tokens: bigint;
      output_tokens: bigint;
    } | null;
  } | null;
}>({
  kind: 'struct',
  denyUnknown: false,
  fields: {
    response: {
      shape: {
        kind: 'option',
        item: {
          kind: 'struct',
          denyUnknown: false,
          fields: {
            usage: {
              shape: {
                kind: 'option',
                item: {
                  kind: 'struct',
                  denyUnknown: false,
                  fields: { input_tokens: { shape: { kind: 'u64' } }, output_tokens: { shape: { kind: 'u64' } } },
                },
              },
            },
          },
        },
      },
    },
  },
});

export class ResponsesDecoder {
  response_id: string | null = null;
  actual_model: string | null = null;
  started = false;
  buffered_events: ModelStreamEvent[] = [];
  active_item: readonly [string, string] | null = null;
  readonly item_ids = new Set<string>();
  readonly call_ids = new Set<string>();
  output: JsonValue[] = [];
  retained_bytes = 0n;
  closed = false;
  completed = false;
  readonly text = new Map<string, string>();
  text_bytes = 0n;
  readonly message_phases = new Map<string, AssistantMessagePhase | null>();
  readonly pending_items = new Map<string, string>();
  compaction = false;
  readonly summaries = new Map<string, ReasoningSummaryDraft>();
  summary_metadata_bytes = 0n;
  buffered_summary_bytes = 0n;
  raw_data = '';
  private constructor(readonly provider: string, readonly max_bytes: bigint, readonly max_calls: bigint, readonly native_scope: NativeScope | null) {
    if (rustTrim(provider) === '' || max_bytes === 0n || max_calls === 0n) {
      throw new ModelError('InvalidRequest');
    }
  }
  static new(scope: NativeScope, maxBytes: bigint, maxCalls: bigint) {
    if (isNilUuid(scope.account_scope))
      throw new ModelError('Authentication');
    return new ResponsesDecoder(scope.model.providerId, maxBytes, maxCalls, scope);
  }
  static newInner(provider: string, maxBytes: bigint, maxCalls: bigint, scope: NativeScope | null) {
    return new ResponsesDecoder(provider, maxBytes, maxCalls, scope);
  }
  withServerModel(model: string) {
    if (this.started || this.closed || rustTrim(model) === '') {
      throw new ModelError('InvalidStream');
    }
    if (utf8Length(model) > this.max_bytes)
      throw new ModelError('BudgetExceeded');
    this.actual_model = model;
    return this;
  }
  static forCompaction(provider: string, maxBytes: bigint) {
    const decoder = new ResponsesDecoder(provider, maxBytes, 128n, null);
    decoder.compaction = true;
    return decoder;
  }
  takeCompletedCompaction(): JsonValue {
    if (!this.compaction)
      throw new ModelError('UnsupportedCapability');
    const output = this.takeCompletedOutput();
    const index = output.findIndex(item => ['compaction', 'compaction_summary'].includes(String(field(item, 'type'))));
    if (index < 0)
      throw new ModelError('InvalidStream');
    return output.splice(index, 1)[0]!;
  }
  decode(data: string): ModelStreamEvent[] {
    if (this.closed)
      throw new ModelError('InvalidStream');
    try {
      return this.decodeInner(data);
    } catch (error) {
      this.closed = true;
      this.completed = false;
      this.output = [];
      this.text.clear();
      this.message_phases.clear();
      this.pending_items.clear();
      this.buffered_events = [];
      this.summaries.clear();
      throw error;
    }
  }
  takeCompletedOutput(): JsonValue[] {
    if (!this.completed)
      throw new ModelError('IncompleteStream');
    const output = this.output;
    this.output = [];
    return output;
  }
  decodeInner(data: string): ModelStreamEvent[] {
    if (utf8Length(data) > this.max_bytes)
      throw new ModelError('BudgetExceeded');
    this.raw_data = data;
    let event: JsonValue;
    try {
      event = decodeJsonValue(Buffer.from(data));
    } catch {
      throw new ModelError('InvalidStream');
    }
    const kind = string(event, 'type');
    const events = this.observeIdentity(event);
    const decoded = this.compaction ? this.decodeCompactionEvent(event, kind) : this.decodeResponseEvent(event, kind);
    if (this.started) {
      events.push(...this.buffered_events);
      this.buffered_events = [];
      this.buffered_summary_bytes = 0n;
      events.push(...decoded);
      return events;
    }
    for (const event of decoded) {
      this.buffered_summary_bytes += reasoning.bufferedBytes(event);
      if (this.buffered_summary_bytes > (1n << 64n) - 1n) {
        throw new ModelError('BudgetExceeded');
      }
    }
    if (this.buffered_summary_bytes > this.max_bytes) {
      throw new ModelError('BudgetExceeded');
    }
    this.buffered_events.push(...decoded);
    return [];
  }
  decodeResponseEvent(event: JsonValue, kind: string): ModelStreamEvent[] {
    switch (kind) {
      case 'response.output_text.delta':
      case 'response.refusal.delta': {
        const itemId = this.messageDeltaId(event);
        if (this.item_ids.has(itemId))
          throw new ModelError('InvalidStream');
        const delta = field(event, 'delta');
        if (typeof delta !== 'string')
          throw new ModelError('InvalidStream');
        const events = this.startMessage(itemId, null);
        this.text_bytes += utf8Length(delta);
        if (this.text_bytes > this.max_bytes)
          throw new ModelError('BudgetExceeded');
        this.text.set(itemId, (this.text.get(itemId) ?? '') + delta);
        events.push({
          kind: 'assistantTextDelta',
          itemId,
          text: delta,
        });
        return events;
      }
      case 'response.output_item.added': return this.itemAdded(field(event, 'item'));
      case 'response.output_item.done': return this.itemDone(field(event, 'item'));
      case 'response.reasoning_summary_part.added':
      case 'response.reasoning_summary_text.delta': return this.summaryProgress(event, kind);
      case 'response.completed': {
        const response = field(event, 'response');
        string(response, 'id');
        if (this.pending_items.size !== 0 || this.text.size !== 0) {
          throw new ModelError('InvalidStream');
        }
        const events: ModelStreamEvent[] = [];
        if (field(response, 'usage') !== null) {
          events.push({ kind: 'usage', usage: this.usage() });
        }
        const endTurn = field(response, 'end_turn');
        if (endTurn !== null && typeof endTurn !== 'boolean') {
          throw new ModelError('InvalidStream');
        }
        this.closed = true;
        this.completed = true;
        events.push({
          kind: 'completed',
          reason: this.call_ids.size === 0 ? 'stop' : 'toolCalls',
          endTurn,
        });
        return events;
      }
      case 'response.incomplete': {
        const reason = field(field(field(event, 'response'), 'incomplete_details'), 'reason');
        throw new ModelError(reason === 'max_output_tokens' ? 'Truncated' : reason === 'content_filter' ? 'Filtered' : 'IncompleteStream');
      }
      case 'response.failed':
      case 'error': throw failure.decode(event, kind);
      default: return [];
    }
  }
  usage() {
    try {
      const value = usageEnvelope.decode(Buffer.from(this.raw_data)).response?.usage;
      if (value == null)
        throw new ModelError('InvalidStream');
      return { inputTokens: value.input_tokens, outputTokens: value.output_tokens };
    } catch {
      throw new ModelError('InvalidStream');
    }
  }
  observeIdentity(event: JsonValue) {
    return identity.observeIdentity(this, event);
  }
  modelIdentity(model: string): ModelIdentity {
    return {
      providerId: this.provider,
      modelId: model,
      revision: null,
    };
  }
  itemAdded(item: JsonValue) {
    return items.itemAdded(this, item);
  }
  messageDeltaId(event: JsonValue) {
    return items.messageDeltaId(this, event);
  }
  itemDone(item: JsonValue) {
    return items.itemDone(this, item);
  }
  chargeItemBytes(bytes: bigint) {
    this.retained_bytes += bytes;
    if (this.retained_bytes > this.max_bytes || this.retained_bytes > (1n << 64n) - 1n) {
      throw new ModelError('BudgetExceeded');
    }
  }
  restoreMessagePhase(item: Record<string, JsonValue>) {
    return messages.restoreMessagePhase(this, item);
  }
  startMessage(id: string, phase: AssistantMessagePhase | null) {
    return messages.startMessage(this, id, phase);
  }
  messageDone(item: JsonValue) {
    return messages.messageDone(this, item);
  }
  startSummary(id: string) {
    return reasoning.startSummary(this, id);
  }
  summaryProgress(event: JsonValue, kind: string) {
    return reasoning.summaryProgress(this, event, kind);
  }
  decodeCompactionEvent(event: JsonValue, kind: string) {
    return compaction.decodeCompactionEvent(this, event, kind);
  }
}
export const nativePhase = messages.phase;
