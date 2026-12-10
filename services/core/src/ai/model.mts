// Original core/ai/model.rs, Workbench c54f796. All declarations retain their original owners.
export * from './model.wire.mts';
export type {LlmModelSelection, LlmModelSelectionDraft} from './structured-contracts.mts';
export type {AiScopeItemDraft, AiTaskSpecDraft} from '@research-assistant/workbench-backend-sdk/generation';
export type AiEvidencePreview = import('@research-assistant/workbench-backend-sdk/json-wire').JsonValue;
