// Original supervisor transport distinction and delegating lifecycle operations.
import { ProcessError, type OutputChunk } from '../process.mts';
import type { PipeProcess } from './pipe.mts';
import type { PtyProcess, TerminalSize } from './pty.mts';

export type TransportOutput = {
  kind: 'pipe';
  chunk: OutputChunk;
} | {
  kind: 'terminal';
  bytes: Uint8Array;
};

export class Transport {
  constructor(readonly process: PipeProcess | PtyProcess, readonly kind: 'pipe' | 'terminal') { }
  interrupt() {
    this.process.interrupt();
  }
  terminate() {
    this.process.terminate();
  }
  exit() {
    return this.process.exit();
  }
  resize(size: TerminalSize) {
    if (this.kind === 'pipe')
      throw new ProcessError('Unsupported');
    (this.process as PtyProcess).resize(size);
  }
  async nextOutput(signal?: AbortSignal): Promise<TransportOutput | null> {
    const output = await this.process.nextOutput(signal);
    if (output === null)
      return null;
    return this.kind === 'pipe' ? { kind: 'pipe', chunk: output as OutputChunk } : { kind: 'terminal', bytes: output as Uint8Array };
  }
  [Symbol.dispose]() {
    this.process[Symbol.dispose]();
  }
}
