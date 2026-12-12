// Original openpty/CLOEXEC/nonblocking owner; no reader or writer task is detached.
import { setTimeout as sleep } from 'node:timers/promises';
import { ProcessError } from '../process.mts';
import { validateTerminalSize, type TerminalSize } from './pty.mts';
import { posix, checked, setCloexec, nonBlocking, readFd, writeFd, closeFd, isErrno } from './posix.mts';

export class PtyMaster {
  private references = 1;
  constructor(readonly fd: number) { }
  retain() {
    this.references++;
    return this;
  }
  close() {
    if (--this.references === 0)
      closeFd(this.fd);
  }
}

function nativeSize(size: TerminalSize) {
  validateTerminalSize(size);
  const bytes = Buffer.alloc(8);
  bytes.writeUInt16LE(size.rows, 0);
  bytes.writeUInt16LE(size.columns, 2);
  return bytes;
}

export function open(size: TerminalSize): readonly [PtyMaster, number] {
  const master = new Int32Array([-1]), slave = new Int32Array([-1]);
  try {
    checked(posix().openpty(master, slave, null, null, nativeSize(size)));
    setCloexec(master[0]!);
    setCloexec(slave[0]!);
    nonBlocking(master[0]!);
    return [new PtyMaster(master[0]!), slave[0]!];
  } catch (cause) {
    closeFd(master[0]!);
    closeFd(slave[0]!);
    throw ProcessError.fromIo(cause);
  }
}

export async function read(master: PtyMaster, bytes: Uint8Array, signal?: AbortSignal) {
  for (;;) {
    signal?.throwIfAborted();
    try {
      const count = readFd(master.fd, bytes);
      if (count !== null)
        return count;
    } catch (cause) {
      if (isErrno(cause, 'EIO'))
        return 0;
      throw ProcessError.fromIo(cause);
    }
    await sleep(2, undefined, { signal });
  }
}

export class PtyInput {
  constructor(private master: PtyMaster | null) { }
  async write(bytes: Uint8Array, signal?: AbortSignal) {
    if (this.master === null)
      throw new ProcessError('Io', 'BrokenPipe');
    for (;;) {
      signal?.throwIfAborted();
      try {
        const count = writeFd(this.master.fd, bytes);
        if (count !== null)
          return count;
      } catch (cause) {
        throw ProcessError.fromIo(cause);
      }
      await sleep(2, undefined, { signal });
    }
  }
  close() {
    this.master?.close();
    this.master = null;
  }
  [Symbol.dispose]() {
    this.close();
  }
}

export function resize(master: PtyMaster, size: TerminalSize) {
  try {
    checked(posix().ioctl(master.fd, process.platform === 'darwin' ? 0x80087467 : 0x5414, 'void *', nativeSize(size)));
  } catch (cause) {
    throw cause instanceof ProcessError ? cause : ProcessError.fromIo(cause);
  }
}
