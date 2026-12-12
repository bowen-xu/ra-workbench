// Original single driver task owns draining between calls. Observation cancellation never cancels the process.
import { ProcessError, type ProcessSpec, type PipeInput, type PtyInput } from '../process.mts';
import { SupervisedProcess, type ProcessLimits, type ProcessOutcome } from './supervised.mts';
import { processControl, ProcessControl, type ProcessSnapshot } from './control.mts';
import type { TerminalSize } from './pty.mts';

export type ProcessPoll = {
  kind: 'running';
  snapshot: ProcessSnapshot;
} | {
  kind: 'finished';
  outcome: ProcessOutcome;
};

export interface ProcessRetention {
  release(outcome: ProcessOutcome): void | Promise<void>;
  [Symbol.asyncDispose]?(): Promise<void>;
}

export class ProcessCancellation {
  constructor(private readonly state: {
    send: (() => void) | null;
  }) { }
  clone() {
    return new ProcessCancellation(this.state);
  }
  cancel() {
    const send = this.state.send;
    this.state.send = null;
    send?.();
  }
}
type DriverResult = {
  ok: true;
  outcome: ProcessOutcome;
} | {
  ok: false;
  error: unknown;
};

export class ProcessSession implements Disposable {
  private kind: 'running' | 'finished' | 'failed' = 'running';
  private outcome: ProcessOutcome | null = null;
  private done = false;
  private constructor(private readonly driver: Promise<DriverResult>, private readonly input: PipeInput | PtyInput, private readonly control: ProcessControl, private readonly cancelOwner: ProcessCancellation) {
    void driver.then(() => {
      this.done = true;
    });
  }
  static spawn(spec: ProcessSpec, limits: ProcessLimits) {
    const [process, input] = SupervisedProcess.spawn(spec, limits);
    return ProcessSession.start(process, input, null);
  }
  static spawnTerminal(spec: ProcessSpec, size: TerminalSize, limits: ProcessLimits) {
    const [process, input] = SupervisedProcess.spawnTerminal(spec, size, limits);
    return ProcessSession.start(process, input, null);
  }
  static spawnRetained(spec: ProcessSpec, limits: ProcessLimits, terminal: TerminalSize | null, retention: ProcessRetention) {
    const [process, input] = terminal === null ? SupervisedProcess.spawn(spec, limits) : SupervisedProcess.spawnTerminal(spec, terminal, limits);
    return ProcessSession.start(process, input, retention);
  }
  private static start(process: SupervisedProcess, input: PipeInput | PtyInput, retention: ProcessRetention | null) {
    const [control, commands] = processControl();
    let send!: (() => void);
    const cancellation = new Promise<void>(resolve => {
      send = resolve;
    });
    const cancel = new ProcessCancellation({ send });
    const driver = process.finishControlled(cancellation, commands).then(async (outcome) => {
      if (retention) {
        try {
          await retention.release(outcome);
        } catch (cause) {
          if (cause instanceof ProcessError) {
            outcome.resourceError = cause;
          } else {
            throw new ProcessError('ResourceRelease');
          }
        }
      }
      return { ok: true as const, outcome };
    }).catch(error => ({ ok: false as const, error }));
    return new ProcessSession(driver, input, control, cancel);
  }
  async write(bytes: Uint8Array, signal?: AbortSignal) {
    if (this.kind !== 'running' || this.done)
      throw new ProcessError('Io', 'BrokenPipe');
    return this.input.write(bytes, signal);
  }
  closeInput() {
    this.input.close();
  }
  interrupt() {
    return this.control.interrupt();
  }
  resize(size: TerminalSize) {
    return this.control.resize(size);
  }
  async poll(intervalMs: number, signal?: AbortSignal): Promise<ProcessPoll> {
    if (intervalMs > 60000 || intervalMs < 0)
      throw new ProcessError('Invalid');
    signal?.throwIfAborted();
    if (this.kind !== 'running')
      return { kind: 'finished', outcome: await this.finish() };
    let abort: (() => void) | undefined;
    const cancelled = new Promise<never>((_resolve, reject) => {
      abort = () => reject(signal?.reason);
      signal?.addEventListener('abort', abort, { once: true });
      if (signal?.aborted)
        abort();
    });
    try {
      let timer: ReturnType<typeof setTimeout> | undefined;
      try {
        const result = await Promise.race([this.driver, new Promise<null>(resolve => {
            timer = setTimeout(() => resolve(null), intervalMs);
          }), cancelled]);
        if (result !== null) {
          this.record(result);
          return { kind: 'finished', outcome: await this.finish() };
        }
      } finally {
        if (timer)
          clearTimeout(timer);
      }
      if (this.kind === 'running') {
        const snapshot = this.control.snapshot().then(snapshot => ({ kind: 'snapshot' as const, snapshot }), () => ({ kind: 'closed' as const }));
        const result = await Promise.race([this.driver, snapshot, cancelled]);
        if ('kind' in result && result.kind === 'snapshot') {
          return { kind: 'running', snapshot: result.snapshot };
        }
        if (!('kind' in result))
          this.record(result);
      }
      if (this.kind === 'running') {
        this.record(await Promise.race([this.driver, cancelled]));
      }
      return { kind: 'finished', outcome: await this.finish() };
    } finally {
      if (abort)
        signal?.removeEventListener('abort', abort);
    }
  }
  private record(result: DriverResult) {
    if (result.ok) {
      this.kind = 'finished';
      this.outcome = result.outcome;
    } else {
      this.kind = 'failed';
    }
    this.cancelOwner.cancel();
    this.closeInput();
  }
  async finish() {
    if (this.kind === 'running')
      this.record(await this.driver);
    if (this.kind === 'finished' && this.outcome !== null)
      return this.outcome;
    throw new ProcessError('Io', 'Other');
  }
  cancellation() {
    return this.cancelOwner.clone();
  }
  safelyFinished() {
    return this.kind === 'finished' && this.outcome !== null && this.outcome.drained && this.outcome.resourceError === null;
  }
  cancel() {
    this.cancelOwner.cancel();
  }
  shutdown() {
    this.cancel();
    return this.finish();
  }
  [Symbol.dispose]() {
    this.cancel();
  }
}
