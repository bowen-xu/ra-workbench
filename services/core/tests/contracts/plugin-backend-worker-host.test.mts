import assert from 'node:assert/strict';
import {join} from 'node:path';
import test from 'node:test';
import {PipeProcess} from '../../src/agent/process.mts';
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
  await run.close();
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
