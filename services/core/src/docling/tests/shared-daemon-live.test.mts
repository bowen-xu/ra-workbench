import { test } from 'node:test';
import assert from 'node:assert/strict';
import { link, mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { decodeModelManifest, instanceDirectoryName, modelDirectoryName, modelIdentity } from '@research-assistant/docling-service/model-resources';
import { DoclingServiceManager } from '../manager.mts';
import { ModelResources } from '../models.mts';
import { settings } from './fixture.mts';

/** Original ignored concurrent_rust_clients_share_daemon_and_allow_idle_exit. */
test('concurrent clients share daemon and allow idle exit', { skip: 'requires built daemon, verified FP32 models and unsandboxed loopback sockets' }, async t => {
  const directory = await mkdtemp(join(tmpdir(), 'docling-live-')); t.after(() => rm(directory, { recursive: true, force: true }));
  const source = process.env.RESEARCH_ASSISTANT_DOCLING_TEST_MODEL_DIRECTORY;
  const program = process.env.RESEARCH_ASSISTANT_DOCLING_TEST_BINARY; assert.ok(source); assert.ok(program);
  const manifest = decodeModelManifest(JSON.parse(await readFile(join(source, 'manifest.json'), 'utf8')) as unknown);
  const url = process.env.RESEARCH_ASSISTANT_DOCLING_TEST_MODEL_SOURCE;
  if (url) {
    const installed = await ModelResources.native(join(directory, 'models'), program).install(url);
    assert.equal(installed.installedIdentity, modelIdentity(manifest));
  } else {
    const target = join(directory, 'models', modelDirectoryName(manifest)); await mkdir(target, { recursive: true });
    for (const file of manifest.files) { const destination = join(target, file.path); await mkdir(dirname(destination), { recursive: true }); await link(join(source, file.path), destination); }
    const bytes = JSON.stringify(manifest); await writeFile(join(target, 'manifest.json'), bytes); await writeFile(join(directory, 'models/active.json'), bytes);
  }
  const first = DoclingServiceManager.fromPaths(directory, program), second = DoclingServiceManager.fromPaths(directory, program);
  const value = { ...settings(), defaultPort: 0, fallbackStartPort: 1, fallbackEndPort: 1, idleShutdownMs: 250n };
  const [a, b] = await Promise.all([first.startService(value), second.startService(value)]); assert.equal(a.instanceId, b.instanceId);
  assert.notEqual(first.status().activeClientCount, null); assert.notEqual(second.status().activeClientCount, null);
  assert.equal((await first.refreshedStatus()).activeClientCount, 2); assert.equal((await first.ping()).status.activeClientCount, 2);
  await first.disconnect(); assert.equal(second.status().state, 'connected'); await second.disconnect();
  const registry = join(directory, 'instances', instanceDirectoryName(manifest), 'docling-service.json'), deadline = performance.now() + 10_000;
  while (await stat(registry).then(() => true, () => false) && performance.now() < deadline) await delay(20);
  await assert.rejects(stat(registry), { code: 'ENOENT' });
});
