export interface LogIoSnapshot {readonly writeCalls: bigint; readonly writeBytes: bigint; readonly writeErrors: bigint; readonly syncCalls: bigint; readonly syncErrors: bigint;}
/** Actual delegated I/O attempts and successful returned bytes; never device traffic. */
export class LogIoCounters {
  private readonly counters: BigUint64Array;
  /** The same five atomic counters may be borrowed by the actual I/O worker.
   * Sharing does not transfer log ownership or measure device traffic. */
  constructor(private readonly state = new SharedArrayBuffer(40)) {
    if (!(state instanceof SharedArrayBuffer) || state.byteLength !== 40) throw new TypeError('LOG_IO_COUNTERS_INVALID');
    this.counters = new BigUint64Array(state);
  }
  sharedState(): SharedArrayBuffer {return this.state;}
  snapshot(): LogIoSnapshot {
    const [writeCalls, writeBytes, writeErrors, syncCalls, syncErrors] = Array.from({length: 5}, (_, index) => Atomics.load(this.counters, index));
    return {writeCalls: writeCalls!, writeBytes: writeBytes!, writeErrors: writeErrors!, syncCalls: syncCalls!, syncErrors: syncErrors!};
  }
  /** Low-level adapter hooks for physical owners that classify panic paths
   * separately from recoverable I/O errors. */
  recordWriteAttempt(): void {Atomics.add(this.counters, 0, 1n);}
  recordWriteBytes(count: number): void {Atomics.add(this.counters, 1, BigInt(count));}
  recordWriteError(): void {Atomics.add(this.counters, 2, 1n);}
  recordSyncAttempt(): void {Atomics.add(this.counters, 3, 1n);}
  recordSyncError(): void {Atomics.add(this.counters, 4, 1n);}
  syncFrom(snapshot: LogIoSnapshot): void {
    Atomics.store(this.counters, 0, snapshot.writeCalls);
    Atomics.store(this.counters, 1, snapshot.writeBytes);
    Atomics.store(this.counters, 2, snapshot.writeErrors);
    Atomics.store(this.counters, 3, snapshot.syncCalls);
    Atomics.store(this.counters, 4, snapshot.syncErrors);
  }
  async write(action: () => Promise<number>): Promise<number> {
    Atomics.add(this.counters, 0, 1n);
    try {const count = await action(); Atomics.add(this.counters, 1, BigInt(count)); return count;}
    catch (cause) {Atomics.add(this.counters, 2, 1n); throw cause;}
  }
  async sync(action: () => Promise<void>): Promise<void> {
    Atomics.add(this.counters, 3, 1n);
    try {await action();} catch (cause) {Atomics.add(this.counters, 4, 1n); throw cause;}
  }
}
