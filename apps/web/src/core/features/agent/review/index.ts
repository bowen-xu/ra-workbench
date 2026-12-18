export { TextPatchReview } from "../TextPatchReview";

export {
  notifyTextPatchesChanged,
  subscribeTextPatches,
  textPatchGateway,
  type TextPatchBlockChange,
  type TextPatchDecision,
  type TextPatchGateway,
  type TextPatchPageReview,
  type TextPatchResolution,
  type TextPatchResolutionReceipt,
  type TextPatchReview as TextPatchReviewModel,
} from "../textPatchGateway";

export {
  ReviewedSubmissionController,
  type ReviewedSubmissionGateway,
  type ReviewedSubmissionSnapshot,
  type SubmissionReviewAdapter,
} from "../reviewedSubmissionController";

export {
  textPatchTargets,
  type StructuredChangeTarget,
  type TextPatchLineStats,
  type TextPatchTarget,
} from "../textChangeTargets";
