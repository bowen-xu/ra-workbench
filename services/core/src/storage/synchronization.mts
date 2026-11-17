/** Owned asynchronous locks: waits yield to Node while their guards retain order. */
export interface Lease<Value> {readonly value: Value; release(): void;}
export class AsyncMutex<Value> {
  private tail: Promise<void> = Promise.resolve();
  constructor(private readonly value: Value) {}
  async acquire(): Promise<Lease<Value>> {
    let unlock: (() => void) | undefined;
    const held = new Promise<void>(resolve => {unlock = resolve;});
    const previous = this.tail; this.tail = previous.then(() => held);
    await previous;
    let released = false;
    return {value: this.value, release() {if (!released) {released = true; unlock?.();}}};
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
      next.resolve({value: undefined, release: () => {
        if (released) return; released = true;
        if (next.write) this.writer = false; else this.readers--;
        this.drain();
      }});
      if (next.write) return;
    }
  }
}
