// Original core/agent/execution_profile.rs, c54f796. Native composition, not renderer capability input.
import { ModelError, type ModelTransport, type ModelCapabilities } from '@research-assistant/agent-core/model';
import type { ModelIdentity } from '@research-assistant/agent-core/protocol';
import type { RunLimits } from '@research-assistant/agent-core/runner';
import type { SubmissionInput, SubmissionRecord } from '@research-assistant/agent-core/submission';
import { accounting, compaction_strategy, token_budget } from '@research-assistant/agent-core/context';
import { ownedValueEqual } from '@research-assistant/agent-core/primitives';
import { defineSerde } from '@research-assistant/workbench-backend-sdk/serde';
import type { AppStore } from '../storage/app-store.mts';
import { ChatRequestPolicy, OutputTokenParameter, AgentModelPreparationError, type PreparedAgentModel, type AgentModelResolver, type AgentHost } from './model.mts';
import type { ResponsesReasoningSummary } from './model/responses-reasoning.mts';
import { ResponsesContextEstimator } from './model/responses-accounting.mts';
import { SqliteResponsesState } from './repository/responses-state.mts';
import { SqliteContextPolicy, validate as validateFrozenPolicy, tokenBudgetPolicy, type FrozenContextPolicy } from './repository/context-policy.mts';
import { SqlitePrefillEstimator } from './repository/prefill.mts';
import { NativeContextBudgetPolicy, supportsReasoningSummary } from './execution-profile/context-budget.mts';
import * as contextBudget from './execution-profile/context-budget.mts';
import * as chatRole from './execution-profile/chat-role.mts';
import * as hookContext from './execution-profile/hook-context.mts';
import { NativeCompactionPolicy, NativeReadStrategy, resetStrategy, textStrategyWithPrompt } from './execution-profile/compaction.mts';
import { ResolvedTokenBudgetSettings } from './execution-profile/token-budget.mts';
import { ModelHistory } from './execution-profile/model-transition.mts';
import { AccountingTransport } from './execution-profile/accounting-transport.mts';
import { resolveMaxOutputTokens, scaledResponseLimits } from './execution-profile/output-limits.mts';

export { NativeContextBudgetPolicy, NativeCompactionPolicy };
export { executionProfile, executionProfileWithCompaction, executionProfileForHost } from './execution-profile/model-policy.mts';
export { resolveMaxOutputTokens, scaledResponseLimits };
export * as model_transition from './execution-profile/model-transition.mts';
export * as token_budget_settings from './execution-profile/token-budget.mts';
export * as compaction from './execution-profile/compaction.mts';
export const AgentExecutionMode = { DeepSeekNonThinking: 'deepSeekNonThinking', ChatGptDefault: 'chatGptDefault' } as const;
export type AgentExecutionMode = typeof AgentExecutionMode[keyof typeof AgentExecutionMode];
export const AgentExecutionModeSerde = defineSerde<AgentExecutionMode>({
  kind: 'enum',
  variants: [
    {
      name: 'deepSeekNonThinking',
      unit: true,
      shape: { kind: 'unit' },
    },
    {
      name: 'chatGptDefault',
      unit: true,
      shape: { kind: 'unit' },
    },
  ],
});

export function executionModeForModel(model: ModelIdentity, reasoningEffort: string | null): AgentExecutionMode {
  return model.providerId === 'deepseek' && reasoningEffort === null ? AgentExecutionMode.DeepSeekNonThinking : AgentExecutionMode.ChatGptDefault;
}

export class UnsupportedExecutionProfile extends Error {
  constructor() {
    super('unsupported execution model or mode');
  }
}

export interface AgentExecutionProfileOptions {
  hook_context_bytes: bigint;
  reasoning_summary: ResponsesReasoningSummary | null;
  chat_developer_model: ModelIdentity | null;
  compact_prompt: string | null;
  token_budget_settings: ResolvedTokenBudgetSettings | null;
  comp_hash: string | null;
  context_budget_policy: NativeContextBudgetPolicy;
  compaction_policy: NativeCompactionPolicy;
  request_policy: ChatRequestPolicy;
  model: ModelIdentity;
  capabilities: ModelCapabilities;
  token_parameter: OutputTokenParameter;
  max_output_tokens: number;
  max_input_bytes: bigint;
  limits: RunLimits;
}

export class AgentExecutionProfile implements AgentExecutionProfileOptions {
  hook_context_bytes: bigint;
  reasoning_summary: ResponsesReasoningSummary | null;
  chat_developer_model: ModelIdentity | null;
  compact_prompt: string | null;
  token_budget_settings: ResolvedTokenBudgetSettings | null;
  comp_hash: string | null;
  context_budget_policy: NativeContextBudgetPolicy;
  compaction_policy: NativeCompactionPolicy;
  request_policy: ChatRequestPolicy;
  model: ModelIdentity;
  capabilities: ModelCapabilities;
  token_parameter: OutputTokenParameter;
  max_output_tokens: number;
  max_input_bytes: bigint;
  limits: RunLimits;
  constructor(options: AgentExecutionProfileOptions) {
    this.hook_context_bytes = options.hook_context_bytes;
    this.reasoning_summary = options.reasoning_summary;
    this.chat_developer_model = structuredClone(options.chat_developer_model);
    this.compact_prompt = options.compact_prompt;
    this.token_budget_settings = options.token_budget_settings;
    this.comp_hash = options.comp_hash;
    this.context_budget_policy = options.context_budget_policy.clone();
    this.compaction_policy = options.compaction_policy;
    this.request_policy = options.request_policy;
    this.model = structuredClone(options.model);
    this.capabilities = structuredClone(options.capabilities);
    this.token_parameter = options.token_parameter;
    this.max_output_tokens = options.max_output_tokens;
    this.max_input_bytes = options.max_input_bytes;
    this.limits = structuredClone(options.limits);
  }
  clone(): AgentExecutionProfile {
    return new AgentExecutionProfile(this);
  }
  withSubmissionCompaction(input: SubmissionInput): AgentExecutionProfile {
    if (!ownedValueEqual(this.model, input.model)) {
      throw new UnsupportedExecutionProfile();
    }
    const next = this.clone();
    if (input.remoteCompactionV2 !== null) {
      if (this.model.providerId !== 'openai')
        throw new UnsupportedExecutionProfile();
      next.compaction_policy = input.remoteCompactionV2 ? NativeCompactionPolicy.ChatGptResponsesV2 : NativeCompactionPolicy.ChatGptResponsesFullWindow;
    }
    return next;
  }
  withPreparedModelLimits(prepared: PreparedAgentModel): AgentExecutionProfile {
    if (!ownedValueEqual(this.model, prepared.identity())) {
      throw new UnsupportedExecutionProfile();
    }
    const next = this.clone();
    const resolvedMaxOutputTokens = resolveMaxOutputTokens(
      next.max_output_tokens,
      prepared.outputTokenLimit(),
      prepared.contextWindowTokens(),
    );
    next.max_output_tokens = resolvedMaxOutputTokens;
    next.limits = {
      ...next.limits,
      response: scaledResponseLimits(next.limits.response, resolvedMaxOutputTokens),
    };
    return next;
  }
  withTokenBudgetReset(model: ModelIdentity): AgentExecutionProfile {
    return this.withTokenBudgetSettings(model, token_budget.defaultTokenBudgetSettings());
  }
  withTokenBudgetSettings(model: ModelIdentity, settings: token_budget.TokenBudgetSettings): AgentExecutionProfile {
    if (!ownedValueEqual(this.model, model))
      throw new UnsupportedExecutionProfile();
    const next = this.clone();
    try {
      next.token_budget_settings = ResolvedTokenBudgetSettings.tryFrom(settings);
    } catch {
      throw new UnsupportedExecutionProfile();
    }
    next.compaction_policy = NativeCompactionPolicy.TokenBudgetReset;
    next.compact_prompt = null;
    return next;
  }
  withResponsesReasoningSummary(model: ModelIdentity, summary: ResponsesReasoningSummary | null) {
    return contextBudget.withResponsesReasoningSummary(this, model, summary);
  }
  withCompactPrompt(model: ModelIdentity, prompt: string | null) {
    return contextBudget.withCompactPrompt(this, model, prompt);
  }
  withCompactionCompatibilityHash(model: ModelIdentity, hash: string | null) {
    return contextBudget.withCompactionCompatibilityHash(this, model, hash);
  }
  withContextBudgetPolicy(model: ModelIdentity, policy: NativeContextBudgetPolicy) {
    return contextBudget.withContextBudgetPolicy(this, model, policy);
  }
  withChatDeveloperRole(model: ModelIdentity, enabled: boolean) {
    return chatRole.withChatDeveloperRole(this, model, enabled);
  }
  chatTransport(prepared: PreparedAgentModel, declared: ModelIdentity | null) {
    return chatRole.chatTransport(this, prepared, declared);
  }
  withHookContextBudget(model: ModelIdentity, bytes: bigint) {
    return hookContext.withHookContextBudget(this, model, bytes);
  }
  hookContextBudget(model: ModelIdentity) {
    return hookContext.hookContextBudget(this, model);
  }
  compactionStrategy(transport: ModelTransport): compaction_strategy.CompactionStrategy {
    try {
      let strategy = transport.preparedCompactionStrategy();
      const effectivePolicy =
        strategy !== null &&
        this.compaction_policy === NativeCompactionPolicy.ChatGptResponsesV2 &&
        ['openai', 'qwen', 'gemini'].includes(this.model.providerId) &&
        ownedValueEqual(strategy.binding(), NativeCompactionPolicy.Text.binding(this.model))
          ? NativeCompactionPolicy.Text
          : this.compaction_policy;
      if (strategy === null) {
        if (effectivePolicy === NativeCompactionPolicy.TokenBudgetReset) {
          strategy = resetStrategy(structuredClone(this.model));
        } else if (effectivePolicy === NativeCompactionPolicy.Text) {
          strategy = textStrategyWithPrompt(transport, structuredClone(this.model), this.compact_prompt);
        } else {
          throw new ModelError('UnsupportedCapability');
        }
      }
      if (!ownedValueEqual(strategy.binding(), effectivePolicy.binding(this.model)) || effectivePolicy !== NativeCompactionPolicy.TokenBudgetReset && !transport.supportsCompactionKind(strategy.binding().kind)) {
        throw new ModelError('UnsupportedCapability');
      }
      return effectivePolicy === NativeCompactionPolicy.Text ? textStrategyWithPrompt(transport, structuredClone(this.model), strategy.textCompactionPrompt()) : strategy;
    } catch (cause) {
      if (cause instanceof ModelError) {
        throw new AgentModelPreparationError('Transport', cause);
      }
      throw cause;
    }
  }
  transport(store: AppStore, record: SubmissionRecord, prepared: PreparedAgentModel): Promise<ModelTransport> {
    return this.transportInner(store, record, prepared, null, null);
  }
  async transportWithModelHistory(store: AppStore, record: SubmissionRecord, prepared: PreparedAgentModel, models: AgentModelResolver | null, host: AgentHost): Promise<ModelTransport> {
    const history = models === null ? null : new ModelHistory(store, models, host);
    return this.clone().transportInner(store, structuredClone(record), prepared, history, null);
  }
  async transportInner(store: AppStore, record: SubmissionRecord, prepared: PreparedAgentModel, history: ModelHistory | null, frozen: FrozenContextPolicy | null): Promise<ModelTransport> {
    let restored = frozen === null ? await SqliteContextPolicy.restored(store.sharedAgentConnection(), record) : null;
    const effectiveCompactionPolicy =
      !prepared.isChatgpt() &&
      frozen === null &&
      this.compaction_policy === NativeCompactionPolicy.ChatGptResponsesV2 &&
      ['openai', 'qwen', 'gemini'].includes(this.model.providerId)
        ? NativeCompactionPolicy.Text
        : this.compaction_policy;
    if (!ownedValueEqual(this.model, record.input.model) || !ownedValueEqual(prepared.identity(), record.input.model) || prepared.reasoningEffort() !== record.input.reasoningEffort || prepared.serviceTier() !== record.input.serviceTier || record.input.reasoningEffort !== null && !this.capabilities.reasoningEfforts.includes(record.input.reasoningEffort) || this.max_output_tokens === 0 || this.max_input_bytes === 0n || !this.capabilities.tools || prepared.usesResponsesProtocol() && this.request_policy !== ChatRequestPolicy.ProviderDefault || !prepared.isChatgpt() && ![NativeCompactionPolicy.Text, NativeCompactionPolicy.TokenBudgetReset].includes(effectiveCompactionPolicy)) {
      throw new AgentModelPreparationError('Transport', new ModelError('UnsupportedCapability'));
    }
    if (this.chat_developer_model !== null && (!ownedValueEqual(this.chat_developer_model, this.model) || prepared.usesResponsesProtocol())) {
      throw new ModelError('UnsupportedCapability');
    }
    const auth = prepared.isChatgpt() ? 'codex_backend' : 'api_key';
    if (restored !== null && (!ownedValueEqual(restored.binding, effectiveCompactionPolicy.binding(this.model)) || restored.max_output_tokens !== this.max_output_tokens || !ownedValueEqual(restored.chat_developer_model, this.chat_developer_model) || restored.authentication !== auth)) {
      restored = null;
    }
    let budget: compaction_strategy.CompactionBudget | null;
    const saved = frozen ?? restored;
    if (saved !== null) {
      validateFrozenPolicy(saved);
      if (!ownedValueEqual(saved.binding, effectiveCompactionPolicy.binding(this.model)) || saved.authentication !== auth || saved.max_output_tokens !== this.max_output_tokens || !ownedValueEqual(saved.chat_developer_model, this.chat_developer_model)) {
        throw new ModelError('UnsupportedCapability');
      }
      budget = saved.budget;
    } else {
      const policy = this.context_budget_policy.clone();
      const catalog = prepared.catalogBudget();
      if (ownedValueEqual(policy, NativeContextBudgetPolicy.REVIEWED_DEFAULT) && catalog !== null) {
        policy.effective_percent = catalog[0];
        policy.configured_trigger_tokens = catalog[1];
      }
      try {
        budget = policy.resolve(prepared.contextWindowTokens(), this.max_output_tokens);
      } catch {
        throw new AgentModelPreparationError('Transport', new ModelError('InvalidRequest'));
      }
    }
    const frozenPolicy = new SqliteContextPolicy(store.sharedAgentConnection(), record, frozen ?? {
      reasoning_summary: prepared.isChatgpt() ? this.reasoning_summary : null,
      chat_developer_model: structuredClone(this.chat_developer_model),
      schema_version: 1,
      compact_prompt: this.compact_prompt,
      token_budget_settings: this.token_budget_settings,
      tool_truncation_policy: prepared.isChatgpt() ? (restored === null ? prepared.catalogTruncationPolicy() : restored.tool_truncation_policy) : null,
      binding: effectiveCompactionPolicy.binding(this.model),
      budget,
      max_output_tokens: this.max_output_tokens,
      scope: this.context_budget_policy.scope,
      unknown_window_trigger_tokens: this.context_budget_policy.configured_trigger_tokens,
      comp_hash: this.comp_hash,
      authentication: auth,
    });
    const snapshot = frozenPolicy.snapshot();
    if (snapshot.reasoning_summary !== null && !supportsReasoningSummary(this.model)) {
      throw new ModelError('UnsupportedCapability');
    }
    let estimator: accounting.ContextTokenEstimator = prepared.usesResponsesProtocol() ? new ResponsesContextEstimator() : new accounting.Utf8JsonTokenEstimator();
    estimator = new accounting.ServerObservedEstimator(estimator);
    if (snapshot.scope === 'body_after_prefix') {
      estimator = new SqlitePrefillEstimator(store.sharedAgentConnection(), record.conversation_id, this.model, estimator);
    }
    const nativeTokenBudget = tokenBudgetPolicy(snapshot);
    const prompt = snapshot.compact_prompt;
    const inputAccounting = new accounting.ContextAccounting({
      model: structuredClone(this.model),
      budget,
      unknown_window_trigger_tokens: snapshot.unknown_window_trigger_tokens,
      estimator,
    });
    let inner: ModelTransport;
    let strategy: compaction_strategy.CompactionStrategy;
    if (prepared.usesResponsesProtocol()) {
      const baseState = new SqliteResponsesState(store.sharedAgentConnection(), {
        conversation_id: record.conversation_id,
        turn_id: record.turn_id,
        context_snapshot_id: record.context_snapshot_id,
        model: structuredClone(record.input.model),
      }, 32 * 1024 * 1024);
      const state = prepared.isChatgpt() ? baseState.withNativeReadPolicy(effectiveCompactionPolicy) : baseState;
      const responses = prepared.intoResponsesTransport(structuredClone(this.capabilities), state).withReasoningSummary(structuredClone(this.model), snapshot.reasoning_summary);
      inner = responses;
      if (prepared.isChatgpt()) {
        strategy = effectiveCompactionPolicy === NativeCompactionPolicy.Text ? textStrategyWithPrompt(inner, structuredClone(this.model), prompt) : effectiveCompactionPolicy.responsesStrategyWithAccounting(responses, structuredClone(this.model), inputAccounting);
        strategy = new NativeReadStrategy(strategy, effectiveCompactionPolicy);
      } else {
        strategy = effectiveCompactionPolicy === NativeCompactionPolicy.TokenBudgetReset ? resetStrategy(structuredClone(this.model)) : textStrategyWithPrompt(inner, structuredClone(this.model), prompt);
      }
    } else {
      inner = this.chatTransport(prepared, snapshot.chat_developer_model);
      strategy = effectiveCompactionPolicy === NativeCompactionPolicy.TokenBudgetReset ? resetStrategy(structuredClone(this.model)) : textStrategyWithPrompt(inner, structuredClone(this.model), prompt);
    }
    return new AccountingTransport(frozenPolicy, history, inner, inputAccounting, strategy, nativeTokenBudget);
  }
}
