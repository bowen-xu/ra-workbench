// Original core/ai/provider/cancellation.rs, Workbench c54f796.
import {AsyncMutex} from '../../storage/synchronization.mts';
export class Cancelled extends Error {constructor() {super('cancelled'); this.name = 'Cancelled';}}
export type Outcome<T> = {readonly ok: true; readonly value: T} | {readonly ok: false; readonly error: Cancelled};
/** Async Rust Future destruction is retained as an explicitly owned operation. */
export interface RaceOperation<T> extends AsyncDisposable {run(signal: AbortSignal): Promise<T>}
export class CancellationSignal {
  private readonly controller = new AbortController();
  private readonly commitGate = new AsyncMutex(undefined);
  get signal(): AbortSignal {return this.controller.signal;}
  async cancel(): Promise<void> {await this.commitGate.run(async () => {this.controller.abort();});}
  isCancelled(): boolean {return this.controller.signal.aborted;}
  async commitIfActive<T>(commit: () => T | Promise<T>): Promise<Outcome<T>> {
    return this.commitGate.run(async () => {
      if (this.isCancelled()) return {ok: false, error: new Cancelled()};
      return {ok: true, value: await commit()};
    });
  }
  cancelled(): Promise<void> {
    if (this.isCancelled()) return Promise.resolve();
    return new Promise(resolve => this.controller.signal.addEventListener('abort', () => resolve(), {once: true}));
  }
  async race<T>(operation: RaceOperation<T>): Promise<Outcome<T>> {
    let notify: (() => void) | undefined;
    const cancellation = new Promise<Outcome<T>>(resolve => {notify = () => resolve({ok: false, error: new Cancelled()});});
    const signal = this.controller.signal; signal.addEventListener('abort', notify, {once: true});
    try {
      if (this.isCancelled()) return {ok: false, error: new Cancelled()};
      const completed = operation.run(signal).then(value => ({ok: true, value}) as const);
      try {const result = await Promise.race([cancellation, completed]); return this.isCancelled() ? {ok: false, error: new Cancelled()} : result;}
      catch (cause) {if (this.isCancelled()) return {ok: false, error: new Cancelled()}; throw cause;}
    } finally {signal.removeEventListener('abort', notify); await operation[Symbol.asyncDispose]();}
  }
}
