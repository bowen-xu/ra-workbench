/** Original application additions in docling-pdf/lib.rs, without replacing inference. */
export class PageWalkTimeout extends Error { constructor() { super('document timeout'); this.name = 'PageWalkTimeout'; } }
export interface PageReceiver<Page> { receive(): Promise<readonly [number, Page] | null> }
export interface DeferredPage<Page, Prepared> { index: number; page: Page; prepared: Prepared }
export function cancelled(flag: AbortSignal | null): boolean { return flag?.aborted ?? false; }
export function expired(deadline: number | null, now: () => number = () => performance.now()): boolean { return deadline !== null && now() >= deadline; }

/** A conversion snapshots the flag exactly as serial/parallel workers cloned its Arc. */
export class BufferedCancellation {
  private flag: AbortSignal | null = null;
  setCancelFlag(flag: AbortSignal | null): void { this.flag = flag; }
  checkCancelled(): void { if (cancelled(this.flag)) throw new Error('conversion cancelled'); }
  snapshot(): AbortSignal | null { return this.flag; }
  async convertOutcome<Value>(convert: (flag: AbortSignal | null) => Promise<Value>): Promise<Value> {
    this.checkCancelled(); // Before page_count / PDF decode.
    const result = await convert(this.flag);
    this.checkCancelled(); // After serial/parallel assembly, before publishing completion.
    return result;
  }
}

/** Both render_ahead producer and convert_parallel renderer use this before queue send. */
export function beforeRenderSend(deadline: number | null, cancel: AbortSignal | null, now?: () => number): void {
  if (expired(deadline, now) || cancelled(cancel)) throw new PageWalkTimeout();
}
/** render_ahead consumer breaks before processing the next buffered bitmap. */
export function stopBeforeConsume(deadline: number | null, cancel: AbortSignal | null, now?: () => number): boolean {
  return expired(deadline, now) || cancelled(cancel);
}
/** Original run_pool cancellation arm drains parked and queued pages as timeouts. */
export async function drainStoppedPool<Page, Prepared>(deferred: DeferredPage<Page, Prepared>[], receiver: PageReceiver<Page>,
  deliver: (index: number, outcome: { error: PageWalkTimeout }) => boolean | Promise<boolean>): Promise<void> {
  for (;;) {
    const item = deferred.shift(); if (!item) break;
    if (!await deliver(item.index, { error: new PageWalkTimeout() })) return;
  }
  for (;;) {
    const page = await receiver.receive(); if (!page) return;
    if (!await deliver(page[0], { error: new PageWalkTimeout() })) return;
  }
}

/** Named application hook sites required of the complete, unchanged upstream scheduler. */
export interface BufferedCancellationHooks {
  beforeDecode(): void;
  afterBufferedAssembly(): void;
  beforeSerialRenderSend(): void;
  stopBeforeSerialConsume(): boolean;
  beforeParallelRenderSend(): void;
  stopBeforePoolIteration(): boolean;
}
export function bufferedHooks(control: BufferedCancellation, deadline: number | null, now?: () => number): BufferedCancellationHooks {
  const flag = control.snapshot();
  return {
    beforeDecode: () => control.checkCancelled(), afterBufferedAssembly: () => control.checkCancelled(),
    beforeSerialRenderSend: () => beforeRenderSend(deadline, flag, now),
    stopBeforeSerialConsume: () => stopBeforeConsume(deadline, flag, now),
    beforeParallelRenderSend: () => beforeRenderSend(deadline, flag, now),
    stopBeforePoolIteration: () => stopBeforeConsume(deadline, flag, now),
  };
}
