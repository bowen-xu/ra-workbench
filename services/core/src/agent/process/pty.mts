// Original combined PTY transport. A terminal's bytes never become invented stdout/stderr streams.
import { setTimeout as sleep } from 'node:timers/promises';
import { ProcessError, type ProcessSpec } from '../process.mts';
import { command, spawnCommand, ProcessOwner } from './owner.mts';
import { open, PtyInput, resize, type PtyMaster } from './pty-io.mts';
import { posix, readFd, closeFd, isErrno } from './posix.mts';

export interface TerminalSize {
  rows: number;
  columns: number;
}

export function validateTerminalSize(size: TerminalSize) {
  if (!Number.isInteger(size.rows) || !Number.isInteger(size.columns) || size.rows === 0 || size.columns === 0 || size.rows > 1000 || size.columns > 1000 || size.rows < 0 || size.columns < 0) {
    throw new ProcessError('Invalid');
  }
}

export class PtyProcess implements Disposable {
  private eof = false;
  private constructor(private readonly owner: ProcessOwner, private readonly master: PtyMaster) { }
  static spawn(spec: ProcessSpec, size: TerminalSize): readonly [PtyProcess, PtyInput] {
    validateTerminalSize(size);
    const prepared = command(spec), [master, slave] = open(size);
    try {
      const terminal = posix().ptsname(master.fd);
      if (!terminal)
        throw new ProcessError('Invalid');
      const child = spawnCommand(prepared, [slave, slave, slave], terminal);
      const owner = new ProcessOwner(child);
      return [new PtyProcess(owner, master), new PtyInput(master.retain())];
    } catch (cause) {
      master.close();
      throw cause;
    } finally {
      closeFd(slave);
    }
  }
  resize(size: TerminalSize) {
    resize(this.master, size);
  }
  interrupt() {
    this.owner.interrupt();
  }
  terminate() {
    this.owner.terminate();
  }
  exit() {
    return this.owner.exit();
  }
  async nextOutput(signal?: AbortSignal): Promise<Uint8Array | null> {
    for (;;) {
      signal?.throwIfAborted();
      if (this.eof && this.owner.isSettled())
        return null;
      this.owner.poll();
      if (!this.eof) {
        const bytes = Buffer.alloc(8192);
        let count: number | null;
        try {
          count = readFd(this.master.fd, bytes);
        } catch (cause) {
          if (isErrno(cause, 'EIO')) {
            count = 0;
          } else {
            throw ProcessError.fromIo(cause);
          }
        }
        if (count === 0) {
          this.eof = true;
        } else if (count !== null)
          return bytes.subarray(0, count);
      }
      if (this.eof && this.owner.isSettled())
        return null;
      await sleep(2, undefined, { signal });
    }
  }
  [Symbol.dispose]() {
    this.owner[Symbol.dispose]();
    this.master.close();
  }
}
