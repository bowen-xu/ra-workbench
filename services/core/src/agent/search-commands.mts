// Original core/agent/search_commands.rs, c54f796. Catalog search never opens/resumes a session.
import { defineSerde } from '@research-assistant/workbench-backend-sdk/serde';
import { isNilUuid } from '@research-assistant/agent-core/primitives';
import type { ConversationSearchPage } from '@research-assistant/agent-core/conversation';
import type { SqliteConversationCatalog } from './repository/catalog.mts';
import { ListRequestSerde, SummaryDtoSerde, CursorDtoSerde, CatalogCommandError, SummaryDto, type ListRequest, type CursorDto } from './catalog-commands.mts';

export interface SearchRequest {
  term: string;
  scope: ListRequest;
}
export const SearchRequestSerde = defineSerde<SearchRequest>({
  kind: 'struct',
  denyUnknown: true,
  fields: { term: { shape: { kind: 'string' } }, scope: { shape: ListRequestSerde.shape } },
});

export interface SearchHitDto {
  conversation: SummaryDto;
  excerpt: string;
  itemId: string | null;
  turnId: string | null;
  startSeq: bigint | null;
  completed: boolean;
}
export const SearchHitDtoSerde = defineSerde<SearchHitDto>({
  kind: 'struct',
  denyUnknown: false,
  fields: {
    conversation: { shape: SummaryDtoSerde.shape },
    excerpt: { shape: { kind: 'string' } },
    itemId: { shape: { kind: 'option', item: { kind: 'uuid' } } },
    turnId: { shape: { kind: 'option', item: { kind: 'uuid' } } },
    startSeq: { shape: { kind: 'option', item: { kind: 'u64' } } },
    completed: { shape: { kind: 'bool' } },
  },
});

export class SearchResponse {
  readonly schemaVersion = 1;
  constructor(readonly hits: readonly SearchHitDto[], readonly next: CursorDto | null) { }
  static tryFrom(page: ConversationSearchPage): SearchResponse {
    const hits = page.hits.map(hit => {
      const none = hit.item_id === null && hit.turn_id === null && hit.start_seq === null;
      const some = hit.item_id !== null && hit.turn_id !== null && hit.start_seq !== null;
      const anchor = none ? hit.completed && hit.excerpt === hit.conversation.title : some && !isNilUuid(hit.item_id!) && !isNilUuid(hit.turn_id!) && hit.start_seq! > 0n && hit.start_seq! <= hit.conversation.durable_count;
      if (!anchor || [...hit.excerpt].length > 320) {
        throw new CatalogCommandError('Corrupt');
      }
      return {
        conversation: SummaryDto.tryFrom(hit.conversation),
        excerpt: hit.excerpt,
        itemId: hit.item_id,
        turnId: hit.turn_id,
        startSeq: hit.start_seq,
        completed: hit.completed,
      };
    });
    return new SearchResponse(hits, page.next === null ? null : { createdAt: page.next.created_at, id: page.next.id });
  }
}
export const SearchResponseSerde = defineSerde<SearchResponse>({
  kind: 'struct',
  denyUnknown: false,
  fields: {
    schemaVersion: { shape: { kind: 'u8' } },
    hits: { shape: { kind: 'array', item: SearchHitDtoSerde.shape } },
    next: { shape: { kind: 'option', item: CursorDtoSerde.shape } },
  },
});

export async function execute(catalog: SqliteConversationCatalog, request: SearchRequest): Promise<SearchResponse> {
  const scope = request.scope.query();
  let page;
  try {
    page = await catalog.search({ term: request.term, scope });
  } catch (cause) {
    throw CatalogCommandError.from(cause);
  }
  return SearchResponse.tryFrom(page);
}
export const agentSearchConversations = execute;
