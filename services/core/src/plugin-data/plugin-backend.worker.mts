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
  void import(launch.entryUrl).then(() => {
    // Once the plugin entry's top-level async loop (e.g. `await serveBackend`)
    // resolves cleanly, flush stdout and exit this Worker cleanly so shutdown
    // finishes in milliseconds instead of waiting for SHUTDOWN_MS termination.
    // If a plugin started an un-awaited stdin listener, let it keep serving.
    if (process.stdin.readableFlowing !== true || process.stdin.readableEnded) {
      process.stdout.end(() => process.exit(0));
    }
  }, cause => {
    const text = cause instanceof Error ? (cause.stack ?? cause.message) : String(cause);
    process.stderr.write(`${text}\n`);
    process.exit(1);
  });
});
