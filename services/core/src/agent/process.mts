// Original Codex-derived Unix process transport, e363b08c, Copyright 2025 OpenAI, Apache-2.0.
import { isAbsolute } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { closeFd, writeFd } from './process/posix.mts';

export const ProcessIoOperation = {
  GroupInterrupt: 'group_interrupt',
  GroupTerminate: 'group_terminate',
  ChildStartKill: 'child_start_kill',
  ChildWait: 'child_wait',
  GroupCleanupAfterWait: 'group_cleanup_after_wait',
} as const;
export type ProcessIoOperation = typeof ProcessIoOperation[keyof typeof ProcessIoOperation];
export type IoErrorKind = 'NotFound' | 'PermissionDenied' | 'AlreadyExists' | 'InvalidInput' | 'InvalidData' | 'BrokenPipe' | 'WouldBlock' | 'Interrupted' | 'Unsupported' | 'Other';

export function ioKind(cause: unknown): IoErrorKind {
  return ({
    ENOENT: 'NotFound',
    ESRCH: 'NotFound',
    EPERM: 'PermissionDenied',
    EACCES: 'PermissionDenied',
    EEXIST: 'AlreadyExists',
    EINVAL: 'InvalidInput',
    EPIPE: 'BrokenPipe',
    EAGAIN: 'WouldBlock',
    EWOULDBLOCK: 'WouldBlock',
    EINTR: 'Interrupted',
    ENOSYS: 'Unsupported',
    ENOTSUP: 'Unsupported',
  } as Record<string, IoErrorKind>)[(cause as NodeJS.ErrnoException)?.code ?? ''] ?? 'Other';
}

export class ProcessIoFailure {
  readonly ioKind: IoErrorKind;
  readonly rawOsError: number | null;
  constructor(readonly operation: ProcessIoOperation, error: unknown) {
    this.ioKind = ioKind(error);
    this.rawOsError = typeof (error as NodeJS.ErrnoException)?.errno === 'number' ? Math.abs((error as NodeJS.ErrnoException).errno!) : null;
  }
  toString() {
    return `process I/O failed (operation=${this.operation}, kind=${this.ioKind}, raw_os_error=${this.rawOsError === null ? 'None' : `Some(${this.rawOsError})`})`;
  }
}

export class ProcessError extends Error {
  readonly operation: ProcessIoOperation | null;
  readonly ioKind: IoErrorKind | null;
  readonly rawOsError: number | null;
  readonly initial: ProcessIoFailure | null;
  readonly recovery: ProcessIoFailure | null;
  constructor(readonly kind: 'Invalid' | 'ResourceRelease' | 'Unsupported' | 'Io' | 'OperationIo' | 'TerminationRecovery', detail?: IoErrorKind | ProcessIoFailure | {
    initial: ProcessIoFailure;
    recovery: ProcessIoFailure;
  }) {
    const failure = detail instanceof ProcessIoFailure ? detail : null;
    const pair = typeof detail === 'object' && 'initial' in detail ? detail : null;
    super(kind === 'Invalid' ? 'invalid process specification' : kind === 'ResourceRelease' ? 'process resources could not be released safely' : kind === 'Unsupported' ? 'process backend is not supported on this platform' : kind === 'Io' ? `process I/O failed (${detail})` : kind === 'OperationIo' ? String(failure) : `${pair?.initial}; termination recovery failed (${pair?.recovery})`);
    this.name = 'ProcessError';
    this.operation = failure?.operation ?? null;
    this.ioKind = failure?.ioKind ?? (typeof detail === 'string' ? detail : null);
    this.rawOsError = failure?.rawOsError ?? null;
    this.initial = pair?.initial ?? null;
    this.recovery = pair?.recovery ?? null;
  }
  static fromIo(error: unknown) {
    return new ProcessError('Io', ioKind(error));
  }
  static operationIo(operation: ProcessIoOperation, error: unknown) {
    return new ProcessError('OperationIo', new ProcessIoFailure(operation, error));
  }
  static terminationRecovery(initial: unknown, operation: ProcessIoOperation, recovery: unknown) {
    return new ProcessError('TerminationRecovery', {
      initial: new ProcessIoFailure(ProcessIoOperation.GroupTerminate, initial),
      recovery: new ProcessIoFailure(operation, recovery),
    });
  }
}

export interface ProcessSpec {
  program: string;
  arguments: readonly (string | Uint8Array)[];
  directory: string;
  environment: ReadonlyMap<string, string>;
}

export function validateProcessSpec(spec: ProcessSpec) {
  if (!isAbsolute(spec.program) || !isAbsolute(spec.directory)) {
    throw new ProcessError('Invalid');
  }
  if (spec.program.includes('\0') || spec.directory.includes('\0') || spec.arguments.some(argument => typeof argument === 'string' ? argument.includes('\0') : argument.includes(0)) || [...spec.environment].some(([key, value]) => key.includes('=') || key.includes('\0') || value.includes('\0'))) {
    throw new ProcessError('Io', 'InvalidInput');
  }
}
export const OutputStream = { Stdout: 'stdout', Stderr: 'stderr' } as const;
export type OutputStream = typeof OutputStream[keyof typeof OutputStream];

export interface OutputChunk {
  stream: OutputStream;
  bytes: Uint8Array;
}

export interface ProcessExit {
  code: number | null;
  signal: number | null;
}

export class PipeInput {
  constructor(private fd: number | null) { }
  async write(bytes: Uint8Array, signal?: AbortSignal) {
    if (this.fd === null)
      throw new ProcessError('Io', 'BrokenPipe');
    for (;;) {
      signal?.throwIfAborted();
      try {
        const count = writeFd(this.fd, bytes);
        if (count !== null)
          return count;
      } catch (cause) {
        throw ProcessError.fromIo(cause);
      }
      await sleep(2, undefined, { signal });
    }
  }
  close() {
    if (this.fd !== null) {
      closeFd(this.fd);
      this.fd = null;
    }
  }
  [Symbol.dispose]() {
    this.close();
  }
}
export { type RetainedOutput, HeadTailBuffer } from './process/output.mts';
export { PipeProcess } from './process/pipe.mts';
export { PtyProcess, validateTerminalSize } from './process/pty.mts';
export type { TerminalSize } from './process/pty.mts';
export { PtyInput } from './process/pty-io.mts';
export { SupervisedProcess, validateProcessLimits, StopReason } from './process/supervised.mts';
export type { ProcessLimits, ProcessOutcome } from './process/supervised.mts';
export { processControl, ProcessControl, ProcessCommands } from './process/control.mts';
export type { ProcessSnapshot } from './process/control.mts';
export { ProcessSession, ProcessCancellation } from './process/session.mts';
export type { ProcessPoll, ProcessRetention } from './process/session.mts';
export { ProcessRegistry, ProcessRegistryError } from './process/registry.mts';
export { prepareOfflineSandbox } from './process/seatbelt.mts';
export type { OfflineSandboxPaths } from './process/seatbelt.mts';
export {
  BubblewrapSandboxAdapter,
  FailClosedSandboxAdapter,
  SeatbeltSandboxAdapter,
  offlineSandboxAdapterForPlatform,
  probeHostOfflineSandboxCapability,
  resetHostOfflineSandboxCapabilityCacheForTest,
  type OfflineBoundedProcessCommand,
  type OfflineBoundedProcessInput,
  type OfflineSandboxAdapter,
  type SandboxCapability,
  type SandboxDegradationCode,
} from './process/sandbox-adapter.mts';
