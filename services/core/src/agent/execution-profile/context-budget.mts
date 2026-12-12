// Original execution_profile/context_budget.rs, c54f796. Only trusted native supplier configuration may select these values.
import type { ModelIdentity } from '@research-assistant/agent-core/protocol';
import { accounting, compaction_strategy, text_compaction } from '@research-assistant/agent-core/context';
import { ownedValueEqual, rustTrim, utf8Length, hasControl } from '@research-assistant/agent-core/primitives';
import { UnsupportedExecutionProfile, type AgentExecutionProfile } from '../execution-profile.mts';
import { NativeCompactionPolicy } from './compaction.mts';
import type { ResponsesReasoningSummary } from '../model/responses-reasoning.mts';

export const supportsReasoningSummary = (model: ModelIdentity): boolean => model.providerId === 'openai' && model.modelId === 'gpt-5.6-terra' && model.revision === null;

export class NativeContextBudgetPolicy {
  static readonly REVIEWED_DEFAULT = new NativeContextBudgetPolicy('total', 95, null);
  constructor(public scope: accounting.AutoCompactionScope, public effective_percent: number, public configured_trigger_tokens: bigint | null) { }
  clone() {
    return new NativeContextBudgetPolicy(this.scope, this.effective_percent, this.configured_trigger_tokens);
  }
  validate(): void {
    if (this.effective_percent === 0 || this.effective_percent > 100 || this.configured_trigger_tokens === 0n) {
      throw new UnsupportedExecutionProfile();
    }
  }
  resolve(window: bigint | null, reserve: number): compaction_strategy.CompactionBudget | null {
    this.validate();
    if (window === null)
      return null;
    const budget = {
      context_window_tokens: window,
      effective_percent: this.effective_percent,
      configured_trigger_tokens: this.configured_trigger_tokens,
      output_reserve_tokens: BigInt(reserve),
    };
    try {
      compaction_strategy.compactionLimitsForScope(budget, this.scope);
    } catch {
      throw new UnsupportedExecutionProfile();
    }
    return budget;
  }
}

export function withResponsesReasoningSummary(profile: AgentExecutionProfile, model: ModelIdentity, summary: ResponsesReasoningSummary | null): AgentExecutionProfile {
  if (!ownedValueEqual(profile.model, model) || summary !== null && !supportsReasoningSummary(model)) {
    throw new UnsupportedExecutionProfile();
  }
  const next = profile.clone();
  next.reasoning_summary = summary;
  return next;
}

export function withCompactPrompt(profile: AgentExecutionProfile, model: ModelIdentity, prompt: string | null): AgentExecutionProfile {
  if (!ownedValueEqual(profile.model, model)) {
    throw new UnsupportedExecutionProfile();
  }
  if (prompt !== null) {
    if (profile.compaction_policy !== NativeCompactionPolicy.Text) {
      throw new UnsupportedExecutionProfile();
    }
    try {
      text_compaction.validateCompactPrompt(prompt);
    } catch {
      throw new UnsupportedExecutionProfile();
    }
  }
  const next = profile.clone();
  next.compact_prompt = prompt;
  return next;
}

export function withCompactionCompatibilityHash(profile: AgentExecutionProfile, model: ModelIdentity, hash: string | null): AgentExecutionProfile {
  if (!ownedValueEqual(profile.model, model) || hash !== null && (rustTrim(hash) === '' || utf8Length(hash) > 256n || hasControl(hash))) {
    throw new UnsupportedExecutionProfile();
  }
  const next = profile.clone();
  next.comp_hash = hash;
  return next;
}

export function withContextBudgetPolicy(profile: AgentExecutionProfile, model: ModelIdentity, policy: NativeContextBudgetPolicy): AgentExecutionProfile {
  if (!ownedValueEqual(profile.model, model)) {
    throw new UnsupportedExecutionProfile();
  }
  policy.validate();
  const next = profile.clone();
  next.context_budget_policy = policy.clone();
  return next;
}
