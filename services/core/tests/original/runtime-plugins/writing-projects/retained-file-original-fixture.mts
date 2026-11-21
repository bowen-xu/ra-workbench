/** Original broadcast gate; SQL callbacks wait on Node's event loop through the real worker bridge. */
import {Notify} from '../../agent/cancellation-source-child-original/notify.mts';
export class Gate {
  private open = false;
  private readonly changed = new Notify();
  async wait(signal?: AbortSignal): Promise<void> {
    signal?.throwIfAborted();
    if (!this.open) await this.changed.notified(signal);
  }
  releaseAll(): void {this.open = true; this.changed.notifyWaiters();}
}
