// Original note_queue_recovery.rs, c54f796: discover the durable admission/start gap without inference.
import { defineSerde } from '@research-assistant/workbench-backend-sdk/serde';
import type { AppStore } from '../storage/index.mts';
import { Scope, ScopeSerde } from './note-scope.mts';
import { CandidateSerde, listQueueSelected, type Candidate } from './note-submission/recovery.mts';

export interface Request {
  conversationId: string;
  scope: Scope;
  after: string | null;
  limit: number;
}
export const RequestSerde = defineSerde<Request>({
  kind: 'struct',
  denyUnknown: true,
  fields: {
    conversationId: { shape: { kind: 'uuid' } },
    scope: { shape: ScopeSerde.shape },
    after: { shape: { kind: 'option', item: { kind: 'uuid' } } },
    limit: { shape: { kind: 'u8' } },
  },
});

export interface Page {
  schemaVersion: number;
  conversationId: string;
  scope: Scope;
  items: readonly Candidate[];
  nextCursor: string | null;
}
export const PageSerde = defineSerde<Page>({
  kind: 'struct',
  denyUnknown: false,
  fields: {
    schemaVersion: { shape: { kind: 'u8' } },
    conversationId: { shape: { kind: 'uuid' } },
    scope: { shape: ScopeSerde.shape },
    items: { shape: { kind: 'array', item: CandidateSerde.shape } },
    nextCursor: { shape: { kind: 'option', item: { kind: 'uuid' } } },
  },
});

export async function list(store: AppStore, request: Request): Promise<Page> {
  const candidates = await listQueueSelected(store, {
    conversationId: request.conversationId,
    resource: Scope.resource(request.scope),
    after: request.after,
    limit: request.limit,
  });
  return {
    schemaVersion: 1,
    conversationId: request.conversationId,
    scope: request.scope,
    items: candidates.items,
    nextCursor: candidates.nextCursor,
  };
}
export const agentListUnstartedNoteQueueAdmissions = (store: AppStore, request: Request): Promise<Page> => list(store, request);
