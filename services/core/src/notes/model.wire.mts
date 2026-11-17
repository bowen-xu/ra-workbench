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

export interface ReadingNoteDraft {
  readonly "id": (string | null);
  readonly "sourceAnchorId": (string | null);
  readonly "noteType": string;
  readonly "body": string;
  readonly "color": (string | null);
  readonly "itemId": string;
  readonly "attachmentId": string;
  readonly "pageIndex": bigint;
  readonly "pageLabel": (string | null);
  readonly "rects": readonly (SourceRect)[];
  readonly "quoteExact": string;
  readonly "quotePrefix": (string | null);
  readonly "quoteSuffix": (string | null);
  readonly "selector": (SourceSelectorV2 | null);
}

export const ReadingNoteDraftSerde = defineSerde<ReadingNoteDraft>({kind:'struct',denyUnknown:false,fields:{
  "id": {shape: {kind: 'option', item: {kind: 'string'}}},
  "sourceAnchorId": {shape: {kind: 'option', item: {kind: 'string'}}},
  "noteType": {shape: {kind: 'string'}},
  "body": {shape: {kind: 'string'}},
  "color": {shape: {kind: 'option', item: {kind: 'string'}}},
  "itemId": {shape: {kind: 'string'}},
  "attachmentId": {shape: {kind: 'string'}},
  "pageIndex": {shape: {kind: 'i64'}},
  "pageLabel": {shape: {kind: 'option', item: {kind: 'string'}}},
  "rects": {shape: {kind: 'array', item: {kind: 'ref', resolve: () => SourceRectSerde.shape}}},
  "quoteExact": {shape: {kind: 'string'}},
  "quotePrefix": {shape: {kind: 'option', item: {kind: 'string'}}},
  "quoteSuffix": {shape: {kind: 'option', item: {kind: 'string'}}},
  "selector": {shape: {kind: 'option', item: {kind: 'ref', resolve: () => SourceSelectorV2Serde.shape}}}
}});

export interface ReadingNoteSource {
  readonly "anchorId": (string | null);
  readonly "paperId": string;
  readonly "paperTitle": string;
  readonly "attachmentId": string;
  readonly "contentSha256": string;
  readonly "pageIndex": bigint;
  readonly "pageLabel": (string | null);
  readonly "rects": JsonValue;
  readonly "quoteExact": string;
  readonly "quotePrefix": string;
  readonly "quoteSuffix": string;
  readonly "state": string;
  readonly "selector": (SourceSelectorV2 | null);
}

export const ReadingNoteSourceSerde = defineSerde<ReadingNoteSource>({kind:'struct',denyUnknown:false,fields:{
  "anchorId": {shape: {kind: 'option', item: {kind: 'string'}}, skipNone: true},
  "paperId": {shape: {kind: 'string'}},
  "paperTitle": {shape: {kind: 'string'}},
  "attachmentId": {shape: {kind: 'string'}},
  "contentSha256": {shape: {kind: 'string'}},
  "pageIndex": {shape: {kind: 'i64'}},
  "pageLabel": {shape: {kind: 'option', item: {kind: 'string'}}, skipNone: true},
  "rects": {shape: {kind: 'json'}},
  "quoteExact": {shape: {kind: 'string'}},
  "quotePrefix": {shape: {kind: 'string'}},
  "quoteSuffix": {shape: {kind: 'string'}},
  "state": {shape: {kind: 'string'}},
  "selector": {shape: {kind: 'option', item: {kind: 'ref', resolve: () => SourceSelectorV2Serde.shape}}, skipNone: true}
}});

export interface ReadingNoteBlock {
  readonly "id": string;
  readonly "pageId": string;
  readonly "noteType": string;
  readonly "body": string;
  readonly "color": string;
  readonly "status": string;
  readonly "isFavorite": boolean;
  readonly "revision": bigint;
  readonly "source": ReadingNoteSource;
  readonly "projectIds": readonly (string)[];
  readonly "tagIds": readonly (string)[];
  readonly "createdAt": string;
  readonly "updatedAt": string;
  readonly "trashedAt": (string | null);
}

export const ReadingNoteBlockSerde = defineSerde<ReadingNoteBlock>({kind:'struct',denyUnknown:false,fields:{
  "id": {shape: {kind: 'string'}},
  "pageId": {shape: {kind: 'string'}},
  "noteType": {shape: {kind: 'string'}},
  "body": {shape: {kind: 'string'}},
  "color": {shape: {kind: 'string'}},
  "status": {shape: {kind: 'string'}},
  "isFavorite": {shape: {kind: 'bool'}},
  "revision": {shape: {kind: 'i64'}},
  "source": {shape: {kind: 'ref', resolve: () => ReadingNoteSourceSerde.shape}},
  "projectIds": {shape: {kind: 'array', item: {kind: 'string'}}},
  "tagIds": {shape: {kind: 'array', item: {kind: 'string'}}},
  "createdAt": {shape: {kind: 'string'}},
  "updatedAt": {shape: {kind: 'string'}},
  "trashedAt": {shape: {kind: 'option', item: {kind: 'string'}}, skipNone: true}
}});

export interface ReadingNoteUpdate {
  readonly "id": string;
  readonly "color": (string | null);
  readonly "position": (SourceRect | null);
  readonly "isFavorite": (boolean | null);
  readonly "projectIds": (readonly (string)[] | null);
  readonly "tagIds": (readonly (string)[] | null);
  readonly "expectedRevision": bigint;
}

export const ReadingNoteUpdateSerde = defineSerde<ReadingNoteUpdate>({kind:'struct',denyUnknown:true,fields:{
  "id": {shape: {kind: 'string'}},
  "color": {shape: {kind: 'option', item: {kind: 'string'}}},
  "position": {shape: {kind: 'option', item: {kind: 'ref', resolve: () => SourceRectSerde.shape}}},
  "isFavorite": {shape: {kind: 'option', item: {kind: 'bool'}}},
  "projectIds": {shape: {kind: 'option', item: {kind: 'array', item: {kind: 'string'}}}},
  "tagIds": {shape: {kind: 'option', item: {kind: 'array', item: {kind: 'string'}}}},
  "expectedRevision": {shape: {kind: 'i64'}}
}});

export interface ReadingNoteListQuery {
  readonly "status": (string | null);
  readonly "projectId": (string | null);
  readonly "tagId": (string | null);
  readonly "search": (string | null);
  readonly "paperId": (string | null);
  readonly "noteType": (string | null);
  readonly "sourceState": (string | null);
  readonly "limit": (bigint | null);
  readonly "cursor": (string | null);
}

export const ReadingNoteListQuerySerde = defineSerde<ReadingNoteListQuery>({kind:'struct',denyUnknown:false,fields:{
  "status": {shape: {kind: 'option', item: {kind: 'string'}}},
  "projectId": {shape: {kind: 'option', item: {kind: 'string'}}},
  "tagId": {shape: {kind: 'option', item: {kind: 'string'}}},
  "search": {shape: {kind: 'option', item: {kind: 'string'}}},
  "paperId": {shape: {kind: 'option', item: {kind: 'string'}}},
  "noteType": {shape: {kind: 'option', item: {kind: 'string'}}},
  "sourceState": {shape: {kind: 'option', item: {kind: 'string'}}},
  "limit": {shape: {kind: 'option', item: {kind: 'usize'}}},
  "cursor": {shape: {kind: 'option', item: {kind: 'string'}}}
}});

export interface NoteSearchQuery {
  readonly "search": (string | null);
  readonly "status": (string | null);
  readonly "objectKinds": (readonly (string)[] | null);
  readonly "projectId": (string | null);
  readonly "tagId": (string | null);
  readonly "paperId": (string | null);
  readonly "noteType": (string | null);
  readonly "sourceState": (string | null);
  readonly "isFavorite": (boolean | null);
  readonly "limit": (bigint | null);
  readonly "cursor": (string | null);
}

export const NoteSearchQuerySerde = defineSerde<NoteSearchQuery>({kind:'struct',denyUnknown:false,fields:{
  "search": {shape: {kind: 'option', item: {kind: 'string'}}},
  "status": {shape: {kind: 'option', item: {kind: 'string'}}},
  "objectKinds": {shape: {kind: 'option', item: {kind: 'array', item: {kind: 'string'}}}},
  "projectId": {shape: {kind: 'option', item: {kind: 'string'}}},
  "tagId": {shape: {kind: 'option', item: {kind: 'string'}}},
  "paperId": {shape: {kind: 'option', item: {kind: 'string'}}},
  "noteType": {shape: {kind: 'option', item: {kind: 'string'}}},
  "sourceState": {shape: {kind: 'option', item: {kind: 'string'}}},
  "isFavorite": {shape: {kind: 'option', item: {kind: 'bool'}}},
  "limit": {shape: {kind: 'option', item: {kind: 'usize'}}},
  "cursor": {shape: {kind: 'option', item: {kind: 'string'}}}
}});

export interface NoteSearchResult {
  readonly "objectKind": string;
  readonly "objectId": string;
  readonly "title": string;
  readonly "snippet": string;
  readonly "updatedAt": string;
  readonly "source": (ReadingNoteSource | null);
}

export const NoteSearchResultSerde = defineSerde<NoteSearchResult>({kind:'struct',denyUnknown:false,fields:{
  "objectKind": {shape: {kind: 'string'}},
  "objectId": {shape: {kind: 'string'}},
  "title": {shape: {kind: 'string'}},
  "snippet": {shape: {kind: 'string'}},
  "updatedAt": {shape: {kind: 'string'}},
  "source": {shape: {kind: 'option', item: {kind: 'ref', resolve: () => ReadingNoteSourceSerde.shape}}, skipNone: true}
}});

export interface NoteSearchPage {
  readonly "items": readonly (NoteSearchResult)[];
  readonly "nextCursor": (string | null);
  readonly "indexState": string;
}

export const NoteSearchPageSerde = defineSerde<NoteSearchPage>({kind:'struct',denyUnknown:false,fields:{
  "items": {shape: {kind: 'array', item: {kind: 'ref', resolve: () => NoteSearchResultSerde.shape}}},
  "nextCursor": {shape: {kind: 'option', item: {kind: 'string'}}, skipNone: true},
  "indexState": {shape: {kind: 'string'}}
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
