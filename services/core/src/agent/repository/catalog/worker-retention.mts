// Original catalog/worker_retention.rs, c54f796: retain the caller's existing I/O owner until the actual operation settles.
import { waitOwned } from '../../../runtime-plugins/native/owned-task.mts';

interface SharedOwner {
  references: number;
  readonly value: AsyncDisposable | null;
  released: boolean;
}

export class WorkerRetention implements AsyncDisposable {
  readonly #shared: SharedOwner;
  #closed = false;
  constructor(retained: AsyncDisposable | null = null, shared?: SharedOwner) {
    this.#shared = shared ?? {
      references: 1,
      value: retained,
      released: false,
    };
  }
  clone(): WorkerRetention {
    if (this.#closed)
      throw new Error('retention owner closed');
    this.#shared.references++;
    return new WorkerRetention(null, this.#shared);
  }
  async [Symbol.asyncDispose](): Promise<void> {
    if (this.#closed)
      return;
    this.#closed = true;
    this.#shared.references--;
    if (this.#shared.references === 0 && !this.#shared.released) {
      this.#shared.released = true;
      await this.#shared.value?.[Symbol.asyncDispose]();
    }
  }
  spawn<T>(operation: () => Promise<T> | T, signal?: AbortSignal): Promise<T> {
    signal?.throwIfAborted();
    const retained = this.clone();
    const pending = (async () => {
      try {
        return await operation();
      } finally {
        await retained[Symbol.asyncDispose]();
      }
    })();
    return waitOwned(pending, signal);
  }
}
