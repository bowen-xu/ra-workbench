/** Complete original doi/tests/fixture/gate.rs: FIFO readiness is a handshake, never host replay. */
import assert from 'node:assert/strict';
import path from 'node:path';
export interface FifoFile {readExact(target: Uint8Array): void; writeAll(bytes: Uint8Array): void;}
export interface Readiness {
  tryIO<T>(action: (file: FifoFile) => T): {kind: 'wouldBlock'} | {kind: 'complete'; value: T};
}
export interface AsyncFifo {readable(): Promise<Readiness>;}
/** Original POSIX mkfifo/open(nonblocking)/AsyncFd primitives only; no Core action or canned result. */
export interface FifoPlatform {
  mkfifo(file: string, mode: number): void;
  open(file: string, options: {read: true; write: true; nonblocking: true}): FifoFile;
  asyncFd(file: FifoFile): AsyncFifo;
}
export class Gate {
  private constructor(private readonly enteredFile: AsyncFifo, private readonly releaseFile: FifoFile) {}
  static create(directory: string, platform: FifoPlatform): Gate {
    const entered = path.join(directory, 'entered'), release = path.join(directory, 'release');
    platform.mkfifo(entered, 0o600); platform.mkfifo(release, 0o600);
    const open = (file: string) => platform.open(file, {read: true, write: true, nonblocking: true});
    return new Gate(platform.asyncFd(open(entered)), open(release));
  }
  async entered(): Promise<void> {
    for (;;) {
      const ready = await this.enteredFile.readable();
      const result = ready.tryIO(file => {const marker = new Uint8Array(1); file.readExact(marker); assert.deepEqual(marker, Uint8Array.of(0x65));});
      if (result.kind === 'complete') return result.value;
    }
  }
  release(): void {this.releaseFile.writeAll(Buffer.from('go\n'));}
}
