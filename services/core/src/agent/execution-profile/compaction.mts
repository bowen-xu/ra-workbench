// Original execution_profile/compaction.rs, c54f796. Trusted native read opt-in; generic strategies remain exactly bound.
import { setTimeout as delay } from 'node:timers/promises';
import { ModelError, type ModelTransport } from '@research-assistant/agent-core/model';
import type { ModelIdentity } from '@research-assistant/agent-core/protocol';
import { compaction_strategy as strategies, accounting, retained_text, text_compaction, token_budget } from '@research-assistant/agent-core/context';
import { resilience } from '@research-assistant/agent-core';
import { ownedValueEqual } from '@research-assistant/agent-core/primitives';
import { AgentExecutionMode } from '../execution-profile.mts';
import { executionProfileWithCompaction } from './model-policy.mts';
import { ResponsesV2CompactionStrategy, ResponsesLegacyCompactionStrategy, LegacyCompactionRetryPolicy, validateV2Output, validateLegacyOutput, type ResponsesTransport } from '../model/responses-transport.mts';

export class NativeCompactionPolicy {
  static readonly Text = new NativeCompactionPolicy('Text');
  static readonly ChatGptResponsesV2 = new NativeCompactionPolicy('ChatGptResponsesV2');
  static readonly ChatGptResponsesFullWindow = new NativeCompactionPolicy('ChatGptResponsesFullWindow');
  static readonly TokenBudgetReset = new NativeCompactionPolicy('TokenBudgetReset');
  private constructor(readonly name: 'Text' | 'ChatGptResponsesV2' | 'ChatGptResponsesFullWindow' | 'TokenBudgetReset') { }
  binding(model: ModelIdentity): strategies.CompactionBinding {
    const [strategy_id, kind] = this === NativeCompactionPolicy.Text ? ['research.text.v1', 'text_summary'] : this === NativeCompactionPolicy.ChatGptResponsesV2 ? ['research.openai.responses-v2.v1', 'remote_opaque'] : this === NativeCompactionPolicy.ChatGptResponsesFullWindow ? ['research.openai.responses-window.v1', 'remote_window'] : ['token-budget.reset-window', 'reset_window'];
    return {
      model: structuredClone(model),
      strategy_id,
      state_schema: 1,
      kind: kind as strategies.CompactionKind,
    };
  }
  acceptsRemoteBinding(target: strategies.CompactionBinding, stored: strategies.CompactionBinding): boolean {
    if (![NativeCompactionPolicy.ChatGptResponsesV2, NativeCompactionPolicy.ChatGptResponsesFullWindow].includes(this) || target.model.providerId !== 'openai' || stored.model.providerId !== 'openai' || !ownedValueEqual(target, this.binding(target.model)) || ![NativeCompactionPolicy.ChatGptResponsesV2, NativeCompactionPolicy.ChatGptResponsesFullWindow].some(policy => ownedValueEqual(stored, policy.binding(stored.model)))) {
      return false;
    }
    try {
      executionProfileWithCompaction(target.model, AgentExecutionMode.ChatGptDefault, this);
      executionProfileWithCompaction(stored.model, AgentExecutionMode.ChatGptDefault, this);
      return true;
    } catch {
      return false;
    }
  }
  responsesStrategy(transport: ResponsesTransport, model: ModelIdentity): strategies.CompactionStrategy {
    return this.responsesStrategyPrepared(transport, model, null);
  }
  responsesStrategyWithAccounting(transport: ResponsesTransport, model: ModelIdentity, inputAccounting: accounting.ContextAccounting): strategies.CompactionStrategy {
    return this.responsesStrategyPrepared(transport, model, inputAccounting);
  }
  responsesStrategyPrepared(transport: ResponsesTransport, model: ModelIdentity, inputAccounting: accounting.ContextAccounting | null): strategies.CompactionStrategy {
    if (this === NativeCompactionPolicy.TokenBudgetReset)
      return resetStrategy(model);
    if (this === NativeCompactionPolicy.Text)
      return textStrategy(transport, model);
    try {
      if (this === NativeCompactionPolicy.ChatGptResponsesV2) {
        let strategy = ResponsesV2CompactionStrategy.new(transport, this.binding(model));
        if (inputAccounting !== null) {
          strategy = strategy.withInputAccounting(inputAccounting);
        }
        return strategy.withRetainedTextPolicy(new retained_text.Utf8RetainedTextPolicy(64000n)).withRetryPolicy(resilience.DEFAULT_RETRY_POLICY);
      }
      let strategy = ResponsesLegacyCompactionStrategy.new(transport, this.binding(model));
      if (inputAccounting !== null) {
        strategy = strategy.withInputAccounting(inputAccounting);
      }
      return strategy.withRetryPolicy(LegacyCompactionRetryPolicy.NATIVE);
    } catch {
      throw new ModelError('InvalidRequest');
    }
  }
}

export function resetStrategy(model: ModelIdentity): strategies.CompactionStrategy {
  try {
    return token_budget.reset.TokenBudgetResetStrategy.new(model);
  } catch {
    throw new ModelError('InvalidRequest');
  }
}

export function textStrategy(transport: ModelTransport, model: ModelIdentity): strategies.CompactionStrategy {
  return textStrategyWithPrompt(transport, model, null);
}

export function textStrategyWithPrompt(transport: ModelTransport, model: ModelIdentity, prompt: string | null): strategies.CompactionStrategy {
  try {
    const strategy = text_compaction.TextCompactionStrategy.new(transport, NativeCompactionPolicy.Text.binding(model));
    if (prompt !== null)
      strategy.withCompactPrompt(prompt);
    return strategy.withRetryPolicy(resilience.DEFAULT_RETRY_POLICY, new TextRetryWait());
  } catch {
    throw new ModelError('InvalidRequest');
  }
}
// Original future belongs to the task. The actual runner must pass its abort owner to dispose an in-flight timer.
export class TextRetryWait {
  async wait(delayMs: bigint, signal?: AbortSignal): Promise<void> {
    await delay(Number(delayMs), undefined, signal === undefined ? undefined : { signal });
  }
}

export class NativeReadStrategy extends strategies.CompactionStrategy {
  constructor(readonly inner: strategies.CompactionStrategy, readonly policy: NativeCompactionPolicy) {
    super();
  }
  override textCompactionPrompt() {
    return this.inner.textCompactionPrompt();
  }
  override inputAccounting() {
    return this.inner.inputAccounting();
  }
  binding() {
    return this.inner.binding();
  }
  override executionModel() {
    return this.inner.executionModel();
  }
  override acceptsBinding(stored: strategies.CompactionBinding) {
    return this.inner.acceptsBinding(stored) || this.policy.acceptsRemoteBinding(this.binding(), stored);
  }
  override retentionPolicy() {
    return this.inner.retentionPolicy();
  }
  override retainedTextPolicy() {
    return this.inner.retainedTextPolicy();
  }
  validateOutput(output: strategies.CompactionOutput) {
    return this.inner.validateOutput(output);
  }
  override validateStoredOutput(binding: strategies.CompactionBinding, output: strategies.CompactionOutput) {
    if (!this.acceptsBinding(binding)) {
      throw new strategies.CompactionFailure('Incompatible');
    }
    if (ownedValueEqual(binding, NativeCompactionPolicy.ChatGptResponsesV2.binding(binding.model))) {
      return validateV2Output(output);
    }
    if (ownedValueEqual(binding, NativeCompactionPolicy.ChatGptResponsesFullWindow.binding(binding.model))) {
      return validateLegacyOutput(output);
    }
    throw new strategies.CompactionFailure('Incompatible');
  }
  compact(request: strategies.CompactionRequest, signal?: AbortSignal) {
    return this.inner.compact(request, signal);
  }
}
