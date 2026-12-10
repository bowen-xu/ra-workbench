/** One-time generated Serde boundary from apps/desktop/src-tauri/src/core/notes/model.rs at c54f79601cc6bd5fb778b939535a4ef95dd32d70. */
import type {JsonValue} from "@research-assistant/workbench-backend-sdk/json-wire";
import type {SerdeResult, Serde, Shape} from "@research-assistant/workbench-backend-sdk/serde";
import {defineSerde} from "@research-assistant/workbench-backend-sdk/serde";
import {note_document} from '@research-assistant/workbench-backend-sdk';
type NoteDocument = note_document.NoteDocument;
const NoteDocumentSerde = note_document.NoteDocumentSerde;

export interface NotePage {
  readonly "id": string;
  readonly "title": string;
  readonly "literaturePaperId": (string | null);
  readonly "parentPageId": (string | null);
  readonly "position": bigint;
  readonly "status": string;
  readonly "isFavorite": boolean;
  readonly "revision": bigint;
  readonly "schemaVersion": bigint;
  readonly "projectIds": readonly (string)[];
  readonly "tagIds": readonly (string)[];
  readonly "createdAt": string;
  readonly "updatedAt": string;
  readonly "trashedAt": (string | null);
}

export const NotePageSerde = defineSerde<NotePage>({kind:'struct',denyUnknown:false,fields:{
  "id": {shape: {kind: 'string'}},
  "title": {shape: {kind: 'string'}},
  "literaturePaperId": {shape: {kind: 'option', item: {kind: 'string'}}, skipNone: true},
  "parentPageId": {shape: {kind: 'option', item: {kind: 'string'}}, skipNone: true},
  "position": {shape: {kind: 'i64'}},
  "status": {shape: {kind: 'string'}},
  "isFavorite": {shape: {kind: 'bool'}},
  "revision": {shape: {kind: 'i64'}},
  "schemaVersion": {shape: {kind: 'i64'}},
  "projectIds": {shape: {kind: 'array', item: {kind: 'string'}}},
  "tagIds": {shape: {kind: 'array', item: {kind: 'string'}}},
  "createdAt": {shape: {kind: 'string'}},
  "updatedAt": {shape: {kind: 'string'}},
  "trashedAt": {shape: {kind: 'option', item: {kind: 'string'}}, skipNone: true}
}});

export interface NotePageDraft {
  readonly "title": string;
  readonly "parentPageId": (string | null);
  readonly "parentBlockPosition": (bigint | null);
}

export const NotePageDraftSerde = defineSerde<NotePageDraft>({kind:'struct',denyUnknown:false,fields:{
  "title": {shape: {kind: 'string'}},
  "parentPageId": {shape: {kind: 'option', item: {kind: 'string'}}},
  "parentBlockPosition": {shape: {kind: 'option', item: {kind: 'i64'}}}
}});

export interface NoteListQuery {
  readonly "kind": (string | null);
  readonly "status": (string | null);
  readonly "parentPageId": (string | null);
  readonly "projectId": (string | null);
  readonly "tagId": (string | null);
  readonly "search": (string | null);
  readonly "limit": (bigint | null);
  readonly "cursor": (string | null);
}

export const NoteListQuerySerde = defineSerde<NoteListQuery>({kind:'struct',denyUnknown:false,fields:{
  "kind": {shape: {kind: 'option', item: {kind: 'string'}}},
  "status": {shape: {kind: 'option', item: {kind: 'string'}}},
  "parentPageId": {shape: {kind: 'option', item: {kind: 'string'}}},
  "projectId": {shape: {kind: 'option', item: {kind: 'string'}}},
  "tagId": {shape: {kind: 'option', item: {kind: 'string'}}},
  "search": {shape: {kind: 'option', item: {kind: 'string'}}},
  "limit": {shape: {kind: 'option', item: {kind: 'usize'}}},
  "cursor": {shape: {kind: 'option', item: {kind: 'string'}}}
}});

export interface NotePageMetadataUpdate {
  readonly "pageId": string;
  readonly "title": (string | null);
  readonly "isFavorite": (boolean | null);
  readonly "projectIds": (readonly (string)[] | null);
  readonly "tagIds": (readonly (string)[] | null);
  readonly "expectedRevision": bigint;
}

export const NotePageMetadataUpdateSerde = defineSerde<NotePageMetadataUpdate>({kind:'struct',denyUnknown:false,fields:{
  "pageId": {shape: {kind: 'string'}},
  "title": {shape: {kind: 'option', item: {kind: 'string'}}},
  "isFavorite": {shape: {kind: 'option', item: {kind: 'bool'}}},
  "projectIds": {shape: {kind: 'option', item: {kind: 'array', item: {kind: 'string'}}}},
  "tagIds": {shape: {kind: 'option', item: {kind: 'array', item: {kind: 'string'}}}},
  "expectedRevision": {shape: {kind: 'i64'}}
}});

export interface NotePageMoveRequest {
  readonly "pageId": string;
  readonly "parentPageId": (string | null);
  readonly "position": bigint;
  readonly "expectedRevision": bigint;
}

export const NotePageMoveRequestSerde = defineSerde<NotePageMoveRequest>({kind:'struct',denyUnknown:false,fields:{
  "pageId": {shape: {kind: 'string'}},
  "parentPageId": {shape: {kind: 'option', item: {kind: 'string'}}},
  "position": {shape: {kind: 'i64'}},
  "expectedRevision": {shape: {kind: 'i64'}}
}});

export interface NoteStatusUpdate {
  readonly "id": string;
  readonly "status": string;
  readonly "expectedRevision": bigint;
}

export const NoteStatusUpdateSerde = defineSerde<NoteStatusUpdate>({kind:'struct',denyUnknown:false,fields:{
  "id": {shape: {kind: 'string'}},
  "status": {shape: {kind: 'string'}},
  "expectedRevision": {shape: {kind: 'i64'}}
}});

export interface NotePermanentDeleteRequest {
  readonly "id": string;
  readonly "expectedRevision": bigint;
}

export const NotePermanentDeleteRequestSerde = defineSerde<NotePermanentDeleteRequest>({kind:'struct',denyUnknown:false,fields:{
  "id": {shape: {kind: 'string'}},
  "expectedRevision": {shape: {kind: 'i64'}}
}});

export interface NotePermanentDeleteReport {
  readonly "scheduledAssetCount": bigint;
  readonly "estimatedReclaimableBytes": bigint;
  readonly "cleanupWarnings": readonly (string)[];
}

export const NotePermanentDeleteReportSerde = defineSerde<NotePermanentDeleteReport>({kind:'struct',denyUnknown:false,fields:{
  "scheduledAssetCount": {shape: {kind: 'usize'}},
  "estimatedReclaimableBytes": {shape: {kind: 'i64'}},
  "cleanupWarnings": {shape: {kind: 'array', item: {kind: 'string'}}}
}});

export interface NoteDocumentSnapshot {
  readonly "page": NotePage;
  readonly "document": NoteDocument;
}

export const NoteDocumentSnapshotSerde = defineSerde<NoteDocumentSnapshot>({kind:'struct',denyUnknown:false,fields:{
  "page": {shape: {kind: 'ref', resolve: () => NotePageSerde.shape}},
  "document": {shape: {kind: 'ref', resolve: () => NoteDocumentSerde.shape}}
}});

export interface NoteDocumentSaveRequest {
  readonly "document": NoteDocument;
  readonly "expectedRevision": bigint;
  readonly "saveReason": string;
}

export const NoteDocumentSaveRequestSerde = defineSerde<NoteDocumentSaveRequest>({kind:'struct',denyUnknown:false,fields:{
  "document": {shape: {kind: 'ref', resolve: () => NoteDocumentSerde.shape}},
  "expectedRevision": {shape: {kind: 'i64'}},
  "saveReason": {shape: {kind: 'string'}}
}});

export interface NoteRevisionSummary {
  readonly "id": string;
  readonly "pageId": string;
  readonly "pageRevision": bigint;
  readonly "reason": string;
  readonly "createdAt": string;
  readonly "isPinned": boolean;
}

export const NoteRevisionSummarySerde = defineSerde<NoteRevisionSummary>({kind:'struct',denyUnknown:false,fields:{
  "id": {shape: {kind: 'string'}},
  "pageId": {shape: {kind: 'string'}},
  "pageRevision": {shape: {kind: 'i64'}},
  "reason": {shape: {kind: 'string'}},
  "createdAt": {shape: {kind: 'string'}},
  "isPinned": {shape: {kind: 'bool'}}
}});

export interface SourceRect {
  readonly "x": number;
  readonly "y": number;
  readonly "width": number;
  readonly "height": number;
}

export const SourceRectSerde = defineSerde<SourceRect>({kind:'struct',denyUnknown:false,fields:{
  "x": {shape: {kind: 'f64'}},
  "y": {shape: {kind: 'f64'}},
  "width": {shape: {kind: 'f64'}},
  "height": {shape: {kind: 'f64'}}
}});

export interface SourceSelectorSegment {
  readonly "pageIndex": bigint;
  readonly "pageLabel": (string | null);
  readonly "rects": readonly (SourceRect)[];
  readonly "exactText": string;
  readonly "prefix": (string | null);
  readonly "suffix": (string | null);
}

export const SourceSelectorSegmentSerde = defineSerde<SourceSelectorSegment>({kind:'struct',denyUnknown:false,fields:{
  "pageIndex": {shape: {kind: 'i64'}},
  "pageLabel": {shape: {kind: 'option', item: {kind: 'string'}}},
  "rects": {shape: {kind: 'array', item: {kind: 'ref', resolve: () => SourceRectSerde.shape}}},
  "exactText": {shape: {kind: 'string'}},
  "prefix": {shape: {kind: 'option', item: {kind: 'string'}}},
  "suffix": {shape: {kind: 'option', item: {kind: 'string'}}}
}});

export interface SourceSelectorV2 {
  readonly "schemaVersion": bigint;
  readonly "anchorId": (string | null);
  readonly "attachmentSha256": (string | null);
  readonly "segments": readonly (SourceSelectorSegment)[];
}

export const SourceSelectorV2Serde = defineSerde<SourceSelectorV2>({kind:'struct',denyUnknown:false,fields:{
  "schemaVersion": {shape: {kind: 'i64'}},
  "anchorId": {shape: {kind: 'option', item: {kind: 'string'}}},
  "attachmentSha256": {shape: {kind: 'option', item: {kind: 'string'}}},
  "segments": {shape: {kind: 'array', item: {kind: 'ref', resolve: () => SourceSelectorSegmentSerde.shape}}}
}});

export interface NoteLinkTarget {
  readonly "kind": string;
  readonly "id": string;
  readonly "labelSnapshot": string;
  readonly "quoteSnapshot": (string | null);
}

export const NoteLinkTargetSerde = defineSerde<NoteLinkTarget>({kind:'struct',denyUnknown:false,fields:{
  "kind": {shape: {kind: 'string'}},
  "id": {shape: {kind: 'string'}},
  "labelSnapshot": {shape: {kind: 'string'}},
  "quoteSnapshot": {shape: {kind: 'option', item: {kind: 'string'}}, skipNone: true}
}});

export interface NoteLinkDraft {
  readonly "sourcePageId": string;
  readonly "sourceBlockId": (string | null);
  readonly "target": NoteLinkTarget;
  readonly "relation": string;
}

export const NoteLinkDraftSerde = defineSerde<NoteLinkDraft>({kind:'struct',denyUnknown:false,fields:{
  "sourcePageId": {shape: {kind: 'string'}},
  "sourceBlockId": {shape: {kind: 'option', item: {kind: 'string'}}},
  "target": {shape: {kind: 'ref', resolve: () => NoteLinkTargetSerde.shape}},
  "relation": {shape: {kind: 'string'}}
}});

export interface NoteLink {
  readonly "id": string;
  readonly "sourcePageId": string;
  readonly "sourceBlockId": (string | null);
  readonly "target": NoteLinkTargetOutput;
  readonly "relation": string;
  readonly "isBroken": boolean;
  readonly "createdAt": string;
}

export const NoteLinkSerde = defineSerde<NoteLink>({kind:'struct',denyUnknown:false,fields:{
  "id": {shape: {kind: 'string'}},
  "sourcePageId": {shape: {kind: 'string'}},
  "sourceBlockId": {shape: {kind: 'option', item: {kind: 'string'}}, skipNone: true},
  "target": {shape: {kind: 'ref', resolve: () => NoteLinkTargetOutputSerde.shape}},
  "relation": {shape: {kind: 'string'}},
  "isBroken": {shape: {kind: 'bool'}},
  "createdAt": {shape: {kind: 'string'}}
}});

export interface NoteLinkTargetOutput {
  readonly "kind": string;
  readonly "id": string;
  readonly "labelSnapshot": string;
  readonly "quoteSnapshot": (string | null);
}

export const NoteLinkTargetOutputSerde = defineSerde<NoteLinkTargetOutput>({kind:'struct',denyUnknown:false,fields:{
  "kind": {shape: {kind: 'string'}},
  "id": {shape: {kind: 'string'}},
  "labelSnapshot": {shape: {kind: 'string'}},
  "quoteSnapshot": {shape: {kind: 'option', item: {kind: 'string'}}, skipNone: true}
}});
