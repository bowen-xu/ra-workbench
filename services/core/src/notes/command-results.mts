// Original Core note result contracts at Workbench c54f796.
import {defineSerde} from '@research-assistant/workbench-backend-sdk/serde';
import {ContextTextSerde} from '@research-assistant/agent-core/submission';
import {NoteDocumentSerde, NotePageSerde} from './model.mts';
import type {NoteIndexDocument} from './index-documents.mts';
import type {LiteratureNoteSummary} from './literature-notes.mts';
import type {NoteContextPreview} from './agent-context.mts';
import type {NoteSourceLabel} from './source-labels.mts';
import type {NoteTag} from './tags.mts';

export const NoteIndexDocumentSerde = defineSerde<NoteIndexDocument>({kind: 'struct', denyUnknown: false, fields: {
  pageId: {shape: {kind: 'string'}}, revision: {shape: {kind: 'i64'}}, document: {shape: NoteDocumentSerde.shape},
}});
export const LiteratureNoteSummarySerde = defineSerde<LiteratureNoteSummary>({kind: 'struct', denyUnknown: false, fields: {
  page: {shape: NotePageSerde.shape}, preview: {shape: {kind: 'string'}},
}});
export const NoteContextPreviewSerde = defineSerde<NoteContextPreview>({kind: 'struct', denyUnknown: false, fields: {
  schemaVersion: {shape: {kind: 'u8'}}, source: {shape: ContextTextSerde.shape},
}});
export const NoteSourceLabelSerde = defineSerde<NoteSourceLabel>({kind: 'struct', denyUnknown: false, fields: {
  pageId: {shape: {kind: 'string'}}, label: {shape: {kind: 'string'}},
}});
export const NoteTagSerde = defineSerde<NoteTag>({kind: 'struct', denyUnknown: false, fields: {
  id: {shape: {kind: 'string'}}, name: {shape: {kind: 'string'}},
}});
