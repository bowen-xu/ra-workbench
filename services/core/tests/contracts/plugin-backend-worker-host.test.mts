import assert from 'node:assert/strict';
import {join} from 'node:path';
import test from 'node:test';
import {PipeProcess} from '../../src/agent/process.mts';
import {confirmAppQuit, type QuitPlatform} from '../../src/app/desktop-lifecycle.mts';
import {
  disposePrewarmedPluginWorkers,
  schedulePluginBackendWorkerPrewarm,
} from '../../src/plugin-data/plugin-backend-worker-host.mts';
import {fixture, json, sdk, start, writePackage} from './plugin-data-fixture.mts';

const ECHO_AND_SPIN_BACKEND = `#!/usr/bin/env node
import {serveBackend} from ${JSON.stringify(sdk)};
await serveBackend({
  async echo({payload}) {
    return {
      echo: payload,
      secret: process.env.RESEARCH_ASSISTANT_MCP_SECRET ?? null,
      hostLeak: process.env.RA_HOST_SENTINEL_SECRET ?? null,
    };
  },
  async spin_forever() {
    while (true) { /* intentionally block event loop to test worker.terminate() */ }
  },
}, {input: process.stdin, write: bytes => process.stdout.write(bytes)});
`;

test('pure-Node .mjs plugin backend runs on prewarmed Worker without spawning OS PipeProcess and isolates env', async t => {
  const prevSentinel = process.env.RA_HOST_SENTINEL_SECRET;
  process.env.RA_HOST_SENTINEL_SECRET = 'do-not-leak-host-env';
  t.after(async () => {
    if (prevSentinel === undefined) delete process.env.RA_HOST_SENTINEL_SECRET;
    else process.env.RA_HOST_SENTINEL_SECRET = prevSentinel;
    await disposePrewarmedPluginWorkers();
  });

  const f = await fixture(t);
  await writePackage(join(f.packages, 'sample-worker'), 'sample-worker', [], {
    backend: ECHO_AND_SPIN_BACKEND,
    operations: [['echo', 'read'], ['spin_forever', 'read']],
  });

  const prewarm = schedulePluginBackendWorkerPrewarm(0);
  t.after(() => prewarm[Symbol.asyncDispose]());

  const spawnSpy = t.mock.method(PipeProcess, 'spawn');
  const run = await start(t, f, 2_000, {});
  run.service.setBackendCredentialResolver({
    resolveMcp: async handle => {
      if (handle === 'mcp:plugin-backend/sample-worker') return {expose: () => 'worker-secret'};
      throw new Error('missing');
    },
  });

  const reply = json(await run.run('echo', {ok: true}, undefined, 'sample-worker'));
  assert.deepEqual(reply, {echo: {ok: true}, secret: 'worker-secret', hostLeak: null});
  assert.equal(spawnSpy.mock.callCount(), 0, 'pure-Node .mjs backend must run in Worker host, not PipeProcess');
  const shutdownStarted = performance.now();
  await run.close();
  const shutdownElapsed = performance.now() - shutdownStarted;
  assert.ok(shutdownElapsed < 1_000, `Worker backend shutdown should exit cleanly without hitting 2000ms SHUTDOWN_MS (took ${shutdownElapsed.toFixed(1)}ms)`);
});

const UNAWAITED_BACKEND = `#!/usr/bin/env node
import {serveBackend} from ${JSON.stringify(sdk)};
void serveBackend({
  async echo({payload}) { return {mode: 'unawaited', payload}; },
}, {input: process.stdin, write: bytes => process.stdout.write(bytes)});
`;

const DESTROY_STDIN_BACKEND = `#!/usr/bin/env node
import {serveBackend} from ${JSON.stringify(sdk)};
await serveBackend({
  async echo({payload}) { return {mode: 'destroy-stdin', payload}; },
}, {input: process.stdin, write: bytes => process.stdout.write(bytes)});
process.stdin.destroy();
`;

const FLOWING_DATA_BACKEND = `#!/usr/bin/env node
import {encodeFrame, decodeHostMessage, FrameReader} from ${JSON.stringify(sdk)};
const reader = new FrameReader();
process.stdin.on('data', chunk => {
  for (const frame of reader.push(chunk)) {
    const msg = decodeHostMessage(frame, 1);
    if (msg.type === 'hello') process.stdout.write(encodeFrame({type: 'ready', protocolVersion: 1}, 1));
    else if (msg.type === 'operation') process.stdout.write(encodeFrame({type: 'complete', id: msg.id, result: {mode: 'flowing', payload: msg.payload}}, 1));
    else if (msg.type === 'shutdown') return;
  }
});
`;

const IGNORE_SHUTDOWN_BACKEND = `#!/usr/bin/env node
import {encodeFrame, decodeHostMessage, FrameReader} from ${JSON.stringify(sdk)};
const reader = new FrameReader();
const keepAlive = setInterval(() => {}, 60_000);
process.stdin.on('data', chunk => {
  for (const frame of reader.push(chunk)) {
    const msg = decodeHostMessage(frame, 1);
    if (msg.type === 'hello') process.stdout.write(encodeFrame({type: 'ready', protocolVersion: 1}, 1));
    else if (msg.type === 'operation') process.stdout.write(encodeFrame({type: 'complete', id: msg.id, result: {stubborn: true}}, 1));
    // Intentionally ignore shutdown and keep timer ref'd to verify concurrent slot termination.
  }
});
void keepAlive;
`;

test('multiple active Worker backends shut down cleanly and concurrently well under quit stage budget', async t => {
  t.after(() => disposePrewarmedPluginWorkers());
  const f = await fixture(t);
  const plugins = [
    ['worker-a', ECHO_AND_SPIN_BACKEND],
    ['worker-b', FLOWING_DATA_BACKEND],
    ['worker-c', UNAWAITED_BACKEND],
    ['worker-d', DESTROY_STDIN_BACKEND],
  ] as const;
  for (const [id, backend] of plugins) {
    await writePackage(join(f.packages, id), id, [], {backend, operations: [['echo', 'read']]});
  }

  const run = await start(t, f, 2_000, {});
  for (const [id] of plugins) {
    const reply = json(await run.run('echo', {id, seq: 1}, undefined, id));
    assert.ok(reply !== null && typeof reply === 'object');
  }
  // Verify flowing-mode `data` listener continues receiving subsequent frames normally.
  assert.deepEqual(json(await run.run('echo', {id: 'worker-b', seq: 2}, undefined, 'worker-b')), {
    mode: 'flowing',
    payload: {id: 'worker-b', seq: 2},
  });

  const shutdownStarted = performance.now();
  await run.close();
  const shutdownElapsed = performance.now() - shutdownStarted;
  assert.ok(shutdownElapsed < 1_500, `4 active Worker backends should shut down cleanly without waiting for SHUTDOWN_MS (took ${shutdownElapsed.toFixed(1)}ms)`);
});

test('confirmAppQuit shuts down 4 real active Worker plugins and database without triggering stage timeout', async t => {
  t.after(() => disposePrewarmedPluginWorkers());
  const f = await fixture(t);
  const plugins = ['quit-plugin-1', 'quit-plugin-2', 'quit-plugin-3', 'quit-plugin-4'] as const;
  for (const id of plugins) {
    await writePackage(join(f.packages, id), id, [], {backend: ECHO_AND_SPIN_BACKEND, operations: [['echo', 'read']]});
  }

  const run = await start(t, f, 2_000, {});
  for (const id of plugins) {
    assert.deepEqual(json(await run.run('echo', {id}, undefined, id)), {echo: {id}, secret: null, hostLeak: null});
  }

  const reports: string[] = [];
  let exitedWith: number | null = null;
  const platform: QuitPlatform = {
    emit() {},
    mainWindow: () => null,
    exit(code) { exitedWith = code; },
    report(message) { reports.push(message); },
  };

  const startedAt = performance.now();
  await confirmAppQuit(platform, {
    sessions: { shutdown: async () => {} },
    pluginData: run.service,
    browserConnector: { shutdown: async () => {} },
    store: run.store,
  }, { stageTimeoutMs: 4_000 });
  const elapsed = performance.now() - startedAt;

  assert.equal(exitedWith, 0);
  assert.deepEqual(reports, [], `confirmAppQuit must not report any quit stage timeout warnings: ${JSON.stringify(reports)}`);
  assert.ok(elapsed < 2_000, `confirmAppQuit with 4 active Worker plugins must complete quickly (took ${elapsed.toFixed(1)}ms)`);
  await run.close();
});

test('stubborn backends that ignore shutdown are terminated concurrently rather than serially', async t => {
  t.after(() => disposePrewarmedPluginWorkers());
  const f = await fixture(t);
  const plugins = ['stubborn-1', 'stubborn-2', 'stubborn-3', 'stubborn-4'] as const;
  for (const id of plugins) {
    await writePackage(join(f.packages, id), id, [], {backend: IGNORE_SHUTDOWN_BACKEND, operations: [['echo', 'read']]});
  }

  const run = await start(t, f, 2_000, {});
  for (const id of plugins) {
    assert.deepEqual(json(await run.run('echo', {}, undefined, id)), {stubborn: true});
  }

  const shutdownStarted = performance.now();
  await run.close();
  const shutdownElapsed = performance.now() - shutdownStarted;
  // Serial shutdown of 4 stubborn backends would take >= 8000ms (4 * SHUTDOWN_MS)
  // and breach DEFAULT_QUIT_STAGE_TIMEOUT_MS. Concurrent shutdown completes in ~2s.
  assert.ok(shutdownElapsed < 4_500, `4 stubborn backends must terminate concurrently instead of serially (took ${shutdownElapsed.toFixed(1)}ms)`);
});

test('Worker backend hard-kills synchronous infinite loop on timeout and automatically recovers on next call', async t => {
  t.after(() => disposePrewarmedPluginWorkers());
  const f = await fixture(t);
  await writePackage(join(f.packages, 'sample-worker'), 'sample-worker', [], {
    backend: ECHO_AND_SPIN_BACKEND,
    operations: [['echo', 'read'], ['spin_forever', 'read']],
  });

  const run = await start(t, f, 400, {});
  await assert.rejects(
    run.run('spin_forever', {}, undefined, 'sample-worker'),
    (cause: unknown) => cause instanceof Error && 'code' in cause && (cause as {code: unknown}).code === 'plugin_backend_timeout',
  );

  // Subsequent operation must spin up a clean replacement Worker and succeed.
  const recovered = json(await run.run('echo', {afterCrash: 1}, undefined, 'sample-worker'));
  assert.deepEqual(recovered, {echo: {afterCrash: 1}, secret: null, hostLeak: null});
  await run.close();
});

test('RESEARCH_ASSISTANT_PLUGIN_BACKEND_MODE=process transparently falls back to OS PipeProcess', async t => {
  const previousMode = process.env.RESEARCH_ASSISTANT_PLUGIN_BACKEND_MODE;
  process.env.RESEARCH_ASSISTANT_PLUGIN_BACKEND_MODE = 'process';
  t.after(() => {
    if (previousMode === undefined) delete process.env.RESEARCH_ASSISTANT_PLUGIN_BACKEND_MODE;
    else process.env.RESEARCH_ASSISTANT_PLUGIN_BACKEND_MODE = previousMode;
  });

  const f = await fixture(t);
  await writePackage(join(f.packages, 'sample-worker'), 'sample-worker', [], {
    backend: ECHO_AND_SPIN_BACKEND,
    operations: [['echo', 'read']],
  });

  const spawnSpy = t.mock.method(PipeProcess, 'spawn');
  const run = await start(t, f, 3_000, {});
  const reply = json(await run.run('echo', {mode: 'process'}, undefined, 'sample-worker'));
  assert.deepEqual(reply, {echo: {mode: 'process'}, secret: null, hostLeak: null});
  assert.equal(spawnSpy.mock.callCount(), 1, 'process mode must invoke PipeProcess.spawn');
  await run.close();
});
