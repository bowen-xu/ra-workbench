// Original model/sse.rs, c54f796. Bounded framing; UTF-8 waits for a full line and CRLF may cross network chunks.
import { ModelError } from '@research-assistant/agent-core/model';

export class SseDecoder {
  line: number[] = [];
  data = '';
  first_line = true;
  after_cr = false;
  frame_bytes = 0n;
  constructor(readonly max_frame_bytes: bigint) { }
  static new(maxFrameBytes: bigint) {
    return new SseDecoder(maxFrameBytes);
  }
  feed(bytes: Uint8Array): string[] {
    const [frames, failure] = this.feedPartial(bytes);
    if (failure !== null)
      throw failure;
    return frames;
  }
  feedPartial(bytes: Uint8Array): readonly [string[], ModelError | null] {
    const frames: string[] = [];
    try {
      for (const byte of bytes) {
        if (this.after_cr) {
          this.after_cr = false;
          if (byte === 10)
            continue;
        }
        this.frame_bytes++;
        if (this.frame_bytes > (1n << 64n) - 1n || this.frame_bytes > this.max_frame_bytes) {
          throw new ModelError('BudgetExceeded');
        }
        if (byte === 13 || byte === 10) {
          this.after_cr = byte === 13;
          this.endLine(frames);
        } else {
          this.line.push(byte);
        }
      }
      return [frames, null];
    } catch (error) {
      return [frames, error instanceof ModelError ? error : new ModelError('InvalidStream')];
    }
  }
  endLine(frames: string[]): void {
    const bytes = this.line;
    this.line = [];
    let line;
    try {
      line = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(Uint8Array.from(bytes));
    } catch {
      throw new ModelError('InvalidStream');
    }
    if (this.first_line) {
      this.first_line = false;
      if (line.startsWith('\uFEFF'))
        line = line.slice(1);
    }
    if (line === '') {
      if (this.data !== '') {
        frames.push(this.data.slice(0, -1));
        this.data = '';
      }
      this.frame_bytes = 0n;
    } else if (!line.startsWith(':')) {
      const colon = line.indexOf(':');
      const field = colon === -1 ? line : line.slice(0, colon);
      const value = colon === -1 ? '' : line.slice(colon + 1);
      if (field === 'data')
        this.data += (value.startsWith(' ') ? value.slice(1) : value) + '\n';
    }
  }
}
