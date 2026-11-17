// Original core/ai/model.rs, Workbench c54f796. All declarations retain their original owners.
export * from './model.wire.mts';
export type {AiEvidenceBundle, AiEvidenceItem, AiMatrixSynthesisContext, AiOverviewProfileContext, AiReadingProfileRef} from './candidate-contracts.mts';
export type {LlmModelSelection, LlmModelSelectionDraft} from './reading-contracts.mts';
export type {AiMatrixSynthesisContextDraft, AiScopeItemDraft, AiTaskSpecDraft} from '@research-assistant/workbench-backend-sdk/generation';
export type {AiEvidencePreview} from '@research-assistant/workbench-backend-sdk/generation/evidence';
export type {AiSuggestionItemDecisionDraft, AiSuggestionResolutionDraft} from '@research-assistant/workbench-backend-sdk/candidate-review/items';
export type {AiOverviewConfirmationBatch, AiOverviewConfirmationResult, AiOverviewConfirmationUndoDraft, AiOverviewFieldConfirmationDraft,
  AiPaperReviewConfirmationBatch, AiPaperReviewConfirmationDraft, AiPaperReviewConfirmationResult, AiPaperReviewConfirmationUndoDraft,
  AiPaperReviewMetadataConfirmation, AiPaperReviewOverviewTargetDraft} from '@research-assistant/workbench-backend-sdk/paper-confirmation/contracts';
export type {PaperAiReadingContextItem, PaperAiReadingPrepareResult, PaperAiReadingTurn, PaperAiReadingAttachmentStatus, PaperAiReadingImageRequest,
  PaperAiReadingMessage, PaperAiReadingRect, PaperAiReadingRegion} from './paper-reading-contracts.mts';
export type {DoclingPaperOverviewDraft} from './paper-analysis-contracts.mts';
export type {AiAttentionFeedback, AiCandidate, AiCandidateRevision, AiCandidateRevisionDraft, AiCandidateSummaryVersion, AiCitationAssessment,
  AiCitationAssessmentDraft, AiOverviewFieldConfirmation, AiReviewDecision, AiReviewDecisionDraft, AiSuggestionItemDecision} from '@research-assistant/workbench-backend-sdk/candidate-review/contracts';
