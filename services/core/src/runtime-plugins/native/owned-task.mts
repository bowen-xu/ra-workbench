// Node ownership boundary for the original retained JoinHandle and Tokio deadline.
export class NativeWaitTimeout extends Error {constructor() {super('native wait elapsed'); this.name = 'NativeWaitTimeout';}}
export function waitOwned<T>(pending: Promise<T>, signal?: AbortSignal): Promise<T> {
  if (signal === undefined) return pending;
  return new Promise((resolve, reject) => {
    const cancel = () => {signal.removeEventListener('abort', cancel); reject(signal.reason);};
    signal.addEventListener('abort', cancel, {once: true});
    if (signal.aborted) {cancel(); return;}
    pending.then(value => {signal.removeEventListener('abort', cancel); resolve(value);}, cause => {signal.removeEventListener('abort', cancel); reject(cause);});
  });
}
export async function deadline<T>(waitMs: number, action: (signal: AbortSignal) => Promise<T>, outer?: AbortSignal): Promise<T> {
  const controller = new AbortController(), end = performance.now() + waitMs, reason = new NativeWaitTimeout();
  const timer = setTimeout(() => controller.abort(reason), waitMs), signal = outer === undefined ? controller.signal : AbortSignal.any([outer, controller.signal]);
  try {const value = await action(signal); if (outer?.aborted) throw outer.reason; if (performance.now() > end) throw reason; return value;}
  finally {clearTimeout(timer);}
}
/** The host retains this owner while a request waiter stops waiting. */
export class OwnedTask<T> {
  readonly promise: Promise<T>;
  private aborted = false;
  private claimed = false;
  private resolved = false;
  private released = false;
  private result: T | undefined;
  private cleanup: Promise<void> = Promise.resolve();
  constructor(action: () => Promise<T>, private readonly abandon?: (value: T) => Promise<void>, private readonly cleanupFailure?: (cause: unknown) => void) {
    this.promise = Promise.resolve().then(async () => {
      if (this.aborted) throw new Error('native task cancelled before start');
      const value = await action(); this.result = value; this.resolved = true;
      if (this.aborted) await this.releaseResult(); return value;
    });
    // A retained task may settle while its waiter is cancelled; the owning host
    // still observes it during finishInput/finishPayloadRead.
    this.promise.catch(() => undefined);
  }
  async take(signal?: AbortSignal): Promise<T> {const value = await waitOwned(this.promise, signal); this.claimed = true; return value;}
  abort(): void {this.aborted = true; if (this.resolved) this.cleanup = this.releaseResult();}
  private async releaseResult(): Promise<void> {
    if (this.claimed || this.released || !this.resolved) return; this.released = true;
    try {await this.abandon?.(this.result as T);} catch (cause) {this.cleanupFailure?.(cause);}
  }
  async settle(): Promise<void> {await Promise.allSettled([this.promise, this.cleanup]);}
}
