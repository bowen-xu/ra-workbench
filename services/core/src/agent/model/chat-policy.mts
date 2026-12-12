// Original model/chat_policy.rs, c54f796. Explicit reviewed wire behavior, no inferred downgrade of requested effort.
import { ModelError, type ModelRequest } from '@research-assistant/agent-core/model';
import type { JsonValue } from '@research-assistant/workbench-backend-sdk/json-wire';

export const ChatRequestPolicy = {
  ProviderDefault: 'ProviderDefault',
  JsonObject: 'JsonObject',
  DeepSeekNonThinking: 'DeepSeekNonThinking',
} as const;
export type ChatRequestPolicy = typeof ChatRequestPolicy[keyof typeof ChatRequestPolicy];

export function apply(policy: ChatRequestPolicy, request: ModelRequest, body: Record<string, JsonValue>): void {
  switch (policy) {
    case 'ProviderDefault': return;
    case 'JsonObject':
      body.response_format = { type: 'json_object' };
      return;
    case 'DeepSeekNonThinking':
      if (request.model.providerId !== 'deepseek' || request.reasoningEffort !== null) {
        throw new ModelError('UnsupportedCapability');
      }
      body.thinking = { type: 'disabled' };
      return;
  }
}
