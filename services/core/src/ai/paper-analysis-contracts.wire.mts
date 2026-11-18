/** One-time generated Serde boundary from apps/desktop/src-tauri/src/core/ai/paper_analysis_contracts.rs at c54f79601cc6bd5fb778b939535a4ef95dd32d70. */
import type {JsonValue} from "@research-assistant/workbench-backend-sdk/json-wire";
import type {SerdeResult, Serde, Shape} from "@research-assistant/workbench-backend-sdk/serde";
import {defineSerde} from "@research-assistant/workbench-backend-sdk/serde";
import {type PaperAiReadingImageAssetDraft, PaperAiReadingImageAssetDraftSerde} from "./paper-reading-contracts.wire.mts";
import {type PaperTemplateRef, PaperTemplateRefSerde} from "@research-assistant/workbench-backend-sdk/candidate-contracts";
import {type LlmModelSelectionDraft, LlmModelSelectionDraftSerde} from "@research-assistant/workbench-backend-sdk/generation";
import {type UserInput, UserInputSerde} from "@research-assistant/workbench-backend-sdk/agent-shapes";

export interface PaperAnalysisStartDraft {
  readonly "regenerate": boolean;
  readonly "clientRequestId": string;
  readonly "paperId": string;
  readonly "attachmentIds": readonly (string)[];
  readonly "overviewProfileSelectionRevision": bigint;
  readonly "paperTemplateRef": (PaperTemplateRef | null);
  readonly "modelSelection": (LlmModelSelectionDraft | null);
  readonly "imageAssets": readonly (PaperAiReadingImageAssetDraft)[];
  readonly "skillSourceIds": readonly (string)[];
  readonly "resourceInputs": readonly (UserInput)[];
}

export const PaperAnalysisStartDraftSerde = defineSerde<PaperAnalysisStartDraft>({kind:'struct',denyUnknown:true,fields:{
  "regenerate": {shape: {kind: 'bool'}, default: false},
  "clientRequestId": {shape: {kind: 'string'}},
  "paperId": {shape: {kind: 'string'}},
  "attachmentIds": {shape: {kind: 'array', item: {kind: 'string'}}},
  "overviewProfileSelectionRevision": {shape: {kind: 'i64'}},
  "paperTemplateRef": {shape: {kind: 'option', item: {kind: 'ref', resolve: () => PaperTemplateRefSerde.shape}}},
  "modelSelection": {shape: {kind: 'option', item: {kind: 'ref', resolve: () => LlmModelSelectionDraftSerde.shape}}},
  "imageAssets": {shape: {kind: 'array', item: {kind: 'ref', resolve: () => PaperAiReadingImageAssetDraftSerde.shape}}},
  "skillSourceIds": {shape: {kind: 'array', item: {kind: 'string'}}, default: []},
  "resourceInputs": {shape: {kind: 'array', item: {kind: 'ref', resolve: () => UserInputSerde.shape}}, default: []}
}});

export interface DoclingPaperOverviewDraft {
  readonly "paperId": string;
  readonly "attachmentIds": readonly (string)[];
  readonly "contextSnapshotId": (string | null);
  readonly "overviewProfileSelectionRevision": bigint;
  readonly "paperTemplateRef": (PaperTemplateRef | null);
  readonly "modelSelection": (LlmModelSelectionDraft | null);
  readonly "imageAssets": readonly (PaperAiReadingImageAssetDraft)[];
  readonly "sharedConversationId": (string | null);
  readonly "sharedRequestId": (string | null);
}

export const DoclingPaperOverviewDraftSerde = defineSerde<DoclingPaperOverviewDraft>({kind:'struct',denyUnknown:true,fields:{
  "paperId": {shape: {kind: 'string'}},
  "attachmentIds": {shape: {kind: 'array', item: {kind: 'string'}}},
  "contextSnapshotId": {shape: {kind: 'option', item: {kind: 'string'}}},
  "overviewProfileSelectionRevision": {shape: {kind: 'i64'}},
  "paperTemplateRef": {shape: {kind: 'option', item: {kind: 'ref', resolve: () => PaperTemplateRefSerde.shape}}},
  "modelSelection": {shape: {kind: 'option', item: {kind: 'ref', resolve: () => LlmModelSelectionDraftSerde.shape}}},
  "imageAssets": {shape: {kind: 'array', item: {kind: 'ref', resolve: () => PaperAiReadingImageAssetDraftSerde.shape}}},
  "sharedConversationId": {shape: {kind: 'option', item: {kind:'uuid'}}, skipNone: true},
  "sharedRequestId": {shape: {kind: 'option', item: {kind:'uuid'}}, skipNone: true}
}});
