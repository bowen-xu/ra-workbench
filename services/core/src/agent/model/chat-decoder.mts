// Original model/chat_decoder.rs, c54f796. Exactly one choice; malformed streams permanently poison partial call state.
import { ModelError, type FinishReason, type ModelStreamEvent } from '@research-assistant/agent-core/model';
import { NativeItemData } from '@research-assistant/agent-core/protocol';
import { rustTrim, utf8Length } from '@research-assistant/agent-core/primitives';
import type { JsonValue } from '@research-assistant/workbench-backend-sdk/json-wire';
import { defineSerde, type Shape } from '@research-assistant/workbench-backend-sdk/serde';

interface FunctionDelta {
  name: string | null;
  arguments: string | null;
}

interface CallDelta {
  index: number | null;
  id: string | null;
  type: string | null;
  function: FunctionDelta | null;
  extra_content: JsonValue | null;
}

interface Delta {
  role: string | null;
  content: string | null;
  refusal: string | null;
  tool_calls: CallDelta[] | null;
  function_call: unknown | null;
  audio: unknown | null;
  extra_content: JsonValue | null;
}

interface Choice {
  index: number;
  delta: Delta;
  finish_reason: string | null;
}

interface Chunk {
  error: unknown | null;
  id: string;
  object: string;
  model: string;
  choices: Choice[];
  usage: {
    prompt_tokens: bigint | null;
    completion_tokens: bigint | null;
  } | null;
}
const string: Shape = { kind: 'string' };
const option = (item: Shape): Shape => ({ kind: 'option', item });
const structure = (fields: Record<string, Shape>): Shape => ({
  kind: 'struct',
  denyUnknown: false,
  fields: Object.fromEntries(Object.entries(fields).map(([name, shape]) => [name, { shape }])),
});
const callShape = structure({
  index: option({ kind: 'u32' }),
  id: option(string),
  type: option(string),
  function: option(structure({ name: option(string), arguments: option(string) })),
  extra_content: option({ kind: 'json' }),
});
const deltaShape = structure({
  role: option(string),
  content: option(string),
  refusal: option(string),
  tool_calls: option({ kind: 'array', item: callShape }),
  function_call: option({ kind: 'json' }),
  audio: option({ kind: 'json' }),
  extra_content: option({ kind: 'json' }),
});
const ChunkSerde = defineSerde<Chunk>(structure({
  error: option({ kind: 'json' }),
  id: string,
  object: string,
  model: string,
  choices: {
    kind: 'array',
    item: structure({
      index: { kind: 'u32' },
      delta: deltaShape,
      finish_reason: option(string),
    }),
  },
  usage: option(structure({ prompt_tokens: option({ kind: 'u64' }), completion_tokens: option({ kind: 'u64' }) })),
}));

interface RecordedToolCall {
  readonly id: string;
  readonly name: string;
  argsJson: string;
  extraContent: Record<string, JsonValue> | null;
}

function asJsonRecord(value: JsonValue | null): Record<string, JsonValue> | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, JsonValue>)
    : null;
}

export class ChatDecoder {
  identity: readonly [string, string] | null = null;
  readonly calls = new Map<number, RecordedToolCall>();
  finish: FinishReason | null = null;
  maxInputTokens: bigint | null = null;
  maxOutputTokens: bigint | null = null;
  closed = false;
  constructor(readonly provider_id: string, readonly max_calls: bigint, readonly max_event_bytes: bigint) {
    if (rustTrim(provider_id) === '' || max_calls === 0n || max_event_bytes === 0n) {
      throw new ModelError('InvalidRequest');
    }
  }
  static new(providerId: string, maxCalls: bigint, maxEventBytes: bigint) {
    return new ChatDecoder(providerId, maxCalls, maxEventBytes);
  }
  decode(data: string): ModelStreamEvent[] {
    if (this.closed)
      throw new ModelError('InvalidStream');
    try {
      return this.decodeInner(data);
    } catch (cause) {
      this.closed = true;
      throw cause;
    }
  }
  decodeInner(data: string): ModelStreamEvent[] {
    if (utf8Length(data) > this.max_event_bytes)
      throw new ModelError('BudgetExceeded');
    const isGemini = this.provider_id === 'gemini';
    if (data === '[DONE]') {
      if (this.finish === null)
        throw new ModelError('IncompleteStream');
      this.closed = true;
      const events: ModelStreamEvent[] = [];
      if (this.finish === 'stop' || this.finish === 'toolCalls') {
        const actualModel = {
          providerId: this.provider_id,
          modelId: this.identity?.[1] ?? 'unknown',
          revision: null,
        };
        for (const index of [...this.calls.keys()].sort((a, b) => a - b)) {
          const entry = this.calls.get(index)!;
          if (entry.extraContent !== null) {
            events.push({
              kind: 'outputItemDone',
              item: {
                canonicalItemId: null,
                normalized: {
                  type: 'toolCall',
                  callId: entry.id,
                  name: entry.name,
                  rawArgumentsJson: entry.argsJson,
                  namespace: null,
                },
                native: NativeItemData.new('chat_completions', actualModel, 'tool_call', {
                  extra_content: entry.extraContent,
                }).toWire(),
              },
            });
          } else {
            events.push({ kind: 'toolCallCompleted', callId: entry.id });
          }
        }
      }
      events.push({
        kind: 'completed',
        reason: this.finish,
        endTurn: null,
      });
      return events;
    }
    let chunk: Chunk;
    try {
      chunk = ChunkSerde.decode(Buffer.from(data));
    } catch {
      throw new ModelError('InvalidStream');
    }
    const rawChunkModel = isGemini && chunk.model.startsWith('models/')
      ? chunk.model.slice('models/'.length)
      : chunk.model;
    const effectiveChunkId = isGemini && chunk.id === ''
      ? (this.identity?.[0] ?? 'chatcmpl-gemini')
      : chunk.id;
    const effectiveChunkModel = isGemini && rustTrim(rawChunkModel) === '' && this.identity !== null
      ? this.identity[1]
      : rawChunkModel;
    if (chunk.error !== null || chunk.object !== 'chat.completion.chunk' || effectiveChunkId === '' || rustTrim(effectiveChunkModel) === '' || chunk.choices.length > 1) {
      throw new ModelError('InvalidStream');
    }
    const events: ModelStreamEvent[] = [];
    if (this.identity !== null) {
      if ((!isGemini && this.identity[0] !== effectiveChunkId) || this.identity[1] !== effectiveChunkModel) {
        throw new ModelError('InvalidStream');
      }
    } else {
      this.identity = [effectiveChunkId, effectiveChunkModel];
      events.push({
        kind: 'started',
        responseId: effectiveChunkId,
        actualModel: {
          providerId: this.provider_id,
          modelId: effectiveChunkModel,
          revision: null,
        },
      });
    }
    const choice = chunk.choices[0];
    if (choice !== undefined) {
      if (choice.index !== 0 || (this.finish !== null && !(isGemini && choice.finish_reason === null && choice.delta.content === null && choice.delta.refusal === null && (choice.delta.tool_calls === null || choice.delta.tool_calls.length === 0))))
        throw new ModelError('InvalidStream');
      const delta = choice.delta;
      if (delta.role !== null && delta.role !== 'assistant' || delta.function_call !== null || delta.audio !== null) {
        throw new ModelError('InvalidStream');
      }
      for (const text of [delta.content, delta.refusal]) {
        if (text !== null && text !== '')
          events.push({ kind: 'textDelta', text });
      }
      const deltaExtra = asJsonRecord(delta.extra_content);
      const rawCalls = delta.tool_calls ?? [];
      for (let arrayIndex = 0; arrayIndex < rawCalls.length; arrayIndex++) {
        this.toolDelta(rawCalls[arrayIndex]!, arrayIndex, arrayIndex === 0 ? deltaExtra : null, events);
      }
      if (choice.finish_reason !== null) {
        const reason = choice.finish_reason;
        let finish: FinishReason = reason === 'stop' ? 'stop' : reason === 'tool_calls' ? 'toolCalls' : reason === 'length' ? 'length' : reason === 'content_filter' ? 'filtered' : (() => {
          throw new ModelError('InvalidStream');
        })();
        if (isGemini && finish === 'stop' && this.calls.size !== 0) {
          finish = 'toolCalls';
        }
        if (finish === 'stop' && this.calls.size !== 0 || finish === 'toolCalls' && this.calls.size === 0) {
          throw new ModelError('InvalidStream');
        }
        this.finish = finish;
      }
    }
    if (chunk.usage !== null) {
      let inputTokens = chunk.usage.prompt_tokens;
      let outputTokens = chunk.usage.completion_tokens;
      if (isGemini) {
        if (inputTokens !== null) {
          this.maxInputTokens = this.maxInputTokens === null || inputTokens > this.maxInputTokens ? inputTokens : this.maxInputTokens;
          inputTokens = this.maxInputTokens;
        }
        if (outputTokens !== null) {
          this.maxOutputTokens = this.maxOutputTokens === null || outputTokens > this.maxOutputTokens ? outputTokens : this.maxOutputTokens;
          outputTokens = this.maxOutputTokens;
        }
      }
      events.push({
        kind: 'usage',
        usage: {
          inputTokens,
          outputTokens,
        },
      });
    }
    return events;
  }
  private resolveCallIndex(call: CallDelta, fallbackIndex: number): number {
    if (call.index !== null) {
      return call.index;
    }
    if (this.provider_id !== 'gemini') {
      throw new ModelError('InvalidStream');
    }
    if (call.id !== null && call.id !== '') {
      for (const [idx, existing] of this.calls.entries()) {
        if (existing.id === call.id) return idx;
      }
      return this.calls.has(fallbackIndex) ? this.calls.size : fallbackIndex;
    }
    if (call.function?.name !== null && call.function?.name !== undefined && call.function.name !== '') {
      return this.calls.has(fallbackIndex) ? this.calls.size : fallbackIndex;
    }
    return this.calls.size > 0 ? this.calls.size - 1 : fallbackIndex;
  }
  toolDelta(call: CallDelta, fallbackIndex: number, fallbackExtra: Record<string, JsonValue> | null, events: ModelStreamEvent[]): void {
    if (call.type !== null && call.type !== 'function' || call.function === null) {
      throw new ModelError('InvalidStream');
    }
    const isGemini = this.provider_id === 'gemini';
    const resolvedIndex = this.resolveCallIndex(call, fallbackIndex);
    const fn = call.function, existing = this.calls.get(resolvedIndex);
    const callExtra = asJsonRecord(call.extra_content) ?? fallbackExtra;
    if (existing !== undefined) {
      if (call.id !== null && call.id !== '' && call.id !== existing.id || fn.name !== null && fn.name !== '' && fn.name !== existing.name) {
        throw new ModelError('InvalidStream');
      }
      if (callExtra !== null) {
        existing.extraContent = existing.extraContent === null ? callExtra : { ...existing.extraContent, ...callExtra };
      }
    } else {
      if (BigInt(this.calls.size) >= this.max_calls) {
        throw new ModelError('BudgetExceeded');
      }
      const rawId = call.id;
      const id = isGemini && (rawId === null || rawId === '')
        ? `call_gemini_${(this.identity?.[0] ?? 'stream').replace(/[^A-Za-z0-9_-]/gu, '')}_${resolvedIndex}`
        : rawId;
      const name = fn.name;
      if (id === null || name === null || id === '' || rustTrim(name) === '' || [...this.calls.values()].some(entry => entry.id === id)) {
        throw new ModelError('InvalidStream');
      }
      events.push({
        kind: 'toolCallStarted',
        callId: id,
        name,
      });
      this.calls.set(resolvedIndex, {
        id,
        name,
        argsJson: '',
        extraContent: callExtra,
      });
    }
    if (fn.arguments !== null && fn.arguments !== '') {
      const target = this.calls.get(resolvedIndex)!;
      target.argsJson += fn.arguments;
      events.push({
        kind: 'toolArgumentsDelta',
        callId: target.id,
        delta: fn.arguments,
      });
    }
  }
}
