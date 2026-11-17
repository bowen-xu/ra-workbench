// Original core/ai/candidate_schema.rs, Workbench c54f796.
import type {JsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import type {GenerationPolicySource} from './generation-policy.mts';
import type {CandidatePayload} from './candidate-contracts.mts';
export {OVERVIEW_FIELDS} from './candidate-contracts.mts';
export type {CandidatePayload, PaperOverviewPayload} from './candidate-contracts.mts';
export function decodeCandidateValue(policy: GenerationPolicySource, value: JsonValue, allowed: ReadonlySet<string>): CandidatePayload {return policy.decodeValue(value, allowed);}
