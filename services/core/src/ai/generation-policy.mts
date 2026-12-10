// Original core/ai/generation_policy.rs, Workbench c54f796. Application-selected function values.
import type {JsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import type {AiEvidenceBundle} from './model.mts';
export interface SequenceCounter {load(): bigint; fetchAdd(value: bigint): bigint}
export interface GenerationPolicySource {
  structured(kind: string, value: JsonValue, evidence: AiEvidenceBundle): JsonValue;
  editableTemplate(value: JsonValue): JsonValue;
}
