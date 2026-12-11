// Original accounting/observed.rs, c54f796; Codex e363b08c9, Apache-2.0. Cumulative billing is separate.
import { ContextTokenEstimator } from './estimator.mts';
import type { CompactionOutput } from '../compaction-strategy.mts';
import type { ContextCheckpoint } from '../checkpoint.mts';
import { ModelError } from '../../model/types.mts';
import type { ModelMessage, ModelUsage, ToolDefinition } from '../../model/types.mts';
import { ownedValueEqual } from '../../primitives.mts';

interface Baseline {
  messages: readonly ModelMessage[];
  tools: readonly ToolDefinition[];
  window: string | null;
  total: bigint;
}

export class ServerObservedEstimator extends ContextTokenEstimator {
  #baseline: Baseline | null = null;
  constructor(readonly inner: ContextTokenEstimator) {
    super();
  }
  static new(inner: ContextTokenEstimator): ServerObservedEstimator {
    return new ServerObservedEstimator(inner);
  }
  estimate(messages: readonly ModelMessage[], tools: readonly ToolDefinition[]): bigint | null {
    return this.inner.estimate(messages, tools);
  }
  override estimateCompaction(output: CompactionOutput): bigint | null {
    return this.inner.estimateCompaction(output);
  }
  override textByteBudget(tokens: bigint): bigint | null {
    return this.inner.textByteBudget(tokens);
  }
  override estimateWindow(messages: readonly ModelMessage[], tools: readonly ToolDefinition[], checkpoint: ContextCheckpoint | null): bigint | null {
    const saved = this.#baseline;
    if (saved !== null && saved.window === (checkpoint?.window_id ?? null) && ownedValueEqual(saved.tools, tools)
      && messages.length >= saved.messages.length && saved.messages.every((message, index) => ownedValueEqual(message, messages[index]))) {
      const tail = this.inner.estimate(messages.slice(saved.messages.length), []);
      if (tail === null)
        return null;
      if (saved.total + tail > (1n << 64n) - 1n) {
        throw new ModelError('BudgetExceeded');
      }
      return saved.total + tail;
    }
    return this.inner.estimateWindow(messages, tools, checkpoint);
  }
  override observe(messages: readonly ModelMessage[], tools: readonly ToolDefinition[], usage: ModelUsage, checkpoint: ContextCheckpoint | null): void {
    let total: bigint | null = null;
    if (usage.inputTokens !== null && usage.outputTokens !== null) {
      total = usage.inputTokens + usage.outputTokens;
      if (total > (1n << 64n) - 1n)
        throw new ModelError('BudgetExceeded');
    }
    this.#baseline = total === null ? null : {
      messages: structuredClone(messages),
      tools: structuredClone(tools),
      window: checkpoint?.window_id ?? null,
      total,
    };
  }
}
