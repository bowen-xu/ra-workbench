// Derived from OpenAI Codex thread-store/src/live_thread.rs, Apache-2.0.
// Copyright 2025 OpenAI. Port of c54f796: reserve-before-open and synchronous cleanup.
import type { ConversationStore, HistoryPage } from './store.mts';
import { HistoryQuery } from './store.mts';
import type { WriterLease } from './identity.mts';
import { StoreError } from './error.mts';
/** Rust shutdown returns (Self,error); preserve the same live owner for explicit retry. */

export class LiveShutdownError<Item> extends Error {
  readonly owner: LiveConversation<Item>;
  readonly error: StoreError;
  constructor(owner: LiveConversation<Item>, error: StoreError) {
    super(error.message, { cause: error });
    this.name = 'LiveShutdownError';
    this.owner = owner;
    this.error = error;
  }
}

function canceled(): DOMException {
  return new DOMException('conversation operation canceled', 'AbortError');
}
/** Consume late completion/error even when the explicit abort has already returned.
 * The store's lease fence prevents late completion from publishing abandoned work.
 */
function awaitOwned<T>(operation: Promise<T>, signal: AbortSignal | undefined): Promise<T> {
  if (signal === undefined)
    return operation;
  return new Promise<T>((resolve, reject) => {
    const abort = () => reject(canceled());
    signal.addEventListener('abort', abort, { once: true });
    operation.then(value => {
      signal.removeEventListener('abort', abort);
      if (signal.aborted) {
        reject(canceled());
      } else {
        resolve(value);
      }
    }, error => {
      signal.removeEventListener('abort', abort);
      reject(error);
    });
    if (signal.aborted)
      abort();
  });
}
/** Explicit resource owner. Callers must dispose/abort it on every abandoned path;
 * JavaScript GC does not provide the original deterministic Rust Drop guarantee.
 */
export class LiveConversation<Item> implements Disposable {
  readonly #store: ConversationStore<Item>;
  readonly #lease: WriterLease;
  readonly #signal: AbortSignal | undefined;
  #closed = false;
  readonly #abort: () => void;
  private constructor(store: ConversationStore<Item>, lease: WriterLease, signal?: AbortSignal) {
    this.#store = store;
    this.#lease = structuredClone(lease);
    this.#signal = signal;
    this.#abort = () => this.discard();
    signal?.addEventListener('abort', this.#abort, { once: true });
  }
  static async create<Item>(store: ConversationStore<Item>, lease: WriterLease, signal?: AbortSignal): Promise<LiveConversation<Item>> {
    if (signal?.aborted)
      throw canceled();
    store.reserveWriter(lease);
    const live = new LiveConversation(store, lease, signal);
    try {
      await awaitOwned(store.create(lease, signal), signal);
      live.requireOpen();
      return live;
    } catch (error) {
      live.discard();
      throw error;
    }
  }
  static async resume<Item>(store: ConversationStore<Item>, lease: WriterLease, pageSize: number, signal?: AbortSignal): Promise<readonly [LiveConversation<Item>, HistoryPage<Item>]> {
    const query = new HistoryQuery(lease.conversation_id, 0n, pageSize);
    if (signal?.aborted)
      throw canceled();
    store.reserveWriter(lease);
    const live = new LiveConversation(store, lease, signal);
    try {
      await awaitOwned(store.resume(lease, signal), signal);
      live.requireOpen();
      const history = await awaitOwned(store.history(query, signal), signal);
      live.requireOpen();
      return [live, history];
    } catch (error) {
      live.discard();
      throw error;
    }
  }
  lease(): WriterLease {
    return structuredClone(this.#lease);
  }
  private operationSignal(signal?: AbortSignal): AbortSignal | undefined {
    return signal === undefined ? this.#signal : this.#signal === undefined ? signal : AbortSignal.any([this.#signal, signal]);
  }
  private requireOpen(signal?: AbortSignal): void {
    if (this.#signal?.aborted || signal?.aborted)
      throw canceled();
    if (this.#closed)
      throw new StoreError('WriterConflict');
  }
  async append(items: readonly Item[], signal?: AbortSignal): Promise<void> {
    this.requireOpen(signal);
    if (items.length === 0)
      return;
    const cancellation = this.operationSignal(signal);
    await awaitOwned(this.#store.append(this.#lease, items.map(item => this.#store.cloneItem(item)), cancellation), cancellation);
  }
  async persist(signal?: AbortSignal): Promise<bigint> {
    this.requireOpen(signal);
    const cancellation = this.operationSignal(signal);
    return awaitOwned(this.#store.persist(this.#lease, cancellation), cancellation);
  }
  async flush(signal?: AbortSignal): Promise<bigint> {
    this.requireOpen(signal);
    const cancellation = this.operationSignal(signal);
    return awaitOwned(this.#store.flush(this.#lease, cancellation), cancellation);
  }
  async shutdown(signal?: AbortSignal): Promise<bigint> {
    this.requireOpen(signal);
    const cancellation = this.operationSignal(signal);
    try {
      const count = await awaitOwned(this.#store.shutdown(this.#lease, cancellation), cancellation);
      this.close();
      return count;
    } catch (error) {
      if (error instanceof StoreError)
        throw new LiveShutdownError(this, error);
      throw error;
    }
  }
  private close(): void {
    this.#closed = true;
    this.#signal?.removeEventListener('abort', this.#abort);
  }
  discard(): void {
    if (this.#closed)
      return;
    this.#store.discard(this.#lease);
    this.close();
  }
  [Symbol.dispose](): void {
    this.discard();
  }
}
