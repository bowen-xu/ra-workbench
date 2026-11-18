/** One-time generated Serde boundary from apps/desktop/src-tauri/src/core/ai/paper_reading_contracts.rs at c54f79601cc6bd5fb778b939535a4ef95dd32d70. */
import type {JsonValue} from "@research-assistant/workbench-backend-sdk/json-wire";
import type {SerdeResult, Serde, Shape} from "@research-assistant/workbench-backend-sdk/serde";
import {defineSerde} from "@research-assistant/workbench-backend-sdk/serde";
import {type LlmModelSelection, LlmModelSelectionSerde} from "./reading-contracts.wire.mts";
import {type LlmModelSelectionDraft, LlmModelSelectionDraftSerde} from "@research-assistant/workbench-backend-sdk/generation";
import {type PaperAiReadingSessionSummary, PaperAiReadingSessionSummarySerde} from "@research-assistant/workbench-backend-sdk/paper-context-prepare";
import {type PaperAiReadingMessage, PaperAiReadingMessageSerde} from "@research-assistant/workbench-backend-sdk/reading-history/contracts";
import {
  type PaperAiReadingAttachmentStatus, PaperAiReadingAttachmentStatusSerde,
  type PaperAiReadingContextItem, PaperAiReadingContextItemSerde,
  type PaperAiReadingImageRequest, PaperAiReadingImageRequestSerde,
  type PaperAiReadingRegion, PaperAiReadingRegionSerde,
  type PaperContextAttachment, PaperContextAttachmentSerde,
  type PaperContextItem, PaperContextItemSerde,
} from "@research-assistant/workbench-backend-sdk/paper-context";

export interface PaperAiReadingPrepareResult {
  readonly "session": (PaperAiReadingSessionSummary | null);
  readonly "attachmentStatuses": readonly (PaperAiReadingAttachmentStatus)[];
  readonly "contextItems": readonly (PaperAiReadingContextItem)[];
  readonly "imageRequests": readonly (PaperAiReadingImageRequest)[];
  readonly "textItemCount": bigint;
  readonly "tableItemCount": bigint;
  readonly "pictureItemCount": bigint;
  readonly "model": (LlmModelSelection | null);
}

export const PaperAiReadingPrepareResultSerde = defineSerde<PaperAiReadingPrepareResult>({kind:'struct',denyUnknown:false,fields:{
  "session": {shape: {kind: 'option', item: {kind: 'ref', resolve: () => PaperAiReadingSessionSummarySerde.shape}}, skipNone: true},
  "attachmentStatuses": {shape: {kind: 'array', item: {kind: 'ref', resolve: () => PaperAiReadingAttachmentStatusSerde.shape}}},
  "contextItems": {shape: {kind: 'array', item: {kind: 'ref', resolve: () => PaperAiReadingContextItemSerde.shape}}},
  "imageRequests": {shape: {kind: 'array', item: {kind: 'ref', resolve: () => PaperAiReadingImageRequestSerde.shape}}},
  "textItemCount": {shape: {kind: 'usize'}},
  "tableItemCount": {shape: {kind: 'usize'}},
  "pictureItemCount": {shape: {kind: 'usize'}},
  "model": {shape: {kind: 'option', item: {kind: 'ref', resolve: () => LlmModelSelectionSerde.shape}}, skipNone: true}
}});

export interface PaperAiReadingImageAssetDraft {
  readonly "contextItemId": string;
  readonly "dataUrl": string;
}

export const PaperAiReadingImageAssetDraftSerde = defineSerde<PaperAiReadingImageAssetDraft>({kind:'struct',denyUnknown:true,fields:{
  "contextItemId": {shape: {kind: 'string'}},
  "dataUrl": {shape: {kind: 'string'}}
}});

export interface PaperAiReadingTurnDraft {
  readonly "clientRequestId": (string | null);
  readonly "sessionId": (string | null);
  readonly "bootstrapKind": (string | null);
  readonly "sourceWorkflowId": (string | null);
  readonly "conceptRetrievalTraceId": (string | null);
  readonly "paperId": string;
  readonly "attachmentIds": readonly (string)[];
  readonly "userMessage": string;
  readonly "modelSelection": LlmModelSelectionDraft;
  readonly "imageAssets": readonly (PaperAiReadingImageAssetDraft)[];
}

export const PaperAiReadingTurnDraftSerde = defineSerde<PaperAiReadingTurnDraft>({kind:'struct',denyUnknown:true,fields:{
  "clientRequestId": {shape: {kind: 'option', item: {kind: 'string'}}},
  "sessionId": {shape: {kind: 'option', item: {kind: 'string'}}},
  "bootstrapKind": {shape: {kind: 'option', item: {kind: 'string'}}},
  "sourceWorkflowId": {shape: {kind: 'option', item: {kind: 'string'}}},
  "conceptRetrievalTraceId": {shape: {kind: 'option', item: {kind: 'string'}}},
  "paperId": {shape: {kind: 'string'}},
  "attachmentIds": {shape: {kind: 'array', item: {kind: 'string'}}},
  "userMessage": {shape: {kind: 'string'}},
  "modelSelection": {shape: {kind: 'ref', resolve: () => LlmModelSelectionDraftSerde.shape}},
  "imageAssets": {shape: {kind: 'array', item: {kind: 'ref', resolve: () => PaperAiReadingImageAssetDraftSerde.shape}}}
}});

export interface PaperAiReadingStreamEvent {
  readonly "clientRequestId": string;
  readonly "paperId": string;
  readonly "sessionId": string;
  readonly "turnId": string;
  readonly "ordinal": bigint;
  readonly "status": string;
  readonly "messageId": (string | null);
  readonly "delta": (string | null);
  readonly "accumulated": string;
}

export const PaperAiReadingStreamEventSerde = defineSerde<PaperAiReadingStreamEvent>({kind:'struct',denyUnknown:false,fields:{
  "clientRequestId": {shape: {kind: 'string'}},
  "paperId": {shape: {kind: 'string'}},
  "sessionId": {shape: {kind: 'string'}},
  "turnId": {shape: {kind: 'string'}},
  "ordinal": {shape: {kind: 'i64'}},
  "status": {shape: {kind: 'string'}},
  "messageId": {shape: {kind: 'option', item: {kind: 'string'}}, skipNone: true},
  "delta": {shape: {kind: 'option', item: {kind: 'string'}}, skipNone: true},
  "accumulated": {shape: {kind: 'string'}}
}});

export interface PaperAiReadingSteerResult {
  readonly "status": string;
  readonly "message": (PaperAiReadingMessage | null);
}

export const PaperAiReadingSteerResultSerde = defineSerde<PaperAiReadingSteerResult>({kind:'struct',denyUnknown:false,fields:{
  "status": {shape: {kind: 'string'}},
  "message": {shape: {kind: 'option', item: {kind: 'ref', resolve: () => PaperAiReadingMessageSerde.shape}}, skipNone: true}
}});

export interface PaperAiReadingCancelResult {
  readonly "accepted": boolean;
  readonly "resubmitMessages": readonly (PaperAiReadingMessage)[];
}

export const PaperAiReadingCancelResultSerde = defineSerde<PaperAiReadingCancelResult>({kind:'struct',denyUnknown:false,fields:{
  "accepted": {shape: {kind: 'bool'}},
  "resubmitMessages": {shape: {kind: 'array', item: {kind: 'ref', resolve: () => PaperAiReadingMessageSerde.shape}}}
}});

export interface PaperContextSnapshot {
  readonly "id": string;
  readonly "paperId": string;
  readonly "contextHash": string;
  readonly "contextSchemaVersion": bigint;
  readonly "attachments": readonly (PaperContextAttachment)[];
  readonly "items": readonly (PaperContextItem)[];
  readonly "createdAt": string;
}

export const PaperContextSnapshotSerde = defineSerde<PaperContextSnapshot>({kind:'struct',denyUnknown:false,fields:{
  "id": {shape: {kind: 'string'}},
  "paperId": {shape: {kind: 'string'}},
  "contextHash": {shape: {kind: 'string'}},
  "contextSchemaVersion": {shape: {kind: 'i64'}},
  "attachments": {shape: {kind: 'array', item: {kind: 'ref', resolve: () => PaperContextAttachmentSerde.shape}}},
  "items": {shape: {kind: 'array', item: {kind: 'ref', resolve: () => PaperContextItemSerde.shape}}},
  "createdAt": {shape: {kind: 'string'}}
}});

export interface PaperReadingBootstrapMessage {
  readonly "role": string;
  readonly "content": string;
}

export const PaperReadingBootstrapMessageSerde = defineSerde<PaperReadingBootstrapMessage>({kind:'struct',denyUnknown:true,fields:{
  "role": {shape: {kind: 'string'}},
  "content": {shape: {kind: 'string'}}
}});

export interface SourceLocation {
  readonly "sourceId": string;
  readonly "id": string;
  readonly "attachmentId": string;
  readonly "regions": readonly (PaperAiReadingRegion)[];
}

export const SourceLocationSerde = defineSerde<SourceLocation>({kind:'struct',denyUnknown:false,fields:{
  "sourceId": {shape: {kind: 'string'}},
  "id": {shape: {kind: 'string'}},
  "attachmentId": {shape: {kind: 'string'}},
  "regions": {shape: {kind: 'array', item: {kind: 'ref', resolve: () => PaperAiReadingRegionSerde.shape}}}
}});

export interface PrepareRequest {
  readonly "paperId": string;
  readonly "attachmentIds": readonly (string)[];
  readonly "imageAssets": readonly (PaperAiReadingImageAssetDraft)[];
}

export const PrepareRequestSerde = defineSerde<PrepareRequest>({kind:'struct',denyUnknown:true,fields:{
  "paperId": {shape: {kind: 'string'}},
  "attachmentIds": {shape: {kind: 'array', item: {kind: 'string'}}},
  "imageAssets": {shape: {kind: 'array', item: {kind: 'ref', resolve: () => PaperAiReadingImageAssetDraftSerde.shape}}, default: []}
}});

export interface Preparation {
  readonly "schemaVersion": number;
  readonly "paperId": string;
  readonly "snapshotId": string;
  readonly "contextHash": string;
}

export const PreparationSerde = defineSerde<Preparation>({kind:'struct',denyUnknown:false,fields:{
  "schemaVersion": {shape: {kind: 'u8'}},
  "paperId": {shape: {kind: 'string'}},
  "snapshotId": {shape: {kind: 'string'}},
  "contextHash": {shape: {kind: 'string'}}
}});
