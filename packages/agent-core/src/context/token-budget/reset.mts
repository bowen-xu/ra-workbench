// Original no-model reset policy, token_budget/reset.rs, c54f796; Codex e363b08c, Apache-2.0.
import { CompactionFailure, CompactionStrategy, checkCompactionSignal, sameCompactionBinding, validateCompactionBinding } from '../compaction-strategy.mts';
import type { CompactionBinding, CompactionCandidate, CompactionOutput, CompactionRequest, CompactionRetention } from '../compaction-strategy.mts';
import type { ModelIdentity } from '../../protocol/index.mts';

export class TokenBudgetResetStrategy extends CompactionStrategy {
  readonly #binding: CompactionBinding;
  constructor(model: ModelIdentity) {
    super();
    this.#binding = {
      model: structuredClone(model),
      strategy_id: 'token-budget.reset-window',
      state_schema: 1,
      kind: 'reset_window',
    };
    validateCompactionBinding(this.#binding);
  }
  static new(model: ModelIdentity): TokenBudgetResetStrategy {
    return new TokenBudgetResetStrategy(model);
  }
  binding(): CompactionBinding {
    return structuredClone(this.#binding);
  }
  override retentionPolicy(): CompactionRetention {
    return 'resetWindow';
  }
  validateOutput(output: CompactionOutput): void {
    if (output.kind !== 'reset_window') {
      throw new CompactionFailure('InvalidOutput');
    }
  }
  async compact(request: CompactionRequest, signal?: AbortSignal): Promise<CompactionCandidate> {
    checkCompactionSignal(signal);
    const source = request.source.model, model = this.#binding.model;
    if (!sameCompactionBinding(request.binding, this.#binding) || source.providerId !== model.providerId
      || source.modelId !== model.modelId || source.revision !== model.revision) {
      throw new CompactionFailure('Incompatible');
    }
    return {
      binding: this.binding(),
      credential_scope_id: null,
      output: { kind: 'reset_window' },
      usage: { inputTokens: null, outputTokens: null },
      response_id: null,
    };
  }
}
