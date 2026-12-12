// Original model/selection.rs, c54f796. Renderer-safe selection; concrete preparation keeps its original AI owner.
import { defineSerde } from '@research-assistant/workbench-backend-sdk/serde';
import type { AgentModelSelection } from '../../ai/agent-configuration.mts';

export interface ModelSelection {
  readonly provider_id: string;
  readonly model_id: string;
  readonly reasoning_effort: string | null;
  readonly service_tier: string | null;
}
export const ModelSelectionSerde = defineSerde<ModelSelection>({
  kind: 'transform',
  shape: {
    kind: 'struct',
    denyUnknown: true,
    fields: {
      providerId: { shape: { kind: 'string' } },
      modelId: { shape: { kind: 'string' } },
      reasoningEffort: { shape: { kind: 'option', item: { kind: 'string' } } },
      serviceTier: { shape: { kind: 'option', item: { kind: 'string' } } },
    },
  },
  decode(value) {
    const v = value as {
      providerId: string;
      modelId: string;
      reasoningEffort: string | null;
      serviceTier: string | null;
    };
    return {
      provider_id: v.providerId,
      model_id: v.modelId,
      reasoning_effort: v.reasoningEffort,
      service_tier: v.serviceTier,
    };
  },
  encode(value) {
    const v = value as ModelSelection;
    return {
      providerId: v.provider_id,
      modelId: v.model_id,
      reasoningEffort: v.reasoning_effort,
      serviceTier: v.service_tier,
    };
  },
});

export function toAgentModelSelection(value: ModelSelection): AgentModelSelection {
  return {
    providerId: value.provider_id,
    modelId: value.model_id,
    reasoningEffort: value.reasoning_effort,
    serviceTier: value.service_tier,
  };
}
