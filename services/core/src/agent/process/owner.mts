// Original shared child/group ownership. Cached child exit never skips pending group cleanup.
import { setTimeout as sleep } from 'node:timers/promises';
import { constants } from 'node:fs';
import { ProcessError, ProcessIoOperation, validateProcessSpec, type ProcessSpec, type ProcessExit } from '../process.mts';
import { DescriptorPlan } from './descriptors.mts';
import { posix, checked, statusChecked, isErrno, osError } from './posix.mts';

export class OwnedChild {
  constructor(readonly pid: number) { }
  tryWait(): ProcessExit | null {
    const status = new Int32Array(1);
    const result = posix().waitpid(this.pid, status, 1);
    if (result === 0)
      return null;
    if (result < 0)
      throw osError();
    const value = status[0]!, signal = value & 0x7f;
    return { code: signal === 0 ? (value >>> 8) & 255 : null, signal: signal === 0 ? null : signal };
  }
  async wait(signal?: AbortSignal) {
    for (;;) {
      signal?.throwIfAborted();
      const exit = this.tryWait();
      if (exit)
        return exit;
      await sleep(2, undefined, { signal });
    }
  }
  startKill() {
    if (posix().kill(this.pid, 9) < 0 && !isErrno(osError(), 'ESRCH'))
      throw osError();
  }
}

export function groupSignalResult(error: unknown): void {
  if (error !== null && !isErrno(error, 'ESRCH'))
    throw error;
}

class ProcessGroup {
  constructor(private pid: number | null) { }
  signal(signal: number) {
    if (this.pid === null)
      return;
    const result = posix().kill(-this.pid, signal);
    groupSignalResult(result < 0 ? osError() : null);
  }
  kill() {
    this.signal(9);
    this.pid = null;
  }
  isSettled() {
    return this.pid === null;
  }
  [Symbol.dispose]() {
    try {
      this.kill();
    } catch { }
  }
}

export class ProcessOwner {
  private readonly group: ProcessGroup;
  private exitValue: ProcessExit | null = null;
  private closing: Promise<void> | undefined;
  constructor(readonly child: OwnedChild) {
    if (!Number.isInteger(child.pid) || child.pid <= 1 || child.pid > 2147483647) {
      throw new ProcessError('Invalid');
    }
    this.group = new ProcessGroup(child.pid);
  }
  exit() {
    return this.exitValue;
  }
  isSettled() {
    return this.exitValue !== null && this.group.isSettled();
  }
  interrupt() {
    try {
      this.group.signal(2);
    } catch (cause) {
      throw ProcessError.operationIo(ProcessIoOperation.GroupInterrupt, cause);
    }
  }
  terminate() {
    try {
      this.group.kill();
    } catch (initial) {
      this.groupTerminationFailed(initial);
    }
    if (this.exitValue === null) {
      try {
        this.child.startKill();
      } catch (cause) {
        throw ProcessError.operationIo(ProcessIoOperation.ChildStartKill, cause);
      }
    }
  }
  private groupTerminationFailed(initial: unknown) {
    if (process.platform === 'darwin' && this.exitValue === null && isErrno(initial, 'EPERM')) {
      let status: ProcessExit | null;
      try {
        status = this.child.tryWait();
      } catch (recovery) {
        throw ProcessError.terminationRecovery(initial, ProcessIoOperation.ChildWait, recovery);
      }
      if (status === null) {
        throw ProcessError.operationIo(ProcessIoOperation.GroupTerminate, initial);
      }
      this.exitValue = status;
      try {
        this.group.kill();
        return;
      } catch (recovery) {
        throw ProcessError.terminationRecovery(initial, ProcessIoOperation.GroupCleanupAfterWait, recovery);
      }
    }
    throw ProcessError.operationIo(ProcessIoOperation.GroupTerminate, initial);
  }
  async wait(signal?: AbortSignal) {
    if (this.exitValue === null) {
      try {
        this.exitValue = await this.child.wait(signal);
      } catch (cause) {
        if (signal?.aborted)
          throw cause;
        throw ProcessError.operationIo(ProcessIoOperation.ChildWait, cause);
      }
    }
    this.cleanupAfterWait();
  }
  poll() {
    if (this.exitValue === null) {
      try {
        this.exitValue = this.child.tryWait();
      } catch (cause) {
        throw ProcessError.operationIo(ProcessIoOperation.ChildWait, cause);
      }
    }
    if (this.exitValue !== null)
      this.cleanupAfterWait();
  }
  private cleanupAfterWait() {
    try {
      this.group.kill();
    } catch (cause) {
      throw ProcessError.operationIo(ProcessIoOperation.GroupCleanupAfterWait, cause);
    }
  }
  [Symbol.asyncDispose](): Promise<void> {
    return this.closing ??= this.close();
  }
  private async close() {
    try {
      this.terminate();
    } catch (initial) {
      // A group failure must not abandon the directly owned child. Only wait after
      // a confirmed child kill attempt; preserve group cleanup failure for callers.
      if (this.exitValue === null) {
        try {
          this.child.startKill();
        } catch (cause) {
          throw new AggregateError([initial, ProcessError.operationIo(ProcessIoOperation.ChildStartKill, cause)], 'process close failed', { cause: initial });
        }
      }
      try {
        await this.wait();
      } catch (cause) {
        throw new AggregateError([initial, cause], 'process close failed', { cause: initial });
      }
      throw initial;
    }
    await this.wait();
  }
  // Synchronous drop remains best effort; async owners await the same cached close.
  private closeInBackground() {
    this[Symbol.asyncDispose]().catch(() => { });
  }
  [Symbol.dispose]() {
    this.closeInBackground();
  }
}
// Rust OsString bytes reach argv unchanged. Buffers passed as char* own their explicit trailing NUL.
function argumentCString(value: string | Uint8Array): Buffer {
  const bytes = Buffer.from(value);
  if (bytes.includes(0))
    throw new ProcessError('Io', 'InvalidInput');
  return Buffer.concat([bytes, Buffer.from([0])]);
}

export interface PreparedCommand {
  spec: ProcessSpec;
  descriptors: DescriptorPlan;
}

export function command(spec: ProcessSpec): PreparedCommand {
  validateProcessSpec(spec);
  return { spec, descriptors: DescriptorPlan.prepare() };
}
/** Spawn setup is performed by libc's native child routine. PTY opens the held slave after setsid, acquiring the controlling terminal. */
export function spawnCommand(prepared: PreparedCommand, stdio: readonly [number, number, number], terminalPath: string | null = null) {
  const ffi = posix();
  const actions = Buffer.alloc(1024);
  const attributes = Buffer.alloc(1024);
  statusChecked(ffi.actionsInit(actions));
  let attr = false;
  try {
    statusChecked(ffi.attrInit(attributes));
    attr = true;
    if (terminalPath !== null) {
      statusChecked(ffi.addOpen(actions, 0, terminalPath, constants.O_RDWR, 0));
      statusChecked(ffi.dup2(actions, 0, 1));
      statusChecked(ffi.dup2(actions, 0, 2));
    } else {
      for (let fd = 0; fd < 3; fd++)
        statusChecked(ffi.dup2(actions, stdio[fd]!, fd));
    }
    statusChecked(ffi.chdir(actions, prepared.spec.directory));
    const isolation = prepared.descriptors.apply(actions);
    const setsid = process.platform === 'darwin' ? 0x400 : 0x80;
    let flags = isolation | setsid;
    if (terminalPath !== null) {
      const mask = Buffer.alloc(128), defaults = Buffer.alloc(128);
      statusChecked(ffi.sigemptyset(mask));
      statusChecked(ffi.sigemptyset(defaults));
      for (const signal of [process.platform === 'darwin' ? 20 : 17, 1, 2, 3, 15, 14]) {
        statusChecked(ffi.sigaddset(defaults, signal));
      }
      statusChecked(ffi.setSigMask(attributes, mask));
      statusChecked(ffi.setSigDefault(attributes, defaults));
      flags |= 0x4 | 0x8;
    }
    statusChecked(ffi.setFlags(attributes, flags));
    const pid = new Int32Array(1);
    const argv = [...[prepared.spec.program, ...prepared.spec.arguments].map(argumentCString), null];
    const environment = [...prepared.spec.environment].map(([key, value]) => `${key}=${value}`);
    statusChecked(ffi.spawn(pid, prepared.spec.program, actions, attributes, argv, [...environment, null]));
    return new OwnedChild(pid[0]!);
  } catch (cause) {
    throw cause instanceof ProcessError ? cause : ProcessError.fromIo(cause);
  } finally {
    if (attr)
      ffi.attrDestroy(attributes);
    ffi.actionsDestroy(actions);
  }
}
