// Original token_budget.rs policy, c54f796; Codex e363b08c, Apache-2.0, Copyright 2025 OpenAI.
import { ModelError } from '../model/types.mts';
import type { ModelMessage, ToolDefinition } from '../model/types.mts';
import type { ModelIdentity } from '../protocol/index.mts';
import type { ContextAccounting } from './accounting.mts';
import type { ContextCheckpoint } from './checkpoint.mts';
import { compactionLimitsForScope } from './compaction-strategy.mts';
import { rustTrim, saturatingUsizeAdd, utf8Length } from '../primitives.mts';
import type { TokenBudgetSettings, TokenBudgetStatus } from './token-budget.wire.mts';

export type { TokenBudgetSettings, TokenBudgetStatus } from './token-budget.wire.mts';
export { TokenBudgetSettingsSerde, TokenBudgetStatusSerde } from './token-budget.wire.mts';
export { TokenBudgetContext } from './token-budget/metadata.mts';
export { TokenBudgetWindow, TokenBudgetTransition } from './token-budget/window.mts';
export type { TokenBudgetDecision } from './token-budget/window.mts';
export * as reset from './token-budget/reset.mts';
export * as tools from './token-budget/tools.mts';

export function defaultTokenBudgetSettings(): TokenBudgetSettings {
  return {
    reminder_threshold_tokens: null,
    reminder_message_template: 'Your context window is nearly exhausted (only {n_remaining} tokens remaining) and will be automatically reset for you soon. Once reset, message items in current context window will be cleared in the new window, but notes and history items will be persistent across windows.',
    guidance_message: null,
    auto_compact_fallback_prompt: null,
    auto_compact_fallback_buffer_tokens: null,
  };
}

export class TokenBudgetPolicy {
  readonly #settings: TokenBudgetSettings;
  private constructor(settings: TokenBudgetSettings) {
    this.#settings = settings;
  }
  static resolve(input: TokenBudgetSettings): TokenBudgetPolicy {
    if (input.reminder_threshold_tokens === 0n || input.auto_compact_fallback_buffer_tokens === 0n
      || rustTrim(input.reminder_message_template) === '' || utf8Length(input.reminder_message_template) > 2000n) {
      throw new ModelError('InvalidRequest');
    }
    const guidance = input.guidance_message !== null && rustTrim(input.guidance_message) !== '' ? input.guidance_message : null;
    const trimmed = input.auto_compact_fallback_prompt === null ? null : rustTrim(input.auto_compact_fallback_prompt);
    const fallback = trimmed === '' ? null : trimmed;
    if (guidance !== null && utf8Length(guidance) > 2000n || fallback !== null && utf8Length(fallback) > 2000n
      || fallback !== null && input.auto_compact_fallback_buffer_tokens === null) {
      throw new ModelError('InvalidRequest');
    }
    return new TokenBudgetPolicy({
      ...structuredClone(input),
      guidance_message: guidance,
      auto_compact_fallback_prompt: fallback,
    });
  }
  settings(): TokenBudgetSettings {
    return this.#settings;
  }
  guidanceFragment(): string | null {
    const message = this.#settings.guidance_message;
    return message === null ? null : `<context_window_guidance>\n${message}\n</context_window_guidance>`;
  }
  fallbackBufferTokens(): bigint {
    return this.#settings.auto_compact_fallback_prompt === null ? 0n : this.#settings.auto_compact_fallback_buffer_tokens ?? 0n;
  }
  status(accounting: ContextAccounting, model: ModelIdentity, messages: readonly ModelMessage[], tools: readonly ToolDefinition[], checkpoint: ContextCheckpoint | null): TokenBudgetStatus {
    const active = accounting.estimateWindow(model, messages, tools, checkpoint);
    const scoped = accounting.estimator.autoCompactionTokens(active, checkpoint);
    let scopeLimit: bigint | null = null;
    let hardLimit: bigint | null = null;
    if (accounting.budget !== null) {
      try {
        [scopeLimit, hardLimit] = compactionLimitsForScope(accounting.budget, accounting.estimator.autoCompactionScope());
      } catch {
        throw new ModelError('InvalidRequest');
      }
    } else {
      if (accounting.unknown_window_trigger_tokens === 0n) {
        throw new ModelError('InvalidRequest');
      }
      scopeLimit = accounting.unknown_window_trigger_tokens;
    }
    return tokenBudgetStatusFromUsage(active, scoped, scopeLimit, hardLimit, this.fallbackBufferTokens());
  }
}

export function tokenBudgetStatusFromUsage(active: bigint | null, scoped: bigint | null, scopeLimit: bigint | null, hardLimit: bigint | null, buffer: bigint): TokenBudgetStatus {
  const remaining = (limit: bigint | null, used: bigint | null): bigint | null => limit === null || used === null ? null : limit > used ? limit - used : 0n;
  const values = [remaining(scopeLimit, scoped), remaining(hardLimit, active)].filter((value): value is bigint => value !== null);
  const base = values.length === 0 ? null : values.reduce((a, b) => a < b ? a : b);
  const fullReached = hardLimit !== null && active !== null && active >= hardLimit;
  return {
    active_context_tokens: active,
    auto_compact_scope_tokens: scoped,
    auto_compact_scope_limit: scopeLimit,
    full_context_window_limit: hardLimit,
    base_window_tokens_remaining: base,
    full_context_window_limit_reached: fullReached,
    token_limit_reached: fullReached || scopeLimit !== null && scoped !== null && scoped >= saturatingUsizeAdd(scopeLimit, buffer),
  };
}

export function remainingTokenBudgetMessage(status: TokenBudgetStatus): string {
  return status.base_window_tokens_remaining === null ? 'You have unknown tokens left in this context window.'
    : `You have ${status.base_window_tokens_remaining} tokens left in this context window.`;
}
