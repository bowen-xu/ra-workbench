// Original conversation/search.rs at Workbench c54f796; visible persisted text only.
import type { CatalogCursor, CatalogQuery, ConversationSummary } from './catalog.mts';

export interface ConversationSearchQuery {
  readonly term: string;
  readonly scope: CatalogQuery;
}

export interface ConversationSearchHit {
  readonly conversation: ConversationSummary;
  readonly excerpt: string;
  readonly item_id: string | null;
  readonly turn_id: string | null;
  readonly start_seq: bigint | null;
  readonly completed: boolean;
}

export interface ConversationSearchPage {
  readonly hits: readonly ConversationSearchHit[];
  readonly next: CatalogCursor | null;
}

export interface ConversationSearch {
  search(query: ConversationSearchQuery): Promise<ConversationSearchPage>;
}
