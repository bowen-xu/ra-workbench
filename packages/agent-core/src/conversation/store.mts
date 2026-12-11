// Derived from OpenAI Codex thread-store/src/store.rs, Apache-2.0.
// Copyright 2025 OpenAI. Port of Workbench c54f796: writer fencing/bounded pages.
import type { ConversationId, WriterLease } from './identity.mts';
import { StoreError } from './error.mts';

export type StoreFuture<T> = Promise<T>;

export class HistoryQuery {
  readonly conversation_id: ConversationId;
  readonly offset: bigint;
  readonly #limit: number;
  constructor(conversationId: ConversationId, offset: bigint, limit: number) {
    if (!Number.isInteger(limit) || limit < 1 || limit > 500) {
      throw new StoreError('InvalidPage');
    }
    this.conversation_id = conversationId;
    this.offset = offset;
    this.#limit = limit;
  }
  static new(conversationId: ConversationId, offset: bigint, limit: number): HistoryQuery {
    return new HistoryQuery(conversationId, offset, limit);
  }
  limit(): number {
    return this.#limit;
  }
}

export interface HistoryPage<Item> {
  readonly items: readonly Item[];
  readonly next_offset: bigint | null;
  readonly durable_count: bigint;
}
/** Every async commit remains fenced by the complete lease after cancellation/discard.
 * Signal is the TS adapter for the original cancellable Future; adapters must stop
 * owned waits and recheck the lease before publication. discard is synchronous,
 * idempotent, non-I/O, and must never release a successor's writer.
 */
export interface ConversationStore<Item> {
  /** Rust Item: Clone, provided by the concrete item owner; class values must retain their behavior. */
  cloneItem(item: Item): Item;
  reserveWriter(lease: WriterLease): void;
  create(lease: WriterLease, signal?: AbortSignal): Promise<void>;
  resume(lease: WriterLease, signal?: AbortSignal): Promise<void>;
  append(lease: WriterLease, items: readonly Item[], signal?: AbortSignal): Promise<void>;
  persist(lease: WriterLease, signal?: AbortSignal): Promise<bigint>;
  flush(lease: WriterLease, signal?: AbortSignal): Promise<bigint>;
  shutdown(lease: WriterLease, signal?: AbortSignal): Promise<bigint>;
  discard(lease: WriterLease): void;
  history(query: HistoryQuery, signal?: AbortSignal): Promise<HistoryPage<Item>>;
}
