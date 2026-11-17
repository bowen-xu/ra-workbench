// Original core/runtime_plugins/native/retirement.rs, Workbench c54f796.
import type {NativeHostError} from './diagnostics.mts';
export interface CleanupFence {value: boolean}
export class CleanupGuard implements Disposable {
  private completed = false;
  constructor(private readonly cleanupFailed: CleanupFence) {}
  finish(error: NativeHostError | null): void {if (error?.cleanupError !== null && error?.cleanupError !== undefined) this.cleanupFailed.value = true; this.completed = true;}
  [Symbol.dispose](): void {if (!this.completed) this.cleanupFailed.value = true;}
}
