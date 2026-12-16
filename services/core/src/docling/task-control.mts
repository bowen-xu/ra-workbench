import { randomUUID } from 'node:crypto';
import {defineSerde} from '@research-assistant/workbench-backend-sdk/serde';

export interface ParseProgress { stage: string; completedPages: bigint; totalPages: bigint }
export const ParseProgressSerde = defineSerde<ParseProgress>({kind: 'struct', denyUnknown: false, fields: {
  stage: {shape: {kind: 'string'}}, completedPages: {shape: {kind: 'usize'}}, totalPages: {shape: {kind: 'usize'}},
}});
export function isValidProgress(progress: ParseProgress): boolean {
  return ['queued', 'loading_models', 'parsing', 'exporting', 'cancelling'].includes(progress.stage)
    && typeof progress.completedPages === 'bigint' && progress.completedPages >= 0n && progress.completedPages <= 18446744073709551615n
    && typeof progress.totalPages === 'bigint' && progress.totalPages >= 0n && progress.totalPages <= 18446744073709551615n
    && progress.completedPages <= progress.totalPages;
}

/** Request-local progress/cancellation. A shared conversion owns a separate control. */
export class ParseControl {
  readonly id = randomUUID();
  private readonly abort = new AbortController();
  private readonly cancellation: Promise<void>;
  private progress: ParseProgress = { stage: 'preparing', completedPages: 0n, totalPages: 0n };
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
      completedPages: this.progress.completedPages > progress.completedPages ? this.progress.completedPages : progress.completedPages,
      totalPages: this.progress.totalPages > progress.totalPages ? this.progress.totalPages : progress.totalPages, stage: progress.stage,
    };
  }
  snapshot(): ParseProgress { return this.source?.deref()?.snapshot() ?? { ...this.progress }; }
}
