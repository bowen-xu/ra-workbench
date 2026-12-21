import {AsyncLocalStorage} from 'node:async_hooks';
/** Owned asynchronous locks: waits yield to Node while their guards retain order. */
export interface Lease<Value> extends Disposable {readonly value: Value; release(): void;}
/** Explicit Rust unwind carrier; rejected domain/SQL Results are ordinary errors. */
export class MutexUnwind extends Error {}
export class MutexPoisonedError extends Error {
  constructor() {super('mutex_poisoned'); this.name = 'MutexPoisonedError';}
}
export interface MutexLease<Value> extends Lease<Value> {poison(): void;}
export class AsyncMutex<Value> {
  private tail: Promise<void> = Promise.resolve();
  private reservations = 0;
  private poisoned = false;
  constructor(private readonly value: Value) {}
  async acquire(signal?: AbortSignal): Promise<MutexLease<Value>> {
    signal?.throwIfAborted();
    const {previous, lease} = this.reserve();
    try {
      if (signal === undefined) await previous;
      else await new Promise<void>((resolve, reject) => {
        const abort = (): void => {signal.removeEventListener('abort', abort); reject(signal.reason);};
        signal.addEventListener('abort', abort, {once: true});
        if (signal.aborted) {abort(); return;}
        previous.then(() => {signal.removeEventListener('abort', abort); resolve();}, cause => {
          signal.removeEventListener('abort', abort); reject(cause);
        });
      });
      signal?.throwIfAborted();
      if (this.poisoned) throw new MutexPoisonedError();
      return lease;
    } catch (cause) {lease.release(); throw cause;}
  }
  isIdle(): boolean {return this.reservations === 0;}
  tryAcquire(): MutexLease<Value> | null {
    if (this.reservations !== 0) return null;
    if (this.poisoned) throw new MutexPoisonedError();
    return this.reserve().lease;
  }
  private reserve(): {previous: Promise<void>; lease: MutexLease<Value>} {
    this.reservations++;
    let unlock: (() => void) | undefined;
    const held = new Promise<void>(resolve => {unlock = resolve;});
    const previous = this.tail; this.tail = previous.then(() => held);
    let released = false;
    const release = (): void => {if (!released) {released = true; this.reservations--; unlock?.();}};
    const poison = (): void => {if (!released) this.poisoned = true;};
    return {previous, lease: {value: this.value, release, poison, [Symbol.dispose]: release}};
  }
  async run<Result>(action: (value: Value) => Promise<Result>): Promise<Result> {
    const lease = await this.acquire();
    try {return await action(lease.value);}
    catch (cause) {if (cause instanceof MutexUnwind) lease.poison(); throw cause;}
    finally {lease.release();}
  }
  /** Only owners whose original policy recovers poison may use this; poison remains set. */
  async runRecoveringPoison<Result>(action: (value: Value) => Promise<Result>): Promise<Result> {
    const {previous, lease} = this.reserve(); await previous;
    try {return await action(lease.value);} finally {lease.release();}
  }
  /** Final owner destruction waits for prior guards without clearing poison. */
  runForDrop<Result>(destroy: (value: Value) => Promise<Result>): Promise<Result> {return this.runRecoveringPoison(destroy);}
}

export class RwLockReentryError extends Error {
  readonly code = 'rw_lock_reentry';
  constructor(readonly requestedMode: 'read' | 'write') {
    super(`rw_lock_reentry: cannot acquire ${requestedMode} lock while holding write lock in the same async context`);
    this.name = 'RwLockReentryError';
  }
}

const heldWriteLocks = new AsyncLocalStorage<ReadonlySet<AsyncRwLock>>();

export class AsyncRwLock {
  private readers = 0;
  private writer = false;
  private readonly pending: {write: boolean; resolve(lease: Lease<void>): void}[] = [];
  isIdle(): boolean {return this.readers === 0 && !this.writer && this.pending.length === 0;}
  /** Original try_write: refuse immediately without joining or overtaking the queue. */
  tryWrite(): Lease<void> | null {
    if (heldWriteLocks.getStore()?.has(this) || !this.isIdle()) return null;
    this.writer = true;
    let released = false;
    const release = (): void => {
      if (released) return;
      released = true; this.writer = false; this.drain();
    };
    return {value: undefined, release, [Symbol.dispose]: release};
  }
  read(signal?: AbortSignal): Promise<Lease<void>> {return this.acquire(false, signal);}
  write(signal?: AbortSignal): Promise<Lease<void>> {return this.acquire(true, signal);}
  /** Acquires the exclusive write lock inside a lexical AsyncLocalStorage scope
   * so same-context L1 re-entry fails fast instead of deadlocking. */
  async withWrite<Result>(action: () => Promise<Result>, signal?: AbortSignal): Promise<Result> {
    const lease = await this.write(signal);
    const next = new Set(heldWriteLocks.getStore());
    next.add(this);
    try {return await heldWriteLocks.run(next, action);}
    finally {lease.release();}
  }
  private acquire(write: boolean, signal?: AbortSignal): Promise<Lease<void>> {
    if (heldWriteLocks.getStore()?.has(this)) {
      return Promise.reject(new RwLockReentryError(write ? 'write' : 'read'));
    }
    return new Promise((resolve, reject) => {
      if (signal?.aborted) {reject(signal.reason); return;}
      const waiting = {write, resolve: (lease: Lease<void>): void => {
        signal?.removeEventListener('abort', cancel); resolve(lease);
      }};
      const cancel = (): void => {
        const index = this.pending.indexOf(waiting);
        if (index < 0) return; // A delivered guard belongs to its holder.
        this.pending.splice(index, 1); signal?.removeEventListener('abort', cancel);
        reject(signal?.reason); this.drain();
      };
      this.pending.push(waiting); signal?.addEventListener('abort', cancel, {once: true});
      if (signal?.aborted) cancel(); else this.drain();
    });
  }
  private drain(): void {
    if (this.writer) return;
    while (this.pending.length) {
      const next = this.pending[0]; if (!next) return;
      if (next.write && this.readers) return;
      this.pending.shift();
      if (next.write) this.writer = true; else this.readers++;
      let released = false;
      const release = (): void => {
        if (released) return; released = true;
        if (next.write) this.writer = false; else this.readers--;
        this.drain();
      };
      next.resolve({value: undefined, release, [Symbol.dispose]: release});
      if (next.write) return;
    }
  }
}
