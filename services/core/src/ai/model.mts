// Original core/ai/model.rs, Workbench c54f796. All declarations retain their original owners.
export * from './model.wire.mts';
export type {LlmModelSelection, LlmModelSelectionDraft} from './reading-contracts.mts';
export type {AiMatrixSynthesisContextDraft, AiScopeItemDraft, AiTaskSpecDraft} from '@research-assistant/workbench-backend-sdk/generation';
export type {AiEvidencePreview} from '@research-assistant/workbench-backend-sdk/generation/evidence';
export type {AiAttentionFeedback, AiCandidate, AiCandidateRevision, AiCandidateRevisionDraft, AiCandidateSummaryVersion, AiCitationAssessment,
  AiCitationAssessmentDraft, AiOverviewFieldConfirmation, AiReviewDecision, AiReviewDecisionDraft, AiSuggestionItemDecision} from '@research-assistant/workbench-backend-sdk/candidate-review/contracts';
