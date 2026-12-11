// Original model/chat_decoder.rs, c54f796. Exactly one choice; malformed streams permanently poison partial call state.
import { ModelError, type FinishReason, type ModelStreamEvent } from '@research-assistant/agent-core/model';
import { rustTrim, utf8Length } from '@research-assistant/agent-core/primitives';
import { defineSerde, type Shape } from '@research-assistant/workbench-backend-sdk/serde';

interface FunctionDelta {
  name: string | null;
  arguments: string | null;
}

interface CallDelta {
  index: number;
  id: string | null;
  type: string | null;
  function: FunctionDelta | null;
}

interface Delta {
  role: string | null;
  content: string | null;
  refusal: string | null;
  tool_calls: CallDelta[] | null;
  function_call: unknown | null;
  audio: unknown | null;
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
  index: { kind: 'u32' },
  id: option(string),
  type: option(string),
  function: option(structure({ name: option(string), arguments: option(string) })),
});
const deltaShape = structure({
  role: option(string),
  content: option(string),
  refusal: option(string),
  tool_calls: option({ kind: 'array', item: callShape }),
  function_call: option({ kind: 'json' }),
  audio: option({ kind: 'json' }),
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

export class ChatDecoder {
  identity: readonly [string, string] | null = null;
  readonly calls = new Map<number, readonly [string, string]>();
  finish: FinishReason | null = null;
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
    if (data === '[DONE]') {
      if (this.finish === null)
        throw new ModelError('IncompleteStream');
      this.closed = true;
      const events: ModelStreamEvent[] = [];
      if (this.finish === 'stop' || this.finish === 'toolCalls') {
        for (const index of [...this.calls.keys()].sort((a, b) => a - b)) {
          events.push({ kind: 'toolCallCompleted', callId: this.calls.get(index)![0] });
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
    if (chunk.error !== null || chunk.object !== 'chat.completion.chunk' || chunk.id === '' || rustTrim(chunk.model) === '' || chunk.choices.length > 1) {
      throw new ModelError('InvalidStream');
    }
    const events: ModelStreamEvent[] = [];
    if (this.identity !== null) {
      if (this.identity[0] !== chunk.id || this.identity[1] !== chunk.model) {
        throw new ModelError('InvalidStream');
      }
    } else {
      this.identity = [chunk.id, chunk.model];
      events.push({
        kind: 'started',
        responseId: chunk.id,
        actualModel: {
          providerId: this.provider_id,
          modelId: chunk.model,
          revision: null,
        },
      });
    }
    const choice = chunk.choices[0];
    if (choice !== undefined) {
      if (choice.index !== 0 || this.finish !== null)
        throw new ModelError('InvalidStream');
      const delta = choice.delta;
      if (delta.role !== null && delta.role !== 'assistant' || delta.function_call !== null || delta.audio !== null) {
        throw new ModelError('InvalidStream');
      }
      for (const text of [delta.content, delta.refusal]) {
        if (text !== null && text !== '')
          events.push({ kind: 'textDelta', text });
      }
      for (const call of delta.tool_calls ?? [])
        this.toolDelta(call, events);
      if (choice.finish_reason !== null) {
        const reason = choice.finish_reason;
        const finish: FinishReason = reason === 'stop' ? 'stop' : reason === 'tool_calls' ? 'toolCalls' : reason === 'length' ? 'length' : reason === 'content_filter' ? 'filtered' : (() => {
          throw new ModelError('InvalidStream');
        })();
        if (finish === 'stop' && this.calls.size !== 0 || finish === 'toolCalls' && this.calls.size === 0) {
          throw new ModelError('InvalidStream');
        }
        this.finish = finish;
      }
    }
    if (chunk.usage !== null) {
      events.push({
        kind: 'usage',
        usage: {
          inputTokens: chunk.usage.prompt_tokens,
          outputTokens: chunk.usage.completion_tokens,
        },
      });
    }
    return events;
  }
  toolDelta(call: CallDelta, events: ModelStreamEvent[]): void {
    if (call.type !== null && call.type !== 'function' || call.function === null) {
      throw new ModelError('InvalidStream');
    }
    const fn = call.function, existing = this.calls.get(call.index);
    if (existing !== undefined) {
      if (call.id !== null && call.id !== '' && call.id !== existing[0] || fn.name !== null && fn.name !== existing[1]) {
        throw new ModelError('InvalidStream');
      }
    } else {
      if (BigInt(this.calls.size) >= this.max_calls) {
        throw new ModelError('BudgetExceeded');
      }
      const id = call.id, name = fn.name;
      if (id === null || name === null || id === '' || rustTrim(name) === '' || [...this.calls.values()].some(([existing]) => existing === id)) {
        throw new ModelError('InvalidStream');
      }
      events.push({
        kind: 'toolCallStarted',
        callId: id,
        name,
      });
      this.calls.set(call.index, [id, name]);
    }
    if (fn.arguments !== null && fn.arguments !== '') {
      events.push({
        kind: 'toolArgumentsDelta',
        callId: this.calls.get(call.index)![0],
        delta: fn.arguments,
      });
    }
  }
}
