/** Original lease tests use real Core permits and the existing Node task observer.
 * Only test scheduling/channel/semaphore controls live here; imports remain Core-owned. */
import {ConnectionPermit} from '../../../src/browser-connector/server.mts';
import {deadline} from '../../../src/runtime-plugins/native/owned-task.mts';
import {createConcurrency} from '../runtime-plugins/writing-projects/concurrency-original-node.mts';

const tasks = createConcurrency();

function channel<T>() {
  const values: {value: T}[] = [];
  let waiting: {resolve(value: T): void; cancel(): void} | undefined;
  const tryReceive = (): {kind: 'empty'} | {kind: 'value'; value: T} => {
    const next = values.shift();
    return next === undefined ? {kind: 'empty'} : {kind: 'value', value: next.value};
  };
  return [{send(value: T): void {
    if (waiting === undefined) {values.push({value}); return;}
    const receiver = waiting; waiting = undefined; receiver.cancel(); receiver.resolve(value);
  }}, {tryReceive, receive(milliseconds: number): Promise<T> {
    const next = tryReceive();
    if (next.kind === 'value') return Promise.resolve(next.value);
    if (waiting !== undefined) return Promise.reject(new Error('BROWSER_TEST_CHANNEL_RECEIVER_BUSY'));
    return deadline(milliseconds, signal => new Promise<T>((resolve, reject) => {
      const cancel = (): void => {signal.removeEventListener('abort', abort);};
      const abort = (): void => {waiting = undefined; cancel(); reject(signal.reason);};
      waiting = {resolve, cancel}; signal.addEventListener('abort', abort, {once: true});
      if (signal.aborted) abort();
    }));
  }}] as const;
}

class Semaphore {
  private available: number;
  private readonly waiting: (() => void)[] = [];
  constructor(permits: number) {
    if (!Number.isSafeInteger(permits) || permits < 0) throw new Error('BROWSER_TEST_PERMITS_INVALID');
    this.available = permits;
  }
  private release = (): void => {
    const next = this.waiting.shift();
    if (next === undefined) this.available++; else next();
  };
  tryAcquireOwned(): ConnectionPermit {
    if (this.available === 0) throw new Error('BROWSER_TEST_NO_PERMIT');
    this.available--;
    return new ConnectionPermit(this.release);
  }
  async acquire(): Promise<Disposable> {
    if (this.available > 0) this.available--;
    else await new Promise<void>(resolve => this.waiting.push(resolve));
    const permit = new ConnectionPermit(this.release);
    return {[Symbol.dispose]: () => permit.release()};
  }
  availablePermits(): number {return this.available;}
}

export const originalConcurrency = {
  channel,
  spawn: <T,>(operation: () => T | Promise<T>) => tasks.spawnBlocking(operation),
  future: <T,>(operation: (signal: AbortSignal) => Promise<T>) => tasks.spawn(operation),
  semaphore: (permits: number) => new Semaphore(permits),
  isCancelled: tasks.isCancelled,
  timeout: tasks.timeout,
};
