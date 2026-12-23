// Original service.rs Slot = Arc<Mutex<Option<DurableConversation>>> and bounded broadcast.
// References and lock guards have explicit owners; GC is never a writer-release mechanism.
import type { DurableConversation } from '@research-assistant/agent-core/session';

export interface SessionOwner {
  value: DurableConversation | null;
}

export class SessionSlot {
  references = 1;
  lastUsedSeq = 0;
  readonly owner: SessionOwner = { value: null };
  private held = false;
  private readonly waiters: ((release: () => void) => void)[] = [];
  touch(seq: number): void {
    this.lastUsedSeq = seq;
  }
  retain(): SlotHandle {
    this.references++;
    return new SlotHandle(this);
  }
  tryLock(): SlotGuard | null {
    if (this.held)
      return null;
    this.held = true;
    return this.guard();
  }
  lock(): Promise<SlotGuard> {
    const guard = this.tryLock();
    if (guard !== null)
      return Promise.resolve(guard);
    return new Promise(resolve => this.waiters.push(release => resolve({ owner: this.owner, release })));
  }
  private guard(): SlotGuard {
    let released = false;
    return {
      owner: this.owner,
      release: () => {
        if (released)
          return;
        released = true;
        const next = this.waiters.shift();
        if (next) {
          next(this.guard().release);
        } else {
          this.held = false;
        }
      },
    };
  }
}

export interface SlotGuard {
  readonly owner: SessionOwner;
  release(): void;
}

export class SlotHandle implements Disposable {
  private released = false;
  constructor(readonly slot: SessionSlot) { }
  lock(): Promise<SlotGuard> {
    return this.slot.lock();
  }
  tryLock(): SlotGuard | null {
    return this.slot.tryLock();
  }
  [Symbol.dispose](): void {
    if (!this.released) {
      this.released = true;
      this.slot.references--;
    }
  }
}

export class NoticeError extends Error {
  constructor(readonly kind: 'Lagged' | 'Closed' | 'Empty', readonly skipped = 0) {
    super(kind);
  }
}

export class NoticeChannel<T> {
  private readonly values: {
    seq: number;
    value: T;
  }[] = [];
  private next = 0;
  private receivers = 0;
  private closed = false;
  private readonly wake = new Set<() => void>();
  constructor(readonly capacity: number) { }
  receiverCount(): number {
    return this.receivers;
  }
  subscribe(): NoticeReceiver<T> {
    this.receivers++;
    return new NoticeReceiver(this, this.next, () => {
      this.receivers--;
      for (const wake of [...this.wake])
        wake();
    });
  }
  send(value: T): void {
    if (this.closed)
      throw new NoticeError('Closed');
    this.values.push({ seq: this.next++, value });
    while (this.values.length > this.capacity)
      this.values.shift();
    for (const wake of [...this.wake])
      wake();
  }
  close(): void {
    this.closed = true;
    for (const wake of [...this.wake])
      wake();
  }
  tryReceive(cursor: {
    value: number;
    closed?: boolean;
  }): T {
    if (cursor.closed)
      throw new NoticeError('Closed');
    const first = this.values[0];
    if (first && cursor.value < first.seq) {
      const lost = first.seq - cursor.value;
      cursor.value = first.seq;
      throw new NoticeError('Lagged', lost);
    }
    const found = this.values.find(record => record.seq === cursor.value);
    if (found) {
      cursor.value++;
      return found.value;
    }
    if (this.closed)
      throw new NoticeError('Closed');
    throw new NoticeError('Empty');
  }
  async receive(cursor: {
    value: number;
    closed?: boolean;
  }, deadline: number, signal?: AbortSignal): Promise<T | null> {
    for (;;) {
      signal?.throwIfAborted();
      try {
        return this.tryReceive(cursor);
      } catch (cause) {
        if (!(cause instanceof NoticeError) || cause.kind !== 'Empty')
          throw cause;
      }
      const remaining = deadline - performance.now();
      if (remaining <= 0)
        return null;
      await new Promise<void>((resolve, reject) => {
        let timer: ReturnType<typeof setTimeout> | undefined;
        let settled = false;
        const cleanup = (): void => {
          clearTimeout(timer);
          this.wake.delete(done);
          signal?.removeEventListener('abort', abort);
        };
        const done = (): void => {
          if (settled)
            return;
          settled = true;
          cleanup();
          resolve();
        };
        const abort = (): void => {
          if (settled)
            return;
          settled = true;
          cleanup();
          reject(signal?.reason);
        };
        this.wake.add(done);
        signal?.addEventListener('abort', abort, { once: true });
        if (signal?.aborted) {
          abort();
        } else if (Number.isFinite(remaining))
          timer = setTimeout(done, remaining);
      });
    }
  }
}

export class NoticeReceiver<T> implements Disposable {
  private readonly cursor: {
    value: number;
    closed?: boolean;
  };
  constructor(private readonly channel: NoticeChannel<T>, cursor: number, private readonly release: () => void) {
    this.cursor = { value: cursor };
  }
  [Symbol.dispose](): void {
    if (this.cursor.closed)
      return;
    this.cursor.closed = true;
    this.release();
  }
  tryRecv(): T {
    return this.channel.tryReceive(this.cursor);
  }
  recv(deadline = Infinity, signal?: AbortSignal): Promise<T | null> {
    return this.channel.receive(this.cursor, deadline, signal);
  }
}
