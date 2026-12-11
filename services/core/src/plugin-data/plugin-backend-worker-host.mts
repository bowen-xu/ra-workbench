/**
 * Controlled `worker_threads` transport and single-slot neutral prewarm pool
 * for pure-Node `.mjs` plugin backends.
 *
 * Security & isolation guarantees:
 * - Each plugin backend gets its own dedicated Worker instance (never sharing
 *   global scope or `process.env` across plugins).
 * - Each Worker is bounded by `resourceLimits` (`maxOldGenerationSizeMb`).
 * - Timeout, protocol violation, or cancellation hard-kills the Worker via
 *   `worker.terminate()`, even if the plugin is stuck in a synchronous loop.
 * - Set `RESEARCH_ASSISTANT_PLUGIN_BACKEND_MODE=process` to fall back to
 *   independent OS child processes at any time.
 */
import {pathToFileURL} from 'node:url';
import {Worker, type ResourceLimits} from 'node:worker_threads';
import {OutputStream} from '../agent/process.mts';

export interface BackendExitState {
  readonly code: number | null;
  readonly signal: number | null;
}

export interface BackendOutputChunk {
  readonly stream: OutputStream;
  readonly bytes: Uint8Array;
}

export interface BackendTransport extends AsyncDisposable {
  write(bytes: Uint8Array, signal?: AbortSignal): Promise<number>;
  closeInput(): void;
  nextOutput(signal?: AbortSignal): Promise<BackendOutputChunk | null>;
  exit(): BackendExitState | null;
  terminate(): void;
}

const WORKER_EXTENSION = import.meta.url.endsWith('.mts') ? '.mts' : '.mjs';
const WORKER_SCRIPT_URL = new URL(`./plugin-backend.worker${WORKER_EXTENSION}`, import.meta.url);
const WORKER_RESOURCE_LIMITS: ResourceLimits = {
  maxOldGenerationSizeMb: 512,
  maxYoungGenerationSizeMb: 64,
};

export function resolvePluginBackendMode(): 'worker' | 'process' {
  const configured = process.env.RESEARCH_ASSISTANT_PLUGIN_BACKEND_MODE?.trim().toLowerCase();
  if (configured === 'process') return 'process';
  return 'worker';
}

function createIdleWorker(): Worker {
  const worker = new Worker(WORKER_SCRIPT_URL, {
    stdin: true,
    stdout: true,
    stderr: true,
    env: {},
    resourceLimits: WORKER_RESOURCE_LIMITS,
  });
  return worker;
}

interface IdlePoolEntry {
  readonly worker: Worker;
  readonly ready: Promise<void>;
  dead: boolean;
}

class NeutralPluginWorkerPool {
  private idle: IdlePoolEntry | undefined;
  private disposed = false;

  /** Prewarms at most one blank neutral Worker (unref'd so it never keeps Node alive). */
  prewarm(): void {
    if (this.disposed || this.idle !== undefined || resolvePluginBackendMode() !== 'worker') return;
    let worker: Worker;
    try {
      worker = createIdleWorker();
    } catch {
      return;
    }
    worker.unref();
    const entry: IdlePoolEntry = {
      worker,
      dead: false,
      ready: new Promise<void>((resolve, reject) => {
        const onMessage = (message: unknown) => {
          if (typeof message === 'object' && message !== null && (message as {type?: unknown}).type === 'worker-ready') {
            cleanup();
            resolve();
          }
        };
        const onError = (cause: Error) => {
          entry.dead = true;
          if (this.idle === entry) this.idle = undefined;
          cleanup();
          reject(cause);
        };
        const onExit = (code: number) => {
          entry.dead = true;
          if (this.idle === entry) this.idle = undefined;
          cleanup();
          reject(new Error(`plugin_backend_prewarm_exited:${code}`));
        };
        const cleanup = () => {
          worker.off('message', onMessage);
          worker.off('error', onError);
          worker.off('exit', onExit);
        };
        worker.on('message', onMessage);
        worker.once('error', onError);
        worker.once('exit', onExit);
      }),
    };
    entry.ready.catch(() => undefined);
    this.idle = entry;
  }

  async claim(): Promise<Worker> {
    const candidate = this.idle;
    this.idle = undefined;
    if (candidate !== undefined && !candidate.dead) {
      try {
        await candidate.ready;
        if (!candidate.dead) {
          candidate.worker.ref();
          return candidate.worker;
        }
      } catch {
        // Prewarmed worker failed; fall through to spawn a fresh one.
      }
    }
    const fresh = createIdleWorker();
    await new Promise<void>((resolve, reject) => {
      const onMessage = (message: unknown) => {
        if (typeof message === 'object' && message !== null && (message as {type?: unknown}).type === 'worker-ready') {
          cleanup();
          resolve();
        }
      };
      const onError = (cause: Error) => {cleanup(); reject(cause);};
      const onExit = (code: number) => {cleanup(); reject(new Error(`plugin_backend_worker_exited:${code}`));};
      const cleanup = () => {
        fresh.off('message', onMessage);
        fresh.off('error', onError);
        fresh.off('exit', onExit);
      };
      fresh.on('message', onMessage);
      fresh.once('error', onError);
      fresh.once('exit', onExit);
    });
    return fresh;
  }

  async disposeIdle(): Promise<void> {
    const entry = this.idle;
    this.idle = undefined;
    if (entry === undefined || entry.dead) return;
    entry.dead = true;
    try {await entry.worker.terminate();} catch { /* ignore */ }
  }
}

const sharedPool = new NeutralPluginWorkerPool();

/** Schedules a cancellable post-startup neutral Worker prewarm so the first
 * pure-Node plugin backend starts without OS process spawn or V8 cold boot. */
export function schedulePluginBackendWorkerPrewarm(delayMs = 0): AsyncDisposable {
  let active = true;
  const timer = setTimeout(() => {
    if (active) sharedPool.prewarm();
  }, delayMs);
  timer.unref?.();
  return {
    async [Symbol.asyncDispose](): Promise<void> {
      active = false;
      clearTimeout(timer);
      await sharedPool.disposeIdle();
    },
  };
}

export async function disposePrewarmedPluginWorkers(): Promise<void> {
  await sharedPool.disposeIdle();
}

export class WorkerBackendTransport implements BackendTransport {
  private readonly queue: BackendOutputChunk[] = [];
  private waiter: {resolve: (chunk: BackendOutputChunk | null) => void; reject: (cause: unknown) => void} | undefined;
  private exitState: BackendExitState | null = null;
  private stdoutEnded = false;
  private stderrEnded = false;
  private inputClosed = false;
  private terminating = false;
  private readonly exitPromise: Promise<void>;
  private disposed = false;

  private constructor(private readonly worker: Worker) {
    let resolveExit!: () => void;
    this.exitPromise = new Promise<void>(resolve => {resolveExit = resolve;});

    const pushChunk = (stream: OutputStream, data: Buffer | Uint8Array | string) => {
      const bytes = typeof data === 'string' ? Buffer.from(data, 'utf8') : new Uint8Array(data);
      if (bytes.byteLength === 0) return;
      if (this.waiter !== undefined) {
        const current = this.waiter;
        this.waiter = undefined;
        current.resolve({stream, bytes});
      } else {
        this.queue.push({stream, bytes});
      }
    };

    const maybeComplete = () => {
      if (this.exitState !== null && this.stdoutEnded && this.stderrEnded && this.queue.length === 0 && this.waiter !== undefined) {
        const current = this.waiter;
        this.waiter = undefined;
        current.resolve(null);
      }
    };

    const stdout = worker.stdout;
    if (stdout !== null) {
      stdout.on('data', (chunk: Buffer | Uint8Array | string) => pushChunk(OutputStream.Stdout, chunk));
      stdout.once('end', () => {this.stdoutEnded = true; maybeComplete();});
      stdout.once('error', () => {this.stdoutEnded = true; maybeComplete();});
    } else {
      this.stdoutEnded = true;
    }

    const stderr = worker.stderr;
    if (stderr !== null) {
      stderr.on('data', (chunk: Buffer | Uint8Array | string) => pushChunk(OutputStream.Stderr, chunk));
      stderr.once('end', () => {this.stderrEnded = true; maybeComplete();});
      stderr.once('error', () => {this.stderrEnded = true; maybeComplete();});
    } else {
      this.stderrEnded = true;
    }

    worker.once('error', cause => {
      const text = cause instanceof Error ? (cause.stack ?? cause.message) : String(cause);
      pushChunk(OutputStream.Stderr, Buffer.from(`${text}\n`, 'utf8'));
    });

    worker.once('exit', code => {
      this.exitState = {code, signal: this.terminating && code !== 0 ? 15 : null};
      resolveExit();
      queueMicrotask(() => {
        for (const [stream, readable] of [[OutputStream.Stdout, worker.stdout], [OutputStream.Stderr, worker.stderr]] as const) {
          if (readable !== null) {
            let remaining: unknown;
            while ((remaining = readable.read()) !== null) {
              pushChunk(stream, remaining as Buffer | Uint8Array | string);
            }
          }
        }
        this.stdoutEnded = true;
        this.stderrEnded = true;
        maybeComplete();
      });
    });
  }

  static async launch(entryPath: string, environment: ReadonlyMap<string, string>, signal?: AbortSignal): Promise<WorkerBackendTransport> {
    if (signal?.aborted) throw signal.reason ?? new Error('aborted');
    const worker = await sharedPool.claim();
    if (signal?.aborted) {
      await worker.terminate().catch(() => undefined);
      throw signal.reason ?? new Error('aborted');
    }
    const transport = new WorkerBackendTransport(worker);
    const envRecord: Record<string, string> = {};
    for (const [key, value] of environment) envRecord[key] = value;
    worker.postMessage({type: 'launch', entryUrl: pathToFileURL(entryPath).href, env: envRecord});
    return transport;
  }

  async write(bytes: Uint8Array, signal?: AbortSignal): Promise<number> {
    if (signal?.aborted) throw signal.reason ?? new Error('aborted');
    const stdin = this.worker.stdin;
    if (stdin === null || this.inputClosed || this.exitState !== null || stdin.destroyed || stdin.writableEnded) {
      throw new Error('plugin_backend_stdin_closed');
    }
    const copy = Buffer.from(bytes);
    await new Promise<void>((resolve, reject) => {
      const onAbort = () => {cleanup(); reject(signal?.reason ?? new Error('aborted'));};
      const onError = (cause: Error) => {cleanup(); reject(cause);};
      const onDrain = () => {cleanup(); resolve();};
      const cleanup = () => {
        signal?.removeEventListener('abort', onAbort);
        stdin.off('error', onError);
        stdin.off('drain', onDrain);
      };
      if (signal !== undefined) signal.addEventListener('abort', onAbort, {once: true});
      stdin.once('error', onError);
      const ok = stdin.write(copy, err => {
        if (err) {
          cleanup();
          reject(err);
        } else if (ok) {
          cleanup();
          resolve();
        }
      });
      if (!ok) stdin.once('drain', onDrain);
    });
    return bytes.byteLength;
  }

  closeInput(): void {
    if (this.inputClosed) return;
    this.inputClosed = true;
    try {this.worker.stdin?.end();} catch { /* ignore */ }
  }

  nextOutput(signal?: AbortSignal): Promise<BackendOutputChunk | null> {
    if (this.queue.length > 0) return Promise.resolve(this.queue.shift()!);
    if (this.exitState !== null && this.stdoutEnded && this.stderrEnded) return Promise.resolve(null);
    if (signal?.aborted) return Promise.reject(signal.reason ?? new Error('aborted'));
    return new Promise<BackendOutputChunk | null>((resolve, reject) => {
      const onAbort = () => {
        if (this.waiter?.resolve === wrappedResolve) this.waiter = undefined;
        reject(signal?.reason ?? new Error('aborted'));
      };
      const wrappedResolve = (chunk: BackendOutputChunk | null) => {
        signal?.removeEventListener('abort', onAbort);
        resolve(chunk);
      };
      const wrappedReject = (cause: unknown) => {
        signal?.removeEventListener('abort', onAbort);
        reject(cause);
      };
      if (signal !== undefined) signal.addEventListener('abort', onAbort, {once: true});
      this.waiter = {resolve: wrappedResolve, reject: wrappedReject};
    });
  }

  exit(): BackendExitState | null {
    return this.exitState;
  }

  terminate(): void {
    if (this.terminating) return;
    this.terminating = true;
    this.closeInput();
    void this.worker.terminate().catch(() => undefined);
  }

  async [Symbol.asyncDispose](): Promise<void> {
    if (this.disposed) return;
    this.disposed = true;
    this.terminate();
    await this.worker.terminate().catch(() => undefined);
    await this.exitPromise;
    this.stdoutEnded = true;
    this.stderrEnded = true;
    if (this.waiter !== undefined) {
      const current = this.waiter;
      this.waiter = undefined;
      current.resolve(null);
    }
  }
}
