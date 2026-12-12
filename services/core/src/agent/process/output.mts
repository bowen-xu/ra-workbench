// Original Codex head/tail buffer e363b08c; Copyright 2025 OpenAI, Apache-2.0. Byte identity is never decoded.
export interface RetainedOutput {
  head: Uint8Array;
  tail: Uint8Array;
  omittedBytes: bigint;
}

export class HeadTailBuffer {
  private readonly headBudget: number;
  private readonly tailBudget: number;
  private head = Buffer.alloc(0);
  private tail = Buffer.alloc(0);
  private omitted = 0n;
  constructor(maxBytes: number) {
    this.headBudget = Math.floor(maxBytes / 2);
    this.tailBudget = maxBytes - this.headBudget;
  }
  push(value: Uint8Array) {
    const bytes = Buffer.from(value);
    const headLength = Math.min(this.headBudget - this.head.length, bytes.length);
    this.head = Buffer.concat([this.head, bytes.subarray(0, headLength)]);
    const rest = bytes.subarray(headLength);
    if (rest.length >= this.tailBudget) {
      const dropped = rest.length - this.tailBudget;
      this.addOmitted(BigInt(this.tail.length + dropped));
      this.tail = Buffer.from(rest.subarray(dropped));
    } else {
      const joined = Buffer.concat([this.tail, rest]);
      const excess = Math.max(joined.length - this.tailBudget, 0);
      this.tail = Buffer.from(joined.subarray(excess));
      this.addOmitted(BigInt(excess));
    }
  }
  private addOmitted(bytes: bigint) {
    const total = this.omitted + bytes;
    this.omitted = total > ((1n << 64n) - 1n) ? (1n << 64n) - 1n : total;
  }
  snapshot(): RetainedOutput {
    return {
      head: Buffer.from(this.head),
      tail: Buffer.from(this.tail),
      omittedBytes: this.omitted,
    };
  }
  finish() {
    return this.snapshot();
  }
}
