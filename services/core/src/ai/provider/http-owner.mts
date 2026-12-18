// Node ownership adapter for the original reqwest send/body Future lifetimes.
import type { RaceOperation } from './cancellation.mts';
import { outboundFetch } from './system-proxy.mts';

export class HttpExchange implements AsyncDisposable {
  private readonly controller = new AbortController();
  private readonly timer: ReturnType<typeof setTimeout>;
  private response: Response | undefined;
  timedOut = false;
  constructor(timeoutMs: bigint) {
    this.timer = setTimeout(() => {
      this.timedOut = true;
      this.controller.abort();
    }, Number(timeoutMs));
  }
  stage<T>(action: (signal: AbortSignal) => Promise<T>): RaceOperation<T> {
    let pending: Promise<T> | undefined;
    let completed = false;
    return {
      run: signal => {
        pending = action(AbortSignal.any([signal, this.controller.signal]));
        return pending.finally(() => {
          completed = true;
        });
      },
      [Symbol.asyncDispose]: async () => {
        if (!completed && pending !== undefined) {
          this.controller.abort();
          await Promise.allSettled([pending]);
        }
      },
    };
  }
  send(request: Request, wire?: (request: Request) => Promise<Response>): RaceOperation<Response> {
    return this.stage(async (signal) => {
      const owned = new Request(request, { signal });
      this.response = await (wire === undefined ? outboundFetch(owned) : wire(owned));
      return this.response;
    });
  }
  bytes(response: Response): RaceOperation<Uint8Array> {
    return this.stage(async () => new Uint8Array(await response.arrayBuffer()));
  }
  async [Symbol.asyncDispose](): Promise<void> {
    clearTimeout(this.timer);
    this.controller.abort();
    try {
      await this.response?.body?.cancel();
    } catch { /* Consumed or already failed response has no remaining body owner. */ }
  }
}
