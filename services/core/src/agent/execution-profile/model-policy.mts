// Original execution_profile/model_policy.rs, c54f796. Protocol upper bounds; exact native catalog admission remains in preparation.
import type { ModelIdentity } from '@research-assistant/agent-core/protocol';
import { rustTrim } from '@research-assistant/agent-core/primitives';
import { AgentExecutionProfile, AgentExecutionMode, UnsupportedExecutionProfile } from '../execution-profile.mts';
import { NativeContextBudgetPolicy } from './context-budget.mts';
import { NativeCompactionPolicy } from './compaction.mts';
import { ChatRequestPolicy, OutputTokenParameter, type AgentHost } from '../model.mts';

export function executionProfile(model: ModelIdentity, mode: AgentExecutionMode): AgentExecutionProfile {
  return executionProfileWithCompaction(model, mode, mode === AgentExecutionMode.ChatGptDefault ? NativeCompactionPolicy.ChatGptResponsesV2 : NativeCompactionPolicy.Text);
}

export function executionProfileWithCompaction(model: ModelIdentity, mode: AgentExecutionMode, policy: NativeCompactionPolicy): AgentExecutionProfile {
  if (mode === AgentExecutionMode.DeepSeekNonThinking && ![NativeCompactionPolicy.Text, NativeCompactionPolicy.TokenBudgetReset].includes(policy)) {
    throw new UnsupportedExecutionProfile();
  }
  let requestPolicy: ChatRequestPolicy;
  if (mode === AgentExecutionMode.DeepSeekNonThinking && model.providerId === 'deepseek' && ['deepseek-v4-pro', 'deepseek-v4-flash'].includes(model.modelId)) {
    requestPolicy = ChatRequestPolicy.DeepSeekNonThinking;
  } else if (mode === AgentExecutionMode.ChatGptDefault && model.providerId === 'openai' && rustTrim(model.modelId) !== '') {
    requestPolicy = ChatRequestPolicy.ProviderDefault;
  } else {
    throw new UnsupportedExecutionProfile();
  }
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
      parallelTools: false,
      reasoningEfforts: mode === AgentExecutionMode.ChatGptDefault ? ['none', 'low', 'medium', 'high', 'xhigh', 'max'] : [],
    },
    token_parameter: OutputTokenParameter.MaxTokens,
    max_output_tokens: 4096,
    max_input_bytes: (1n << 64n) - 1n,
    limits: {
      model_calls: null,
      tool_calls: null,
      output_bytes: null,
      tool_output_bytes: 131072n,
      response: {
        textBytes: 131072n,
        argumentBytes: 65536n,
        toolCalls: 16n,
      },
    },
  });
}

export function executionProfileForHost(model: ModelIdentity, mode: AgentExecutionMode, host: AgentHost): AgentExecutionProfile {
  const profile = executionProfile(model, mode);
  if (host === 'Reading')
    profile.capabilities = { ...profile.capabilities, vision: true };
  return profile;
}
