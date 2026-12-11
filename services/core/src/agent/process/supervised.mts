import { setImmediate as yieldToIo } from 'node:timers/promises';
// Original bounded supervisor. Output reads are owned across control/timer races; none are discarded and restarted.
import { performance } from 'node:perf_hooks';
import { ProcessError, OutputStream, type ProcessSpec, type ProcessExit, type RetainedOutput, type PipeInput, type PtyInput } from '../process.mts';
import { PipeProcess } from './pipe.mts';
import { PtyProcess, type TerminalSize } from './pty.mts';
import { HeadTailBuffer } from './output.mts';
import { Transport, type TransportOutput } from './transport.mts';
import type { ProcessCommands } from './control.mts';
import type { ProcessRetention } from './session.mts';

export interface ProcessLimits {
  retainedBytes: number;
  executionTimeout: number;
  drainTimeout: number;
}

export function validateProcessLimits(limits: ProcessLimits) {
  if (!Number.isSafeInteger(limits.retainedBytes) || limits.retainedBytes < 0 || limits.retainedBytes > 16 * 1024 * 1024 || limits.executionTimeout <= 0 || limits.executionTimeout > 24 * 60 * 60 * 1000 || limits.drainTimeout <= 0 || limits.drainTimeout > 60000) {
    throw new ProcessError('Invalid');
  }
}
export const StopReason = {
  Completed: 'completed',
  Cancelled: 'cancelled',
  Deadline: 'deadline',
  IoFailure: 'ioFailure',
} as const;
export type StopReason = typeof StopReason[keyof typeof StopReason];

export interface ProcessOutcome {
  reason: StopReason;
  exit: ProcessExit | null;
  drained: boolean;
  stdout: RetainedOutput;
  stderr: RetainedOutput;
  terminal: RetainedOutput | null;
  error: ProcessError | null;
  resourceError: ProcessError | null;
}

export class SupervisedProcess implements AsyncDisposable {
  private disposal: Promise<void> | undefined;
  private retention: ProcessRetention | null = null;
  private constructor(private readonly process: Transport, private readonly deadline: number, private readonly drainTimeout: number, private readonly stdout: HeadTailBuffer, private readonly stderr: HeadTailBuffer, private readonly terminal: HeadTailBuffer | null) { }
  static spawn(spec: ProcessSpec, limits: ProcessLimits): readonly [SupervisedProcess, PipeInput] {
    validateProcessLimits(limits);
    const deadline = performance.now() + limits.executionTimeout;
    const [process, input] = PipeProcess.spawn(spec);
    return [
      new SupervisedProcess(new Transport(process, 'pipe'), deadline, limits.drainTimeout, new HeadTailBuffer(Math.floor(limits.retainedBytes / 2)), new HeadTailBuffer(limits.retainedBytes - Math.floor(limits.retainedBytes / 2)), null),
      input,
    ];
  }
  static spawnTerminal(spec: ProcessSpec, size: TerminalSize, limits: ProcessLimits): readonly [SupervisedProcess, PtyInput] {
    validateProcessLimits(limits);
    const deadline = performance.now() + limits.executionTimeout;
    const [process, input] = PtyProcess.spawn(spec, size);
    return [
      new SupervisedProcess(new Transport(process, 'terminal'), deadline, limits.drainTimeout, new HeadTailBuffer(0), new HeadTailBuffer(0), new HeadTailBuffer(limits.retainedBytes)),
      input,
    ];
  }
  finish(cancel: Promise<void>) {
    return this.finishRetained(cancel, null);
  }
  finishControlled(cancel: Promise<void>, commands: ProcessCommands) {
    return this.finishRetained(cancel, commands);
  }
  retain(retention: ProcessRetention) {
    this.retention = retention;
    return this;
  }
  // Raw Rust field drop closes the transport and retention without inventing an exit outcome.
  [Symbol.asyncDispose](): Promise<void> {
    return this.disposal ??= (async () => {
      const retention = this.retention;
      this.retention = null;
      try {
        this.process[Symbol.dispose]();
      } finally {
        await retention?.[Symbol.asyncDispose]?.();
      }
    })();
  }
  private async finishRetained(cancel: Promise<void>, commands: ProcessCommands | null) {
    const retention = this.retention;
    this.retention = null;
    await using retained = { async [Symbol.asyncDispose]() {
        await retention?.[Symbol.asyncDispose]?.();
      } };
    let outcome = await this.run(cancel, commands);
    if (retention) {
      try {
        try {
          await retention.release(outcome);
        } catch (cause) {
          outcome.resourceError = cause instanceof ProcessError ? cause : new ProcessError('ResourceRelease');
        }
      } catch {
        outcome = {
          reason: StopReason.IoFailure,
          exit: null,
          drained: false,
          stdout: new HeadTailBuffer(0).finish(),
          stderr: new HeadTailBuffer(0).finish(),
          terminal: null,
          error: null,
          resourceError: new ProcessError('ResourceRelease'),
        };
      }
    }
    return outcome;
  }
  private async run(cancel: Promise<void>, commands: ProcessCommands | null): Promise<ProcessOutcome> {
    let reason: StopReason = StopReason.Completed;
    let stopping = false;
    let error: ProcessError | null = null;
    let drained = false;
    let deadline = this.deadline;
    let output: Promise<{
      kind: 'output';
      value: TransportOutput | null;
    } | {
      kind: 'error';
      error: unknown;
    }> | null = null;
    const reading = new AbortController();
    const cancelled = cancel.then(() => ({ kind: 'cancel' as const }));
    const terminate = () => {
      try {
        this.process.terminate();
      } catch (cause) {
        error = cause instanceof ProcessError ? cause : ProcessError.fromIo(cause);
      }
    };
    try {
      for (;;) {
        await yieldToIo();
        if (performance.now() >= deadline) {
          if (stopping)
            break;
          reason = StopReason.Deadline;
          stopping = true;
          deadline = performance.now() + this.drainTimeout;
          terminate();
          continue;
        }
        output ??= this.process.nextOutput(reading.signal).then(value => ({ kind: 'output' as const, value }), error => ({ kind: 'error' as const, error }));
        let timer: ReturnType<typeof setTimeout> | undefined;
        const waiting = new AbortController();
        const events: Promise<{
          kind: 'output';
          value: TransportOutput | null;
        } | {
          kind: 'error';
          error: unknown;
        } | {
          kind: 'deadline';
        } | {
          kind: 'cancel';
        } | {
          kind: 'control';
        }>[] = [
          output,
          new Promise<{
            kind: 'deadline';
          }>(resolve => {
            timer = setTimeout(() => resolve({ kind: 'deadline' }), Math.max(0, deadline - performance.now()));
          }),
        ];
        if (!stopping)
          events.push(cancelled);
        if (commands) {
          events.push(commands.ready(waiting.signal).then(() => ({ kind: 'control' as const })));
        }
        let event;
        try {
          event = await Promise.race(events);
        } finally {
          if (timer)
            clearTimeout(timer);
          waiting.abort();
        }
        if (event.kind === 'deadline' || event.kind === 'cancel') {
          if (event.kind === 'deadline' && stopping)
            break;
          reason = event.kind === 'cancel' ? StopReason.Cancelled : StopReason.Deadline;
          stopping = true;
          deadline = performance.now() + this.drainTimeout;
          terminate();
          continue;
        }
        if (event.kind === 'control') {
          const request = commands!.take();
          if (request) {
            try {
              if (request.kind === 'snapshot') {
                request.resolve({
                  exit: this.process.exit(),
                  stdout: this.stdout.snapshot(),
                  stderr: this.stderr.snapshot(),
                  terminal: this.terminal?.snapshot() ?? null,
                });
              } else if (request.kind === 'interrupt') {
                this.process.interrupt();
                request.resolve();
              } else {
                this.process.resize(request.size);
                request.resolve();
              }
            } catch (cause) {
              request.reject(cause);
            }
          }
          if (commands!.isClosed())
            commands = null;
          continue;
        }
        output = null;
        if (event.kind === 'error') {
          if (!stopping)
            reason = StopReason.IoFailure;
          error = event.error instanceof ProcessError ? event.error : ProcessError.fromIo(event.error);
          try {
            this.process.terminate();
          } catch { }
          break;
        }
        if (event.value === null) {
          drained = true;
          break;
        }
        if (event.value.kind === 'pipe') {
          if (event.value.chunk.stream === OutputStream.Stdout) {
            this.stdout.push(event.value.chunk.bytes);
          } else {
            this.stderr.push(event.value.chunk.bytes);
          }
        } else {
          if (!this.terminal) {
            reason = StopReason.IoFailure;
            error = new ProcessError('Invalid');
            try {
              this.process.terminate();
            } catch { }
            break;
          }
          this.terminal.push(event.value.bytes);
        }
      }
      return {
        reason,
        exit: this.process.exit(),
        drained,
        stdout: this.stdout.finish(),
        stderr: this.stderr.finish(),
        terminal: this.terminal?.finish() ?? null,
        error,
        resourceError: null,
      };
    } finally {
      reading.abort();
      await output?.catch(() => { });
      commands?.[Symbol.dispose]();
      this.process[Symbol.dispose]();
    }
  }
}
