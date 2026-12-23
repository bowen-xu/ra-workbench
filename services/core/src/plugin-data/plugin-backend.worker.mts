/**
 * Neutral prewarmable Worker bootstrap for pure-Node ESM plugin backends.
 * Waits for a single launch message carrying the verified `.mjs` entry URL and
 * isolated plugin environment, applies that environment to this Worker's own
 * `process.env`, closes `parentPort` so only the plugin's stdio loop keeps the
 * Worker alive, and dynamically imports the plugin backend entry.
 */
import {parentPort} from 'node:worker_threads';

interface LaunchMessage {
  readonly type: 'launch';
  readonly entryUrl: string;
  readonly env: Readonly<Record<string, string>>;
}

if (parentPort === null) {
  throw new Error('plugin_backend_worker_missing_parent_port');
}

const port = parentPort;
port.postMessage({type: 'worker-ready'});

port.once('message', (message: unknown) => {
  if (typeof message !== 'object' || message === null || (message as Partial<LaunchMessage>).type !== 'launch') {
    process.stderr.write('plugin_backend_worker_invalid_launch\n');
    process.exit(1);
    return;
  }
  const launch = message as LaunchMessage;
  for (const key of Object.keys(process.env)) {
    delete process.env[key];
  }
  for (const [key, value] of Object.entries(launch.env)) {
    process.env[key] = value;
  }
  port.close();
  let exiting = false;
  const exitCleanly = (): void => {
    if (exiting) return;
    exiting = true;
    process.stdout.end(() => process.exit(process.exitCode ?? 0));
  };

  void import(launch.entryUrl).then(() => {
    // Once the plugin entry's top-level async loop (e.g. `await serveBackend`)
    // resolves cleanly, flush stdout and exit this Worker cleanly so shutdown
    // finishes in milliseconds instead of waiting for SHUTDOWN_MS termination.
    // If a plugin started an un-awaited stdin listener (either flowing `data`
    // or paused async-iterator `readable`/`end`), let it keep serving until
    // stdin finishes.
    const stdinActive =
      !process.stdin.readableEnded &&
      !process.stdin.destroyed &&
      (process.stdin.readableFlowing === true ||
        process.stdin.listenerCount('data') > 0 ||
        process.stdin.listenerCount('readable') > 0 ||
        process.stdin.listenerCount('end') > 0);
    if (!stdinActive) {
      exitCleanly();
      return;
    }
    // Node's ReadableWorkerStdio has two shutdown quirks once reading starts:
    // 1. A paused async-iterator consumer (`for await (const chunk of process.stdin)`)
    //    that returns early on `{type: 'shutdown'}` leaves `readable`/`end`
    //    listeners attached without calling `read()` again. When the host calls
    //    `worker.stdin.end()`, EOF queues (`readableLength === 0`) and emits
    //    `readable`, but `end` never fires and the stdio MessagePort stays ref'd.
    // 2. Destroying `process.stdin` (e.g. closing the async iterator) emits `close`
    //    without releasing the started stdio MessagePort.
    // For non-flowing streams, calling `read()` when `readableLength === 0` is a
    // no-op while input is open and advances EOF once the host closes stdin;
    // handling premature `close` releases the Worker when stdin is destroyed.
    if (process.stdin.readableFlowing !== true && process.stdin.listenerCount('data') === 0) {
      const drainEofIfEmpty = (): void => {
        if (!process.stdin.readableEnded && !process.stdin.destroyed && process.stdin.readableLength === 0) {
          process.stdin.read();
        }
      };
      process.stdin.on('readable', drainEofIfEmpty);
      drainEofIfEmpty();
    }
    process.stdin.once('close', () => {
      if (!process.stdin.readableEnded) queueMicrotask(exitCleanly);
    });
  }, cause => {
    const text = cause instanceof Error ? (cause.stack ?? cause.message) : String(cause);
    process.stderr.write(`${text}\n`);
    process.exit(1);
  });
});
