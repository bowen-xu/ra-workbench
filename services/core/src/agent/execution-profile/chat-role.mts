// Original execution_profile/chat_role.rs, c54f796. Role declaration is frozen with the existing context policy.
import type { ModelIdentity } from '@research-assistant/agent-core/protocol';
import { ModelError } from '@research-assistant/agent-core/model';
import { ownedValueEqual } from '@research-assistant/agent-core/primitives';
import type { PreparedAgentModel } from '../model.mts';
import { UnsupportedExecutionProfile, type AgentExecutionProfile } from '../execution-profile.mts';

export function withChatDeveloperRole(profile: AgentExecutionProfile, model: ModelIdentity, enabled: boolean): AgentExecutionProfile {
  if (!ownedValueEqual(model, profile.model)) {
    throw new UnsupportedExecutionProfile();
  }
  const next = profile.clone();
  next.chat_developer_model = enabled ? structuredClone(model) : null;
  return next;
}

export function chatTransport(profile: AgentExecutionProfile, prepared: PreparedAgentModel, declared: ModelIdentity | null) {
  if (declared !== null && !ownedValueEqual(declared, profile.model)) {
    throw new ModelError('UnsupportedCapability');
  }
  const transport = prepared.intoChatTransportWithPolicy(structuredClone(profile.capabilities), profile.token_parameter, profile.request_policy);
  return declared === null ? transport : transport.withDeveloperRole(structuredClone(declared));
}
