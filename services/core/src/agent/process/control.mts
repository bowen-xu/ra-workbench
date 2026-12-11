// Original single-client one-slot control channel. A cancelled observation never retracts an enqueued effect.
import { ProcessError, type ProcessExit, type RetainedOutput } from '../process.mts';
import type { TerminalSize } from './pty.mts';

export interface ProcessSnapshot {
  exit: ProcessExit | null;
  stdout: RetainedOutput;
  stderr: RetainedOutput;
  terminal: RetainedOutput | null;
}
export type Request = {
  kind: 'snapshot';
  resolve(value: ProcessSnapshot): void;
  reject(error: unknown): void;
} | {
  kind: 'interrupt';
  resolve(): void;
  reject(error: unknown): void;
} | {
  kind: 'resize';
  size: TerminalSize;
  resolve(): void;
  reject(error: unknown): void;
};

interface Channel {
  request: Request | null;
  closed: boolean;
  notify: Set<() => void>;
}
const closed = () => new ProcessError('Io', 'BrokenPipe');

export function processControl(): readonly [ProcessControl, ProcessCommands] {
  const channel: Channel = {
    request: null,
    closed: false,
    notify: new Set(),
  };
  return [new ProcessControl(channel), new ProcessCommands(channel)];
}

export class ProcessControl {
  private active = false;
  constructor(private readonly channel: Channel) { }
  private async send<T>(create: (resolve: (value: T) => void, reject: (cause: unknown) => void) => Request): Promise<T> {
    if (this.active || this.channel.closed)
      throw closed();
    this.active = true;
    try {
      return await new Promise<T>((resolve, reject) => {
        this.channel.request = create(resolve, reject);
        for (const notify of this.channel.notify)
          notify();
      });
    } finally {
      this.active = false;
    }
  }
  snapshot() {
    return this.send<ProcessSnapshot>((resolve, reject) => ({
      kind: 'snapshot',
      resolve,
      reject,
    }));
  }
  interrupt() {
    return this.send<void>((resolve, reject) => ({
      kind: 'interrupt',
      resolve,
      reject,
    }));
  }
  resize(size: TerminalSize) {
    return this.send<void>((resolve, reject) => ({
      kind: 'resize',
      size,
      resolve,
      reject,
    }));
  }
  [Symbol.dispose]() {
    this.channel.closed = true;
    this.channel.request?.reject(closed());
    this.channel.request = null;
    for (const notify of this.channel.notify)
      notify();
  }
}

export class ProcessCommands {
  constructor(private readonly channel: Channel) { }
  take() {
    const request = this.channel.request;
    this.channel.request = null;
    return request;
  }
  isClosed() {
    return this.channel.closed;
  }
  ready(signal?: AbortSignal) {
    if (this.channel.request || this.channel.closed)
      return Promise.resolve();
    return new Promise<void>((resolve, reject) => {
      const finish = () => {
        this.channel.notify.delete(finish);
        signal?.removeEventListener('abort', abort);
        resolve();
      };
      const abort = () => {
        this.channel.notify.delete(finish);
        reject(signal?.reason);
      };
      this.channel.notify.add(finish);
      signal?.addEventListener('abort', abort, { once: true });
      if (signal?.aborted)
        abort();
    });
  }
  [Symbol.dispose]() {
    this.channel.closed = true;
    this.channel.request?.reject(closed());
    this.channel.request = null;
    for (const notify of this.channel.notify)
      notify();
  }
}
