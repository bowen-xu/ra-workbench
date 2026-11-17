export interface LogIoSnapshot {readonly writeCalls: bigint; readonly writeBytes: bigint; readonly writeErrors: bigint; readonly syncCalls: bigint; readonly syncErrors: bigint;}
/** Actual delegated I/O attempts and successful returned bytes; never device traffic. */
export class LogIoCounters {
  private readonly counters = {writeCalls: 0n, writeBytes: 0n, writeErrors: 0n, syncCalls: 0n, syncErrors: 0n};
  snapshot(): LogIoSnapshot {return {...this.counters};}
  async write(action: () => Promise<number>): Promise<number> {
    this.counters.writeCalls++;
    try {const count = await action(); this.counters.writeBytes += BigInt(count); return count;}
    catch (cause) {this.counters.writeErrors++; throw cause;}
  }
  async sync(action: () => Promise<void>): Promise<void> {
    this.counters.syncCalls++;
    try {await action();} catch (cause) {this.counters.syncErrors++; throw cause;}
  }
}
