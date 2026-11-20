export interface DevelopmentApplication {
  readonly exited: Promise<number>;
  requestQuit(): Promise<void>;
}
interface DevelopmentOperations<T> {
  build(): Promise<T>;
  launch(generation: T): Promise<DevelopmentApplication>;
  discard(generation: T): Promise<void>;
  report(cause: unknown): void;
}

/** Coalesce edits around a real save-gated exit. Failed builds retain the current
 * application; there is no forced shutdown or timeout-based handoff. */
export class DesktopDevelopmentSupervisor<T> {
  private revision = 0;
  private stopped = false;
  private active: {generation: T; application: DevelopmentApplication} | undefined;
  private work: Promise<void> | undefined;
  private closing: Promise<void> | undefined;
  private readonly operations: DevelopmentOperations<T>;
  constructor(operations: DevelopmentOperations<T>) {this.operations = operations;}
  rebuild(): void {
    if (this.stopped) return;
    this.revision++;
    if (this.work === undefined) this.schedule();
  }
  idle(): Promise<void> {return this.work ?? Promise.resolve();}
  private schedule(): void {
    const operation = this.reconcile(); this.work = operation;
    const clear = () => {if (this.work === operation) this.work = undefined;};
    void operation.then(clear, cause => {clear(); this.operations.report(cause);});
  }
  private async reconcile(): Promise<void> {
    let completed = -1;
    while (!this.stopped && completed !== this.revision) {
      completed = this.revision;
      let generation: T;
      try {generation = await this.operations.build();}
      catch (cause) {this.operations.report(cause); continue;}
      if (this.stopped || completed !== this.revision) {await this.operations.discard(generation); continue;}
      if (this.active !== undefined) {
        const previous = this.active;
        try {
          await previous.application.requestQuit();
          const code = await previous.application.exited;
          this.active = undefined;
          if (code !== 0) throw new Error('DESKTOP_DEV_PREVIOUS_EXIT_FAILED: ' + code);
          await this.operations.discard(previous.generation);
        } catch (cause) {await this.operations.discard(generation); this.operations.report(cause); continue;}
      }
      if (this.stopped || completed !== this.revision) {await this.operations.discard(generation); continue;}
      try {this.active = {generation, application: await this.operations.launch(generation)};}
      catch (cause) {this.operations.report(cause); await this.operations.discard(generation);}
    }
  }
  close(): Promise<void> {
    if (this.closing === undefined) {
      const operation = this.finish(); this.closing = operation;
      void operation.catch(() => {if (this.closing === operation) this.closing = undefined;});
    }
    return this.closing;
  }
  private async finish(): Promise<void> {
    this.stopped = true;
    await this.work;
    if (this.active === undefined) return;
    const current = this.active;
    await current.application.requestQuit();
    const code = await current.application.exited;
    this.active = undefined;
    if (code !== 0) throw new Error('DESKTOP_DEV_EXIT_FAILED: ' + code);
    await this.operations.discard(current.generation);
  }
}
