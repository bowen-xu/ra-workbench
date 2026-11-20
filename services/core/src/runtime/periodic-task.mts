import {setTimeout as delay} from 'node:timers/promises';

/** Node lifetime of an original runtime-owned recurring task. Stopping cancels
 * the next timer, while an accepted action completes before its owner returns. */
export class PeriodicTask implements AsyncDisposable {
  private readonly stop = new AbortController();
  readonly promise: Promise<void>;
  constructor(private readonly action: () => Promise<void>, private readonly intervalMs: number) {
    if (!Number.isFinite(intervalMs) || intervalMs <= 0) throw new RangeError('PERIODIC_TASK_INTERVAL_INVALID');
    this.promise = this.run();
    // The application owner joins the same result during disposal.
    this.promise.catch(() => undefined);
  }
  private async run(): Promise<void> {
    while (!this.stop.signal.aborted) {
      await this.action();
      if (this.stop.signal.aborted) return;
      try {await delay(this.intervalMs, undefined, {signal: this.stop.signal});}
      catch (cause) {if (!this.stop.signal.aborted) throw cause;}
    }
  }
  [Symbol.asyncDispose](): Promise<void> {this.stop.abort(); return this.promise;}
}
