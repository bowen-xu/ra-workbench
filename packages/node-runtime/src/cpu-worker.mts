import {Worker} from 'node:worker_threads';

export interface CpuTask<Input, Output> {
  readonly module: URL | string;
  readonly exportName?: string;
  readonly input: Input;
}

interface Pending<Output> {
  readonly resolve: (value: Output) => void;
  readonly reject: (cause: unknown) => void;
  detached: boolean;
  cancel: (() => void) | undefined;
}

interface WorkerError {
  readonly name: string;
  readonly message: string;
  readonly stack?: string;
}

interface WorkerResult {
  readonly kind: 'result';
  readonly id: number;
  readonly value: unknown;
}

interface WorkerFailure {
  readonly kind: 'failure';
  readonly id: number;
  readonly error: WorkerError;
}

function isWorkerMessage(value: unknown): value is WorkerResult | WorkerFailure {
  if (value === null || typeof value !== 'object' || !('kind' in value) || !('id' in value)
    || typeof value.id !== 'number' || !Number.isSafeInteger(value.id)) return false;
  if (value.kind === 'result') return true;
  if (value.kind !== 'failure' || !('error' in value) || value.error === null || typeof value.error !== 'object'
    || !('name' in value.error) || typeof value.error.name !== 'string'
    || !('message' in value.error) || typeof value.error.message !== 'string'
    || 'stack' in value.error && value.error.stack !== undefined && typeof value.error.stack !== 'string') return false;
  return true;
}

const owners = new Set<CpuWorker>();

function workerError(value: WorkerError): Error {
  const error = new Error(value.message);
  error.name = value.name;
  if (value.stack !== undefined) error.stack = value.stack;
  return error;
}

function sourceEntry(): {readonly url: URL; readonly execArgv: string[]} {
  const extension = import.meta.url.endsWith('.mts') ? '.mts' : '.mjs';
  return {
    url: new URL(`./cpu-worker.worker${extension}`, import.meta.url),
    execArgv: extension === '.mts' ? ['--experimental-transform-types'] : [],
  };
}

/**
 * A single bounded worker for explicitly serializable CPU producers.
 * Started work is never aborted; cancellation detaches only the caller's
 * observation, while drain/close retain the real task until its result settles.
 */
export class CpuWorker implements AsyncDisposable {
  readonly #worker: Worker;
  readonly #pending = new Map<number, Pending<unknown>>();
  readonly #idleWaiters = new Set<() => void>();
  readonly #maxPending: number;
  #nextId = 1;
  #closing = false;
  #closed = false;
  #failure: Error | undefined;
  #exit: Promise<void>;
  #unrefWhenIdle = false;

  constructor(maxPending = 32) {
    if (!Number.isSafeInteger(maxPending) || maxPending < 1) throw new RangeError('CPU worker queue bound must be positive');
    this.#maxPending = maxPending;
    const entry = sourceEntry();
    this.#worker = new Worker(entry.url, {execArgv: entry.execArgv});
    this.#worker.on('message', value => this.#message(value));
    this.#worker.on('error', cause => this.#fail(cause));
    this.#exit = new Promise<void>(resolve => this.#worker.once('exit', code => {
      if (code !== 0 && this.#failure === undefined) this.#fail(new Error(`CPU worker exited with code ${code}`));
      this.#closed = true;
      this.#notifyIdle();
      resolve();
    }));
    owners.add(this);
  }

  get pending(): number {return this.#pending.size;}
  get closed(): boolean {return this.#closed || this.#failure !== undefined;}

  /** Allow an application-owned worker to drain without keeping an otherwise idle process alive. */
  unref(): this {this.#unrefWhenIdle = true; if (this.#pending.size === 0) this.#worker.unref(); return this;}

  run<Input, Output>(task: CpuTask<Input, Output>, signal?: AbortSignal): Promise<Output> {
    if (this.#closing || this.#closed) return Promise.reject(this.#failure ?? new Error('CPU worker is closed'));
    if (this.#pending.size >= this.#maxPending) return Promise.reject(Object.assign(new Error('CPU worker queue is full'), {code: 'ERR_CPU_WORKER_QUEUE_FULL'}));
    const id = this.#nextId++;
    const module = task.module instanceof URL ? task.module.href : task.module;
    if (module === '') return Promise.reject(new TypeError('CPU worker task module is empty'));
    return new Promise<Output>((resolve, reject) => {
      const pending: Pending<Output> = {resolve, reject, detached: false, cancel: undefined};
      const cancel = (): void => {
        if (pending.detached) return;
        pending.detached = true;
        pending.cancel = undefined;
        reject(signal?.reason ?? new DOMException('The operation was aborted', 'AbortError'));
      };
      pending.cancel = cancel;
      if (signal?.aborted) {cancel(); return;}
      signal?.addEventListener('abort', cancel, {once: true});
      this.#pending.set(id, pending as Pending<unknown>);
      this.#worker.ref();
      try {this.#worker.postMessage({kind: 'run', id, module, exportName: task.exportName ?? 'default', input: task.input});}
      catch (cause) {this.#pending.delete(id); pending.cancel = undefined; signal?.removeEventListener('abort', cancel); reject(cause); this.#notifyIdle();}
    });
  }

  async drain(): Promise<void> {
    while (this.#pending.size !== 0) await new Promise<void>(resolve => this.#idleWaiters.add(resolve));
  }

  async close(): Promise<void> {
    if (this.#closing) return this.#exit;
    this.#closing = true;
    await this.drain();
    if (!this.#closed) {
      try {this.#worker.postMessage({kind: 'close'});} catch (cause) {this.#fail(cause);}
    }
    await this.#exit;
    owners.delete(this);
  }

  async [Symbol.asyncDispose](): Promise<void> {await this.close();}

  #message(value: unknown): void {
    if (!isWorkerMessage(value)) {this.#fail(new Error('CPU worker protocol violation')); return;}
    const message = value, pending = this.#pending.get(message.id);
    if (pending === undefined) return;
    this.#pending.delete(message.id);
    if (pending.cancel !== undefined) pending.cancel = undefined;
    if (message.kind === 'result') {if (!pending.detached) pending.resolve(message.value);}
    else if (message.kind === 'failure') {if (!pending.detached) pending.reject(workerError(message.error));}
    else this.#fail(new Error('CPU worker protocol violation'));
    this.#notifyIdle();
  }

  #fail(cause: unknown): void {
    if (this.#failure !== undefined) return;
    this.#failure = cause instanceof Error ? cause : new Error(String(cause));
    for (const pending of this.#pending.values()) if (!pending.detached) pending.reject(this.#failure);
    this.#pending.clear(); this.#notifyIdle();
  }

  #notifyIdle(): void {
    if (this.#pending.size !== 0) return;
    if (this.#unrefWhenIdle) this.#worker.unref();
    const waiters = [...this.#idleWaiters]; this.#idleWaiters.clear(); for (const resolve of waiters) resolve();
  }
}

/** Run one task in a supervised worker and retain it through caller cancellation. */
export function runCpuTask<Input, Output>(task: CpuTask<Input, Output>, signal?: AbortSignal): Promise<Output> {
  if (sharedWorker === undefined || sharedWorker.closed) sharedWorker = new CpuWorker(16).unref();
  return sharedWorker.run<Input, Output>(task, signal);
}

/** Explicitly drain workers owned by this runtime module. */
export async function drainCpuWorkers(): Promise<void> {
  await Promise.all([...owners].map(owner => owner.drain()));
}

let sharedWorker: CpuWorker | undefined;

/** Close the shared producer during an owning service/application shutdown. */
export async function closeCpuWorkers(): Promise<void> {
  const worker = sharedWorker; sharedWorker = undefined; if (worker !== undefined) await worker.close();
}
