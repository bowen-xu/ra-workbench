import { isJsonObject } from '@research-assistant/agent-core/primitives';
// Original responses_reasoning.rs, c54f796; fixed Codex e363b08c ModelClient::build_reasoning, Apache-2.0, Copyright 2025 OpenAI.
import { ModelError } from '@research-assistant/agent-core/model';
import type { ModelIdentity } from '@research-assistant/agent-core/protocol';
import { rustTrim, ownedValueEqual } from '@research-assistant/agent-core/primitives';
import { defineSerde } from '@research-assistant/workbench-backend-sdk/serde';
import type { JsonValue } from '@research-assistant/workbench-backend-sdk/json-wire';
import type { ResponsesTransport } from './responses-transport.mts';

export const ResponsesReasoningSummary = {
  Auto: 'auto',
  Concise: 'concise',
  Detailed: 'detailed',
} as const;
export type ResponsesReasoningSummary = typeof ResponsesReasoningSummary[keyof typeof ResponsesReasoningSummary];
export const ResponsesReasoningSummarySerde = defineSerde<ResponsesReasoningSummary>({
  kind: 'enum',
  variants: ['auto', 'concise', 'detailed'].map(name => ({
    name,
    unit: true,
    shape: { kind: 'unit' },
  })),
});

export function withReasoningSummary(transport: ResponsesTransport, model: ModelIdentity, summary: ResponsesReasoningSummary | null): ResponsesTransport {
  if (model.providerId !== transport.config.provider_id || rustTrim(model.modelId) === '' || model.revision !== null && rustTrim(model.revision) === '') {
    throw new ModelError('InvalidRequest');
  }
  transport.reasoning_summary = summary === null ? null : [structuredClone(model), summary];
  return transport;
}

export function applyReasoningSummary(transport: ResponsesTransport, model: ModelIdentity, body: Record<string, JsonValue>): void {
  const declared = transport.reasoning_summary;
  if (declared === null)
    return;
  const [expected, summary] = declared;
  if (!ownedValueEqual(expected, model)) {
    throw new ModelError('UnsupportedCapability');
  }
  if (body.reasoning === undefined)
    body.reasoning = {};
  const reasoning = body.reasoning;
  if (!isJsonObject(reasoning))
    throw new ModelError('InvalidRequest');
  body.reasoning = { ...reasoning, summary };
}
