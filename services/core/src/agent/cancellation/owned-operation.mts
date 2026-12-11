// Node ownership adapter for original Rust Future drop: cancel actual I/O, then join it.
import type { RaceOperation } from '../../ai/provider/cancellation.mts';

type State<T> = {
  kind: 'pending';
} | {
  kind: 'failed';
} | {
  kind: 'completed';
  value: T;
};

export class OwnedOperation<T> implements RaceOperation<T> {
  private readonly controller = new AbortController();
  private parent: AbortSignal | null = null;
  private running: Promise<T> | null = null;
  private state: State<T> = { kind: 'pending' };
  private disposal: Promise<void> | null = null;
  constructor(private readonly action: (signal: AbortSignal) => Promise<T>, private readonly releaseCanceledValue: ((value: T) => PromiseLike<void>) | null = null) { }
  run(signal: AbortSignal): Promise<T> {
    if (this.disposal !== null)
      throw new TypeError('disposed operation cannot start');
    if (this.running !== null)
      throw new TypeError('owned operation may only run once');
    this.parent = signal;
    const bound = AbortSignal.any([signal, this.controller.signal]);
    this.running = Promise.resolve().then(() => {
      bound.throwIfAborted();
      return this.action(bound);
    }).then(value => {
      this.state = { kind: 'completed', value };
      return value;
    }, cause => {
      this.state = { kind: 'failed' };
      throw cause;
    });
    return this.running;
  }
  [Symbol.asyncDispose](): Promise<void> {
    return this.disposal ??= this.dispose();
  }
  private async dispose(): Promise<void> {
    if (this.state.kind === 'pending')
      this.controller.abort();
    if (this.running !== null) {
      try {
        await this.running;
      } catch { /* The operation's original error remains with its awaiting owner. */
        /* The operation's original error remains with its awaiting owner. */
      }
    }
    if ((this.controller.signal.aborted || this.parent?.aborted === true) && this.state.kind === 'completed') {
      await this.releaseCanceledValue?.(this.state.value);
    }
  }
}
