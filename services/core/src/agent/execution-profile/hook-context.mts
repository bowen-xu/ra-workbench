// Original execution_profile/hook_context.rs, c54f796. Exact-model DI; byte ceilings are not token claims.
import type { ModelIdentity } from '@research-assistant/agent-core/protocol';
import { ownedValueEqual } from '@research-assistant/agent-core/primitives';
import { HookContextBudget } from '../compaction-hook-spill.mts';
import { UnsupportedExecutionProfile, type AgentExecutionProfile } from '../execution-profile.mts';

export function validateHookBudget(profile: AgentExecutionProfile, model: ModelIdentity, bytes: bigint): void {
  if (!ownedValueEqual(profile.model, model) || bytes > profile.max_input_bytes || bytes > profile.limits.tool_output_bytes) {
    throw new UnsupportedExecutionProfile();
  }
  try {
    HookContextBudget.new(structuredClone(model), bytes);
  } catch {
    throw new UnsupportedExecutionProfile();
  }
}

export function withHookContextBudget(profile: AgentExecutionProfile, model: ModelIdentity, inlineBytes: bigint): AgentExecutionProfile {
  validateHookBudget(profile, model, inlineBytes);
  const next = profile.clone();
  next.hook_context_bytes = inlineBytes;
  return next;
}

export function hookContextBudget(profile: AgentExecutionProfile, model: ModelIdentity): HookContextBudget {
  validateHookBudget(profile, model, profile.hook_context_bytes);
  try {
    return HookContextBudget.new(structuredClone(model), profile.hook_context_bytes);
  } catch {
    throw new UnsupportedExecutionProfile();
  }
}
