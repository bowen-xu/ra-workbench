/** Owned asynchronous locks: waits yield to Node while their guards retain order. */
export interface Lease<Value> extends Disposable {readonly value: Value; release(): void;}
export class AsyncMutex<Value> {
  private tail: Promise<void> = Promise.resolve();
  private reservations = 0;
  constructor(private readonly value: Value) {}
  async acquire(): Promise<Lease<Value>> {
    const {previous, lease} = this.reserve();
    await previous;
    return lease;
  }
  tryAcquire(): Lease<Value> | null {
    if (this.reservations !== 0) return null;
    return this.reserve().lease;
  }
  private reserve(): {previous: Promise<void>; lease: Lease<Value>} {
    this.reservations++;
    let unlock: (() => void) | undefined;
    const held = new Promise<void>(resolve => {unlock = resolve;});
    const previous = this.tail; this.tail = previous.then(() => held);
    let released = false;
    const release = (): void => {if (!released) {released = true; this.reservations--; unlock?.();}};
    return {previous, lease: {value: this.value, release, [Symbol.dispose]: release}};
  }
  async run<Result>(action: (value: Value) => Promise<Result>): Promise<Result> {
    const lease = await this.acquire(); try {return await action(lease.value);} finally {lease.release();}
  }
}

export class AsyncRwLock {
  private readers = 0;
  private writer = false;
  private readonly pending: {write: boolean; resolve(lease: Lease<void>): void}[] = [];
  read(): Promise<Lease<void>> {return this.acquire(false);}
  write(): Promise<Lease<void>> {return this.acquire(true);}
  private acquire(write: boolean): Promise<Lease<void>> {
    return new Promise(resolve => {this.pending.push({write, resolve}); this.drain();});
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
