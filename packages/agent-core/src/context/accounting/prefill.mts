// Original accounting/prefill.rs, c54f796; Codex e363b08c9, Apache-2.0.
import { ContextTokenEstimator } from './estimator.mts';
import type { AutoCompactionScope } from '../accounting.mts';
import type { CompactionOutput } from '../compaction-strategy.mts';
import type { ContextCheckpoint } from '../checkpoint.mts';
import { ModelError } from '../../model/types.mts';
import type { ModelMessage, ModelUsage, ToolDefinition } from '../../model/types.mts';
import { isNilUuid } from '../../primitives.mts';
import type { PrefillBaseline } from './prefill.wire.mts';

export type { PrefillBaseline } from './prefill.wire.mts';
export { PrefillBaselineSerde } from './prefill.wire.mts';

export class PrefillScopedEstimator extends ContextTokenEstimator {
  #baseline: PrefillBaseline | null = null;
  constructor(readonly inner: ContextTokenEstimator) {
    super();
  }
  static new(inner: ContextTokenEstimator): PrefillScopedEstimator {
    return new PrefillScopedEstimator(inner);
  }
  baseline(): PrefillBaseline | null {
    return structuredClone(this.#baseline);
  }
  restoreBaseline(baseline: PrefillBaseline | null): void {
    if (baseline?.window != null && isNilUuid(baseline.window)) {
      throw new ModelError('InvalidRequest');
    }
    this.#baseline = structuredClone(baseline);
  }
  override autoCompactionScope(): AutoCompactionScope {
    return 'body_after_prefix';
  }
  override autoCompactionTokens(active: bigint | null, checkpoint: ContextCheckpoint | null): bigint | null {
    if (active === null)
      return null;
    const window = checkpoint?.window_id ?? null;
    if (this.#baseline === null || this.#baseline.window !== window) {
      this.#baseline = {
        window,
        tokens: active,
        observed: false,
      };
    }
    return active > this.#baseline.tokens ? active - this.#baseline.tokens : 0n;
  }
  estimate(messages: readonly ModelMessage[], tools: readonly ToolDefinition[]): bigint | null {
    return this.inner.estimate(messages, tools);
  }
  override estimateWindow(messages: readonly ModelMessage[], tools: readonly ToolDefinition[], checkpoint: ContextCheckpoint | null): bigint | null {
    return this.inner.estimateWindow(messages, tools, checkpoint);
  }
  override estimateCompaction(output: CompactionOutput): bigint | null {
    return this.inner.estimateCompaction(output);
  }
  override textByteBudget(tokens: bigint): bigint | null {
    return this.inner.textByteBudget(tokens);
  }
  override observe(messages: readonly ModelMessage[], tools: readonly ToolDefinition[], usage: ModelUsage, checkpoint: ContextCheckpoint | null): void {
    this.inner.observe(messages, tools, usage, checkpoint);
    if (usage.inputTokens === null)
      return;
    const window = checkpoint?.window_id ?? null;
    if (this.#baseline === null || this.#baseline.window !== window || !this.#baseline.observed) {
      this.#baseline = {
        window,
        tokens: usage.inputTokens,
        observed: true,
      };
    }
  }
}
