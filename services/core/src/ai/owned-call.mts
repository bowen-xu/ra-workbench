// Node ownership of original provider/sleep futures: cancellation waits for the original operation to release.
import { CancellationSignal, type RaceOperation } from './provider/cancellation.mts';

export class OwnedCall<T> implements RaceOperation<T> {
  private readonly cancellation = new CancellationSignal();
  private pending: Promise<T> | undefined;
  private detach: (() => void) | undefined;
  constructor(private readonly operation: (cancellation: CancellationSignal) => Promise<T>) { }
  run(signal: AbortSignal): Promise<T> {
    const cancel = () => {
      void this.cancellation.cancel();
    };
    signal.addEventListener('abort', cancel, { once: true });
    this.detach = () => signal.removeEventListener('abort', cancel);
    if (signal.aborted)
      cancel();
    this.pending = this.operation(this.cancellation);
    return this.pending;
  }
  async [Symbol.asyncDispose](): Promise<void> {
    this.detach?.();
    await this.cancellation.cancel();
    if (this.pending !== undefined)
      await Promise.allSettled([this.pending]);
  }
}

export class OwnedDelay implements RaceOperation<void> {
  private timer: ReturnType<typeof setTimeout> | undefined;
  private finish: (() => void) | undefined;
  constructor(private readonly milliseconds: bigint) { }
  run(_signal: AbortSignal): Promise<void> {
    return new Promise(resolve => {
      this.finish = resolve;
      this.timer = setTimeout(resolve, Number(this.milliseconds));
    });
  }
  async [Symbol.asyncDispose](): Promise<void> {
    if (this.timer !== undefined)
      clearTimeout(this.timer);
    this.finish?.();
  }
}

export async function withTimeout<T>(milliseconds: bigint, operation: (cancellation: CancellationSignal) => Promise<T>, timeoutError: () => Error, parent?: CancellationSignal): Promise<T> {
  const cancellation = new CancellationSignal();
  let timedOut = false;
  const cancel = () => {
    void cancellation.cancel();
  };
  parent?.signal.addEventListener('abort', cancel, { once: true });
  if (parent?.isCancelled())
    cancel();
  const timer = setTimeout(() => {
    timedOut = true;
    void cancellation.cancel();
  }, Number(milliseconds));
  try {
    const result = await operation(cancellation);
    if (timedOut)
      throw timeoutError();
    return result;
  } catch (cause) {
    if (timedOut)
      throw timeoutError();
    throw cause;
  } finally {
    clearTimeout(timer);
    parent?.signal.removeEventListener('abort', cancel);
    await cancellation.cancel();
  }
}
