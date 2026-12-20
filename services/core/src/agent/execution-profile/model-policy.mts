// Original execution_profile/model_policy.rs, c54f796. Protocol upper bounds; exact native catalog admission remains in preparation.
import type { ModelIdentity } from '@research-assistant/agent-core/protocol';
import { rustTrim } from '@research-assistant/agent-core/primitives';
import { AgentExecutionProfile, AgentExecutionMode, UnsupportedExecutionProfile } from '../execution-profile.mts';
import { NativeContextBudgetPolicy } from './context-budget.mts';
import { NativeCompactionPolicy } from './compaction.mts';
import { ChatRequestPolicy, OutputTokenParameter, type AgentHost } from '../model.mts';
import {
  DEFAULT_MAX_OUTPUT_TOKENS,
  GEMINI_DEFAULT_MAX_OUTPUT_TOKENS,
  resolveMaxOutputTokens,
  scaledResponseLimits,
} from './output-limits.mts';

export { resolveMaxOutputTokens, scaledResponseLimits };

export function executionProfile(model: ModelIdentity, mode: AgentExecutionMode): AgentExecutionProfile {
  const defaultPolicy =
    mode === AgentExecutionMode.ChatGptDefault && model.providerId === 'openai'
      ? NativeCompactionPolicy.ChatGptResponsesV2
      : NativeCompactionPolicy.Text;
  return executionProfileWithCompaction(model, mode, defaultPolicy);
}

export function executionProfileWithCompaction(model: ModelIdentity, mode: AgentExecutionMode, policy: NativeCompactionPolicy): AgentExecutionProfile {
  if (mode === AgentExecutionMode.DeepSeekNonThinking && ![NativeCompactionPolicy.Text, NativeCompactionPolicy.TokenBudgetReset].includes(policy)) {
    throw new UnsupportedExecutionProfile();
  }
  let requestPolicy: ChatRequestPolicy;
  if (mode === AgentExecutionMode.DeepSeekNonThinking && model.providerId === 'deepseek' && ['deepseek-v4-pro', 'deepseek-v4-flash'].includes(model.modelId)) {
    requestPolicy = ChatRequestPolicy.DeepSeekNonThinking;
  } else if (mode === AgentExecutionMode.ChatGptDefault && ['openai', 'qwen', 'gemini'].includes(model.providerId) && rustTrim(model.modelId) !== '') {
    requestPolicy = ChatRequestPolicy.ProviderDefault;
  } else {
    throw new UnsupportedExecutionProfile();
  }
  const defaultMaxOutputTokens = model.providerId === 'gemini'
    ? GEMINI_DEFAULT_MAX_OUTPUT_TOKENS
    : DEFAULT_MAX_OUTPUT_TOKENS;
  return new AgentExecutionProfile({
    hook_context_bytes: 10000n,
    reasoning_summary: null,
    chat_developer_model: null,
    compact_prompt: null,
    token_budget_settings: null,
    comp_hash: null,
    context_budget_policy: NativeContextBudgetPolicy.REVIEWED_DEFAULT.clone(),
    compaction_policy: policy,
    model: structuredClone(model),
    request_policy: requestPolicy,
    capabilities: {
      vision: false,
      tools: true,
      parallelTools: true,
      reasoningEfforts: mode === AgentExecutionMode.ChatGptDefault ? ['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'] : [],
    },
    token_parameter: OutputTokenParameter.MaxTokens,
    max_output_tokens: defaultMaxOutputTokens,
    max_input_bytes: (1n << 64n) - 1n,
    limits: {
      model_calls: null,
      tool_calls: null,
      output_bytes: null,
      tool_output_bytes: 131072n,
      response: scaledResponseLimits({
        textBytes: 131072n,
        argumentBytes: 65536n,
        toolCalls: 16n,
      }, defaultMaxOutputTokens),
    },
  });
}

export function executionProfileForHost(model: ModelIdentity, mode: AgentExecutionMode, host: AgentHost): AgentExecutionProfile {
  const profile = executionProfile(model, mode);
  if (host === 'Reading')
    profile.capabilities = { ...profile.capabilities, vision: true };
  return profile;
}
