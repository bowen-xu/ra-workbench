import assert from 'node:assert/strict';
import {createHash, randomUUID} from 'node:crypto';
import {mkdir, mkdtemp, readFile, rm, stat, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {dirname, join} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {test} from 'node:test';
import {encodeCanonicalJsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import {REQUIRED_FILES, SOURCE_ENGINE_COMMIT, SOURCE_ENGINE_VERSION} from './model-resources.mts';
import {runRuntime} from './main.mts';
import {ServiceControl} from './control.mts';
import type {DaemonEnginePorts} from './main.mts';

async function eventually<T>(read: () => Promise<T | undefined>, timeout = 5_000): Promise<T> {
  const deadline = performance.now() + timeout;
  for (;;) {
    const value = await read();
    if (value !== undefined) return value;
    assert.ok(performance.now() < deadline, 'daemon did not publish its registry');
    await delay(10);
  }
}

test('runRuntime verifies a model bundle and exposes a stoppable HTTP service', async t => {
  const root = await mkdtemp(join(tmpdir(), 'docling-daemon-contract-'));
  t.after(() => rm(root, {recursive: true, force: true}));
  const models = join(root, 'models'), registry = join(root, 'registry.json'), tokenPath = join(root, 'token');
  await mkdir(models, {recursive: true});
  const files: Array<{path: string; sha256: string; sizeBytes: bigint}> = [];
  for (const path of [...REQUIRED_FILES, 'licenses/NOTICE']) {
    const target = join(models, path);
    await mkdir(dirname(target), {recursive: true});
    await writeFile(target, Buffer.from(path));
    const bytes = await readFile(target);
    files.push({path, sha256: createHash('sha256').update(bytes).digest('hex'), sizeBytes: BigInt(bytes.length)});
  }
  await writeFile(join(models, 'manifest.json'), encodeCanonicalJsonValue({schemaVersion: 1n,
    engineVersion: SOURCE_ENGINE_VERSION, engineCommit: SOURCE_ENGINE_COMMIT, precision: 'fp32', version: 'fixture', files}));
  const control = new ServiceControl();
  let preloadCount = 0, loaded = false, closed = false;
  const ports: DaemonEnginePorts = {
    async acquireModelUsage(path) { assert.equal(path, join(dirname(models), 'usage.lock')); return {close: async () => undefined}; },
    async preloadOnnx(path) { assert.ok(path.startsWith(models)); preloadCount++; },
    async loadPipeline(directory, manifest, config) {
      assert.equal(directory, models); assert.equal(manifest.version, 'fixture'); assert.deepEqual(config,
        {ocrEngine: 'ppocr', ocrScale: 3, precision: 'fp32', executionProvider: 'cpu', applicationPatches: config.applicationPatches});
      loaded = true;
      return {async convert() {return {document: {}, timedOut: false};}, async close() {closed = true;}};
    },
    output() { /* fixture keeps --version output out of the test */ },
  };
  const previous = process.env.DOCLING_RS_FP32; process.env.DOCLING_RS_FP32 = '1';
  const runtime = runRuntime(['--model-directory', models, '--registry-path', registry, '--token-path', tokenPath,
    '--default-port', '0', '--fallback-start-port', '0', '--fallback-end-port', '0', '--idle-shutdown-ms', '60000'], control, ports);
  try {
    const record = await eventually(async () => {
      try { return JSON.parse(await readFile(registry, 'utf8')) as Record<string, unknown>; }
      catch (cause) { if ((cause as NodeJS.ErrnoException).code === 'ENOENT') return undefined; throw cause; }
    });
    assert.equal(record.state, 'ready'); assert.equal(typeof record.httpBaseUrl, 'string');
    assert.equal(typeof record.websocketUrl, 'string'); assert.ok(preloadCount >= 5); assert.equal(loaded, true);
    const token = await readFile(tokenPath, 'utf8');
    const status = await fetch(`${record.httpBaseUrl}/local-service/v1/status`, {headers: {'X-Api-Key': token}});
    assert.equal(status.status, 200); assert.equal((await status.json() as {state: string}).state, 'ready');
    const stop = await fetch(`${record.httpBaseUrl}/local-service/v1/shutdown`, {method: 'POST', headers: {'X-Api-Key': token}});
    assert.equal(stop.status, 202); assert.equal(control.stopping(), true);
    await runtime; assert.equal(closed, true);
    await assert.rejects(stat(registry), {code: 'ENOENT'}); await assert.rejects(stat(tokenPath), {code: 'ENOENT'});
  } finally {
    if (previous === undefined) delete process.env.DOCLING_RS_FP32; else process.env.DOCLING_RS_FP32 = previous;
    if (!control.stopping()) control.requestStop();
    await runtime.catch(() => undefined);
  }
});
