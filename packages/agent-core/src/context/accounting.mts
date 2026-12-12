// Original model-bound accounting from context/accounting.rs, c54f796; Codex e363b08c, Apache-2.0.
import { encodeCanonicalJsonValue } from '@research-assistant/workbench-backend-sdk/json-wire';
import type { JsonValue } from '@research-assistant/workbench-backend-sdk/json-wire';
import { ModelError } from '../model/types.mts';
import type { ContentPart, ModelMessage, ModelRequest, ModelResponse, ModelUsage, ToolDefinition } from '../model/types.mts';
import { argumentsJson, validateCompletedModelItem } from '../model/completed.mts';
import type { ModelIdentity } from '../protocol/index.mts';
import type { ContextCheckpoint } from './checkpoint.mts';
import type { CompactionBudget, CompactionOutput } from './compaction-strategy.mts';
import { compactionLimits, compactionLimitsForScope } from './compaction-strategy.mts';
import type { AutoCompactionScope } from './accounting.wire.mts';

export type { AutoCompactionScope } from './accounting.wire.mts';
export { AutoCompactionScopeSerde } from './accounting.wire.mts';
export { ServerObservedEstimator } from './accounting/observed.mts';
export { PrefillScopedEstimator, PrefillBaselineSerde } from './accounting/prefill.mts';
export type { PrefillBaseline } from './accounting/prefill.mts';
import { ContextTokenEstimator, U64_MAX } from './accounting/estimator.mts';

export { ContextTokenEstimator } from './accounting/estimator.mts';

function sameModel(a: ModelIdentity, b: ModelIdentity): boolean {
  return a.providerId === b.providerId && a.modelId === b.modelId && a.revision === b.revision;
}

export interface ContextAccountingOptions {
  readonly model: ModelIdentity;
  readonly budget: CompactionBudget | null;
  readonly unknown_window_trigger_tokens: bigint | null;
  readonly estimator: ContextTokenEstimator;
}

export class ContextAccounting implements ContextAccountingOptions {
  readonly model: ModelIdentity;
  readonly budget: CompactionBudget | null;
  // Original public policy inputs remain replaceable; each operation validates
  // the current threshold and asks the current estimator, without a stale cache.
  unknown_window_trigger_tokens: bigint | null;
  estimator: ContextTokenEstimator;
  constructor(options: ContextAccountingOptions) {
    this.model = structuredClone(options.model);
    this.budget = structuredClone(options.budget);
    this.unknown_window_trigger_tokens = options.unknown_window_trigger_tokens;
    this.estimator = options.estimator;
  }
  async prepareAutoCompaction(model: ModelIdentity, messages: readonly ModelMessage[], tools: readonly ToolDefinition[], checkpoint: ContextCheckpoint | null): Promise<void> {
    return this.estimator.prepareAutoCompaction(this.estimateWindow(model, messages, tools, checkpoint), checkpoint);
  }
  estimate(model: ModelIdentity, messages: readonly ModelMessage[], tools: readonly ToolDefinition[]): bigint | null {
    return this.estimateWindow(model, messages, tools, null);
  }
  estimateWindow(model: ModelIdentity, messages: readonly ModelMessage[], tools: readonly ToolDefinition[], checkpoint: ContextCheckpoint | null): bigint | null {
    if (!sameModel(model, this.model) || checkpoint !== null && !sameModel(checkpoint.binding.model, model)
      && checkpoint.output.kind !== 'text_summary') {
      throw new ModelError('InvalidRequest');
    }
    return this.estimator.estimateWindow(messages, tools, checkpoint);
  }
  observeResponse(request: ModelRequest, response: ModelResponse, checkpoint: ContextCheckpoint | null): void {
    if (!sameModel(request.model, this.model) || checkpoint !== null && !sameModel(checkpoint.binding.model, this.model)
      && checkpoint.output.kind !== 'text_summary') {
      throw new ModelError('InvalidRequest');
    }
    const usage = response.actualModelObserved && sameModel(response.actualModel, this.model) ? response.usage : { inputTokens: null, outputTokens: null };
    this.estimator.observe(request.messages, request.tools, usage, checkpoint);
  }
  shouldCompact(model: ModelIdentity, messages: readonly ModelMessage[], tools: readonly ToolDefinition[]): boolean {
    return this.shouldCompactWindow(model, messages, tools, null);
  }
  shouldCompactWindow(model: ModelIdentity, messages: readonly ModelMessage[], tools: readonly ToolDefinition[], checkpoint: ContextCheckpoint | null): boolean {
    const estimate = this.estimateWindow(model, messages, tools, checkpoint);
    const body = this.estimator.autoCompactionTokens(estimate, checkpoint);
    let limits: readonly [bigint, bigint] | null = null;
    try {
      if (this.budget !== null) {
        limits = compactionLimitsForScope(this.budget, this.estimator.autoCompactionScope());
      }
    } catch {
      throw new ModelError('InvalidRequest');
    }
    if (limits !== null) {
      return body !== null && body >= limits[0] || estimate !== null && estimate >= limits[1];
    }
    if (this.unknown_window_trigger_tokens === 0n) {
      throw new ModelError('InvalidRequest');
    }
    return this.unknown_window_trigger_tokens !== null && body !== null && body >= this.unknown_window_trigger_tokens;
  }
  check(model: ModelIdentity, messages: readonly ModelMessage[], tools: readonly ToolDefinition[]): void {
    this.checkWindow(model, messages, tools, null);
  }
  checkWindow(model: ModelIdentity, messages: readonly ModelMessage[], tools: readonly ToolDefinition[], checkpoint: ContextCheckpoint | null): void {
    const estimate = this.estimateWindow(model, messages, tools, checkpoint);
    const limits = this.#limits();
    if (estimate !== null && limits !== null && estimate > limits[1]) {
      throw new ModelError('BudgetExceeded');
    }
  }
  #limits(): readonly [bigint, bigint] | null {
    if (this.budget === null && this.unknown_window_trigger_tokens === 0n) {
      throw new ModelError('InvalidRequest');
    }
    try {
      return this.budget === null ? null : compactionLimits(this.budget);
    } catch {
      throw new ModelError('InvalidRequest');
    }
  }
}
/** Original text-only UTF-8 JSON heuristic, not billed usage or a tokenizer. */
export class Utf8JsonTokenEstimator extends ContextTokenEstimator {
  override textByteBudget(tokens: bigint): bigint | null {
    return tokens * 4n > U64_MAX ? null : tokens * 4n;
  }
  estimate(messages: readonly ModelMessage[], tools: readonly ToolDefinition[]): bigint | null {
    let total = 0n;
    const add = (value: JsonValue): boolean => {
      try {
        total += (BigInt(encodeCanonicalJsonValue(value).length) + 3n) / 4n;
        return total <= U64_MAX;
      } catch {
        return false;
      }
    };
    for (const message of messages) {
      let value: JsonValue;
      switch (message.kind) {
        case 'system':
        case 'developer':
          value = { role: message.kind, content: message.text };
          break;
        case 'canonicalOutput': {
          try {
            validateCompletedModelItem(message.item);
          } catch {
            return null;
          }
          if (message.item.native !== null)
            return null;
          const item = message.item.normalized;
          if (item?.type === 'message') {
            value = {
              role: 'assistant',
              content: [{ type: 'text', text: item.text }],
              tool_calls: [],
              phase: item.phase,
            };
          } else if (item?.type === 'reasoningSummary') {
            value = {
              role: 'reasoning-summary',
              text: item.text,
              parts: item.parts.map(part => ({
                index: part.index,
                startByte: part.startByte,
                lenByte: part.lenByte,
              })),
            };
          } else if (item?.type === 'toolCall') {
            value = {
              role: 'assistant',
              content: [],
              tool_calls: [callValue(item.callId, item.name, item.rawArgumentsJson, item.namespace)],
            };
          } else {
            return null;
          }
          break;
        }
        case 'user': {
          const content = parts(message.content);
          if (content === null)
            return null;
          value = { role: 'user', content };
          break;
        }
        case 'assistant': {
          const calls: JsonValue[] = [];
          for (const call of message.toolCalls) {
            try {
              calls.push(callValue(call.callId, call.name, argumentsJson(call), call.namespace));
            } catch {
              return null;
            }
          }
          const content = parts(message.content);
          if (content === null)
            return null;
          value = {
            role: 'assistant',
            content,
            tool_calls: calls,
            ...(message.phase === null ? {} : { phase: message.phase }),
          };
          break;
        }
        case 'toolResult':
          value = {
            role: 'tool',
            tool_call_id: message.callId,
            content: message.content,
            is_error: message.isError,
          };
          break;
      }
      if (!add(value))
        return null;
    }
    for (const tool of tools) {
      const definition: {
        [key: string]: JsonValue;
      } = {
        name: tool.name,
        description: tool.description,
        parameters: tool.parameters,
      };
      if (tool.namespace !== null)
        definition.namespace = tool.namespace;
      if (!add({ type: 'function', function: definition }))
        return null;
    }
    return total;
  }
}

function callValue(id: string, name: string, argumentsValue: string, namespace: string | null): JsonValue {
  const value: {
    [key: string]: JsonValue;
  } = { name, arguments: argumentsValue };
  if (namespace !== null)
    value.namespace = namespace;
  return {
    id,
    type: 'function',
    function: value,
  };
}

function parts(content: readonly ContentPart[]): JsonValue[] | null {
  const result: JsonValue[] = [];
  for (const part of content) {
    if (part.kind === 'image')
      return null;
    result.push({ type: 'text', text: part.text });
  }
  return result;
}
