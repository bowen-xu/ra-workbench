// Original reading_note_recovery.rs, c54f796: share Note Page discovery and storage.
import { defineSerde } from '@research-assistant/workbench-backend-sdk/serde';
import type { AppStore } from '../storage/index.mts';
import { listSelected, CandidateSerde, type Candidate } from './note-submission/recovery.mts';
import { Resource } from './note-submission/source.mts';

export interface Request {
  conversationId: string;
  readingNoteId: string;
  after: string | null;
  limit: number;
}
export const RequestSerde = defineSerde<Request>({
  kind: 'struct',
  denyUnknown: true,
  fields: {
    conversationId: { shape: { kind: 'uuid' } },
    readingNoteId: { shape: { kind: 'uuid' } },
    after: { shape: { kind: 'option', item: { kind: 'uuid' } } },
    limit: { shape: { kind: 'u8' } },
  },
});

export interface Page {
  schemaVersion: number;
  conversationId: string;
  readingNoteId: string;
  items: readonly Candidate[];
  nextCursor: string | null;
}
export const PageSerde = defineSerde<Page>({
  kind: 'struct',
  denyUnknown: false,
  fields: {
    schemaVersion: { shape: { kind: 'u8' } },
    conversationId: { shape: { kind: 'uuid' } },
    readingNoteId: { shape: { kind: 'uuid' } },
    items: { shape: { kind: 'array', item: { kind: 'ref', resolve: () => CandidateSerde.shape } } },
    nextCursor: { shape: { kind: 'option', item: { kind: 'uuid' } } },
  },
});

export async function list(store: AppStore, request: Request): Promise<Page> {
  const candidates = await listSelected(store, {
    conversationId: request.conversationId,
    resource: Resource.Reading(request.readingNoteId),
    after: request.after,
    limit: request.limit,
  });
  return {
    schemaVersion: 1,
    conversationId: request.conversationId,
    readingNoteId: request.readingNoteId,
    items: candidates.items,
    nextCursor: candidates.nextCursor,
  };
}
export const agentListUnstartedLinkedNoteSubmissions = (store: AppStore, request: Request): Promise<Page> => list(store, request);
