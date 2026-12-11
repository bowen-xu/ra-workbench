// Original execution_profile/token_budget.rs, c54f796. Validated settings serialize through the unique shared TokenBudgetSettings codec.
import { token_budget } from '@research-assistant/agent-core/context';
import { defineSerde } from '@research-assistant/workbench-backend-sdk/serde';

export class ResolvedTokenBudgetSettings {
  constructor(readonly value: token_budget.TokenBudgetSettings) { }
  static tryFrom(settings: token_budget.TokenBudgetSettings): ResolvedTokenBudgetSettings {
    return new ResolvedTokenBudgetSettings(structuredClone(token_budget.TokenBudgetPolicy.resolve(settings).settings()));
  }
  intoSettings() {
    return structuredClone(this.value);
  }
  policy() {
    return token_budget.TokenBudgetPolicy.resolve(structuredClone(this.value));
  }
  toString() {
    return `ResolvedTokenBudgetSettings { reminder_threshold_tokens: ${this.value.reminder_threshold_tokens}, fallback_buffer_tokens: ${this.value.auto_compact_fallback_buffer_tokens}, .. }`;
  }
}
export const ResolvedTokenBudgetSettingsSerde = defineSerde<ResolvedTokenBudgetSettings>({
  kind: 'transform',
  shape: token_budget.TokenBudgetSettingsSerde.shape,
  decode: value => ResolvedTokenBudgetSettings.tryFrom(value as token_budget.TokenBudgetSettings),
  encode: value => (value as ResolvedTokenBudgetSettings).intoSettings(),
});
