import { randomUUID } from 'node:crypto';

export interface ParseProgress { stage: string; completedPages: number; totalPages: number }
export function isValidProgress(progress: ParseProgress): boolean {
  return ['queued', 'parsing', 'exporting', 'cancelling'].includes(progress.stage)
    && Number.isSafeInteger(progress.completedPages) && progress.completedPages >= 0
    && Number.isSafeInteger(progress.totalPages) && progress.totalPages >= 0
    && progress.completedPages <= progress.totalPages;
}

/** Request-local progress/cancellation. A shared conversion owns a separate control. */
export class ParseControl {
  readonly id = randomUUID();
  private readonly abort = new AbortController();
  private readonly cancellation: Promise<void>;
  private progress: ParseProgress = { stage: 'preparing', completedPages: 0, totalPages: 0 };
  private source?: WeakRef<ParseControl>;
  constructor() {
    this.cancellation = new Promise(resolve => this.abort.signal.addEventListener('abort', () => resolve(), { once: true }));
  }
  get signal(): AbortSignal { return this.abort.signal; }
  cancel(): void { this.abort.abort(); }
  isCancelled(): boolean { return this.abort.signal.aborted; }
  cancelled(): Promise<void> { return this.cancellation; }
  follow(source: ParseControl): void { this.source = new WeakRef(source); }
  stage(stage: string): void { this.progress.stage = stage; }
  update(progress: ParseProgress): void {
    if (!isValidProgress(progress)) return;
    this.progress = {
      completedPages: Math.max(this.progress.completedPages, progress.completedPages),
      totalPages: Math.max(this.progress.totalPages, progress.totalPages), stage: progress.stage,
    };
  }
  snapshot(): ParseProgress { return this.source?.deref()?.snapshot() ?? { ...this.progress }; }
}
