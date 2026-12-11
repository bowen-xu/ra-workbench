// Original cancel-safe bounded pipe reads. EOF requires both streams and settled root/group ownership.
import { setTimeout as sleep } from 'node:timers/promises';
import { PipeInput, ProcessError, OutputStream, type ProcessSpec, type OutputChunk } from '../process.mts';
import { command, spawnCommand, ProcessOwner } from './owner.mts';
import { pipe, nonBlocking, closeFd, readFd } from './posix.mts';

export class PipeProcess implements Disposable, AsyncDisposable {
  private stdoutDone = false;
  private stderrDone = false;
  private first = false;
  private closing: Promise<void> | undefined;
  private descriptorsClosed = false;
  private constructor(private readonly owner: ProcessOwner, private readonly stdout: number, private readonly stderr: number) { }
  static spawn(spec: ProcessSpec): readonly [PipeProcess, PipeInput] {
    const prepared = command(spec);
    const opened: number[] = [];
    try {
      const [stdinRead, stdinWrite] = pipe();
      opened.push(stdinRead, stdinWrite);
      const [stdoutRead, stdoutWrite] = pipe();
      opened.push(stdoutRead, stdoutWrite);
      const [stderrRead, stderrWrite] = pipe();
      opened.push(stderrRead, stderrWrite);
      const child = spawnCommand(prepared, [stdinRead, stdoutWrite, stderrWrite]);
      closeFd(stdinRead);
      closeFd(stdoutWrite);
      closeFd(stderrWrite);
      nonBlocking(stdinWrite);
      nonBlocking(stdoutRead);
      nonBlocking(stderrRead);
      opened.length = 0;
      return [new PipeProcess(new ProcessOwner(child), stdoutRead, stderrRead), new PipeInput(stdinWrite)];
    } catch (cause) {
      for (const fd of opened)
        closeFd(fd);
      throw cause instanceof ProcessError ? cause : ProcessError.fromIo(cause);
    }
  }
  processId(): number {
    return this.owner.child.pid;
  }
  exit() {
    return this.owner.exit();
  }
  interrupt() {
    this.owner.interrupt();
  }
  terminate() {
    this.owner.terminate();
  }
  async nextOutput(signal?: AbortSignal): Promise<OutputChunk | null> {
    for (;;) {
      signal?.throwIfAborted();
      if (this.stdoutDone && this.stderrDone && this.owner.isSettled())
        return null;
      this.owner.poll();
      const descriptors = this.first ? [[this.stderr, OutputStream.Stderr], [this.stdout, OutputStream.Stdout]] as const : [[this.stdout, OutputStream.Stdout], [this.stderr, OutputStream.Stderr]] as const;
      this.first = !this.first;
      for (const [fd, stream] of descriptors) {
        if (stream === OutputStream.Stdout ? this.stdoutDone : this.stderrDone)
          continue;
        const bytes = Buffer.alloc(8192);
        let count: number | null;
        try {
          count = readFd(fd, bytes);
        } catch (cause) {
          throw ProcessError.fromIo(cause);
        }
        if (count === null)
          continue;
        if (count === 0) {
          if (stream === OutputStream.Stdout) {
            this.stdoutDone = true;
          } else {
            this.stderrDone = true;
          }
        } else {
          return { stream, bytes: bytes.subarray(0, count) };
        }
      }
      if (this.stdoutDone && this.stderrDone && this.owner.isSettled())
        return null;
      await sleep(2, undefined, { signal });
    }
  }
  private closeDescriptors() {
    if (this.descriptorsClosed)
      return;
    this.descriptorsClosed = true;
    closeFd(this.stdout);
    closeFd(this.stderr);
  }
  [Symbol.asyncDispose](): Promise<void> {
    return this.closing ??= this.close();
  }
  private async close() {
    try {
      await this.owner[Symbol.asyncDispose]();
    } finally {
      this.closeDescriptors();
    }
  }
  [Symbol.dispose]() {
    this.owner[Symbol.dispose]();
    this.closeDescriptors();
  }
}
