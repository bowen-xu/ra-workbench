import { RunError } from '@research-assistant/agent-core/runner';
/** Explicit owners replace the original Arc drop boundary. Calls and frozen
 * views retain the same physical clients, including after installed replacement. */

export class RuntimeOwnership {
  private references = 0;
  private closed = false;
  private closing: Promise<void> | undefined;
  constructor(private readonly close: () => void | Promise<void>) { }
  assertLive(): void {
    if (this.closed)
      throw new RunError('ToolUnavailable');
  }
  acquire(): () => Promise<void> {
    this.assertLive();
    this.references++;
    let released: Promise<void> | undefined;
    return () => released ??= this.release();
  }
  private release(): Promise<void> {
    this.references--;
    if (this.references !== 0)
      return Promise.resolve();
    this.closed = true;
    return this.closing ??= Promise.resolve().then(() => this.close());
  }
}
